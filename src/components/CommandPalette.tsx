// Command palette (Ctrl/Cmd+K): jump to a chat, run an action, or search message bodies.
// Message results reuse the FTS endpoint; picking one navigates and fires the reveal bus event,
// exactly like the search sheet — the palette is the fast keyboard door into the same places.
import { Search } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../api.ts'
import { dateTimeFmt, t } from '../i18n/index.ts'
import type { Chat, SearchHit } from '../shared.ts'
import { Snippet } from './SearchSheet.tsx'
import { Sheet } from './ui/Sheet.tsx'

const when = (at: number) => dateTimeFmt({ day: 'numeric', month: 'short' }).format(at)

type Item = { key: string; label: string; sub?: string; hit?: SearchHit; run: () => void }

export function CommandPalette({
  chats,
  onClose,
  onNewChat,
  onOpenSettings,
  onOpenSearch,
  onManagePrompts,
  onChat,
  onMessage,
}: {
  chats: Chat[]
  onClose: () => void
  onNewChat: () => void
  onOpenSettings: () => void
  onOpenSearch: () => void
  onManagePrompts: () => void
  onChat: (id: string) => void
  onMessage: (chatId: string, messageId: string) => void
}) {
  const [q, setQ] = useState('')
  const [hits, setHits] = useState<SearchHit[]>([])
  const [sel, setSel] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => input.current?.focus(), [])

  // Message search runs server-side (FTS), debounced like the sheet; the palette only shows the top hits.
  useEffect(() => {
    const query = q.trim()
    if (query.length < 2) {
      setHits([])
      return
    }
    let alive = true
    const timer = setTimeout(() => {
      api
        .search(query)
        .then((r) => alive && setHits(r.results.slice(0, 5)))
        .catch(() => alive && setHits([]))
    }, 250)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [q])

  const groups = useMemo(() => {
    const query = q.trim().toLowerCase()
    const actions: Item[] = [
      { key: 'a-new', label: t('New chat'), run: onNewChat },
      { key: 'a-settings', label: t('Settings'), run: onOpenSettings },
      { key: 'a-search', label: t('Search messages'), run: onOpenSearch },
      { key: 'a-prompts', label: t('Manage prompts'), run: onManagePrompts },
    ].filter((a) => !query || a.label.toLowerCase().includes(query))
    const chatItems: Item[] = chats
      .filter((c) => !query || (c.title || t('Untitled chat')).toLowerCase().includes(query))
      .slice(0, 7)
      .map((c) => ({ key: 'c-' + c.id, label: c.title || t('Untitled chat'), run: () => onChat(c.id) }))
    const msgItems: Item[] = hits.map((h) => ({
      key: 'm-' + h.messageId,
      label: h.chatTitle || t('Untitled chat'),
      sub: when(h.createdAt),
      hit: h,
      run: () => onMessage(h.chatId, h.messageId),
    }))
    return { actions, chatItems, msgItems, all: [...actions, ...chatItems, ...msgItems] }
  }, [q, chats, hits, onNewChat, onOpenSettings, onOpenSearch, onChat, onMessage])

  useEffect(() => setSel(0), [q])
  useEffect(() => {
    list.current?.querySelector<HTMLElement>('[data-pal="1"]')?.scrollIntoView({ block: 'nearest' })
  }, [sel, groups])

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setSel((s) => (groups.all.length ? (s + 1) % groups.all.length : 0))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setSel((s) => (groups.all.length ? (s - 1 + groups.all.length) % groups.all.length : 0))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      groups.all[sel]?.run()
    }
  }

  // Rows render in group order, so the counter hands out the same indices the keyboard walks.
  let i = -1
  const row = (it: Item) => {
    i += 1
    const idx = i
    return (
      <button
        key={it.key}
        type="button"
        data-pal={idx === sel ? '1' : undefined}
        className={'search-row' + (idx === sel ? ' is-sel' : '')}
        onClick={it.run}
        onMouseEnter={() => setSel(idx)}
      >
        <span className="search-row-top">
          <span className="search-row-title">{it.label}</span>
          {it.sub && <span className="search-row-when">{it.sub}</span>}
        </span>
        {it.hit && <Snippet text={it.hit.snippet} />}
      </button>
    )
  }

  return (
    <Sheet title={t('Command palette')} onClose={onClose}>
      <div className="search-box" onKeyDown={onKey}>
        <Search size={18} />
        <input
          ref={input}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={t('Type a command, chat or message…')}
          aria-label={t('Command palette')}
        />
      </div>
      <div className="search-results" ref={list}>
        {groups.actions.length > 0 && <p className="palette-section">{t('Actions')}</p>}
        {groups.actions.map(row)}
        {groups.chatItems.length > 0 && <p className="palette-section">{t('Chats')}</p>}
        {groups.chatItems.map(row)}
        {groups.msgItems.length > 0 && <p className="palette-section">{t('Messages')}</p>}
        {groups.msgItems.map(row)}
        {groups.all.length === 0 && <p className="search-hint">{t('No matches.')}</p>}
      </div>
      <p className="palette-hint">↑ ↓ · Enter · Esc</p>
    </Sheet>
  )
}