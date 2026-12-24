// Chat state on the client: the list, messages of open chats, chat lists, and live updates from the server (SSE).
import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '../api.ts'
import { invalidateNoteIndex } from '../kb.ts'
import type { Chat, ChatList, Message, ServerEvent } from '../shared.ts'

export function sortChats(list: Chat[]) {
  return [...list].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt)
}

export function upsert(list: Message[], m: Message) {
  const i = list.findIndex((x) => x.id === m.id)
  if (i < 0) return [...list, m].sort((a, b) => a.createdAt - b.createdAt)
  const next = list.slice()
  next[i] = m
  return next
}

const ACTIVE = new Set(['queued', 'running', 'stopping'])

/**
 * The answer to a request may already be stale: while it was on its way, SSE brought the end of the turn.
 * We do not put a finished message back into "working".
 */
function fresher(prev: Message | undefined, next: Message): Message {
  return prev && !ACTIVE.has(prev.status) && ACTIVE.has(next.status) ? prev : next
}

type Events = {
  /** The chat is gone (deleted here, in another tab, or it does not exist on the server). */
  onGone: (chatId: string) => void
  /** An action failed: show it to the user. */
  onError: (e: unknown) => void
}

/** SSE events that arrived while the chat was loading: the snapshot from the server may be older than they are. */
type Pending = { messages: Message[]; chat: Chat | null }

/** Lazy-loading state for one chat: whether older messages exist, the cursor for the next older page, and whether one is being fetched. */
type PageState = { hasMore: boolean; before: string | null; loading: boolean }

