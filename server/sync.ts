// Syncing chats from Hermes gateway sessions: conversations that started in the desktop client
// appear in the web chat by themselves — with full steps (tools), not just text.
// How it works: session.list → each session gets its own chat. A new session = import the whole history;
// a known session = title + top-up of new turns (watermark = the last synced gateway row_id
// ). The history source is the FULL session transcript from the Hermes repository (DISPLAY + lineage
// down to compaction: the same set of rows the desktop client sees; session.history shows
// only the current window and "eats" the history after compaction) — it remains the fallback.
// Chats imported by the old "text only" logic are rebuilt once
// (migration 4): their local copy was deleted and transferred from the gateway again. A chat that already
// has web-chat turns of its own is left alone — we only top up what is not here yet.
// Best-effort: any problem (gateway down, session will not resume) does not break the chat list — it is just skipped.
import {
  createChat,
  deleteMessagesFrom,
  getSyncMark,
  insertMessage,
  listChats,
  listMessages,
  saveMessage,
  setSyncMark,
  updateChat,
  type ChatRow,
  type MessageRow,
} from './db.ts'
import { emitChat, emitChatReset, emitImported } from './events.ts'
import { gateway, type WireRow } from './gateway.ts'
import { newId } from './util.ts'
import type { Part } from '../src/shared.ts'

/** A session.list row: we need id, title, source and message count (the "did anything change" watermark). */
type ListRow = { id?: string; title?: string; source?: string; started_at?: number; message_count?: number }
/** A session.history row (display projection): user/assistant carry text, tool carries a step. */
type HistRow = {
  role?: string
  text?: string
  timestamp?: number
  row_id?: number
  name?: string
  context?: string
  tool_call_id?: string
  content?: string
  display_metadata?: { submission_id?: string }
}
/** A session.resume row: we only need message_id under row_id (for runId) and the running flag. */
type SnapMsg = { role?: string; message_id?: string; row_id?: number }

/** Transcript page size; the maximum number of rows to import in one pass
 *  (very long sessions get truncated — the tail will be topped up in separate cycles anyway). */
const PAGE = 500
const MAX_IMPORT_ROWS = 3000

/** Wire transcript row → import row. Compaction markers (compression "heads") are not
 *  messages, so we drop them; steer rows unwrap the OOB wrapper, leaving the human text. */
function toHistRow(w: WireRow): HistRow | null {
  const content = typeof w.content === 'string' ? w.content : ''
  if (w.role === 'user') {
    if (content.startsWith('[CONTEXT COMPACTION')) return null
    let text = content
    if (w.display_kind === 'steer') {
      const head = text.indexOf(']\n')
      const tail = text.lastIndexOf('[/OUT-OF-BAND USER MESSAGE]')
      if (text.startsWith('[OUT-OF-BAND USER MESSAGE') && head > 0 && tail > head) text = text.slice(head + 2, tail)
    }
    return { role: 'user', text, timestamp: w.timestamp, row_id: w.id, display_metadata: w.display_metadata ?? undefined }
  }
  if (w.role === 'assistant') {
    return { role: 'assistant', text: content, timestamp: w.timestamp, row_id: w.id }
  }
  if (w.role === 'tool') {
    return { role: 'tool', name: w.tool_name, context: '', tool_call_id: w.tool_call_id, content, timestamp: w.timestamp, row_id: w.id }
  }
  return null
}

/** The full session history from the Hermes repository (DISPLAY + lineage — what the desktop sees).
 *  'full' — pages from the beginning (new session / rebuild), 'latest' — only the last page (top-up).
 *  Old bridge / contention over the database — we fall back to session.history (the current window, as before). */
async function readHistory(sessionId: string, mode: 'full' | 'latest'): Promise<HistRow[]> {
  try {
    const map = (rows: WireRow[] | undefined, seen?: Set<number>): HistRow[] => {
      const out: HistRow[] = []
      for (const w of rows ?? []) {
        const r = toHistRow(w)
        if (!r) continue
        if (seen && typeof r.row_id === 'number') {
          if (seen.has(r.row_id)) continue // pages may overlap when shifts happen
          seen.add(r.row_id)
        }
        out.push(r)
      }
      return out
    }
    if (mode === 'latest') {
      const page = await gateway.transcriptPage(sessionId, PAGE, 0, true)
      return map(page.rows)
    }
    const out: HistRow[] = []
    const seen = new Set<number>()
    for (let offset = 0; offset <= MAX_IMPORT_ROWS; offset += PAGE) {
      const page = await gateway.transcriptPage(sessionId, PAGE, offset, false)
      out.push(...map(page.rows, seen))
      if (!page.has_more || out.length >= MAX_IMPORT_ROWS) break
    }
    return out
  } catch (err) {
    console.warn(`[sync] transcript ${sessionId.slice(0, 16)}…: ${(err as Error).message} — session.history`)
    const hist = await gateway.rpc<{ messages?: HistRow[] }>('session.history', { session_id: sessionId }, 60_000)
    return hist.messages ?? []
  }
}

