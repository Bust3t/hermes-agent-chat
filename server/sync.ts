// Синхронізація чатів із сесій Hermes gateway: розмови, що почались у desktop-клієнті, самі
// з'являються у веб-чаті — разом із повними кроками (інструментами), а не лише текстом.
// Як працює: session.list → для кожної сесії свій чат. Нова сесія = імпорт усієї історії;
// відома сесія = назва + довантаження нових ходів (watermark = останній синхронізований row_id
// gateway). Джерело історії — ПОВНИЙ транскрипт сесії з репозиторію Hermes (DISPLAY + ланцюжок
// до компакції: той самий набір рядків, що бачить десктопний клієнт; session.history показує
// лише актуальне вікно і після компакції «з'їдає» історію) — лишається запасним варіантом.
// Чати, імпортовані старою «тільки текст» логікою, одноразово перебудовуються
// (міграція 4): їхню локальну копію видалено й заново перенесено із gateway. Чат, у якому вже
// є ходи самого веб-чату, не чіпаємо — тільки довантажуємо те, чого тут ще немає.
// Best-effort: будь-яка проблема (gateway лежить, сесія не резюмується) не ламає список чатів — лише пропуск.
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

/** Рядок session.list: потрібні id, назва, джерело й кількість повідомлень (watermark «чи щось змінилось»). */
type ListRow = { id?: string; title?: string; source?: string; started_at?: number; message_count?: number }
/** Рядок session.history (display-проекція): у user/assistant — текст, у tool — крок. */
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
/** Рядок session.resume: потрібні лише message_id під row_id (для runId) і прапорець running. */
type SnapMsg = { role?: string; message_id?: string; row_id?: number }

/** Розмір сторінки транскрипту; скільки рядків максимум імпортувати за один прохід
 *  (дуже довгі сесії обрізаємо — хвіст усе одно довантажуватиметься окремими циклами). */
const PAGE = 500
const MAX_IMPORT_ROWS = 3000

/** Wire-рядок транскрипту → рядок імпорту. Маркери компакції («голови» стиснення) — не
 *  повідомлення, відкидаємо; steer-рядки розгортають OOB-обгортку, лишаючи текст людини. */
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

/** Повна історія сесії з репозиторію Hermes (DISPLAY + ланцюжок — те, що бачить десктоп).
 *  'full' — сторінки від початку (нова сесія / перебудова), 'latest' — лише остання (довантаження).
 *  Стара міст/конкуренція за базу — падаємо на session.history (актуальне вікно, як раніше). */