export function useChats(enabled: boolean, events: Events) {
  const [chats, setChats] = useState<Chat[]>([])
  const [lists, setLists] = useState<ChatList[]>([])
  const [messages, setMessages] = useState<Record<string, Message[]>>({})
  const [pages, setPages] = useState<Record<string, PageState>>({})
  const pagesRef = useRef(pages)
  pagesRef.current = pages
  /** Ids with a page fetch in flight — the synchronous guard against loading the same page twice. */
  const inflight = useRef(new Set<string>())
  const [kbVersion, setKbVersion] = useState(0)
  const [pluginsVersion, setPluginsVersion] = useState(0)
  const on = useRef(events)
  on.current = events
  const pending = useRef(new Map<string, Pending>())

  const putChat = useCallback((chat: Chat) => setChats((c) => sortChats([...c.filter((x) => x.id !== chat.id), chat])), [])
  const loadChats = useCallback(
    () =>
      api.chats().then((c) =>
        // The server's list hides temporary chats; keep the ones currently open so an open temporary chat survives a refresh.
        setChats((prev) => sortChats([...c, ...prev.filter((x) => x.temporary && openChats.current().includes(x.id))])),
      ),
    [],
  )
  const loadLists = useCallback(() => api.lists().then(setLists), [])

  /** A chat with messages. Events that arrived during the request are laid over the snapshot. */
  const loadChat = useCallback(
    async (id: string) => {
      const buf: Pending = { messages: [], chat: null }
      pending.current.set(id, buf)
      try {
        const r = await api.chat(id)
        if (pending.current.get(id) !== buf) return
        let list = r.messages
        for (const m of buf.messages) list = upsert(list, m)
        setMessages((all) => ({ ...all, [id]: list }))
        setPages((all) => ({ ...all, [id]: { hasMore: r.hasMore, before: r.nextBefore, loading: false } }))
        putChat(buf.chat ?? r.chat)
      } catch (e) {
        if ((e as { status?: number }).status === 404) on.current.onGone(id)
      } finally {
        if (pending.current.get(id) === buf) pending.current.delete(id)
      }
    },
    [putChat],
  )

  /** Prepend the next older page of a chat. Guarded: only when older messages exist and none is being fetched. */
  const loadOlder = useCallback(async (id: string) => {
    const st = pagesRef.current[id]
    if (!st?.hasMore || inflight.current.has(id)) return
    inflight.current.add(id)
    setPages((all) => (all[id] ? { ...all, [id]: { ...all[id]!, loading: true } } : all))
    try {
      const r = await api.messages(id, { before: st.before })
      setMessages((all) => {
        let list = all[id] ?? []
        for (const m of r.messages) list = upsert(list, m)
        return { ...all, [id]: list }
      })
      setPages((all) => (all[id] ? { ...all, [id]: { hasMore: r.hasMore, before: r.nextBefore, loading: false } } : all))
    } catch {
      setPages((all) => (all[id] ? { ...all, [id]: { ...all[id]!, loading: false } } : all))
    } finally {
      inflight.current.delete(id)
    }
  }, [])

  /** The server's answer with the chat and messages (sending, retrying, editing). */
  const applyChat = useCallback(
    (r: { chat: Chat; messages: Message[] }, replace = false) => {
      putChat(r.chat)
      setMessages((all) => {
        const prev = all[r.chat.id] ?? []
        const byId = new Map(prev.map((m) => [m.id, m]))
        let list = replace ? [] : prev
        for (const m of r.messages) list = upsert(list, fresher(byId.get(m.id), m))
        return { ...all, [r.chat.id]: list }
      })
    },
    [putChat],
  )

  useEffect(() => {
    if (!enabled) return
    void loadChats()
    void loadLists().catch(() => {})
  }, [enabled, loadChats, loadLists])

  // ---------- Live updates ----------

  const openChats = useRef<() => string[]>(() => [])
  openChats.current = () => Object.keys(messages)
  useEffect(() => {
    if (!enabled) return
    const es = new EventSource('/api/events')
    let wasDown = false
    es.onopen = () => {
      if (!wasDown) return
      wasDown = false
      // While there was no connection, something may have changed: we reread the list and the open chats.
      void loadChats()
      void loadLists().catch(() => {})
      for (const id of openChats.current()) void loadChat(id)
    }
    es.onerror = () => {
      wasDown = true
    }
    es.onmessage = (ev) => {
      const e = JSON.parse(ev.data) as ServerEvent
      if (e.type === 'message') {
        pending.current.get(e.message.chatId)?.messages.push(e.message)
        setMessages((all) => (all[e.message.chatId] ? { ...all, [e.message.chatId]: upsert(all[e.message.chatId]!, e.message) } : all))
      } else if (e.type === 'chat') {
        const p = pending.current.get(e.chat.id)
        if (p) p.chat = e.chat
        putChat(e.chat)
      } else if (e.type === 'chat-reset') {
        // The history was replaced on the server: we clear the local copy, then message events fill it.
        const p = pending.current.get(e.chatId)
        if (p) p.messages = []
        setMessages((all) => (all[e.chatId] ? { ...all, [e.chatId]: [] } : all))
        setPages((all) => {
          const next = { ...all }
          delete next[e.chatId]
          return next
        })
      } else if (e.type === 'lists') {
        setLists(e.lists)
      } else if (e.type === 'kb') {
        setKbVersion((v) => v + 1)
        invalidateNoteIndex()
      } else if (e.type === 'plugins') {
        setPluginsVersion((v) => v + 1)
      } else if (e.type === 'chat-deleted') {
        setChats((c) => c.filter((x) => x.id !== e.chatId))
        on.current.onGone(e.chatId)
      }
    }
    return () => es.close()
  }, [enabled, loadChats, loadLists, loadChat, putChat])

  // ---------- Actions with chats and lists ----------
  // The interface changes at once; if the server refuses, we show an error and reread the real state.

  const optimistic = useCallback(
    (apply: () => void, request: Promise<unknown>, resync: () => Promise<unknown>) => {
      apply()
      request.catch((e: unknown) => {
        on.current.onError(e)
        void resync().catch(() => {})
      })
    },
    [],
  )

  const patchChat = useCallback(
    (id: string, patch: Partial<Pick<Chat, 'title' | 'pinned' | 'archived' | 'listId' | 'model' | 'mode'>>) =>
      optimistic(
        () => setChats((c) => sortChats(c.map((x) => (x.id === id ? { ...x, ...patch } : x)))),
        api.patchChat(id, patch),
        loadChats,
      ),
    [optimistic, loadChats],
  )

  /** The chat on screen: we clear the mark at once, the server passes that on to other devices. */
  const markRead = useCallback((id: string) => {
    setChats((c) => c.map((x) => (x.id === id && x.unread ? { ...x, unread: 0 } : x)))
    api.markRead(id).catch(() => {})
  }, [])

  const removeChat = useCallback(
    (id: string) => {
      optimistic(() => setChats((c) => c.filter((x) => x.id !== id)), api.deleteChat(id), loadChats)
      on.current.onGone(id)
    },
    [optimistic, loadChats],
  )

  const createList = useCallback(async (name: string) => {
    try {
      const l = await api.createList(name)
      setLists((ls) => (ls.some((x) => x.id === l.id) ? ls : [...ls, l]))
      return l
    } catch (e) {
      on.current.onError(e)
      return null
    }
  }, [])

  const renameList = useCallback(
    (id: string, name: string) => optimistic(() => setLists((ls) => ls.map((l) => (l.id === id ? { ...l, name } : l))), api.renameList(id, name), loadLists),
    [optimistic, loadLists],
  )

  const deleteList = useCallback(
    (id: string) =>
      optimistic(
        () => {
          setLists((ls) => ls.filter((l) => l.id !== id))
          setChats((c) => c.map((x) => (x.listId === id ? { ...x, listId: null } : x)))
        },
        api.deleteList(id),
        () => Promise.all([loadLists(), loadChats()]),
      ),
    [optimistic, loadLists, loadChats],
  )

  const clearAll = useCallback(() => {
    setChats([])
    setMessages({})
  }, [])

  return { chats, lists, messages, pages, kbVersion, pluginsVersion, loadChat, loadOlder, applyChat, patchChat, markRead, removeChat, createList, renameList, deleteList, clearAll }
}
