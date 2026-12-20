// Inbox from Hermes: messages Hermes sends into the chat on its own, without a request from the chat.
// These are results of scheduled jobs (deliver=webchat) and the send_message tool. They arrive through the plugin
// ~/.hermes/plugins/webchat → POST /api/hooks/hermes with the key from data/.hermes-hook-token.
//
// The channel is a string from Hermes: "schedule" (the default) becomes the "Schedule" chat, any other name
// becomes a separate chat with that name; an existing chat's id — that chat itself.
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Attachment, Part } from '../src/shared.ts'
import { DATA_DIR, type MessageRow, createChat, getChat, getSetting, getUpload, insertMessage, listMessages, saveMessage, setSetting, updateChat } from './db.ts'
import { collectMedia } from './media.ts'
import { newId } from './util.ts'
import { chatPrefs } from './prefs.ts'

const TOKEN_FILE = join(DATA_DIR, '.hermes-hook-token')
if (!existsSync(TOKEN_FILE)) writeFileSync(TOKEN_FILE, randomBytes(32).toString('hex'), { mode: 0o600 })
const TOKEN = Buffer.from(readFileSync(TOKEN_FILE, 'utf8').trim())

export function hookTokenOk(header: string | undefined): boolean {
  const got = Buffer.from(String(header ?? '').replace(/^Bearer\s+/i, '').trim())
  return got.length === TOKEN.length && timingSafeEqual(got, TOKEN)
}

const HOME = 'schedule'

/** The channel's chat if it already exists (without creating it): for binding jobs to chats. */
export function findChannelChat(channel: string): string | null {
  const key = channel.trim() || HOME
  if (getChat(key)) return key
  const map = JSON.parse(getSetting('hermes_channels') ?? '{}') as Record<string, string>
  return map[key] && getChat(map[key]) ? map[key]! : null
}

/** A chat for the channel: an existing chat id, a stored mapping, or a new chat named after the channel. */
function channelChat(channel: string): string {
  const key = channel.trim() || HOME
  if (getChat(key)) return key
  const map = JSON.parse(getSetting('hermes_channels') ?? '{}') as Record<string, string>
  if (map[key] && getChat(map[key])) return map[key]
  const id = newId()
  createChat(id, '', null, 'native')
  updateChat(id, { title: key === HOME ? 'Schedule' : key.slice(0, 80), titleSource: 'user', mode: chatPrefs().defaultMode })
  map[key] = id
  setSetting('hermes_channels', JSON.stringify(map))
  return id
}

/** A separate chat for a scheduled job: the job writes into it by id (deliver=webchat:<id>). */
export function newJobChat(title: string): string {
  const id = newId()
  createChat(id, '', null, 'native')
  updateChat(id, { title: title.trim().slice(0, 80) || 'Job', titleSource: 'user', mode: chatPrefs().defaultMode })
  return id
}

/** Hermes wraps a job result in a heading and a signature for messengers; in the chat we show that as a banner. */
function unwrapCron(text: string): { text: string; part: Extract<Part, { type: 'delivered' }> } {
  const m = /^Cronjob Response: (.+)\n\(job_id: ([^)]*)\)\n-+\n\n([\s\S]*?)(?:\n\nTo stop or manage this job, send me a new message[\s\S]*)?$/.exec(text)
  if (!m) return { text, part: { type: 'delivered', source: 'hermes' } }
  return { text: m[3]!.trim(), part: { type: 'delivered', source: 'cron', job: m[1]!.trim(), ...(m[2] ? { jobId: m[2] } : {}) } }
}

function filesFrom(paths: unknown): Attachment[] {
  if (!Array.isArray(paths) || !paths.length) return []
  // The same check as for MEDIA: in replies: secrets will not get attached.
  return collectMedia(
    paths
      .filter((p): p is string => typeof p === 'string' && p.startsWith('/'))
      .map((p) => `MEDIA:\`${p}\``)
      .join('\n'),
  ).attachments
}

export type Delivered = { message: MessageRow; created: boolean }

/**
 * Accept a message from Hermes. Files that arrive as separate calls right after the text
 * (that is how Hermes sends attachments to messengers) get attached to that same message.
 */
export function receiveFromHermes(body: { channel?: unknown; text?: unknown; media?: unknown }): Delivered {
  const chatId = channelChat(typeof body.channel === 'string' ? body.channel : '')
  const raw = typeof body.text === 'string' ? body.text.slice(0, 200_000) : ''
  const fromText = collectMedia(raw)
  const attachments = [...fromText.attachments, ...filesFrom(body.media)]
  const { text, part } = unwrapCron(fromText.text.trim())
  if (!text && !attachments.length) throw new Error('Empty message')

  const now = Date.now()
  if (!text) {
    const last = listMessages(chatId).at(-1)
    if (last && last.role === 'assistant' && last.parts.some((p) => p.type === 'delivered') && now - last.createdAt < 10 * 60_000) {
      last.attachments = [...last.attachments, ...attachments]
      // New files — unread again.
      last.finishedAt = now
      saveMessage(last)
      updateChat(chatId, { touch: true })
      return { message: last, created: false }
    }
  }
  const message: MessageRow = {
    id: newId(),
    chatId,
    role: 'assistant',
    text,
    attachments,
    parts: [part],
    status: 'done',
    error: null,
    usage: null,
    model: null,
    createdAt: now,
    finishedAt: now,
    runId: null,
    lastSeq: -1,
  }
  insertMessage(message)
  updateChat(chatId, { touch: true })
  return { message, created: true }
}

/**
 * Hermes does not see in its session what it sent to the chat from the outside itself (schedule, send_message).
 * When the user replies, we add those messages to the request so Hermes knows what is being talked about.
 */
export function deliveredContext(chatId: string, before: number): string {
  const all = listMessages(chatId)
  const lastTurn = [...all].reverse().find((m) => m.role === 'user' && m.runId && m.createdAt < before)
  const fresh = all.filter(
    (m) => m.role === 'assistant' && m.createdAt < before && m.createdAt > (lastTurn?.createdAt ?? 0) && m.parts.some((p) => p.type === 'delivered'),
  )
  if (!fresh.length) return ''
  const fmt = new Intl.DateTimeFormat('uk', { dateStyle: 'short', timeStyle: 'short' })
  let budget = 12_000
  const blocks: string[] = []
  for (const m of fresh.slice(-5)) {
    const p = m.parts.find((x) => x.type === 'delivered') as Extract<Part, { type: 'delivered' }>
    const files = m.attachments
      .map((a) => getUpload(a.id))
      .filter((u) => u != null)
      .map((u) => `- ${u.path} (${u.name})`)
    const head = `${p.source === 'cron' ? `Result of job "${p.job ?? ''}"` : 'Message'}, ${fmt.format(m.createdAt)}:`
    const body = m.text.length > 4000 ? `${m.text.slice(0, 4000)}…` : m.text
    const block = [head, body, ...(files.length ? ['Files:', ...files] : [])].join('\n')
    if (block.length > budget) break
    budget -= block.length
    blocks.push(block)
  }
  return blocks.length
    ? `[Earlier you yourself sent this into this chat (a scheduled job or send_message); your session does not have it. The user is probably replying to this:]\n\n${blocks.join('\n\n---\n\n')}`
    : ''
}
