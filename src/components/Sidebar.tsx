import {
  AlarmClock,
  Archive,
  ArchiveRestore,
  Pause,
  Blocks,
  BookOpen,
  Check,
  CheckCheck,
  ChevronRight,
  Folder,
  FolderMinus,
  FolderPlus,
  MoreHorizontal,
  MessagesSquare,
  PanelLeftClose,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Download,
  Search,
  Settings,
  SquarePen,
  Trash2,
  X,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { downloadChatExport } from '../api.ts'
import { dateTimeFmt, t } from '../i18n/index.ts'
import type { Chat, ChatList } from '../shared.ts'

type Props = {
  chats: Chat[]
  lists: ChatList[]
  currentId: string | null
  username: string
  narrow: boolean
  onSelect: (id: string) => void
  onNew: () => void
  onRename: (id: string, title: string) => void
  onPin: (id: string, pinned: boolean) => void
  onArchive: (id: string, archived: boolean) => void
  onRead: (id: string) => void
  onDelete: (id: string) => void
  onMoveToList: (chatId: string, listId: string | null) => void
  onCreateList: (name: string) => Promise<ChatList | null>
  onRenameList: (id: string, name: string) => void
  onDeleteList: (id: string) => void
  onNewInList: (listId: string) => void
  onClose: () => void
  onSettings: () => void
  /** Open the full-text search sheet over every chat. */
  onSearchMessages: () => void
  /** None — the knowledge base is not configured, no menu item. */
  onKb?: () => void
  kbActive: boolean
  onPlugins: () => void
  pluginsActive: boolean
}

function groupOf(ts: number): string {
  const d = new Date(ts)
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const day = 86400_000
  if (d >= today) return 'Today'
  if (d.getTime() >= today.getTime() - day) return 'Yesterday'
  if (d.getTime() >= today.getTime() - 7 * day) return 'Previous 7 days'
  if (d.getTime() >= today.getTime() - 30 * day) return 'Previous 30 days'
  return dateTimeFmt({ month: 'long', year: 'numeric' }).format(d)
}

// ---------- Menu: a bottom sheet on the phone, a dropdown on the computer ----------

type Action = { label: string; icon: ReactNode; danger?: boolean; checked?: boolean; run: () => void }

function ActionMenu({ narrow, title, note, actions, onClose }: {
  narrow: boolean
  title?: string
  note?: string
  actions: Action[]
  onClose: () => void
}) {
  if (narrow) {
    return createPortal(
      <div className="sheet-backdrop" onClick={onClose}>
        <div className="sheet action-sheet" onClick={(e) => e.stopPropagation()}>
          <div className="sheet-grip" />
          {title && <div className="action-title">{title}</div>}
          {note && <div className="action-note">{note}</div>}
          {actions.map((a) => (
            <button key={a.label} type="button" className={`action-row ${a.danger ? 'danger' : ''}`} onClick={a.run}>
              {a.icon} <span className="action-label">{a.label}</span>
              {a.checked && <Check size={20} className="action-check" />}
            </button>
          ))}
        </div>
      </div>,
      document.body,
    )
  }
  return (
    <div className="menu chat-menu">
      {note && <div className="menu-note">{note}</div>}
      {actions.map((a) => (
        <button key={a.label} type="button" className={`menu-item ${a.danger ? 'danger' : ''}`} onClick={a.run}>
          {a.icon} <span className="menu-item-main">{a.label}</span>
          {a.checked && <Check size={16} />}
        </button>
      ))}
    </div>
  )
}

/** A long press (phone) or right click opens the menu. */
function usePress(open: () => void) {
  const press = useRef<{ timer: ReturnType<typeof setTimeout> | null; fired: boolean }>({ timer: null, fired: false })
  const stop = () => {
    if (press.current.timer) clearTimeout(press.current.timer)
    press.current.timer = null
  }
  // The row disappeared (chat deleted) in the middle of a long press: the timer must not open the menu of a nonexistent chat.
  useEffect(() => stop, [])
  return {
    fired: () => {
      const f = press.current.fired
      press.current.fired = false
      return f
    },
    handlers: {
      onTouchStart: () => {
        press.current.fired = false
        press.current.timer = setTimeout(() => {
          press.current.fired = true
          navigator.vibrate?.(10)
          open()
        }, 450)
      },
      onTouchMove: stop,
      onTouchEnd: stop,
      onContextMenu: (e: ReactMouseEvent) => {
        e.preventDefault()
        open()
      },
    },
  }
}

function useOutside(active: boolean, box: RefObject<HTMLElement | null>, close: () => void) {
  // The latest version of close without re-subscribing on every render.
  const fn = useRef(close)
  fn.current = close
  useEffect(() => {
    if (!active) return
    const on = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) fn.current()
    }
    document.addEventListener('mousedown', on)
    return () => document.removeEventListener('mousedown', on)
  }, [active, box])
}

