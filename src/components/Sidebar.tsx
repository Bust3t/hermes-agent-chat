import {
  AlarmClock,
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
  PanelLeftClose,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Search,
  Settings,
  SquarePen,
  Trash2,
  X,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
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
  onRead: (id: string) => void
  onDelete: (id: string) => void
  onMoveToList: (chatId: string, listId: string | null) => void
  onCreateList: (name: string) => Promise<ChatList | null>
  onRenameList: (id: string, name: string) => void
  onDeleteList: (id: string) => void
  onNewInList: (listId: string) => void
  onClose: () => void
  onSettings: () => void
  /** Немає — базу знань не налаштовано, пункту в меню немає. */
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
  if (d >= today) return 'Сьогодні'
  if (d.getTime() >= today.getTime() - day) return 'Вчора'
  if (d.getTime() >= today.getTime() - 7 * day) return 'Попередні 7 днів'
  if (d.getTime() >= today.getTime() - 30 * day) return 'Попередні 30 днів'
  return dateTimeFmt({ month: 'long', year: 'numeric' }).format(d)
}

// ---------- Меню: на телефоні нижня шторка, на комп'ютері випадне ----------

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

/** Довге натискання (телефон) або правий клік відкривають меню. */
function usePress(open: () => void) {
  const press = useRef<{ timer: ReturnType<typeof setTimeout> | null; fired: boolean }>({ timer: null, fired: false })
  const stop = () => {
    if (press.current.timer) clearTimeout(press.current.timer)
    press.current.timer = null
  }
  // Рядок зник (чат видалено) посеред довгого натискання: таймер не має відкрити меню неіснуючого чату.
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
  // Остання версія close без перепідписки на кожен рендер.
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

// ---------- Чат ----------

type ChatItemProps = {
  chat: Chat
  active: boolean
  narrow: boolean
  lists: ChatList[]
  indent?: boolean
  onSelect: () => void
  onRename: (t: string) => void
  onPin: () => void
  onRead: () => void
  onDelete: () => void
  onMove: (listId: string | null) => void
}

function ChatItem({ chat, active, narrow, lists, indent, onSelect, onRename, onPin, onRead, onDelete, onMove }: ChatItemProps) {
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
  // Відкритий чат людина й так бачить: позначка там лише блимала б.
  const unread = active ? 0 : chat.unread
  const run = (fn: () => void) => () => {
    close()
    fn()
  }
  let actions: Action[]
  if (menu === 'confirm') {
    actions = [
      { label: t('Так, видалити'), icon: <Trash2 size={sz} />, danger: true, run: run(onDelete) },
      { label: t('Скасувати'), icon: <X size={sz} />, run: () => setMenu('main') },
    ]
  } else if (menu === 'lists') {
    actions = lists.map((l) => ({
      label: l.name,
      icon: <Folder size={sz} style={{ color: l.color }} />,
      checked: chat.listId === l.id,
      run: run(() => onMove(l.id)),
    }))
    if (chat.listId) actions.push({ label: t('Прибрати зі списку'), icon: <FolderMinus size={sz} />, run: run(() => onMove(null)) })
  } else {
    actions = [
      ...(unread ? [{ label: t('Позначити прочитаним'), icon: <CheckCheck size={sz} />, run: run(onRead) }] : []),
      {
        label: t('Перейменувати'),
        icon: <Pencil size={sz} />,
        run: run(() => {
          setTitle(chat.title)
          setEditing(true)
        }),
      },
      { label: chat.pinned ? t('Відкріпити') : t('Закріпити'), icon: chat.pinned ? <PinOff size={sz} /> : <Pin size={sz} />, run: run(onPin) },
    ]
    if (lists.length) actions.push({ label: inList ? t('У списку «{name}»', { name: inList.name }) : t('Додати до списку'), icon: <FolderPlus size={sz} />, run: () => setMenu('lists') })
    actions.push({ label: t('Видалити'), icon: <Trash2 size={sz} />, danger: true, run: () => setMenu('confirm') })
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
        {chat.running && <span className="running-dot" aria-label={t('Працює')} />}
        <span className="chat-title">{chat.title || t('Новий чат')}</span>
        {chat.jobs?.length ? (
          chat.jobs.every((j) => !j.enabled) ? (
            <span className="chat-job-state" title={t('Задачі на паузі')}>
              <Pause size={12} />
            </span>
          ) : (
            <span className="chat-job-state is-on" title={chat.jobs.map((j) => `${j.name}${j.schedule ? ` · ${j.schedule}` : ''}`).join('\n')}>
              <AlarmClock size={12} />
            </span>
          )
        ) : null}
        {unread > 0 && (
          <span className={`chat-unread ${chat.muted ? 'is-muted' : ''}`} title={chat.muted ? t('Непрочитане (сповіщення вимкнені)') : t('Непрочитане')}>
            {unread > 99 ? '99+' : unread}
          </span>
        )}
      </button>
      {!narrow && (
        <button type="button" className="chat-more" aria-label={t('Дії')} onClick={() => setMenu((m) => (m ? null : 'main'))}>
          <MoreHorizontal size={16} />
        </button>
      )}
      {menu && (
        <ActionMenu
          narrow={narrow}
          title={chat.title || t('Новий чат')}
          note={menu === 'confirm' ? t('Видалити чат і його сесію в Hermes?') : menu === 'lists' ? t('Перемістити до списку') : undefined}
          actions={actions}
          onClose={close}
        />
      )}
    </div>
  )
}

// ---------- Список ----------

const CLOSED_KEY = 'chat-lists-closed'
/** Група «Задачі» згортається так само, як списки, і її стан лежить поруч. */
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
            <button type="button" className="chat-more" title={t('Новий чат у списку')} aria-label={t('Новий чат у списку')} onClick={() => p.onNewInList(list.id)}>
              <Plus size={16} />
            </button>
            <button type="button" className="chat-more" aria-label={t('Дії зі списком')} onClick={() => setMenu((m) => (m ? null : 'main'))}>
              <MoreHorizontal size={16} />
            </button>
          </>
        )}
        {menu && (
          <ActionMenu
            narrow={p.narrow}
            title={list.name}
            note={menu === 'confirm' ? t('Видалити список? Чати з нього лишаться в «Нещодавніх».') : undefined}
            actions={
              menu === 'confirm'
                ? [
                    { label: t('Так, видалити список'), icon: <Trash2 size={sz} />, danger: true, run: run(() => p.onDeleteList(list.id)) },
                    { label: t('Скасувати'), icon: <X size={sz} />, run: () => setMenu('main') },
                  ]
                : [
                    { label: t('Новий чат у списку'), icon: <SquarePen size={sz} />, run: run(() => p.onNewInList(list.id)) },
                    {
                      label: t('Перейменувати'),
                      icon: <Pencil size={sz} />,
                      run: run(() => {
                        setName(list.name)
                        setEditing(true)
                      }),
                    },
                    { label: t('Видалити список'), icon: <Trash2 size={sz} />, danger: true, run: () => setMenu('confirm') },
                  ]
            }
            onClose={close}
          />
        )}
      </div>
      {!closed && chats.map((c) => item(c, true))}
      {!closed && chats.length === 0 && <div className="list-empty">{t('Порожньо. Додай чат через його меню.')}</div>}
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
        /* приватний режим */
      }
      return next
    })

  const q = query.trim().toLowerCase()

  // «Нові»: чати, куди Hermes написав, а людина ще не дивилась, — нагорі, хоч би де вони лежали (крім чатів без сповіщень).
  // Відкритий звідти чат лишається в групі, поки людина в ньому: інакше рядок стрибнув би з-під курсора.
  const [held, setHeld] = useState<{ id: string | null; keep: boolean }>({ id: null, keep: false })
  if (held.id !== p.currentId) {
    const c = p.chats.find((x) => x.id === p.currentId)
    setHeld({ id: p.currentId, keep: Boolean(c?.unread && !c.muted) })
  }
  const heldId = held.keep ? held.id : null
  const lifted = useCallback(
    (c: Chat) => !q && ((c.unread > 0 && !c.muted && c.id !== p.currentId) || c.id === heldId),
    [q, p.currentId, heldId],
  )
  const fresh = p.chats.filter(lifted).sort((a, b) => b.updatedAt - a.updatedAt)

  const groups = useMemo(() => {
    const listIds = new Set(p.lists.map((l) => l.id))
    const list = q ? p.chats.filter((c) => c.title.toLowerCase().includes(q)) : p.chats
    const out: [string, Chat[]][] = []
    for (const c of list) {
      if (lifted(c)) continue
      // Без пошуку чати зі списків показуємо лише у своєму списку; закріплені — у «Закріплено»;
      // чати з задачами за розкладом — у групі «Задачі».
      if (!q && !c.pinned && c.jobs?.length) continue
      if (!q && !c.pinned && c.listId && listIds.has(c.listId)) continue
      const g = c.pinned ? 'Закріплено' : p.narrow || q ? 'Нещодавні' : groupOf(c.updatedAt)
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
      onRead={() => p.onRead(c.id)}
      onDelete={() => p.onDelete(c.id)}
      onMove={(l) => p.onMoveToList(c.id, l)}
    />
  )

  // Динамічна група: чати, куди доставляють результати задачі за розкладом (сервер стежить за Hermes).
  const taskChats = p.chats.filter((c) => !c.pinned && c.jobs?.length && !lifted(c))
  const pinned = groups.find(([g]) => g === 'Закріплено')
  const rest = groups.filter(([g]) => g !== 'Закріплено')

  return (
    <nav className="sidebar">
      {p.narrow ? (
        <div className="m-head">
          <span className="m-title">Hermes</span>
          <button type="button" className="m-round" aria-label={t('Пошук чатів')} onClick={toggleSearch}>
            {searching ? <X size={22} /> : <Search size={22} />}
          </button>
        </div>
      ) : (
        <>
          <div className="sidebar-top">
            <button type="button" className="icon-btn" title={t('Сховати панель')} aria-label={t('Сховати панель')} onClick={p.onClose}>
              <PanelLeftClose size={20} />
            </button>
            <div className="sidebar-top-right">
              <button type="button" className="icon-btn" title={t('Пошук чатів')} aria-label={t('Пошук чатів')} onClick={toggleSearch}>
                <Search size={19} />
              </button>
              <button type="button" className="icon-btn" title={t('Новий чат')} aria-label={t('Новий чат')} onClick={p.onNew}>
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
          <input autoFocus placeholder={t('Пошук чатів')} value={query} onChange={(e) => setQuery(e.target.value)} />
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
                <span>{t('База знань')}</span>
              </button>
            )}
            <button type="button" className={`nav-row ${p.pluginsActive ? 'is-active' : ''}`} onClick={p.onPlugins}>
              <span className="nav-icon">
                <Blocks size={p.narrow ? 24 : 18} />
              </span>
              <span>{t('Плагіни')}</span>
            </button>
          </div>
        )}

        {fresh.length > 0 && (
          <div className="chat-group">
            <div className="chat-group-title">{t('Нові')}</div>
            {fresh.map((c) => item(c))}
          </div>
        )}

        {pinned && (
          <div className="chat-group">
            <div className="chat-group-title">{t('Закріплено')}</div>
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
              <span>{t('Задачі')}</span>
              {tasksClosed && <span className="group-count">{taskChats.length}</span>}
              <ChevronRight size={p.narrow ? 16 : 13} className={`list-chevron ${tasksClosed ? '' : 'is-open'}`} />
            </button>
            {/* Згорнута група лишає видимим відкритий зараз чат задачі. */}
            {(tasksClosed ? taskChats.filter((c) => c.id === p.currentId) : taskChats).map((c) => item(c))}
          </div>
        )}

        {!q && (
          <div className="chat-group">
            <div className="chat-group-title group-with-action">
              <span>{t('Списки')}</span>
              <button type="button" className="group-action" aria-label={t('Новий список')} title={t('Новий список')} onClick={() => setNewList('')}>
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
                  placeholder={t('Назва списку')}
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
                chats={p.chats.filter((c) => c.listId === l.id && !c.pinned && !c.jobs?.length && !lifted(c))}
                p={p}
                closed={closedLists.has(l.id)}
                toggle={() => toggleList(l.id)}
                item={item}
              />
            ))}
            {p.lists.length === 0 && newList === null && (
              <button type="button" className="list-hint" onClick={() => setNewList('')}>
                {t('Створи список, щоб групувати чати')}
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
        {!groups.length && q && <div className="chat-empty">{t('Нічого не знайдено')}</div>}
        {!p.chats.length && !q && <div className="chat-empty">{t('Тут з’являться твої чати')}</div>}
      </div>
      {p.narrow ? (
        <div className="m-foot">
          <button type="button" className="m-new" onClick={p.onNew}>
            <SquarePen size={22} />
            <span>{t('Чат')}</span>
          </button>
          <button type="button" className="m-round" aria-label={t('Налаштування')} onClick={p.onSettings}>
            <Settings size={22} />
          </button>
        </div>
      ) : (
        <div className="sidebar-foot">
          <button type="button" className="user-row is-button" onClick={p.onSettings} title={t('Налаштування')}>
            <span className="avatar">{p.username.slice(0, 1).toUpperCase()}</span>
            <span className="user-name">{p.username}</span>
            <Settings size={18} className="user-row-gear" />
          </button>
        </div>
      )}
    </nav>
  )
}
