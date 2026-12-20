// The chat engine on the native Hermes gateway protocol: the same sessions as in TUI/Desktop, slash commands,
// history rewind (retry/edit), branching, automations (/goal, /loop, /heartbeat).
import { randomUUID } from 'node:crypto'
import { copyFile, mkdir } from 'node:fs/promises'
import { extname, join } from 'node:path'
import type { Attachment, ChatControl, Message, ModelChoice, Part } from '../src/shared.ts'
import {
  type ChatRow,
  type MessageRow,
  activeMessages,
  createChat,
  deleteMessagesFrom,
  getChat,
  getChatBySession,
  getUpload,
  insertMessage,
  listMessages,
  saveMessage,
  updateChat,
} from './db.ts'
import { type GatewayEvent, GatewayError, type ServerRequest, gateway } from './gateway.ts'
import { defaultEffort } from './hermes.ts'
import { chatInstructions } from './prefs.ts'
import { hermesPath } from './config.ts'
import { deliveredContext } from './inbox.ts'
import { jobContext } from './jobLinks.ts'
import { promptRaised } from './push.ts'
import {
  type Live,
  autoApprove,
  dropLive,
  findPart,
  finish,
  flush,
  getLive,
  lastPart,
  liveMessages,
  openLive,
  publish,
} from './live.ts'
import { newId, str } from './util.ts'

const IMAGE_STAGING = hermesPath('cache', 'images')
const IMAGE_MIMES = new Set(['image/gif', 'image/jpeg', 'image/png', 'image/webp'])

type ChatChanged = (chatId: string) => void
let chatChanged: ChatChanged = () => {}

/** Execution generation of each live message: needed for stopping, following up and replies. */
const generations = new Map<string, number>()
/** Messages already sent but whose admission_id the gateway has not returned yet (events can outrun the response). */
const awaiting = new Map<string, string>()
/**
 * Events with an unknown admission_id that arrived while we wait for the receipt. The gateway does not say whose turn it is until the very end,
 * and at that moment a /loop or /heartbeat turn can start as well. So we process them only once the receipt arrives.
 */
const early = new Map<string, GatewayEvent[]>()

export class NativeError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

const REASONS: Record<string, string> = {
  session_busy: 'Hermes is occupied with this conversation right now',
  unsupported_command: 'This command does not work in this kind of session',
  permission_denied: 'Hermes did not allow this action',
  revision_conflict: 'The conversation changed, try again',
  stale_generation: 'The conversation changed, try again',
  invalid_params: 'Hermes did not accept the request',
  unavailable: 'Hermes gateway is unavailable',
  timeout: 'Hermes did not respond in time',
}

function wrap(err: unknown): NativeError {
  if (err instanceof NativeError) return err
  if (err instanceof GatewayError) {
    const status = err.reason === 'session_busy' ? 409 : err.reason === 'unavailable' || err.reason === 'timeout' ? 503 : 400
    return new NativeError(status, REASONS[err.reason] ?? `Hermes: ${err.reason}`)
  }
  return new NativeError(500, (err as Error).message)
}

// ---------- Sessions ----------

/** The Hermes session for a chat: created on the first message, after that we only subscribe. */
async function ensureSession(chat: ChatRow): Promise<string> {
  if (chat.sessionId) {
    await gateway.attach(chat.sessionId)
    return chat.sessionId
  }
  const created = await gateway.rpc<{ session_id: string }>('session.create', { request_id: `webchat-${chat.id}`, source: 'cli' })
  gateway.attached.add(created.session_id)
  updateChat(chat.id, { sessionId: created.session_id })
  return created.session_id
}

type Snapshot = {
  revision: number
  execution_generation: number
  running?: boolean
  messages?: { role?: string; content?: unknown; row_id?: number; message_id?: string; display_kind?: string }[]
}

async function snapshot(sessionId: string): Promise<Snapshot> {
  return (await gateway.attach(sessionId, true)) as unknown as Snapshot
}