/** Do not sync more often than once in 15 seconds (the chat list is requested often). */
const COOLDOWN = 15_000

let inFlight: Promise<void> | null = null
let lastSync = 0

/** Start a background sync (dedup + cooldown). Never throws — the result arrives as SSE events. */
export function syncGatewayChats(): Promise<void> {
  if (inFlight) return inFlight
  if (Date.now() - lastSync < COOLDOWN) return Promise.resolve()
  inFlight = run().finally(() => {
    inFlight = null
  })
  return inFlight
}

async function run() {
  try {
    // The bridge starts on demand; if the gateway is unreachable — we just skip the cycle.
    const ready = await gateway.check(5_000)
    if (!ready) return
    const r = await gateway.rpc<{ sessions?: ListRow[] }>('session.list', { limit: 200 }, 15_000)
    lastSync = Date.now()
    // Human conversations only (desktop/TUI/web); cron jobs and sub-agents are not in the list.
    const rows = (r.sessions ?? []).filter((s) => s.id && s.source === 'local')
    const known = new Map(listChats().filter((c) => c.sessionId).map((c) => [c.sessionId, c] as const))
    for (const s of rows) {
      try {
        const chat = known.get(s.id!)
        if (chat) await syncExisting(chat, s)
        else await importSession(s)
      } catch (err) {
        console.warn(`[sync] session ${s.id!.slice(0, 16)}…: ${(err as Error).message}`)
      }
    }
  } catch (err) {
    console.warn(`[sync] session.list: ${(err as Error).message}`)
  }
}

/** A known chat: title + top-up. If nothing changed, we do not bother the gateway. */
async function syncExisting(chat: ChatRow, s: ListRow) {
  syncTitle(chat, s)
  const mark = getSyncMark(chat.id)
  const count = s.message_count ?? -1
  if (mark && !mark.rebuild && mark.msgCount === count) return
  // A new session or a rebuild — full history; a known one — only the last page (the watermark cuts off what we have).
  // msg_count=-1 (tail skipped — a turn is still running) also means full: the last page may not
  // reach the watermark row, otherwise the tail would be imported without a user row (glued turns).
  const full = !mark || mark.rebuild || mark.msgCount === -1
  const rows = await readHistory(chat.sessionId, full ? 'full' : 'latest')
  const resume = await gateway.rpc<{ running?: boolean; messages?: SnapMsg[] }>('session.resume', { session_id: chat.sessionId }, 60_000)
  const msgIdByRow = new Map<number, string>()
  for (const m of resume.messages ?? []) {
    if (m.role === 'user' && m.message_id && typeof m.row_id === 'number') msgIdByRow.set(m.row_id, m.message_id)
  }
  const running = !!resume.running
  const local = listMessages(chat.id)
  let res: ImportRes
  if (mark?.rebuild) {
    // Does the chat have its own web-chat turns (gateway user-row submission_id ∈ local message ids)?
    // We do not rebuild such chats — their messages were created here and hold the exact text.
    const localIds = new Set(local.map((m) => m.id))
    const hasOwnTurns = rows.some(
      (r) => r.role === 'user' && r.display_metadata?.submission_id && localIds.has(r.display_metadata.submission_id),
    )
    if (hasOwnTurns) {
      res = backfill(chat.id, rows, msgIdByRow, mark.lastRowId, local, running)
    } else {
      // One-time rebuild: the old local copy was removed, we transfer everything from the gateway again.
      deleteMessagesFrom(chat.id, 0)
      emitChatReset(chat.id)
      res = importTurns(chat.id, rows, msgIdByRow, { skipTail: running })
    }
  } else {
    res = backfill(chat.id, rows, msgIdByRow, mark?.lastRowId ?? 0, local, running)
  }
  // If the tail was skipped (a turn is running) — we write msg_count=-1: the next cycle will definitely
  // redo the chat, even when the turn finishing added no new rows (the counter would not have changed).
  setSyncMark(chat.id, chat.sessionId, res.maxRowId, res.skippedTail ? -1 : count)
  if (res.imported > 0) {
    if (res.lastTs) updateChat(chat.id, { updatedAt: Math.max(res.lastTs, chat.updatedAt) })
    emitChat(chat.id)
  }
}