async function readHistory(sessionId: string, mode: 'full' | 'latest'): Promise<HistRow[]> {
  try {
    const map = (rows: WireRow[] | undefined, seen?: Set<number>): HistRow[] => {
      const out: HistRow[] = []
      for (const w of rows ?? []) {
        const r = toHistRow(w)
        if (!r) continue
        if (seen && typeof r.row_id === 'number') {
          if (seen.has(r.row_id)) continue // сторінки при зсувах могли перетнутись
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
    console.warn(`[sync] транскрипт ${sessionId.slice(0, 16)}…: ${(err as Error).message} — session.history`)
    const hist = await gateway.rpc<{ messages?: HistRow[] }>('session.history', { session_id: sessionId }, 60_000)
    return hist.messages ?? []
  }
}

/** Не синхронізувати частіше, ніж раз на 15 секунд (список чатів запитується часто). */
const COOLDOWN = 15_000

let inFlight: Promise<void> | null = null
let lastSync = 0

/** Запустити синхронізацію у фоні (дедуплікація + cooldown). Ніколи не кидає — результат прийде SSE-подіями. */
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
    // Міст піднімається за потреби; якщо gateway недоступний — просто пропускаємо цикл.
    const ready = await gateway.check(5_000)
    if (!ready) return
    const r = await gateway.rpc<{ sessions?: ListRow[] }>('session.list', { limit: 200 }, 15_000)
    lastSync = Date.now()
    // Тільки розмови людини (desktop/TUI/web); cron-задачі та під агентів у список не входять.
    const rows = (r.sessions ?? []).filter((s) => s.id && s.source === 'local')
    const known = new Map(listChats().filter((c) => c.sessionId).map((c) => [c.sessionId, c] as const))
    for (const s of rows) {
      try {
        const chat = known.get(s.id!)
        if (chat) await syncExisting(chat, s)
        else await importSession(s)
      } catch (err) {
        console.warn(`[sync] сесія ${s.id!.slice(0, 16)}…: ${(err as Error).message}`)
      }
    }
  } catch (err) {
    console.warn(`[sync] session.list: ${(err as Error).message}`)
  }
}

/** Відомий чат: назва + довантаження. Якщо нічого не змінилось — gateway не турбуємо. */
async function syncExisting(chat: ChatRow, s: ListRow) {
  syncTitle(chat, s)
  const mark = getSyncMark(chat.id)
  const count = s.message_count ?? -1
  if (mark && !mark.rebuild && mark.msgCount === count) return
  // Нова сесія чи перебудова — повна історія; відома — лише остання сторінка (watermark відріже зібране).
  // msg_count=-1 (хвіст пропущено — хід ще виконується) теж повна: остання сторінка може не
  // дістати до watermark-рядка, інакше хвіст імпортувався б без user-рядка (злийплені ходи).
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
    // Чи є в чата власні ходи веб-чату (submission_id user-рядків gateway ∈ локальні id повідомлень)?
    // Такі чати не перебудовуємо — їхні повідомлення створені тут і містять точний текст.
    const localIds = new Set(local.map((m) => m.id))
    const hasOwnTurns = rows.some(
      (r) => r.role === 'user' && r.display_metadata?.submission_id && localIds.has(r.display_metadata.submission_id),
    )
    if (hasOwnTurns) {
      res = backfill(chat.id, rows, msgIdByRow, mark.lastRowId, local, running)
    } else {
      // Одноразова перебудова: стару локальну копію прибрано, усе переносимо із gateway знову.
      deleteMessagesFrom(chat.id, 0)
      emitChatReset(chat.id)
      res = importTurns(chat.id, rows, msgIdByRow, { skipTail: running })
    }
  } else {
    res = backfill(chat.id, rows, msgIdByRow, mark?.lastRowId ?? 0, local, running)
  }
  // Якщо хвіст пропущено (хід виконується) — пишемо msg_count=-1: наступний цикл обов'язково
  // переробить чат, навіть коли завершення ходу не додало нових рядків (лічильник не змінився б).
  setSyncMark(chat.id, chat.sessionId, res.maxRowId, res.skippedTail ? -1 : count)
  if (res.imported > 0) {
    if (res.lastTs) updateChat(chat.id, { updatedAt: Math.max(res.lastTs, chat.updatedAt) })
    emitChat(chat.id)
  }
}

/** Довантаження відомого чата: тільки ходи, яких тут ще немає. */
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
 * Перенести рядки історії у повідомлення чату. Рядки діляться на ходи за user-рядками; кожен хід
 * стає парою user + assistant (з parts: текст і інструменти чергуються, як у живого ходу).
 * Рядки без user-рядка («голова» стиснутої розмови чи власні кроки Hermes) — окремим assistant.
 */