// ---------- Chat ----------

type ChatItemProps = {
  chat: Chat
  active: boolean
  narrow: boolean
  lists: ChatList[]
  indent?: boolean
  onSelect: () => void
  onRename: (t: string) => void
  onPin: () => void
  onArchive: () => void
  onRead: () => void
  onDelete: () => void
  onMove: (listId: string | null) => void
}

function ChatItem({ chat, active, narrow, lists, indent, onSelect, onRename, onPin, onArchive, onRead, onDelete, onMove }: ChatItemProps) {
  const [menu, setMenu] = useState<null | 'main' | 'lists' | 'confirm'>(null)
  const [editing, setEditing] = useState(false)
  const [title, setTitle] = useState(chat.title)
  const box = useRef<HTMLDivElement>(null)
  const close = () => setMenu(null)
  useOutside(Boolean(menu) && !narrow, box, close)
  const press = usePress(() => setMenu('main'))
  const sz = narrow ? 20 : 16

  if (editing) {
    return (
      <form
        className={`chat-item is-editing ${indent ? 'is-indented' : ''}`}
        onSubmit={(e) => {
          e.preventDefault()
          if (title.trim()) onRename(title.trim())
          setEditing(false)
        }}
      >
        <input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} onBlur={() => setEditing(false)} onKeyDown={(e) => e.key === 'Escape' && setEditing(false)} />
      </form>
    )
  }

  const inList = lists.find((l) => l.id === chat.listId)
  // The person sees the open chat anyway: a badge there would only blink.
  const unread = active ? 0 : chat.unread
  const run = (fn: () => void) => () => {
    close()
    fn()
  }
  let actions: Action[]
  if (menu === 'confirm') {
    actions = [
      { label: t('Yes, delete'), icon: <Trash2 size={sz} />, danger: true, run: run(onDelete) },
      { label: t('Cancel'), icon: <X size={sz} />, run: () => setMenu('main') },
    ]
  } else if (menu === 'lists') {
    actions = lists.map((l) => ({
      label: l.name,
      icon: <Folder size={sz} style={{ color: l.color }} />,
      checked: chat.listId === l.id,
      run: run(() => onMove(l.id)),
    }))
    if (chat.listId) actions.push({ label: t('Remove from list'), icon: <FolderMinus size={sz} />, run: run(() => onMove(null)) })
  } else {
    actions = [
      ...(unread ? [{ label: t('Mark as read'), icon: <CheckCheck size={sz} />, run: run(onRead) }] : []),
      {
        label: t('Rename'),
        icon: <Pencil size={sz} />,
        run: run(() => {
          setTitle(chat.title)
          setEditing(true)
        }),
      },
      { label: chat.pinned ? t('Unpin') : t('Pin'), icon: chat.pinned ? <PinOff size={sz} /> : <Pin size={sz} />, run: run(onPin) },
      { label: chat.archived ? t('Unarchive') : t('Archive'), icon: chat.archived ? <ArchiveRestore size={sz} /> : <Archive size={sz} />, run: run(onArchive) },
      {
        label: t('Export'),
        icon: <Download size={sz} />,
        run: run(() => {
          // Failure (server down) lands in the console; the menu has no flash channel of its own.
          downloadChatExport(chat).catch((e) => console.error('chat export failed', e))
        }),
      },
    ]
    if (lists.length) actions.push({ label: inList ? t('In the "{name}" list', { name: inList.name }) : t('Add to list'), icon: <FolderPlus size={sz} />, run: () => setMenu('lists') })
    actions.push({ label: t('Delete'), icon: <Trash2 size={sz} />, danger: true, run: () => setMenu('confirm') })
  }

  return (
    <div
      ref={box}
      className={`chat-item ${active ? 'is-active' : ''} ${unread ? 'is-unread' : ''} ${menu && !narrow ? 'has-menu' : ''} ${indent ? 'is-indented' : ''}`}
    >
      <button
        type="button"
        className="chat-link"
        title={chat.title}
        onClick={() => {
          if (!press.fired()) onSelect()
        }}
        {...press.handlers}
      >
        {chat.running && <span className="running-dot" aria-label={t('Working')} />}
        <span className="chat-title">{chat.title || t('New chat')}</span>
        {chat.jobs?.length ? (
          chat.jobs.every((j) => !j.enabled) ? (
            <span className="chat-job-state" title={t('Jobs paused')}>
              <Pause size={12} />
            </span>
          ) : (
            <span className="chat-job-state is-on" title={chat.jobs.map((j) => `${j.name}${j.schedule ? ` · ${j.schedule}` : ''}`).join('\n')}>
              <AlarmClock size={12} />
            </span>
          )
        ) : null}
        {unread > 0 && (
          <span className={`chat-unread ${chat.muted ? 'is-muted' : ''}`} title={chat.muted ? t('Unread (notifications off)') : t('Unread')}>
            {unread > 99 ? '99+' : unread}
          </span>
        )}
      </button>
      {!narrow && (
        <button type="button" className="chat-more" aria-label={t('Actions')} onClick={() => setMenu((m) => (m ? null : 'main'))}>
          <MoreHorizontal size={16} />
        </button>
      )}
      {menu && (
        <ActionMenu
          narrow={narrow}
          title={chat.title || t('New chat')}
          note={menu === 'confirm' ? t('Delete the chat and its Hermes session?') : menu === 'lists' ? t('Move to a list') : undefined}
          actions={actions}
          onClose={close}
        />
      )}
    </div>
  )
}