/** Session mutation with revision protection. If the session just changed or is busy, we try again. */
async function mutate(sessionId: string, operation: string, payload: Record<string, unknown>) {
  for (let attempt = 0; ; attempt++) {
    const s = await snapshot(sessionId)
    try {
      return await gateway.rpc<Record<string, unknown>>('session.mutate', {
        session_id: sessionId,
        request_id: randomUUID(),
        expected_revision: s.revision,
        expected_generation: s.execution_generation,
        operation,
        payload,
      })
    } catch (err) {
      const retry = err instanceof GatewayError && ['revision_conflict', 'stale_generation', 'session_busy'].includes(err.reason)
      if (!retry || attempt >= 4) throw err
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)))
    }
  }
}

// ---------- Sending ----------

function blankMessage(chatId: string, role: Message['role'], createdAt: number): MessageRow {
  return {
    id: newId(),
    chatId,
    role,
    text: '',
    attachments: [],
    parts: [],
    status: role === 'user' ? 'done' : 'queued',
    error: null,
    usage: null,
    model: null,
    createdAt,
    finishedAt: role === 'user' ? createdAt : null,
    runId: null,
    lastSeq: -1,
  }
}

/** Text for the model: chat instructions + message + paths of attached files. Only the text itself stays in history. */
function apiText(text: string, attachments: Attachment[], context = ''): string {
  const lines = attachments
    .map((a) => getUpload(a.id))
    .filter((u) => u != null)
    .map((u) => `- ${u.path} (${u.name}, ${u.mime}, ${Math.max(1, Math.round(u.size / 1024))} KB)`)
  const files = lines.length
    ? `\n\n[Attached files. They are stored on this computer; open them with your own tools as needed:]\n${lines.join('\n')}`
    : ''
  return `[${chatInstructions()}]\n\n${context ? `${context}\n\n[User message:]\n` : ''}${text || 'Look at the attached files.'}${files}`
}

/** Hermes sees images directly, but only takes them from its own cache directory. The copies are asynchronous, as in media.ts. */
async function stageImages(attachments: Attachment[]) {
  const staged: { path: string; mime: string }[] = []
  for (const a of attachments) {
    const u = getUpload(a.id)
    if (!u || !IMAGE_MIMES.has(u.mime) || staged.length >= 10) continue
    await mkdir(IMAGE_STAGING, { recursive: true })
    const dest = join(IMAGE_STAGING, `webchat-${newId()}${extname(u.name) || '.png'}`)
    await copyFile(u.path, dest)
    staged.push({ path: dest, mime: u.mime })
  }
  return staged
}

/** The reasoning effort currently set on each session (so we do not change it needlessly). */
const appliedEffort = new Map<string, string>()

/** Chat effort → Hermes session policy (session.mutate reasoning). "Auto" returns the value from settings. */
async function applyEffort(sessionId: string, effort: string | undefined) {
  const want = effort || defaultEffort()
  if (appliedEffort.get(sessionId) === want) return
  if (!appliedEffort.has(sessionId) && !effort) {
    appliedEffort.set(sessionId, want) // a new session is created with the Hermes settings anyway
    return
  }
  try {
    await mutate(sessionId, 'reasoning', { effort: want })
    appliedEffort.set(sessionId, want)
  } catch (err) {
    console.warn(`[native] could not set effort ${want}: ${(err as Error).message}`)
  }
}

async function submit(chat: ChatRow, assistant: MessageRow, user: MessageRow, text: string) {
  const sessionId = await ensureSession(chat)
  await applyEffort(sessionId, (chat.model as ModelChoice)?.effort)
  const images = await stageImages(user.attachments)
  awaiting.set(chat.id, assistant.id)
  const model = chat.model as ModelChoice
  const receipt = await gateway.rpc<{ admission_id: string; execution_generation?: number | null }>('prompt.submit', {
    session_id: sessionId,
    submission_id: assistant.id,
    text,
    api_text: apiText(text, user.attachments, [jobContext(chat.id), deliveredContext(chat.id, user.createdAt)].filter(Boolean).join('\n\n')),
    ...(images.length ? { attachments: images } : {}),
    ...(model?.model ? { model_override: { model: model.model, provider: model.provider } } : {}),
  })
  bind(assistant, user, receipt.admission_id)
}

function bind(assistant: MessageRow, user: MessageRow | null, admissionId: string) {
  const l = getLive(assistant.id) ?? openLive(assistant)
  if (!l.msg.runId) {
    l.msg.runId = admissionId
    if (l.msg.status === 'queued') l.msg.status = 'running'
    flush(l, true)
  }
  if (user && !user.runId) {
    user.runId = admissionId
    // The user run and the row in Hermes share one id: that is how we find what to rewind.
    saveMessage(user)
  }
  settle(assistant.chatId, assistant.id)
}