function importTurns(
  chatId: string,
  rows: HistRow[],
  msgIdByRow: Map<number, string>,
  opts: {
    /** Імпортувати лише після цього row_id gateway (0 = все). */
    afterRowId?: number
    /** Hоди, які вже є в чаті (власні ходи веб-чату — за submission_id). */
    knownIds?: Set<string>
    /** Тексти відповідей, які вже є в чаті (дедуп «осиротілих» ходів без user-рядка). */
    knownTexts?: Set<string>
    /** Сесія працює: останній (ще не завершений) хід не імпортувати. */
    skipTail?: boolean
    /** Локальні повідомлення чату: хід, який уже «оживив» живий шлях, замінюємо на місці. */
    localMessages?: MessageRow[]
  },
): ImportRes {
  const afterRowId = opts.afterRowId ?? 0
  // Відрізати вже синхронізовану частину: усе до watermark-рядка включно.
  let start = 0
  if (afterRowId > 0) {
    start = rows.findIndex((r) => typeof r.row_id === 'number' && r.row_id > afterRowId)
    if (start < 0) return { imported: 0, maxRowId: afterRowId, lastTs: 0, skippedTail: false }
  }
  const fresh = rows.slice(start)
  // Групування у ходи: кожен user-рядок починає новий хід; усе до першого user-рядка — «голова».
  const groups: HistRow[][] = []
  for (const r of fresh) {
    if (r.role === 'user' || !groups.length) groups.push([r])
    else groups[groups.length - 1]!.push(r)
  }
  // Часи гарантовано не спадні (у gateway-рядка може не бути timestamp).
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
      skippedTail = true // хід ще виконується — донесемо наступним разом
      break
    }
    const userRow = g.find((r) => r.role === 'user')
    const rowIds = g.map((r) => r.row_id).filter((x): x is number => typeof x === 'number')
    const groupMax = rowIds.length ? Math.max(...rowIds) : 0
    if (userRow) {
      const sub = userRow.display_metadata?.submission_id
      if (sub && opts.knownIds?.has(sub)) {
        maxRowId = Math.max(maxRowId, groupMax) // уже є в чаті — лише рухаємо watermark
        continue
      }
      // runId = message_id gateway: retry та branch в імпортованому чаті працюють як у живого.
      const runId = msgIdByRow.get(userRow.row_id ?? -1) ?? null
      const userTs = ms(userRow)
      insertMsg(chatId, 'user', userRow.text ?? '', [], runId, userTs, userTs)
      const { parts, answer } = buildParts(g)
      const finishedAt = Math.max(ms(g[g.length - 1]!), userTs)
      publishAssistant(chatId, userTs, finishedAt, answer, parts, runId, userTs + 1, opts.localMessages)
      imported++
      lastTs = Math.max(lastTs, finishedAt)
    } else {
      // Без user-рядка: «голова» стиснутої розмови або власний крок Hermes (/goal, cron-продовження).
      const { parts, answer } = buildParts(g)
      const key = answer.trim()
      if ((!parts.length && !answer) || (key && opts.knownTexts?.has(key))) {
        maxRowId = Math.max(maxRowId, groupMax) // нема що показувати, або вже є в чаті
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

/** Кроки ходу → parts повідомлення assistant: текст і інструменти чергуються, як у живого ходу.
 *  Останній текст стає text повідомлення (як finish() у live.ts) — кінцеві text-parts прибрано. */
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
      // Проекція лишає result лише в кількох інструментів (write_file/patch/…) — обрізаємо, як живий хід.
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
 * Публікація відповіді ходу. Якщо живий шлях уже «оживив» цей хід (часткове повідомлення, створене
 * під час його виконання — session.resume підписує міст на сесію), оновлюємо його на місці:
 * id і позиція в чаті лишаються, вміст стає повним. Інакше вставляємо нове повідомлення.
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

/** Назву з gateway підтягуємо до вже існуючого чату — перейменовані людиною не чіпаємо. */
function syncTitle(chat: ChatRow, s: ListRow) {
  if (!s.title) return
  if (chat.titleSource === 'user' || chat.title === s.title) return
  updateChat(chat.id, { title: s.title, titleSource: 'hermes' })
  emitChat(chat.id)
}

/** Нова сесія → чат: створюємо рядок і переносимо всю історію з кроками. */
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
  // updated_at = остання активність: імпортовані чати стають у список на своєму місці.
  updateChat(id, {
    ...(s.title ? { title: s.title, titleSource: 'hermes' } : {}),
    updatedAt: res.lastTs || (s.started_at ? Math.round(s.started_at * 1000) : Date.now()),
  })
  setSyncMark(id, s.id!, res.maxRowId, res.skippedTail ? -1 : (s.message_count ?? -1))
  emitChat(id)
}