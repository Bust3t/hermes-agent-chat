// Events for open tabs (SSE): new messages, changes to chats, lists and the knowledge base.
import type { ServerResponse } from 'node:http'
import type { Chat, ServerEvent } from '../src/shared.ts'
import { type ChatRow, getChat, publicChat as rawPublicChat, publicMessage, type MessageRow } from './db.ts'
import type { Ctx } from './http.ts'
import { jobsForChat, refreshJobLinks } from './jobLinks.ts'
import { isMuted } from './push.ts'

const clients = new Set<ServerResponse>()

export function emit(e: ServerEvent) {
  const data = `data: ${JSON.stringify(e)}\n\n`
  for (const c of clients) c.write(data)
}

/** A chat for the client: together with the scheduled jobs that deliver results into it, and the silent flag. */
export function publicChat(c: ChatRow): Chat {
  const jobs = jobsForChat(c.id)
  return { ...rawPublicChat(c), ...(jobs.length ? { jobs } : {}), ...(isMuted(c.id) ? { muted: true } : {}) }
}

export function emitChat(chatId: string) {
  const chat = getChat(chatId)
  if (chat) emit({ type: 'chat', chat: publicChat(chat) })
}

/** A message that appeared outside a live turn (import/top-up from a gateway session). */
export function emitImported(m: MessageRow) {
  emit({ type: 'message', message: publicMessage(m) })
}

/** The chat's whole history was replaced (transfer from gateway): the client must drop its local copy. */
export function emitChatReset(chatId: string) {
  emit({ type: 'chat-reset', chatId })
}

/** Re-read the job-to-chat binding and refresh, in clients, the chats where it changed. */
export function syncJobLinks() {
  void refreshJobLinks().then((changed) => {
    for (const id of changed) emitChat(id)
  })
}

export function eventsRoute({ req, res, path }: Ctx): boolean {
  if (path !== '/api/events') return false
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  })
  res.write(': open\n\n')
  clients.add(res)
  req.on('close', () => clients.delete(res))
  return true
}

setInterval(() => {
  for (const c of clients) c.write(': ping\n\n')
}, 20_000).unref()

export function closeEvents() {
  for (const c of clients) c.end()
}