/** The receipt arrived (or the send failed): we stop waiting and process the events that came earlier. */
function settle(chatId: string, assistantId: string) {
  if (awaiting.get(chatId) !== assistantId) return
  awaiting.delete(chatId)
  const held = early.get(chatId) ?? []
  early.delete(chatId)
  for (const e of held) onEvent(e)
}

export type SendResult = { user: MessageRow; assistant: MessageRow }

/** A normal message into a native session. */
export async function nativeSend(chat: ChatRow, text: string, attachments: Attachment[]): Promise<SendResult> {
  const now = Date.now()
  const user = { ...blankMessage(chat.id, 'user', now), text, attachments }
  const assistant = { ...blankMessage(chat.id, 'assistant', now + 1), model: chat.model?.model ?? null }
  insertMessage(user)
  insertMessage(assistant)
  updateChat(chat.id, { touch: true })
  openLive(assistant)
  try {
    await submit(chat, assistant, user, text)
  } catch (err) {
    const l = getLive(assistant.id)
    if (l) finish(l, 'error', { error: wrap(err).message })
    settle(chat.id, assistant.id)
  }
  return { user, assistant }
}

/** A slash command: either an immediate reply (/status), or Hermes returns text that has to be sent (/goal, /plan, skills). */
export async function nativeCommand(chat: ChatRow, command: string, display?: string): Promise<SendResult> {
  const now = Date.now()
  const user = { ...blankMessage(chat.id, 'user', now), text: display ?? command }
  const assistant = blankMessage(chat.id, 'assistant', now + 1)
  insertMessage(user)
  insertMessage(assistant)
  updateChat(chat.id, { touch: true })
  const l = openLive(assistant)
  try {
    const sessionId = await ensureSession(chat)
    const r = await gateway.rpc<{ type: string; output?: string; message?: string; display?: string; notice?: string }>(
      'slash.exec',
      { session_id: sessionId, command },
      120_000,
    )
    if (r.type === 'send' && r.message) {
      if (r.notice) l.msg.parts.push({ type: 'notice', text: r.notice })
      flush(l, true)
      await submit(getChat(chat.id)!, assistant, user, r.message)
    } else {
      finish(l, 'done', { text: str(r.output) || 'Done.' })
    }
  } catch (err) {
    if (getLive(assistant.id)) finish(l, 'error', { error: wrap(err).message })
    settle(chat.id, assistant.id)
  }
  return { user, assistant }
}

/** Retry or edit: rewind Hermes history to this message and send again. */
export async function nativeRewind(chat: ChatRow, userMessageId: string, newText?: string): Promise<SendResult> {
  if (chat.running) throw new NativeError(409, 'Stop the current task first')
  const msgs = listMessages(chat.id)
  const user = msgs.find((m) => m.id === userMessageId && m.role === 'user')
  if (!user?.runId) throw new NativeError(400, 'This message cannot be retried')
  try {
    const snap = await snapshot(chat.sessionId)
    const row = snap.messages?.find((r) => r.role === 'user' && r.message_id === user.runId)
    if (!row?.row_id) throw new NativeError(400, 'Hermes no longer has this message in its history')
    await gateway.rpc('session.mutate', {
      session_id: chat.sessionId,
      request_id: randomUUID(),
      expected_revision: snap.revision,
      expected_generation: snap.execution_generation,
      operation: 'rewind',
      payload: { target_message_id: row.row_id },
    })
  } catch (err) {
    throw wrap(err)
  }
  deleteMessagesFrom(chat.id, user.createdAt)
  const text = newText?.trim() || user.text
  const fresh = getChat(chat.id)!
  // Retrying a turn that started with a command (/goal, /plan…) goes as a command again.
  return text.startsWith('/') && !user.attachments.length ? nativeCommand(fresh, text) : nativeSend(fresh, text, user.attachments)
}

