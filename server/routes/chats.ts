// Chats, lists and messages: sending, steering the Hermes run, retry, edit, branches.
import { extractArtifacts } from '../../src/artifacts.ts'
import { chatMarkdown, exportSlug } from '../export.ts'
import { answerUrls, findUrls } from '../../src/links.ts'
import type { Attachment, ChatMode, ChatResources, MessagesPage, ModelChoice } from '../../src/shared.ts'
import {
  type ChatRow,
  createChat,
  createList,
  deleteChat,
  deleteList,
  getChat,
  getMessage,
  getUpload,
  listChats,
  listLists,
  listMessages,
  listMessagesPage,
  markRead,
  publicMessage,
  updateChat,
  updateList,
} from '../db.ts'
import { emit, emitChat, publicChat } from '../events.ts'
import { type Ctx, HttpError, readBody, readJson, send } from '../http.ts'
import { liveMessage } from '../live.ts'
import { sweepUploads } from '../media.ts'
import {
  NativeError,
  approvePending,
  forgetChat,
  nativeAnswer,
  nativeBranch,
  nativeBtw,
  nativeCommand,
  nativeControl,
  nativeDelete,
  nativeRename,
  nativeRewind,
  nativeSend,
  nativeSteer,
  nativeStop,
} from '../native.ts'
import { setMuted } from '../push.ts'
import { syncGatewayChats } from '../sync.ts'
import { MAX_RECORDING, speech, transcribe } from '../voice.ts'
import { serveFile } from './files.ts'
import { newId } from '../util.ts'

const isMode = (v: unknown): v is ChatMode => v === 'ask' || v === 'auto' || v === 'plan'
const LEGACY = 'This chat was created by an older version of the chat: you can read it, but continue the conversation in a new chat'

/** CSP for one artifact's preview frame: its own inline scripts and styles run (the frame is sandboxed
 *  without allow-same-origin, so it gets no origin back and cannot reach our API), plus https assets. */
const ARTIFACT_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'unsafe-eval' https:",
  "style-src 'unsafe-inline' https:",
  "img-src 'self' data: blob: https:",
  "media-src 'self' blob: https:",
  "font-src 'self' data: https:",
  "connect-src 'none'",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ')

function shortTitle(text: string) {
  const t = text.replace(/\s+/g, ' ').trim()
  return t.length > 60 ? t.slice(0, 57).trimEnd() + '…' : t
}

/** Native protocol errors → HTTP statuses. */
async function native<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (err) {
    if (err instanceof NativeError) throw new HttpError(err.status, err.message)
    throw err
  }
}

/** Messages per page when a chat is opened or paged — keeps the first paint small; older history
 *  arrives as the user scrolls up. Tunable. */
const PAGE = 50

const isMedia = (a: Attachment) => Boolean(a.id) && /^(image|video)\//.test(a.mime)

/** The newest page of a chat plus the cursor (`nextBefore`) for the next older page. */
const chatView = (chat: ChatRow) => {
  const { rows, hasMore } = listMessagesPage(chat.id, { limit: PAGE })
  return {
    chat: publicChat(getChat(chat.id) ?? chat),
    messages: rows.map((x) => publicMessage(liveMessage(x.id) ?? x)),
    hasMore,
    nextBefore: rows.length ? rows[0]!.id : null,
  }
}

/** Media, files, links and artifacts across the WHOLE conversation, newest first — what the resources sheet shows.
 *  Extracted here (links.ts is shared with the client) so the sheet never needs the full history loaded. */
function chatResourcesOf(chatId: string): ChatResources {
  const out: ChatResources = { media: [], files: [], links: [], artifacts: [] }
  for (const m of listMessages(chatId)) {
    const ref = { messageId: m.id, role: m.role, createdAt: m.createdAt }
    for (const a of m.attachments) (isMedia(a) ? out.media : out.files).push({ ...ref, attachment: a })
    extractArtifacts(m.text ?? '').forEach((a, n) => out.artifacts.push({ ...ref, n, lang: a.lang, title: a.title, size: a.code.length }))
    if (!m.text || m.text.startsWith('/')) continue
    const urls = m.role === 'assistant' ? (({ videos, links }) => [...videos, ...links])(answerUrls(m.text, 100)) : findUrls(m.text, 50)
    for (const u of urls) out.links.push({ ...ref, url: u })
  }
  // listMessages is oldest-first; the sheet lists newest on top.
  out.media.reverse()
  out.files.reverse()
  out.links.reverse()
  out.artifacts.reverse()
  return out
}