/** Topping up a known chat: only the turns that are not here yet. */
function backfill(
  chatId: string,
  rows: HistRow[],
  msgIdByRow: Map<number, string>,
  afterRowId: number,
  local: MessageRow[],
  running: boolean,
): ImportRes {
  const knownIds = new Set(local.map((m) => m.id))
  const knownTexts = new Set(
    local.filter((m) => m.role === 'assistant').map((m) => m.text.trim()).filter(Boolean),
  )
  return importTurns(chatId, rows, msgIdByRow, { afterRowId, knownIds, knownTexts, skipTail: running, localMessages: local })
}

type ImportRes = { imported: number; maxRowId: number; lastTs: number; skippedTail: boolean }

/**
 * Transfer history rows into chat messages. Rows are split into turns by user rows; each turn
 * becomes a user + assistant pair (with parts: text and tools alternate, as in a live turn).
 * Rows without a user row (the "head" of a compressed conversation or Hermes' own steps) — as a separate assistant.
 */
function importTurns(
  chatId: string,
  rows: HistRow[],
  msgIdByRow: Map<number, string>,
  opts: {
    /** Import only after this gateway row_id (0 = everything). */
    afterRowId?: number
    /** Turns already in the chat (own web-chat turns — by submission_id). */
    knownIds?: Set<string>
    /** Reply texts already in the chat (dedup of "orphaned" turns without a user row). */
    knownTexts?: Set<string>
    /** The session is running: do not import the last (not yet finished) turn. */
    skipTail?: boolean
    /** Local chat messages: a turn the live path already "brought to life" is replaced in place. */
    localMessages?: MessageRow[]
  },
): ImportRes {
  const afterRowId = opts.afterRowId ?? 0
  // Cut off the already synced part: everything up to and including the watermark row.
  let start = 0
  if (afterRowId > 0) {
    start = rows.findIndex((r) => typeof r.row_id === 'number' && r.row_id > afterRowId)
    if (start < 0) return { imported: 0, maxRowId: afterRowId, lastTs: 0, skippedTail: false }
  }
  const fresh = rows.slice(start)
  // Grouping into turns: each user row starts a new turn; everything before the first user row is the "head".
  const groups: HistRow[][] = []
  for (const r of fresh) {
    if (r.role === 'user' || !groups.length) groups.push([r])
    else groups[groups.length - 1]!.push(r)
  }
  // Timestamps are guaranteed non-decreasing (a gateway row may have no timestamp).
  let cursor = 0
  const ms = (r: HistRow) => {
    if (typeof r.timestamp === 'number' && r.timestamp > 0) cursor = Math.max(cursor, Math.round(r.timestamp * 1000))
    return cursor || Date.now()
  }
  let imported = 0
  let maxRowId = afterRowId
  let lastTs = 0
  let skippedTail = false
  for (let gi = 0; gi < groups.length; gi++) {
    const g = groups[gi]!
    if (gi === groups.length - 1 && opts.skipTail) {
      skippedTail = true // the turn is still running — we will bring it next time
      break
    }
    const userRow = g.find((r) => r.role === 'user')
    const rowIds = g.map((r) => r.row_id).filter((x): x is number => typeof x === 'number')
    const groupMax = rowIds.length ? Math.max(...rowIds) : 0
    if (userRow) {
      const sub = userRow.display_metadata?.submission_id
      if (sub && opts.knownIds?.has(sub)) {
        maxRowId = Math.max(maxRowId, groupMax) // already in the chat — we only advance the watermark
        continue
      }
      // runId = the gateway message_id: retry and branch work in an imported chat as in a live one.
      const runId = msgIdByRow.get(userRow.row_id ?? -1) ?? null
      const userTs = ms(userRow)
      insertMsg(chatId, 'user', userRow.text ?? '', [], runId, userTs, userTs)
      const { parts, answer } = buildParts(g)
      const finishedAt = Math.max(ms(g[g.length - 1]!), userTs)
      publishAssistant(chatId, userTs, finishedAt, answer, parts, runId, userTs + 1, opts.localMessages)
      imported++
      lastTs = Math.max(lastTs, finishedAt)
    } else {
      // No user row: the "head" of a compressed conversation or Hermes' own step (/goal, cron continuation).
      const { parts, answer } = buildParts(g)
      const key = answer.trim()
      if ((!parts.length && !answer) || (key && opts.knownTexts?.has(key))) {
        maxRowId = Math.max(maxRowId, groupMax) // nothing to show, or already in the chat
        continue
      }
      const firstTs = ms(g[0]!)
      const finTs = Math.max(firstTs, ms(g[g.length - 1]!))
      publishAssistant(chatId, firstTs, finTs, answer, parts, null, firstTs, opts.localMessages)
      imported++
      lastTs = Math.max(lastTs, firstTs)
    }
    maxRowId = Math.max(maxRowId, groupMax)
  }
  return { imported, maxRowId, lastTs, skippedTail }
}

