// Open chat: header, scrollable conversation, goal and jobs bars, input field.
import { ArrowDown, FolderOpen, Menu, PanelLeftOpen, Share, SquarePen } from 'lucide-react'
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { on } from '../bus.ts'
import { t } from '../i18n/index.ts'
import type { Chat, Message } from '../shared.ts'
import { GoalBar } from './GoalBar.tsx'
import { JobBar } from './JobSheet.tsx'
import { ResourcesSheet } from './ResourcesSheet.tsx'
import { ActionsContext, type MessageActions, MessageView, TimeSeparator, needsTimeSeparator } from './MessageView.tsx'
import { SelectionAsk } from './SelectionAsk.tsx'

type Props = {
  chat: Chat | null
  /** Chat messages; undefined — still loading. */
  list: Message[] | undefined
  /** An opened chat not in memory yet (loading). */
  loading: boolean
  actions: MessageActions
  composer: ReactNode
  /** Above the new-chat greeting (e.g. "New chat in the list …"). */
  welcomeNote?: ReactNode
  /** Show the menu and new-chat buttons in the header (sidebar collapsed or narrow screen). */
  showNav: boolean
  /** Unread in other chats: a badge on the sidebar button. */
  unread: number
  onOpenSidebar: () => void
  onNewChat: () => void
  onShare: () => void
  onQuote: (text: string) => void
  flash: (e: unknown) => void
}

export function ChatPane({ chat, list, loading, actions, composer, welcomeNote, showNav, unread, onOpenSidebar, onNewChat, onShare, onQuote, flash }: Props) {
  const scroller = useRef<HTMLDivElement>(null)
  /** Keep the conversation at the bottom until the person scrolls up themselves. */
  const stick = useRef(true)
  const [atBottom, setAtBottom] = useState(true)

  // Another chat or a new question (sent, retried, edited) — back to the bottom.
  const lastUser = list?.findLast((m) => m.role === 'user')?.id
  useEffect(() => {
    stick.current = true
    setAtBottom(true)
  }, [chat?.id, lastUser])

  useLayoutEffect(() => {
    const el = scroller.current
    if (el && stick.current) el.scrollTop = el.scrollHeight
  }, [list])

  // Images, link cards and players render after the messages: keep the bottom then too.
  // And when the conversation itself grows taller (phone keyboard, goal bar): otherwise the bottom hides under the input field.
  const inner = useRef<HTMLDivElement>(null)
  const hasThread = Boolean(chat && list?.length)
  useEffect(() => {
    const box = inner.current
    const el = scroller.current
    if (!box || !el) return
    const ro = new ResizeObserver(() => {
      if (stick.current) el.scrollTop = el.scrollHeight
    })
    ro.observe(box)
    ro.observe(el)
    return () => ro.disconnect()
  }, [hasThread])

  // "Show in chat" from resources: scroll to the message and highlight it briefly.
  useEffect(
    () =>
      on('reveal', ({ id, att }) => {
        const msg = document.getElementById(`msg-${id}`)
        const el = (att && msg?.querySelector<HTMLElement>(`[data-att="${CSS.escape(att)}"]`)) || msg
        if (!el) return
        stick.current = false
        el.scrollIntoView({ block: 'center', behavior: 'smooth' })
        el.classList.remove('is-flash')
        void el.offsetWidth
        el.classList.add('is-flash')
        setTimeout(() => el.classList.remove('is-flash'), 1800)
      }),
    [],
  )

  const [resources, setResources] = useState(false)
  // Cheap check on every answer token; full parsing only when the sheet is open.
  const hasResources = Boolean(list?.some((m) => m.attachments.length > 0 || m.text.includes('http')))

  const onScroll = () => {
    const el = scroller.current
    if (!el) return
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 80
    stick.current = near
    setAtBottom(near)
  }

  const header = (
    <header className="topbar">
      <div className="topbar-left">
        {showNav && (
          <>
            <button
              type="button"
              className="icon-btn m-menu-btn"
              aria-label={unread ? t('Show sidebar, unread: {n}', { n: unread }) : t('Show sidebar')}
              title={t('Show sidebar')}
              onClick={onOpenSidebar}
            >
              <span className="only-wide">
                <PanelLeftOpen size={20} />
              </span>
              <span className="only-narrow">
                <Menu size={20} />
              </span>
              {unread > 0 && <span className="menu-unread" aria-hidden="true" />}
            </button>
            <button type="button" className="icon-btn only-wide" aria-label={t('New chat')} title={t('New chat')} onClick={onNewChat}>
              <SquarePen size={19} />
            </button>
          </>
        )}
        <span className="topbar-title">{chat?.title || 'Hermes'}</span>
      </div>
      <div className="topbar-right">
        {chat && hasResources && (
          <button type="button" className="icon-btn topbar-res" aria-label={t('Chat resources')} title={t('Media, files and links')} onClick={() => setResources(true)}>
            <FolderOpen size={19} />
          </button>
        )}
        {chat && (list?.length ?? 0) > 0 && (
          <button type="button" className="topbar-share" aria-label={t('Share')} title={t('Share')} onClick={onShare}>
            <Share size={18} />
            <span className="only-wide">{t('Share')}</span>
          </button>
        )}
        <button type="button" className="icon-btn only-narrow m-menu-btn" aria-label={t('New chat')} onClick={onNewChat}>
          <SquarePen size={19} />
        </button>
      </div>
    </header>
  )

  // New or empty chat; while messages are loading, don't show the greeting.
  if (!chat || !list?.length) {
    return (
      <>
        {header}
        {chat?.jobs?.length ? <JobBar chat={chat} /> : null}
        <div className="welcome">
          {welcomeNote}
          <h1 className="welcome-title">{loading ? '' : t('How can I help?')}</h1>
          {composer}
        </div>
      </>
    )
  }

  return (
    <>
      {header}
      {chat.jobs?.length ? <JobBar chat={chat} /> : null}
      <SelectionAsk onAsk={onQuote} />
      <div className="thread" ref={scroller} onScroll={onScroll}>
        <div className="thread-inner" ref={inner}>
          <ActionsContext.Provider value={actions}>
            {list.map((m, i) => (
              <Fragment key={m.id}>
                {needsTimeSeparator(list[i - 1], m) && <TimeSeparator at={m.createdAt} />}
                <MessageView m={m} />
              </Fragment>
            ))}
          </ActionsContext.Provider>
        </div>
      </div>
      <div className="bottom">
        {!atBottom && (
          <button type="button" className="to-bottom" aria-label={t('Scroll to bottom')} onClick={() => scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: 'smooth' })}>
            <ArrowDown size={18} />
          </button>
        )}
        <GoalBar chat={chat} flash={flash} />
        {composer}
      </div>
      {resources && <ResourcesSheet list={list} onClose={() => setResources(false)} />}
    </>
  )
}