async function sendMessage(body: { chatId?: string; text?: string; attachments?: string[]; model?: ModelChoice; mode?: string; listId?: string; temporary?: boolean }) {
  const text = String(body.text ?? '').trim()
  const attachments: Attachment[] = (body.attachments ?? [])
    .map((id) => getUpload(String(id)))
    .filter((u) => u != null)
    .map(({ path: _p, ...a }) => a)
  if (!text && !attachments.length) throw new HttpError(400, 'Empty message')

  let chat = body.chatId ? getChat(body.chatId) : null
  if (body.chatId && !chat) throw new HttpError(404, 'Chat not found')
  if (chat && chat.engine !== 'native') throw new HttpError(410, LEGACY)
  if (!chat) {
    // The Hermes session is created when the message is sent.
    const id = newId()
    chat = createChat(id, '', body.model ?? null, 'native')
    updateChat(id, {
      title: shortTitle(text || attachments[0]!.name),
      titleSource: 'auto',
      ...(isMode(body.mode) ? { mode: body.mode } : {}),
      ...(body.listId && listLists().some((l) => l.id === body.listId) ? { listId: body.listId } : {}),
      // Temporary chats never touch the sidebar; the client deletes them when it leaves.
      ...(body.temporary ? { temporary: true } : {}),
    })
  } else if (body.model !== undefined) {
    updateChat(chat.id, { model: body.model })
  }
  if (chat.running) throw new HttpError(409, 'Hermes is still working on the previous task')
  chat = getChat(chat.id)!

  emitChat(chat.id)
  const r =
    text.startsWith('/') && !attachments.length
      ? await nativeCommand(chat, text)
      : chat.mode === 'plan' && !attachments.length
        ? await nativeCommand(chat, `/plan ${text}`, text) // "Plan only": Hermes writes a plan and executes nothing
        : await nativeSend(chat, text, attachments)
  emitChat(chat.id)
  return {
    chat: publicChat(getChat(chat.id)!),
    messages: [publicMessage(r.user), publicMessage(liveMessage(r.assistant.id) ?? r.assistant)],
  }
}

/** Delete the chat entirely: stop Hermes' work, remove the files, the Hermes session and the links. */
export async function removeChat(chat: ChatRow) {
  const messages = listMessages(chat.id)
  if (chat.engine === 'native') {
    for (const msg of messages) {
      const l = liveMessage(msg.id)
      if (l?.runId && ['queued', 'running', 'stopping'].includes(l.status)) await nativeStop(l.id).catch(() => {})
    }
    forgetChat(chat.id)
  }
  // Attachments of this chat that are no longer used anywhere are deleted right away.
  const attached = new Set(messages.flatMap((x) => x.attachments.map((a) => a.id)))
  deleteChat(chat.id)
  if (attached.size) sweepUploads(0, attached)
  if (chat.engine === 'native') void nativeDelete(chat)
  emit({ type: 'chat-deleted', chatId: chat.id })
}

