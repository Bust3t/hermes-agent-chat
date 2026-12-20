// Live Hermes replies: state in memory, persistence in SQLite and broadcast to tabs.
// native.ts brings the events (native gateway protocol); here we only share the bookkeeping of a message until it finishes.
import type { Message, Part } from '../src/shared.ts'
import { type MessageRow, answersWithoutFiles, getChat, getMessage, listMessages, saveMessage, updateChat } from './db.ts'
import { chatPrefs } from './prefs.ts'
import { collectMedia } from './media.ts'
import { runFinished } from './push.ts'
import { sessionTitle } from './hermes.ts'

type Broadcast = (m: MessageRow) => void
type ChatChanged = (chatId: string) => void

let broadcast: Broadcast = () => {}
let chatChanged: ChatChanged = () => {}

export function setRunListeners(onMessage: Broadcast, onChat: ChatChanged) {
  broadcast = onMessage
  chatChanged = onChat
}

export type Live = { msg: MessageRow; dirty: boolean; flushTimer: NodeJS.Timeout | null }
const live = new Map<string, Live>()

/** Register a message Hermes is currently working on. */
export function openLive(msg: MessageRow): Live {
  const existing = live.get(msg.id)
  if (existing) return existing
  const l: Live = { msg, dirty: false, flushTimer: null }
  live.set(msg.id, l)
  return l
}

export const getLive = (id: string) => live.get(id)
export const liveMessages = () => [...live.values()]

/** The chat's "Allow all" mode: the server answers Hermes' permission requests by itself. */
export const autoApprove = (chatId: string) => getChat(chatId)?.mode === 'auto'

/** Save and broadcast. Text deltas are batched; the other events are sent right away. */
export function flush(l: Live, now = false) {
  l.dirty = true
  if (now) {
    if (l.flushTimer) clearTimeout(l.flushTimer)
    l.flushTimer = null
    l.dirty = false
    saveMessage(l.msg)
    broadcast(l.msg)
    return
  }
  if (l.flushTimer) return
  l.flushTimer = setTimeout(() => {
    l.flushTimer = null
    if (!l.dirty) return
    l.dirty = false
    saveMessage(l.msg)
    broadcast(l.msg)
  }, 120)
}

/** The last part, if it is of that type. "By the way" cards do not count: they do not break the text stream. */
export function lastPart<T extends Part['type']>(parts: Part[], type: T): Extract<Part, { type: T }> | undefined {
  const p = parts.findLast((x) => x.type !== 'btw')
  return p?.type === type ? (p as Extract<Part, { type: T }>) : undefined
}

/** Save and broadcast an already finished message (e.g. a "by the way" reply that arrived after the task ended). */
export function publish(m: MessageRow) {
  const l = live.get(m.id)
  if (l) return flush(l, true)
  saveMessage(m)
  broadcast(m)
}

export function findPart<T extends Part['type']>(parts: Part[], type: T, match: (p: Extract<Part, { type: T }>) => boolean) {
  for (let i = parts.length - 1; i >= 0; i--) {
    const p = parts[i]!
    if (p.type === type && match(p as Extract<Part, { type: T }>)) return p as Extract<Part, { type: T }>
  }
  return undefined
}

export function finish(l: Live, status: Message['status'], patch: { text?: string; error?: string | null } = {}) {
  const m = l.msg
  if (patch.text !== undefined) m.text = patch.text
  if (patch.error !== undefined) m.error = patch.error
  else if (status === 'done') m.error = null
  m.status = status
  m.finishedAt = Date.now()
  // Unfinished tools and decision requests are no longer waited for.
  for (const p of m.parts) {
    if (p.type === 'tool' && p.status === 'running') p.status = status === 'done' ? 'done' : 'error'
    if ((p.type === 'approval' || p.type === 'clarify') && p.state === 'pending') p.state = 'settled'
    if (p.type === 'subagent' && p.status === 'running') p.status = 'error'
  }
  // The final reply goes into text. Trailing text chunks are that same reply in the stream, so we drop the duplicate.
  if (m.text) while (m.parts.length && m.parts[m.parts.length - 1]!.type === 'text') m.parts.pop()
  // Files Hermes sent (MEDIA:/path) become attachments of the message.
  const media = collectMedia(m.text)
  if (media.attachments.length) {
    m.attachments = [...m.attachments, ...media.attachments]
    m.text = media.text
  }
  flush(l, true)
  updateChat(m.chatId, { touch: true })
  chatChanged(m.chatId)
  live.delete(m.id)
  void refreshTitle(m.chatId)
  runFinished(m)
}

/** Hermes invents a session name after the first exchanges; we pull it in if the user has not renamed the chat. */
export async function refreshTitle(chatId: string) {
  if (!chatPrefs().autoTitles) {
    // Auto-naming is off: the title is the start of the first message and never changes again.
    const chat = getChat(chatId)
    if (!chat || chat.titleSource === 'user' || chat.title) return
    const first = listMessages(chatId).find((m) => m.role === 'user' && m.text.trim())
    if (!first) return
    const line = first.text.trim().split('\n')[0]!.replace(/\s+/g, ' ')
    updateChat(chatId, { title: line.length > 60 ? `${line.slice(0, 59)}…` : line, titleSource: 'text' })
    chatChanged(chatId)
    return
  }
  for (const delay of [1500, 8000, 25000]) {
    await new Promise((r) => setTimeout(r, delay))
    const chat = getChat(chatId)
    if (!chat || chat.titleSource === 'user') return
    const title = await sessionTitle(chat.sessionId)
    if (title && title !== chat.title) {
      updateChat(chatId, { title, titleSource: 'hermes' })
      chatChanged(chatId)
      return
    }
    if (title) return
  }
}

/** The message's current state: from memory if it is still running. */
export function liveMessage(id: string): MessageRow | null {
  return live.get(id)?.msg ?? getMessage(id)
}

/** Old replies where Hermes left a file path before attachments were supported. */
export function backfillMedia() {
  for (const m of answersWithoutFiles()) {
    const media = collectMedia(m.text)
    if (!media.attachments.length) continue
    m.attachments = media.attachments
    m.text = media.text
    saveMessage(m)
  }
}

export const activeRunCount = () => live.size

/** The chat was deleted: nobody will finish its live messages anymore, so we drop them from memory. */
export function dropLive(chatId: string): string[] {
  const ids: string[] = []
  for (const l of live.values()) {
    if (l.msg.chatId !== chatId) continue
    if (l.flushTimer) clearTimeout(l.flushTimer)
    live.delete(l.msg.id)
    ids.push(l.msg.id)
  }
  return ids
}

export function stopAll() {
  for (const l of live.values()) {
    if (l.dirty) saveMessage(l.msg)
  }
}