/** A new branch of the conversation up to and including this reply. Returns the id of the new chat. */
export async function nativeBranch(chat: ChatRow, assistantMessageId: string): Promise<string> {
  const msgs = listMessages(chat.id)
  const idx = msgs.findIndex((m) => m.id === assistantMessageId)
  if (idx < 0) throw new NativeError(404, 'Message not found')
  const keep = msgs.slice(0, idx + 1)
  const lastUser = [...keep].reverse().find((m) => m.role === 'user' && m.runId)
  try {
    const snap = await snapshot(chat.sessionId)
    const rows = snap.messages ?? []
    let through: number | undefined
    if (lastUser) {
      const start = rows.findIndex((r) => r.role === 'user' && r.message_id === lastUser.runId)
      if (start >= 0) {
        let end = start + 1
        while (end < rows.length && !(rows[end]!.role === 'user' && !rows[end]!.display_kind)) end++
        through = rows[end - 1]?.row_id
      }
    }
    const title = `${chat.title || 'Conversation'} · branch`
    const r = await mutate(chat.sessionId, 'branch', { title, ...(through ? { through_message_id: through } : {}) })
    const child = str(r.branched_session_id)
    if (!child) throw new NativeError(500, 'Hermes did not create a branch')
    const id = newId()
    createChat(id, child, chat.model, 'native')
    updateChat(id, { title, titleSource: 'user' })
    for (const m of keep) {
      insertMessage({ ...m, id: newId(), chatId: id })
    }
    gateway.attached.add(child)
    return id
  } catch (err) {
    throw wrap(err)
  }
}

/** The chat was switched to "Allow all": we answer the requests that are already waiting. */
export function approvePending(chat: ChatRow) {
  for (const l of liveMessages()) {
    if (l.msg.chatId !== chat.id) continue
    for (const p of l.msg.parts) {
      if (p.type !== 'approval' || p.state !== 'pending') continue
      const choice = 'once'
      gateway
        .rpc('approval.respond', { session_id: chat.sessionId, execution_generation: p.generation, prompt_id: p.promptId, choice })
        .then(() => {
          p.state = 'answered'
          p.choice = choice
          p.auto = true
          flush(l, true)
        })
        .catch(() => {})
    }
  }
}

/** A service command with no messages in the chat (goal panel buttons): /goal pause|resume|clear etc. */
export async function nativeControl(chat: ChatRow, command: string): Promise<string> {
  try {
    const sessionId = await ensureSession(chat)
    const r = await gateway.rpc<{ type: string; output?: string; notice?: string }>('slash.exec', { session_id: sessionId, command }, 60_000)
    return str(r.output ?? r.notice)
  } catch (err) {
    throw wrap(err)
  }
}

export async function nativeRename(chat: ChatRow, title: string) {
  if (!chat.sessionId) return
  await mutate(chat.sessionId, 'rename', { title }).catch(() => {})
}

export async function nativeDelete(chat: ChatRow) {
  if (!chat.sessionId) return
  await mutate(chat.sessionId, 'delete', {}).catch((err) => console.warn(`[native] session deletion: ${(err as Error).message}`))
}

// ---------- Run control ----------

function liveFor(messageId: string): { l: Live; chat: ChatRow; gen: number | undefined } {
  const l = getLive(messageId)
  if (!l) throw new NativeError(409, 'The task has already finished')
  const chat = getChat(l.msg.chatId)
  if (!chat) throw new NativeError(404, 'Chat not found')
  return { l, chat, gen: generations.get(messageId) }
}

export async function nativeStop(messageId: string) {
  const { chat, gen } = liveFor(messageId)
  try {
    await gateway.rpc('session.interrupt', { session_id: chat.sessionId, ...(gen != null ? { execution_generation: gen } : {}) })
  } catch (err) {
    throw wrap(err)
  }
}

export async function nativeSteer(messageId: string, text: string) {
  const { l, chat, gen } = liveFor(messageId)
  try {
    await gateway.rpc('session.steer', { session_id: chat.sessionId, execution_generation: gen ?? 1, text })
  } catch (err) {
    throw wrap(err)
  }
  l.msg.parts.push({ type: 'steer', text })
  flush(l, true)
}

/** "By the way" replies that arrived before we stored the question itself. */
const btwEarly = new Map<string, string>()