/** Turn steps → parts of the assistant message: text and tools alternate, as in a live turn.
 *  The last text becomes the message's text (like finish() in live.ts) — trailing text-parts are removed. */
function buildParts(g: HistRow[]): { parts: Part[]; answer: string } {
  const parts: Part[] = []
  let answer = ''
  for (const r of g) {
    if (r.role === 'assistant') {
      const t = r.text ?? ''
      if (t.trim()) {
        parts.push({ type: 'text', text: t })
        answer = t
      }
    } else if (r.role === 'tool') {
      const part: Extract<Part, { type: 'tool' }> = {
        type: 'tool',
        id: r.tool_call_id || `t${parts.length}`,
        tool: r.name || 'tool',
        preview: r.context || '',
        status: 'done',
      }
      // The projection leaves result only in a few tools (write_file/patch/…) — we truncate it, as in a live turn.
      if (typeof r.content === 'string' && r.content) part.result = r.content.slice(0, 600)
      parts.push(part)
    }
  }
  if (answer) while (parts.length && parts[parts.length - 1]!.type === 'text') parts.pop()
  return { parts, answer }
}

function insertMsg(
  chatId: string,
  role: 'user' | 'assistant',
  text: string,
  parts: Part[],
  runId: string | null,
  createdAt: number,
  finishedAt: number,
) {
  const m: MessageRow = {
    id: newId(),
    chatId,
    role,
    text,
    attachments: [],
    parts,
    status: 'done',
    error: null,
    usage: null,
    model: null,
    runId,
    lastSeq: -1,
    createdAt,
    finishedAt,
  }
  insertMessage(m)
  emitImported(m)
}

/**
 * Publishing a turn's reply. If the live path already "brought this turn to life" (a partial message created
 * while it was running — session.resume subscribes the bridge to the session), we update it in place:
 * the id and position in the chat stay, the content becomes complete. Otherwise we insert a new message.
 */
function publishAssistant(
  chatId: string,
  from: number,
  to: number,
  answer: string,
  parts: Part[],
  runId: string | null,
  createdAt: number,
  local?: MessageRow[],
) {
  const target = local?.find(
    (m) => m.role === 'assistant' && m.createdAt >= from - 30_000 && m.createdAt <= to + 30_000,
  )
  if (target) {
    const updated: MessageRow = {
      ...target,
      text: answer,
      parts,
      status: 'done',
      error: null,
      runId: runId ?? target.runId,
      lastSeq: -1,
      finishedAt: to,
    }
    saveMessage(updated)
    emitImported(updated)
    return
  }
  if (parts.length || answer) insertMsg(chatId, 'assistant', answer, parts, runId, createdAt, to)
}

/** We pull the title from the gateway into an already existing chat — ones renamed by a person are left alone. */
function syncTitle(chat: ChatRow, s: ListRow) {
  if (!s.title) return
  if (chat.titleSource === 'user' || chat.title === s.title) return
  updateChat(chat.id, { title: s.title, titleSource: 'hermes' })
  emitChat(chat.id)
}

/** New session → chat: we create a row and transfer the whole history with steps. */
async function importSession(s: ListRow) {
  const rows = await readHistory(s.id!, 'full')
  const resume = await gateway.rpc<{ running?: boolean; messages?: SnapMsg[] }>('session.resume', { session_id: s.id! }, 60_000)
  const msgIdByRow = new Map<number, string>()
  for (const m of resume.messages ?? []) {
    if (m.role === 'user' && m.message_id && typeof m.row_id === 'number') msgIdByRow.set(m.row_id, m.message_id)
  }
  const id = newId()
  createChat(id, s.id!, null, 'native')
  const res = importTurns(id, rows, msgIdByRow, { skipTail: !!resume.running })
  // updated_at = last activity: imported chats take their place in the list.
  updateChat(id, {
    ...(s.title ? { title: s.title, titleSource: 'hermes' } : {}),
    updatedAt: res.lastTs || (s.started_at ? Math.round(s.started_at * 1000) : Date.now()),
  })
  setSyncMark(id, s.id!, res.maxRowId, res.skippedTail ? -1 : (s.message_count ?? -1))
  emitChat(id)
}