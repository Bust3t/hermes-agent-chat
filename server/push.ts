// Web push: Hermes replied, asks for permission or clarification, finished a scheduled job.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import webpush from 'web-push'
import type { Message, Part } from '../src/shared.ts'
import { VAPID_SUBJECT } from './config.ts'
import { DATA_DIR, type PushSub, deletePushSub, getChat, getSetting, listPushSubs, setSetting, unreadTotal } from './db.ts'

const VAPID_FILE = join(DATA_DIR, '.vapid.json')

type Keys = { publicKey: string; privateKey: string }
function vapid(): Keys {
  if (!existsSync(VAPID_FILE)) writeFileSync(VAPID_FILE, JSON.stringify(webpush.generateVAPIDKeys()), { mode: 0o600 })
  return JSON.parse(readFileSync(VAPID_FILE, 'utf8')) as Keys
}
const keys = vapid()
webpush.setVapidDetails(VAPID_SUBJECT, keys.publicKey, keys.privateKey)
export const VAPID_PUBLIC = keys.publicKey

export type Payload = {
  title: string
  body: string
  url: string
  tag: string
  requireInteraction?: boolean
  actions?: { action: string; title: string }[]
  data?: Record<string, unknown>
  /** The number on the app icon: unread replies in chats with notifications on. */
  badge?: number
}

type Kind = 'replies' | 'prompts' | 'jobs'

async function deliver(sub: PushSub, p: Payload, urgency: 'normal' | 'high' = 'normal') {
  try {
    await webpush.sendNotification({ endpoint: sub.endpoint, keys: sub.keys }, JSON.stringify(p), { TTL: 24 * 3600, urgency })
  } catch (err) {
    const code = (err as { statusCode?: number }).statusCode
    // The subscription is no longer valid (the app was removed, permission was revoked).
    if (code === 404 || code === 410) deletePushSub(sub.endpoint)
    else console.warn(`[push] ${code ?? ''} ${(err as Error).message}`)
  }
}

export async function send(kind: Kind, p: Payload, urgency: 'normal' | 'high' = 'normal') {
  p = { badge: unreadTotal(mutedList()), ...p }
  await Promise.all(listPushSubs().filter((s) => s.settings[kind]).map((s) => deliver(s, p, urgency)))
}

export async function sendTest(sub: PushSub) {
  await deliver(sub, { title: 'Hermes', body: 'Notifications work 👌', url: '/', tag: 'test' }, 'high')
}

// ---------- Who is looking at a screen right now ----------

const presence = new Map<string, { visible: boolean; chatId: string | null; at: number }>()

export function setPresence(clientId: string, visible: boolean, chatId: string | null) {
  presence.set(clientId, { visible, chatId, at: Date.now() })
  for (const [id, p] of presence) if (Date.now() - p.at > 10 * 60_000) presence.delete(id)
}

/** The chat is open in a visible tab: no push needed, the person already sees the reply. */
function watching(chatId: string) {
  for (const p of presence.values()) if (p.visible && p.chatId === chatId && Date.now() - p.at < 3 * 60_000) return true
  return false
}

const plain = (md: string, max = 160) => {
  const t = md
    .replace(/```[\s\S]*?```/g, ' [code] ')
    .replace(/!\[[^\]]*]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)]\([^)]*\)/g, '$1')
    .replace(/[*_`#>|~]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return t.length > max ? t.slice(0, max - 1).trimEnd() + '…' : t
}

// ---------- Chat events ----------

export function runFinished(m: Message) {
  if (watching(m.chatId)) return
  const chat = getChat(m.chatId)
  const title = chat?.title || 'Hermes'
  let body: string
  if (m.status === 'done') body = plain(m.text) || (m.attachments.length ? `Sent a file: ${m.attachments.map((a) => a.name).join(', ')}` : 'Done')
  else if (m.status === 'cancelled') return
  else body = `⚠️ ${m.error ?? 'The task did not finish'}`
  void send('replies', { title, body, url: `/c/${m.chatId}`, tag: `chat-${m.chatId}` })
}

// ---------- Chats without notifications ----------

const mutedList = (): string[] => JSON.parse(getSetting('muted_chats') ?? '[]') as string[]

export const isMuted = (chatId: string) => mutedList().includes(chatId)

export function setMuted(chatId: string, on: boolean) {
  const rest = mutedList().filter((id) => id !== chatId && getChat(id))
  setSetting('muted_chats', JSON.stringify(on ? [...rest, chatId] : rest))
}

/** Hermes wrote into the chat itself (schedule, send_message). Schedule results are behind the "Jobs" toggle. */
export function hermesDelivered(m: Message) {
  if (watching(m.chatId) || isMuted(m.chatId)) return
  const d = m.parts.find((p) => p.type === 'delivered') as Extract<Part, { type: 'delivered' }> | undefined
  const chat = getChat(m.chatId)
  const title = d?.source === 'cron' && d.job ? `⏰ ${d.job}` : chat?.title || 'Hermes'
  const body = plain(m.text) || (m.attachments.length ? `Sent a file: ${m.attachments.map((a) => a.name).join(', ')}` : 'New message')
  void send(d?.source === 'cron' ? 'jobs' : 'replies', { title, body, url: `/c/${m.chatId}`, tag: `hermes-${m.id}` })
}

export function promptRaised(m: Message, p: Extract<Part, { type: 'approval' | 'clarify' }>) {
  if (watching(m.chatId)) return
  const chat = getChat(m.chatId)
  const data = { messageId: m.id, promptId: p.promptId, generation: p.generation }
  if (p.type === 'approval') {
    void send(
      'prompts',
      {
        title: 'Hermes asks for permission',
        body: `${p.description ? p.description + ': ' : ''}${p.command}`.slice(0, 200),
        url: `/c/${m.chatId}`,
        tag: `prompt-${p.promptId}`,
        requireInteraction: true,
        actions: [
          { action: 'once', title: 'Allow' },
          { action: 'deny', title: 'Deny' },
        ],
        data,
      },
      'high',
    )
  } else {
    void send(
      'prompts',
      { title: `Hermes asks · ${chat?.title ?? ''}`.replace(/ · $/, ''), body: plain(p.question, 200), url: `/c/${m.chatId}`, tag: `prompt-${p.promptId}`, requireInteraction: true, data },
      'high',
    )
  }
}