// ---------- List ----------

const CLOSED_KEY = 'chat-lists-closed'
/** The "Jobs" group collapses just like lists, and its state lives next to them. */
const TASKS_GROUP = 'tasks'
function readClosed(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(CLOSED_KEY) ?? '[]') as string[])
  } catch {
    return new Set()
  }
}

function ListBlock({ list, chats, p, closed, toggle, item }: {
  list: ChatList
  chats: Chat[]
  p: Props
  closed: boolean
  toggle: () => void
  item: (c: Chat, indent: boolean) => ReactNode
}) {
  const [menu, setMenu] = useState<null | 'main' | 'confirm'>(null)
  const [editing, setEditing] = useState(false)
  const [name, setName] = useState(list.name)
  const box = useRef<HTMLDivElement>(null)
  const close = () => setMenu(null)
  useOutside(Boolean(menu) && !p.narrow, box, close)
  const press = usePress(() => setMenu('main'))
  const sz = p.narrow ? 20 : 16
  const run = (fn: () => void) => () => {
    close()
    fn()
  }

  return (
    <div className="list-block">
      <div ref={box} className={`chat-item list-row ${menu && !p.narrow ? 'has-menu' : ''}`}>
        {editing ? (
          <form
            className="list-edit"
            onSubmit={(e) => {
              e.preventDefault()
              if (name.trim()) p.onRenameList(list.id, name.trim())
              setEditing(false)
            }}
          >
            <Folder size={sz} style={{ color: list.color }} />
            <input autoFocus value={name} onChange={(e) => setName(e.target.value)} onBlur={() => setEditing(false)} />
          </form>
        ) : (
          <button
            type="button"
            className="chat-link"
            onClick={() => {
              if (!press.fired()) toggle()
            }}
            {...press.handlers}
          >
            <Folder size={sz} className="list-icon" style={{ color: list.color }} fill={list.color} fillOpacity={0.2} />
            <span className="chat-title">{list.name}</span>
            {chats.length > 0 && <span className="list-count">{chats.length}</span>}
            <ChevronRight size={15} className={`list-chevron ${closed ? '' : 'is-open'}`} />
          </button>
        )}
        {!p.narrow && !editing && (
          <>
            <button type="button" className="chat-more" title={t('New chat in list')} aria-label={t('New chat in list')} onClick={() => p.onNewInList(list.id)}>
              <Plus size={16} />
            </button>
            <button type="button" className="chat-more" aria-label={t('List actions')} onClick={() => setMenu((m) => (m ? null : 'main'))}>
              <MoreHorizontal size={16} />
            </button>
          </>
        )}
        {menu && (
          <ActionMenu
            narrow={p.narrow}
            title={list.name}
            note={menu === 'confirm' ? t('Delete the list? Its chats will stay in "Recent".') : undefined}
            actions={
              menu === 'confirm'
                ? [
                    { label: t('Yes, delete list'), icon: <Trash2 size={sz} />, danger: true, run: run(() => p.onDeleteList(list.id)) },
                    { label: t('Cancel'), icon: <X size={sz} />, run: () => setMenu('main') },
                  ]
                : [
                    { label: t('New chat in list'), icon: <SquarePen size={sz} />, run: run(() => p.onNewInList(list.id)) },
                    {
                      label: t('Rename'),
                      icon: <Pencil size={sz} />,
                      run: run(() => {
                        setName(list.name)
                        setEditing(true)
                      }),
                    },
                    { label: t('Delete list'), icon: <Trash2 size={sz} />, danger: true, run: () => setMenu('confirm') },
                  ]
            }
            onClose={close}
          />
        )}
      </div>
      {!closed && chats.map((c) => item(c, true))}
      {!closed && chats.length === 0 && <div className="list-empty">{t('Empty. Add a chat from its menu.')}</div>}
    </div>
  )
}