/** A "by the way" question: Hermes answers from a snapshot of the conversation with a separate agent, the task keeps running. */
export async function nativeBtw(messageId: string, text: string) {
  const { l, chat } = liveFor(messageId)
  let taskId: string
  try {
    const r = await gateway.rpc<{ task_id?: string }>('prompt.btw', { session_id: chat.sessionId, text })
    taskId = String(r.task_id ?? '')
  } catch (err) {
    throw wrap(err)
  }
  const part: Extract<Part, { type: 'btw' }> = { type: 'btw', taskId, question: text, state: 'pending' }
  l.msg.parts.push(part)
  const early = btwEarly.get(taskId)
  if (early !== undefined) {
    btwEarly.delete(taskId)
    settleBtw(part, early)
  }
  flush(l, true)
}

function settleBtw(part: Extract<Part, { type: 'btw' }>, text: string) {
  const failed = /^error:/i.test(text)
  part.state = failed || !text.trim() ? 'error' : 'done'
  part.answer = failed ? text.replace(/^error:\s*/i, '') : text.trim()
}

function btwDone(chat: ChatRow, p: Record<string, unknown>) {
  const taskId = str(p.task_id)
  if (!taskId) return
  const text = str(p.text)
  // The task may already have finished: then the message exists only in the database.
  const candidates = [...liveMessages().filter((l) => l.msg.chatId === chat.id).map((l) => l.msg), ...listMessages(chat.id).reverse()]
  for (const m of candidates) {
    const part = findPart(m.parts, 'btw', (b) => b.taskId === taskId)
    if (!part) continue
    settleBtw(part, text)
    return publish(m)
  }
  btwEarly.set(taskId, text)
  setTimeout(() => btwEarly.delete(taskId), 60_000)
}

export async function nativeAnswer(messageId: string, kind: 'approval' | 'clarify', promptId: string, generation: number, value: string) {
  const { l, chat } = liveFor(messageId)
  try {
    if (kind === 'approval') {
      await gateway.rpc('approval.respond', { session_id: chat.sessionId, execution_generation: generation, prompt_id: promptId, choice: value })
    } else {
      await gateway.rpc('clarify.respond', { session_id: chat.sessionId, execution_generation: generation, prompt_id: promptId, answer: value })
    }
  } catch (err) {
    throw wrap(err)
  }
  for (const p of l.msg.parts) {
    if (p.type === 'approval' && p.promptId === promptId) {
      p.state = 'answered'
      p.choice = value
    }
    if (p.type === 'clarify' && p.promptId === promptId) {
      p.state = 'answered'
      p.answer = value
    }
  }
  flush(l, true)
}

// ---------- Events ----------

const OPENERS = new Set(['message.start', 'agent.step', 'message.delta', 'thinking.delta', 'tool.start', 'message.interim', 'message.complete'])

function liveForEvent(chat: ChatRow, e: GatewayEvent): Live | null {
  const adm = e.admission_id
  if (!adm) return null
  for (const l of liveMessages()) if (l.msg.chatId === chat.id && l.msg.runId === adm) return l
  // We wait for the receipt for our send: whose turn it is becomes clear from it (see early).
  if (awaiting.has(chat.id)) {
    const held = early.get(chat.id) ?? []
    if (held.length < 2000) held.push(e)
    early.set(chat.id, held)
    return null
  }
  if (!OPENERS.has(e.type)) return null
  // A late event of an already finished turn — we do not create a duplicate.
  if (listMessages(chat.id).some((m) => m.runId === adm)) return null
  // A turn Hermes started itself: a continuation of /goal, /loop, /heartbeat, a background task finishing.
  const msg = { ...blankMessage(chat.id, 'assistant', Date.now()), runId: adm, status: 'running' as const }
  insertMessage(msg)
  updateChat(chat.id, { touch: true })
  chatChanged(chat.id)
  return openLive(msg)
}