export async function chatRoutes({ req, res, url, path, method }: Ctx): Promise<boolean> {
  if (path === '/api/chats' && method === 'GET') {
    // Starts a background sync with Hermes' desktop sessions: new chats arrive as an SSE event, so we don't stall the list.
    void syncGatewayChats()
    return send(res, 200, listChats().map(publicChat))
  }
  if (path === '/api/messages' && method === 'POST') return send(res, 200, await sendMessage(await readJson(req)))

  // Delete all chats. Requires a confirmation word so an accidental request wipes nothing.
  if (path === '/api/chats/delete-all' && method === 'POST') {
    const b = await readJson<{ confirm?: string }>(req)
    if (b.confirm !== 'delete-all') throw new HttpError(400, 'Confirmation required')
    const all = listChats(true) // includes temporary chats
    for (const c of all) await removeChat(c)
    return send(res, 200, { deleted: all.length })
  }

  // ---------- Chat lists ----------
  if (path === '/api/lists' && method === 'GET') return send(res, 200, listLists())
  if (path === '/api/lists' && method === 'POST') {
    const { name } = await readJson<{ name?: string }>(req)
    if (!name?.trim()) throw new HttpError(400, 'Give the list a name')
    const list = createList(newId(), name.trim().slice(0, 60))
    emit({ type: 'lists', lists: listLists() })
    return send(res, 200, list)
  }
  const lm = path.match(/^\/api\/lists\/([\w-]+)$/)
  if (lm && method === 'PATCH') {
    const b = await readJson<{ name?: string; color?: string }>(req)
    updateList(lm[1]!, { ...(b.name?.trim() ? { name: b.name.trim().slice(0, 60) } : {}), ...(b.color && /^#[0-9a-f]{6}$/i.test(b.color) ? { color: b.color } : {}) })
    emit({ type: 'lists', lists: listLists() })
    return send(res, 200, listLists())
  }
  if (lm && method === 'DELETE') {
    deleteList(lm[1]!)
    emit({ type: 'lists', lists: listLists() })
    for (const c of listChats()) emitChat(c.id)
    return send(res, 200, { ok: true })
  }

  const ex = path.match(/^\/api\/chats\/([\w-]+)\/export$/)
  if (ex && method === 'GET') {
    const chat = getChat(ex[1])
    if (!chat) throw new HttpError(404, 'Chat not found')
    const md = chatMarkdown(
      chat,
      listMessages(chat.id).map((x) => ({ role: x.role, text: x.text, model: x.model, createdAt: Number(x.createdAt), attachments: x.attachments })),
    )
    const name = `${exportSlug(chat.title)}.md`
    res.writeHead(200, {
      'content-type': 'text/markdown; charset=utf-8',
      'content-disposition': `attachment; filename="${name}"; filename*=UTF-8''${encodeURIComponent(chat.title)}.md`,
    })
    res.end(md)
    return true
  }

  let m = path.match(/^\/api\/chats\/([\w-]+)$/)
  if (m) {
    const chat = getChat(m[1]!)
    if (!chat) throw new HttpError(404, 'Chat not found')
    if (method === 'GET') return send(res, 200, chatView(chat))
    if (method === 'PATCH') {
      const b = await readJson<{ title?: string; pinned?: boolean; archived?: boolean; model?: ModelChoice; mode?: string; listId?: string | null; muted?: boolean }>(req)
      if (typeof b.muted === 'boolean') setMuted(chat.id, b.muted)
      if (typeof b.title === 'string' && b.title.trim()) {
        const title = b.title.trim().slice(0, 120)
        updateChat(chat.id, { title, titleSource: 'user' })
        if (chat.engine === 'native') void nativeRename(chat, title)
      }
      if (typeof b.pinned === 'boolean') updateChat(chat.id, { pinned: b.pinned })
      if (typeof b.archived === 'boolean') updateChat(chat.id, { archived: b.archived })
      if (b.listId === null || (typeof b.listId === 'string' && listLists().some((l) => l.id === b.listId))) updateChat(chat.id, { listId: b.listId })
      if (b.model !== undefined) updateChat(chat.id, { model: b.model })
      if (isMode(b.mode)) {
        updateChat(chat.id, { mode: b.mode })
        if (b.mode === 'auto' && chat.engine === 'native') approvePending(getChat(chat.id)!)
      }
      emitChat(chat.id)
      return send(res, 200, publicChat(getChat(chat.id)!))
    }
    if (method === 'DELETE') {
      await removeChat(chat)
      return send(res, 200, { ok: true })
    }
    return false
  }

  // Retry, edit and branching.
  m = path.match(/^\/api\/messages\/([\w-]+)\/(retry|edit|branch)$/)
  if (m && method === 'POST') {
    const target = getMessage(m[1]!)
    const chat = target ? getChat(target.chatId) : null
    if (!target || !chat) throw new HttpError(404, 'Message not found')
    if (chat.engine !== 'native') throw new HttpError(410, LEGACY)
    const action = m[2]
    if (action === 'branch') {
      const id = await native(() => nativeBranch(chat, target.id))
      emitChat(id)
      return send(res, 200, { chatId: id })
    }
    let userId = target.id
    if (target.role === 'assistant') {
      const msgs = listMessages(chat.id)
      const idx = msgs.findIndex((x) => x.id === target.id)
      const prev = msgs.slice(0, idx).reverse().find((x) => x.role === 'user')
      if (!prev) throw new HttpError(400, 'No message to retry')
      userId = prev.id
    }
    const b = action === 'edit' ? await readJson<{ text?: string }>(req) : {}
    if (action === 'edit' && !b.text?.trim()) throw new HttpError(400, 'Empty text')
    await native(() => nativeRewind(chat, userId, b.text))
    emitChat(chat.id)
    return send(res, 200, chatView(chat))
  }

  m = path.match(/^\/api\/chats\/([\w-]+)\/read$/)
  if (m && method === 'POST') {
    if (!getChat(m[1]!)) throw new HttpError(404, 'Chat not found')
    // Other devices clear the marker too.
    if (markRead(m[1]!)) emitChat(m[1]!)
    return send(res, 200, { ok: true })
  }

  m = path.match(/^\/api\/chats\/([\w-]+)\/control$/)
  if (m && method === 'POST') {
    const chat = getChat(m[1]!)
    if (!chat || chat.engine !== 'native') throw new HttpError(404, 'Chat not found')
    const { command } = await readJson<{ command?: string }>(req)
    // Only session automation controls, no arbitrary commands.
    if (!command || !/^\/(goal|loop|heartbeat)( (pause|resume|clear|stop|off|status))?$/.test(command.trim())) throw new HttpError(400, 'Unknown action')
    return send(res, 200, { output: await native(() => nativeControl(chat, command.trim())) })
  }

  // Lazy loading: the newest page arrives with the chat; older pages come from here as the user scrolls up.
  m = path.match(/^\/api\/chats\/([\w-]+)\/messages$/)
  if (m && method === 'GET') {
    const chat = getChat(m[1]!)
    if (!chat) throw new HttpError(404, 'Chat not found')
    const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit')) || PAGE))
    const { rows, hasMore } = listMessagesPage(chat.id, { beforeId: url.searchParams.get('before'), limit })
    const page: MessagesPage = {
      messages: rows.map((x) => publicMessage(liveMessage(x.id) ?? x)),
      hasMore,
      nextBefore: rows.length ? rows[0]!.id : null,
    }
    return send(res, 200, page)
  }

  // The resources sheet's data for the whole conversation, without loading every message.
  m = path.match(/^\/api\/chats\/([\w-]+)\/resources$/)
  if (m && method === 'GET') {
    const chat = getChat(m[1]!)
    if (!chat) throw new HttpError(404, 'Chat not found')
    return send(res, 200, chatResourcesOf(chat.id))
  }

  // One artifact's code, for the preview frame. The frame is sandboxed without allow-same-origin,
  // so the CSP below lets its own scripts and styles run while it can reach neither our API nor the network except https assets.
  m = path.match(/^\/api\/artifacts\/([\w-]+)\/(\d+)$/)
  if (m && method === 'GET') {
    const msg = getMessage(m[1]!)
    if (!msg) throw new HttpError(404, 'Message not found')
    const artifact = extractArtifacts(msg.text ?? '')[Number(m[2])]
    if (!artifact) throw new HttpError(404, 'Artifact not found')
    res.writeHead(200, {
      'Content-Type': artifact.lang === 'svg' ? 'image/svg+xml; charset=utf-8' : 'text/html; charset=utf-8',
      'Content-Security-Policy': ARTIFACT_CSP,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Length': String(Buffer.byteLength(artifact.code)),
    })
    res.end(artifact.code)
    return true
  }

  // Voice: a recording from the input box → text; Hermes' reply → audio (see voice.ts).
  if (path === '/api/voice/transcribe' && method === 'POST') {
    const audio = await readBody(req, MAX_RECORDING)
    return send(res, 200, { text: await transcribe(audio, String(req.headers['content-type'] ?? '')) })
  }
  m = path.match(/^\/api\/messages\/([\w-]+)\/speech$/)
  if (m && (method === 'GET' || method === 'HEAD')) {
    const msg = liveMessage(m[1]!)
    if (!msg || msg.role !== 'assistant') throw new HttpError(404, 'Message not found')
    if (['queued', 'running', 'stopping'].includes(msg.status)) throw new HttpError(409, 'Hermes is still replying')
    const audio = await speech(msg.id, msg.text.replace(/^.*MEDIA:\S.*$/gm, '').trim())
    return serveFile(req, res, { id: msg.id, name: 'Hermes.mp3', mime: audio.mime, size: 0, path: audio.path }, false)
  }

  // Steering the run in progress: stop it, add to it, answer a permission or clarification request.
  m = path.match(/^\/api\/messages\/([\w-]+)\/(stop|steer|btw|approval|clarify)$/)
  if (m && method === 'POST') {
    const id = m[1]!
    const action = m[2]!
    const msg = liveMessage(id)
    if (!msg) throw new HttpError(404, 'Message not found')
    if (getChat(msg.chatId)?.engine !== 'native') throw new HttpError(410, LEGACY)
    if (action === 'stop') await native(() => nativeStop(id))
    else if (action === 'steer' || action === 'btw') {
      const { text } = await readJson<{ text?: string }>(req)
      if (!text?.trim()) throw new HttpError(400, 'Empty text')
      await native(() => (action === 'btw' ? nativeBtw(id, text.trim()) : nativeSteer(id, text.trim())))
    } else {
      const b = await readJson<{ promptId?: string; generation?: number; value?: string }>(req)
      if (!b.promptId || typeof b.value !== 'string') throw new HttpError(400, 'No answer')
      await native(() => nativeAnswer(id, action as 'approval' | 'clarify', b.promptId!, Number(b.generation ?? 0), b.value!))
    }
    return send(res, 200, { ok: true })
  }
  return false
}