export function Sidebar(p: Props) {
  const [query, setQuery] = useState('')
  const [searching, setSearching] = useState(false)
  const [closedLists, setClosedLists] = useState(readClosed)
  const tasksClosed = closedLists.has(TASKS_GROUP)
  const [newList, setNewList] = useState<string | null>(null)

  const toggleList = (id: string) =>
    setClosedLists((s) => {
      const next = new Set(s)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      try {
        localStorage.setItem(CLOSED_KEY, JSON.stringify([...next]))
      } catch {
        /* private mode */
      }
      return next
    })

  const q = query.trim().toLowerCase()

  // "New": chats Hermes wrote to that the person hasn't looked at yet — on top, wherever they are (except muted chats).
  // A chat opened from there stays in the group while the person is in it: otherwise the row would jump from under the cursor.
  const [held, setHeld] = useState<{ id: string | null; keep: boolean }>({ id: null, keep: false })
  if (held.id !== p.currentId) {
    const c = p.chats.find((x) => x.id === p.currentId)
    setHeld({ id: p.currentId, keep: Boolean(c?.unread && !c.muted) })
  }
  const heldId = held.keep ? held.id : null
  const lifted = useCallback(
    (c: Chat) => !q && !c.archived && ((c.unread > 0 && !c.muted && c.id !== p.currentId) || c.id === heldId),
    [q, p.currentId, heldId],
  )
  const fresh = p.chats.filter(lifted).sort((a, b) => b.updatedAt - a.updatedAt)

  const groups = useMemo(() => {
    const listIds = new Set(p.lists.map((l) => l.id))
    const list = q ? p.chats.filter((c) => c.title.toLowerCase().includes(q)) : p.chats
    const out: [string, Chat[]][] = []
    for (const c of list) {
      if (lifted(c)) continue
      // Archived chats live only in the Archive section.
      if (c.archived) continue
      // Without a search, chats from lists are shown only in their own list; pinned ones — in "Pinned";
      // chats with scheduled jobs — in the "Jobs" group.
      if (!q && !c.pinned && c.jobs?.length) continue
      if (!q && !c.pinned && c.listId && listIds.has(c.listId)) continue
      const g = c.pinned ? 'Pinned' : p.narrow || q ? 'Recent' : groupOf(c.updatedAt)
      const last = out[out.length - 1]
      if (last && last[0] === g) last[1].push(c)
      else out.push([g, [c]])
    }
    return out
  }, [p.chats, q, p.narrow, p.lists, lifted])

  const toggleSearch = () => {
    setSearching((s) => !s)
    setQuery('')
  }

  const item = (c: Chat, indent = false) => (
    <ChatItem
      key={c.id}
      chat={c}
      indent={indent}
      narrow={p.narrow}
      lists={p.lists}
      active={c.id === p.currentId}
      onSelect={() => p.onSelect(c.id)}
      onRename={(t) => p.onRename(c.id, t)}
      onPin={() => p.onPin(c.id, !c.pinned)}
      onArchive={() => p.onArchive(c.id, !c.archived)}
      onRead={() => p.onRead(c.id)}
      onDelete={() => p.onDelete(c.id)}
      onMove={(l) => p.onMoveToList(c.id, l)}
    />
  )

  // Dynamic group: chats that receive results of a scheduled job (the server watches Hermes).
  const taskChats = p.chats.filter((c) => !c.pinned && !c.archived && c.jobs?.length && !lifted(c))
  const pinned = groups.find(([g]) => g === 'Pinned')
  const rest = groups.filter(([g]) => g !== 'Pinned')
  const archivedChats = useMemo(
    () => p.chats.filter((c) => c.archived && (!q || c.title.toLowerCase().includes(q))).sort((a, b) => b.updatedAt - a.updatedAt),
    [p.chats, q],
  )
  const [archiveOpen, setArchiveOpen] = useState(false)

  return (
    <nav className="sidebar">
      {p.narrow ? (
        <div className="m-head">
          <span className="m-title">Hermes</span>
          <button type="button" className="m-round" aria-label={t('Search messages')} onClick={p.onSearchMessages}>
            <MessagesSquare size={22} />
          </button>
          <button type="button" className="m-round" aria-label={t('Search chats')} onClick={toggleSearch}>
            {searching ? <X size={22} /> : <Search size={22} />}
          </button>
        </div>
      ) : (
        <>
          <div className="sidebar-top">
            <button type="button" className="icon-btn" title={t('Hide sidebar')} aria-label={t('Hide sidebar')} onClick={p.onClose}>
              <PanelLeftClose size={20} />
            </button>
            <div className="sidebar-top-right">
              <button type="button" className="icon-btn" title={t('Search messages')} aria-label={t('Search messages')} onClick={p.onSearchMessages}>
                <MessagesSquare size={19} />
              </button>
              <button type="button" className="icon-btn" title={t('Search chats')} aria-label={t('Search chats')} onClick={toggleSearch}>
                <Search size={19} />
              </button>
              <button type="button" className="icon-btn" title={t('New chat')} aria-label={t('New chat')} onClick={p.onNew}>
                <SquarePen size={19} />
              </button>
            </div>
          </div>
          <button type="button" className="new-chat" onClick={p.onNew}>
            <span className="brand-mark">H</span>
            <span>Hermes</span>
          </button>
        </>
      )}
      {searching && (
        <div className="sidebar-search">
          <Search size={p.narrow ? 18 : 15} />
          <input autoFocus placeholder={t('Search chats')} value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
      )}
      <div className="chat-list">
        {!searching && (
          <div className="nav-block">
            {p.onKb && (
              <button type="button" className={`nav-row ${p.kbActive ? 'is-active' : ''}`} onClick={p.onKb}>
                <span className="nav-icon">
                  <BookOpen size={p.narrow ? 24 : 18} />
                </span>
                <span>{t('Knowledge base')}</span>
              </button>
            )}
            <button type="button" className={`nav-row ${p.pluginsActive ? 'is-active' : ''}`} onClick={p.onPlugins}>
              <span className="nav-icon">
                <Blocks size={p.narrow ? 24 : 18} />
              </span>
              <span>{t('Plugins')}</span>
            </button>
          </div>
        )}

        {fresh.length > 0 && (
          <div className="chat-group">
            <div className="chat-group-title">{t('New')}</div>
            {fresh.map((c) => item(c))}
          </div>
        )}

        {pinned && (
          <div className="chat-group">
            <div className="chat-group-title">{t('Pinned')}</div>
            {pinned[1].map((c) => item(c))}
          </div>
        )}

        {!q && taskChats.length > 0 && (
          <div className="chat-group">
            <button
              type="button"
              className="chat-group-title group-with-icon group-toggle"
              aria-expanded={!tasksClosed}
              onClick={() => toggleList(TASKS_GROUP)}
            >
              <AlarmClock size={p.narrow ? 16 : 13} />
              <span>{t('Jobs')}</span>
              {tasksClosed && <span className="group-count">{taskChats.length}</span>}
              <ChevronRight size={p.narrow ? 16 : 13} className={`list-chevron ${tasksClosed ? '' : 'is-open'}`} />
            </button>
            {/* A collapsed group keeps the currently open job chat visible. */}
            {(tasksClosed ? taskChats.filter((c) => c.id === p.currentId) : taskChats).map((c) => item(c))}
          </div>
        )}

        {!q && (
          <div className="chat-group">
            <div className="chat-group-title group-with-action">
              <span>{t('Lists')}</span>
              <button type="button" className="group-action" aria-label={t('New list')} title={t('New list')} onClick={() => setNewList('')}>
                <Plus size={p.narrow ? 20 : 15} />
              </button>
            </div>
            {newList !== null && (
              <form
                className="chat-item is-editing list-new"
                onSubmit={(e) => {
                  e.preventDefault()
                  const name = newList.trim()
                  setNewList(null)
                  if (name) void p.onCreateList(name)
                }}
              >
                <Folder size={p.narrow ? 20 : 16} />
                <input
                  autoFocus
                  placeholder={t('List name')}
                  value={newList}
                  onChange={(e) => setNewList(e.target.value)}
                  onBlur={() => {
                    if (!newList.trim()) setNewList(null)
                  }}
                  onKeyDown={(e) => e.key === 'Escape' && setNewList(null)}
                />
              </form>
            )}
            {p.lists.map((l) => (
              <ListBlock
                key={l.id}
                list={l}
                chats={p.chats.filter((c) => c.listId === l.id && !c.pinned && !c.archived && !c.jobs?.length && !lifted(c))}
                p={p}
                closed={closedLists.has(l.id)}
                toggle={() => toggleList(l.id)}
                item={item}
              />
            ))}
            {p.lists.length === 0 && newList === null && (
              <button type="button" className="list-hint" onClick={() => setNewList('')}>
                {t('Create a list to group chats')}
              </button>
            )}
          </div>
        )}

        {rest.map(([g, list]) => (
          <div key={g} className="chat-group">
            <div className="chat-group-title">{t(g)}</div>
            {list.map((c) => item(c))}
          </div>
        ))}
        {archivedChats.length > 0 && (
          <div className="chat-group">
            <button
              type="button"
              className="chat-group-title group-with-icon group-toggle"
              aria-expanded={archiveOpen}
              onClick={() => setArchiveOpen((v) => !v)}
            >
              <Archive size={p.narrow ? 16 : 13} />
              <span>{t('Archive')}</span>
              {!archiveOpen && <span className="group-count">{archivedChats.length}</span>}
              <ChevronRight size={p.narrow ? 16 : 13} className={`list-chevron ${archiveOpen ? 'is-open' : ''}`} />
            </button>
            {archiveOpen && archivedChats.map((c) => item(c))}
          </div>
        )}
        {!groups.length && q && <div className="chat-empty">{t('Nothing found')}</div>}
        {!p.chats.length && !q && <div className="chat-empty">{t('Your chats will appear here')}</div>}
      </div>
      {p.narrow ? (
        <div className="m-foot">
          <button type="button" className="m-new" onClick={p.onNew}>
            <SquarePen size={22} />
            <span>{t('Chat')}</span>
          </button>
          <button type="button" className="m-round" aria-label={t('Settings')} onClick={p.onSettings}>
            <Settings size={22} />
          </button>
        </div>
      ) : (
        <div className="sidebar-foot">
          <button type="button" className="user-row is-button" onClick={p.onSettings} title={t('Settings')}>
            <span className="avatar">{p.username.slice(0, 1).toUpperCase()}</span>
            <span className="user-name">{p.username}</span>
            <Settings size={18} className="user-row-gear" />
          </button>
        </div>
      )}
    </nav>
  )
}