function apply(l: Live, e: GatewayEvent) {
  const m = l.msg
  const p = (e.payload ?? {}) as Record<string, unknown>
  if (typeof e.execution_generation === 'number') generations.set(m.id, e.execution_generation)
  if (typeof e.sequence === 'number') {
    if (e.sequence <= m.lastSeq) return
    m.lastSeq = e.sequence
  }
  const parts = m.parts
  switch (e.type) {
    case 'message.start':
    case 'agent.step':
      if (m.status === 'queued') {
        m.status = 'running'
        flush(l, true)
      }
      return
    case 'message.delta': {
      const delta = str(p.text)
      if (!delta) return
      if (m.status === 'queued') m.status = 'running'
      const t = lastPart(parts, 'text')
      if (t) t.text += delta
      else parts.push({ type: 'text', text: delta.replace(/^\s+/, '') })
      return flush(l)
    }
    case 'thinking.delta':
      // This is the TUI animation ("(⊙_⊙) processing..."), not model reasoning. We show only the "Working" status.
      return
    case 'message.interim': {
      if (p.already_streamed) return
      const text = str(p.text).trim()
      if (text) parts.push({ type: 'text', text })
      return flush(l, true)
    }
    case 'tool.start':
      parts.push({
        type: 'tool',
        id: str(p.tool_id ?? p.tool_call_id) || `t${parts.length}`,
        tool: str(p.tool_name ?? p.name),
        preview: str(p.context),
        status: 'running',
      })
      return flush(l, true)
    case 'tool.progress':
    case 'tool.generating': {
      const t = findPart(parts, 'tool', (x) => x.id === str(p.tool_id ?? p.tool_call_id))
      if (t && p.context) t.preview = str(p.context)
      return flush(l)
    }
    case 'tool.complete': {
      const t = findPart(parts, 'tool', (x) => x.id === str(p.tool_id ?? p.tool_call_id))
      if (t) {
        t.status = p.is_error ? 'error' : 'done'
        if (typeof p.duration === 'number') t.duration = p.duration
        const result = p.result ?? p.summary
        if (result != null) t.result = str(typeof result === 'string' ? result : JSON.stringify(result)).slice(0, 600)
      }
      return flush(l, true)
    }
    case 'approval.request': {
      const promptId = str(p.prompt_id)
      if (findPart(parts, 'approval', (x) => x.promptId === promptId)) return
      const a: Extract<Part, { type: 'approval' }> = {
        type: 'approval',
        promptId,
        generation: Number(p.execution_generation ?? e.execution_generation ?? 0),
        command: str(p.command),
        description: str(p.description),
        choices: Array.isArray(p.choices) ? p.choices.map(str) : ['once', 'deny'],
        state: 'pending',
      }
      parts.push(a)
      if (autoApprove(m.chatId)) {
        // For this command only: if the mode is later switched to "Ask", Hermes will ask again.
        const choice = 'once'
        a.state = 'answered'
        a.choice = choice
        a.auto = true
        const chat = getChat(m.chatId)!
        gateway
          .rpc('approval.respond', { session_id: chat.sessionId, execution_generation: a.generation, prompt_id: a.promptId, choice })
          .catch((err: Error) => {
            console.warn(`[native] auto-approval failed: ${err.message}`)
            a.state = 'pending'
            a.auto = false
            a.choice = undefined
            flush(l, true)
            promptRaised(m, a)
          })
      } else promptRaised(m, a)
      return flush(l, true)
    }
    case 'clarify.request': {
      const promptId = str(p.prompt_id)
      if (findPart(parts, 'clarify', (x) => x.promptId === promptId)) return
      const c: Extract<Part, { type: 'clarify' }> = {
        type: 'clarify',
        promptId,
        generation: Number(p.execution_generation ?? e.execution_generation ?? 0),
        question: str(p.question),
        choices: Array.isArray(p.choices) ? p.choices.map(str) : [],
        multi: Boolean(p.multi_select),
        state: 'pending',
      }
      parts.push(c)
      promptRaised(m, c)
      return flush(l, true)
    }
    case 'approval.settled':
    case 'clarify.settled': {
      const kind = e.type.startsWith('approval') ? 'approval' : 'clarify'
      for (const x of parts) if (x.type === kind && x.promptId === str(p.prompt_id) && x.state === 'pending') x.state = 'settled'
      return flush(l, true)
    }
    case 'subagent.start':
    case 'subagent.spawn':
      parts.push({
        type: 'subagent',
        id: str(p.subagent_id ?? p.child_session_id ?? p.id) || `s${parts.length}`,
        goal: str(p.goal ?? p.task ?? p.title),
        status: 'running',
      })
      return flush(l, true)
    case 'subagent.complete':
    case 'subagent.done': {
      const id = str(p.subagent_id ?? p.child_session_id ?? p.id)
      const s = findPart(parts, 'subagent', (x) => x.id === id) ?? findPart(parts, 'subagent', (x) => x.status === 'running')
      if (s) {
        s.status = /fail|error|timeout/i.test(str(p.status)) ? 'error' : 'done'
        if (p.summary) s.summary = str(p.summary)
      }
      return flush(l, true)
    }
    case 'message.complete': {
      const usage = p.usage as { input?: number; output?: number; total?: number; model?: string } | undefined
      if (usage) {
        m.usage = { input_tokens: usage.input, output_tokens: usage.output, total_tokens: usage.total }
        if (usage.model) m.model = usage.model
      }
      const text = str(p.text ?? p.content)
      const outcome = str(p.outcome || p.status)
      generations.delete(m.id)
      if (/interrupt|cancel/.test(outcome)) return finish(l, 'cancelled', { text })
      if (/fail|error/.test(outcome)) return finish(l, 'error', { text, error: str(p.error) || 'Hermes ended the task with an error.' })
      return finish(l, 'done', { text: text || streamed(m) })
    }
  }
}

function streamed(m: MessageRow) {
  const tail: string[] = []
  const parts = m.parts.filter((p) => p.type !== 'btw')
  for (let i = parts.length - 1; i >= 0 && parts[i]!.type === 'text'; i--) tail.unshift((parts[i] as { text: string }).text)
  return tail.join('\n\n').trim()
}

let cronChanged: () => void = () => {}
/** Hermes changed the scheduled jobs (jobs.json): recompute which chats have jobs. */
export function onCronChanged(fn: () => void) {
  cronChanged = fn
}

function onEvent(e: GatewayEvent) {
  if (e.type === 'cron.changed') return cronChanged()
  if (!e.session_id) return
  const chat = getChatBySession(e.session_id)
  if (!chat) return
  if (e.type === 'btw.complete') return btwDone(chat, (e.payload ?? {}) as Record<string, unknown>)
  if (e.type === 'session.control.update') {
    const control = ((e.payload ?? {}) as { control?: ChatControl }).control ?? null
    updateChat(chat.id, { control })
    chatChanged(chat.id)
    return
  }
  const l = liveForEvent(chat, e)
  if (l) apply(l, e)
}

function onRequest(r: ServerRequest) {
  // Permissions and clarifications in local sessions arrive as events; the chat does not handle other requests (sudo, secrets).
  gateway.respond(r.id, null, { code: -32601, message: 'not supported by web chat' })
}

/** After (re)connecting: we subscribe to sessions with unfinished tasks and reconcile their state. */
async function onConnected() {
  const sessions = new Set<string>()
  for (const l of liveMessages()) {
    const chat = getChat(l.msg.chatId)
    if (chat?.engine === 'native' && chat.sessionId) sessions.add(chat.sessionId)
  }
  for (const sid of sessions) {
    try {
      const snap = (await gateway.attach(sid, true)) as unknown as Snapshot & { pending?: { admission_id?: string }[] }
      if (snap.running) continue
      const queued = new Set((snap.pending ?? []).map((x) => x.admission_id))
      // The task finished while we were away: we take the final reply from Hermes history.
      const chat = getChatBySession(sid)!
      // Only turns the gateway has already accepted and is not holding in the queue; ones just sent have no runId yet.
      for (const l of liveMessages().filter((x) => x.msg.chatId === chat.id && x.msg.runId && !queued.has(x.msg.runId))) {
        const rows = snap.messages ?? []
        const start = rows.findIndex((r) => r.role === 'user' && r.message_id === l.msg.runId)
        const after = start >= 0 ? rows.slice(start + 1) : []
        const answer = [...after].reverse().find((r) => r.role === 'assistant' && typeof r.content === 'string' && r.content.trim())
        if (answer) finish(l, 'done', { text: str(answer.content) })
        else finish(l, 'interrupted', { text: streamed(l.msg), error: 'The connection to Hermes was lost, the result is unknown.' })
      }
    } catch (err) {
      console.warn(`[native] could not restore ${sid}: ${(err as Error).message}`)
    }
  }
}

/** The chat was deleted: forget its unfinished turns so they do not keep the server "busy". */
export function forgetChat(chatId: string) {
  for (const id of dropLive(chatId)) generations.delete(id)
  awaiting.delete(chatId)
  early.delete(chatId)
}

export function initNative(onChat: ChatChanged) {
  chatChanged = onChat
  gateway.on({ event: onEvent, request: onRequest, connected: () => void onConnected() })
  // Unfinished tasks of native chats after a server restart: we register them, the bridge subscribes and reconciles the state.
  let pending = false
  for (const m of activeMessages()) {
    const chat = getChat(m.chatId)
    if (chat?.engine !== 'native') {
      // A chat from an older version: nobody will finish its turn anymore.
      saveMessage({ ...m, status: 'interrupted', error: 'The task was interrupted by a chat update.', finishedAt: Date.now() })
      continue
    }
    openLive(m)
    pending = true
  }
  if (pending) gateway.start()
}


// ---------- Command catalog ----------

/** Commands that work in the web chat, with their descriptions. Order = order in the menu. */
const COMMANDS: [string, string, string?][] = [
  ['goal', 'Set a goal: Hermes works on its own until it gets there', '<goal>'],
  ['subgoal', 'Add a criterion to the current goal', '<criterion>'],
  ['plan', 'Draft a plan without executing it', '<task>'],
  ['review', 'Independent review of what was just done'],
  ['moa', 'Ask several models at once and merge the answer', '<question>'],
  ['loop', 'Repeat the request in this chat at an interval', '<interval> <request>'],
  ['heartbeat', 'Come back to the chat while it is idle', '<interval> <request>'],
  ['learn', 'Learn a new skill from a description, a website or this conversation', '<what>'],
  ['refine', 'Save the lessons of this conversation into memory and skills'],
  ['blueprint', 'Set up an automation from a template'],
  ['status', 'Session state: model, context, tokens'],
  ['usage', 'Token usage and limits'],
  ['context', 'How full the context is'],
  ['memory', 'Memory: entries awaiting approval'],
  ['skills', 'Installed skills'],
  ['personality', 'Hermes personality', '<name>'],
  ['reasoning', 'Reasoning depth', '<low|medium|high>'],
  ['fast', 'Model fast mode', '<on|off>'],
  ['insights', 'Usage analytics'],
  ['suggestions', 'Suggested automations'],
  ['diff', 'Git changes in the working folder'],
  ['title', 'Rename the session', '<name>'],
  ['help', 'Help on commands'],
]

/** Built-in Hermes commands that do not work in the chat or already have their own button. Any other unknown ones are skills. */
const CORE = new Set(
  ('start new topic clear redraw history save retry prompt undo handoff branch worktree compress rollback snapshot export import stop pause ' +
    'approve deny bg btw agents journey queue steer status egress context whoami profile sethome resume sessions config model codex-runtime ' +
    'personality statusbar battery timestamps diff verbose focus footer yolo approvals reasoning fast skin indicator voice wake busy autoprune ' +
    'tools toolsets skills memory bundles pet hatch learn init cron suggestions blueprint curator kanban reload-mcp reload-skills commands help ' +
    'restart usage login topup insights platform update version debug platforms quit exit goal subgoal loop heartbeat plan moa review refine title ' +
    'reload browser plugins palette subscription copy paste image density logs mouse theme terminal').split(' '),
)

export type CommandInfo = { name: string; description: string; hint?: string; skill?: boolean }
let catalogCache: { at: number; value: CommandInfo[] } | null = null

export async function commandCatalog(): Promise<CommandInfo[]> {
  if (catalogCache && Date.now() - catalogCache.at < 10 * 60_000) return catalogCache.value
  const r = await gateway.rpc<{ pairs?: [string, string][] }>('commands.catalog', {})
  const skills: CommandInfo[] = []
  for (const [raw, desc] of r.pairs ?? []) {
    const name = raw.replace(/^\//, '').split(/\s/)[0]!
    if (!name || CORE.has(name)) continue
    skills.push({ name, description: desc.replace(/\s*\(usage:[^)]*\)\s*$/, ''), skill: true })
  }
  const value = [...COMMANDS.map(([name, description, hint]) => ({ name, description, ...(hint ? { hint } : {}) })), ...skills]
  catalogCache = { at: Date.now(), value }
  return value
}
