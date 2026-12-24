// A message in the conversation: the user's question and Hermes' answer with its work log, prompts and attachments.
import { AlertTriangle, GitBranch, Loader2, MessageCircleQuestion, Pencil, RotateCcw, Target } from 'lucide-react'
import { createContext, memo, useContext, useMemo, useRef, useState, type ReactNode } from 'react'
import { isPublicView } from '../api.ts'
import { useAutosize } from '../hooks/useAutosize.ts'
import { cardedUrls, dropCardedUrls, findUrls } from '../links.ts'
import { usePrefs } from '../prefs.ts'
import type { Message, Part } from '../shared.ts'
import { dateTimeFmt, t } from '../i18n/index.ts'
import { AnswerLinks, LinkPreviews, LinkText } from './Links.tsx'
import { CopyButton, Markdown } from './Markdown.tsx'
import { Activity } from './message/Activity.tsx'
import { Attachments } from './message/Attachments.tsx'
import { LongText } from './message/Collapse.tsx'
import { SpeakButton } from './message/Speak.tsx'
import { DeliveredBadge, JobChips } from './message/JobChips.tsx'
import { ApprovalCard, ClarifyCard } from './message/Prompts.tsx'
import { ErrorBoundary, MessageFallback } from './ui/ErrorBoundary.tsx'

const ACTIVE = new Set(['queued', 'running', 'stopping'])

// ---------- Message actions ----------

/**
 * Message actions. The context value must be stable (only enabled changes), otherwise every answer token
 * re-renders all the conversation messages, bypassing memo.
 */
export type MessageActions = {
  /** The chat can be continued, and Hermes is not working right now. */
  enabled: boolean
  retry: (m: Message) => Promise<void>
  edit: (m: Message, text: string) => Promise<void>
  branch: (m: Message) => Promise<void>
}

export const ActionsContext = createContext<MessageActions | null>(null)

function ActionButton({ label, onClick, children }: { label: string; onClick: () => Promise<void> | void; children: ReactNode }) {
  const [busy, setBusy] = useState(false)
  return (
    <button
      type="button"
      className="icon-btn"
      title={label}
      aria-label={label}
      disabled={busy}
      onClick={async () => {
        setBusy(true)
        try {
          await onClick()
        } finally {
          setBusy(false)
        }
      }}
    >
      {busy ? <Loader2 size={16} className="spin" /> : children}
    </button>
  )
}

/** A quote from Hermes' answer at the start of the message ("> …" lines), separate from the question itself. */
function splitQuote(text: string): { quote: string; rest: string } {
  const lines = text.split('\n')
  let i = 0
  while (i < lines.length && /^>\s?/.test(lines[i]!)) i++
  if (!i) return { quote: '', rest: text }
  return {
    quote: lines
      .slice(0, i)
      .map((l) => l.replace(/^>\s?/, ''))
      .join('\n')
      .trim(),
    rest: lines.slice(i).join('\n').trim(),
  }
}

function UserMessage({ m }: { m: Message }) {
  const actions = useContext(ActionsContext)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(m.text)
  const [busy, setBusy] = useState(false)
  const box = useRef<HTMLTextAreaElement>(null)
  useAutosize(box, editing && draft, 320)
  const canEdit = Boolean(actions?.enabled && m.turn && m.text && !m.text.startsWith('/'))
  const { quote, rest } = splitQuote(m.text)
  const isCommand = m.text.startsWith('/')
  // A link at the end that became a card is not duplicated in the bubble; a message with a single link — the card itself.
  const shown = useMemo(() => (isCommand ? rest : dropCardedUrls(rest, findUrls(rest, 3))), [rest, isCommand])

  if (editing && actions) {
    return (
      <div className="msg msg-user">
        <div className="edit-box">
          <textarea ref={box} autoFocus value={draft} onChange={(e) => setDraft(e.target.value)} />
          <div className="edit-actions">
            <button
              type="button"
              className="btn"
              onClick={() => {
                setEditing(false)
                setDraft(m.text)
              }}
            >
              {t('Cancel')}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || !draft.trim() || draft.trim() === m.text}
              onClick={async () => {
                setBusy(true)
                try {
                  await actions.edit(m, draft.trim())
                  setEditing(false)
                } finally {
                  setBusy(false)
                }
              }}
            >
              {busy ? <Loader2 size={16} className="spin" /> : t('Send')}
            </button>
          </div>
        </div>
      </div>
    )
  }
  return (
    <div className="msg msg-user" id={`msg-${m.id}`}>
      <Attachments items={m.attachments} side="user" />
      {m.text && (isCommand || quote || shown) && (
        <div className={`bubble ${isCommand ? 'is-command' : ''}`}>
          {isCommand ? (
            m.text
          ) : (
            <>
              {quote && <div className="bubble-quote">{quote}</div>}
              {shown && <LongText text={shown} render={(tx) => <LinkText text={tx} />} />}
            </>
          )}
        </div>
      )}
      {rest && !isCommand && <LinkPreviews text={rest} />}
      {m.text && (
        <div className="msg-actions msg-actions-user">
          {canEdit && (
            <ActionButton
              label={t('Edit')}
              onClick={() => {
                setDraft(m.text)
                setEditing(true)
              }}
            >
              <Pencil size={16} />
            </ActionButton>
          )}
          <CopyButton text={m.text} />
        </div>
      )}
    </div>
  )
}

// ---------- Assistant ----------

function splitParts(m: Message): { activity: Part[]; answer: string } {
  const prompts = new Set(['approval', 'clarify'])
  // "By the way" cards are shown separately and don't break the answer text.
  const parts = m.parts.filter((p) => p.type !== 'btw' && (!prompts.has(p.type) || (p as { state: string }).state !== 'pending'))
  if (!ACTIVE.has(m.status)) return { activity: parts, answer: m.text }
  // During work, the text after the last action is the answer that is streaming.
  let i = parts.length
  while (i > 0 && parts[i - 1]!.type === 'text') i--
  const tail = parts.slice(i) as Extract<Part, { type: 'text' }>[]
  const answer = tail
    .map((p) => p.text)
    .join('\n\n')
    .replace(/^.*MEDIA:\S.*$/gm, '')
  return { activity: parts.slice(0, i), answer }
}

// ---------- Time between messages ----------

const DAY = 86400_000
const dayStart = (t: number) => new Date(new Date(t).toDateString()).getTime()

/** A divider is needed between messages from different days or with a gap of more than 3 hours. */
export function needsTimeSeparator(prev: Message | undefined, m: Message): boolean {
  if (!prev) return dayStart(m.createdAt) < dayStart(Date.now())
  return dayStart(prev.createdAt) !== dayStart(m.createdAt) || m.createdAt - prev.createdAt > 3 * 3600_000
}

export function TimeSeparator({ at }: { at: number }) {
  const today = dayStart(Date.now())
  const day = dayStart(at)
  const label = day === today ? t('Today') : day === today - DAY ? t('Yesterday') : dateTimeFmt({ weekday: 'short', day: 'numeric', month: 'short' }).format(at)
  return (
    <div className="time-sep">
      <b>{label}</b> {t('at')} {dateTimeFmt({ hour: '2-digit', minute: '2-digit' }).format(at)}
    </div>
  )
}

/** A question "by the way" and Hermes' separate answer to it. */
function BtwCard({ p }: { p: Extract<Part, { type: 'btw' }> }) {
  return (
    <div className={`btw-card is-${p.state}`}>
      <div className="btw-q">
        <MessageCircleQuestion size={15} />
        <span>
          <b>{t('By the way:')}</b> {p.question}
        </span>
      </div>
      {p.state === 'pending' ? (
        <div className="btw-wait">
          <Loader2 size={14} className="spin" /> {t('Hermes is answering, the task is still running…')}
        </div>
      ) : p.state === 'error' ? (
        <div className="btw-error">{t('Couldn’t answer')}{p.answer ? `: ${p.answer}` : ''}</div>
      ) : (
        <div className="btw-a">
          <Markdown text={p.answer ?? ''} />
        </div>
      )}
    </div>
  )
}

function AssistantMessage({ m }: { m: Message }) {
  const actions = useContext(ActionsContext)
  const { showMeta } = usePrefs()
  const active = ACTIVE.has(m.status)
  const { activity, answer } = splitParts(m)
  // While the answer is streaming, there are no cards yet — the link stays in the text.
  const shownAnswer = useMemo(() => (active ? answer : dropCardedUrls(answer, cardedUrls(answer))), [active, answer])
  const pending = m.parts.filter(
    (p): p is Extract<Part, { type: 'approval' | 'clarify' }> =>
      (p.type === 'approval' || p.type === 'clarify') && p.state === 'pending',
  )
  const notices = m.parts.filter((p): p is Extract<Part, { type: 'notice' }> => p.type === 'notice')
  const delivered = m.parts.find((p): p is Extract<Part, { type: 'delivered' }> => p.type === 'delivered')
  const steps = activity.filter((p) => p.type !== 'notice' && p.type !== 'delivered')
  const asides = m.parts.filter((p): p is Extract<Part, { type: 'btw' }> => p.type === 'btw')
  const showActivity = steps.length > 0 || (active && !answer)
  return (
    <div className="msg msg-assistant" id={`msg-${m.id}`}>
      {notices.map((n, i) => (
        <div key={i} className="msg-notice">
          <Target size={15} />
          <span>{n.text.replace(/^⊙\s*/, '')}</span>
        </div>
      ))}
      {delivered && <DeliveredBadge d={delivered} />}
      {showActivity && <Activity m={m} parts={steps} active={active && !answer} />}
      {pending.map((p) =>
        p.type === 'approval' ? <ApprovalCard key={p.promptId} m={m} p={p} /> : <ClarifyCard key={p.promptId} m={m} p={p} />,
      )}
      {asides.map((p) => (
        <BtwCard key={p.taskId} p={p} />
      ))}
      {answer && (
        <div className={active ? 'answer is-streaming' : 'answer'}>
          <LongText text={shownAnswer} disabled={active} render={(tx) => <Markdown text={tx} />} />
        </div>
      )}
      {!active && <JobChips parts={m.parts} />}
      {!active && answer && <AnswerLinks text={answer} />}
      <Attachments items={m.attachments} side="assistant" />
      {m.status === 'cancelled' && <div className="msg-note">{t('Stopped')}</div>}
      {m.error && (
        <div className="msg-error">
          <AlertTriangle size={16} />
          <span>{m.error}</span>
        </div>
      )}
      {!active && (answer || m.attachments.length > 0 || m.error) && (
        <div className="msg-actions">
          {answer && <CopyButton text={answer} />}
          {answer && !isPublicView() && <SpeakButton messageId={m.id} />}
          {actions?.enabled && m.turn && (
            <>
              <ActionButton label={t('Retry')} onClick={() => actions.retry(m)}>
                <RotateCcw size={16} />
              </ActionButton>
              <ActionButton label={t('New branch from here')} onClick={() => actions.branch(m)}>
                <GitBranch size={16} />
              </ActionButton>
            </>
          )}
          {showMeta && (m.model || m.usage?.total_tokens) && (
            <span className="msg-meta">
              {m.model}
              {m.model && m.usage?.total_tokens ? ' · ' : ''}
              {m.usage?.total_tokens ? t('{n}k tokens', { n: Math.round(m.usage.total_tokens / 100) / 10 }) : ''}
            </span>
          )}
        </div>
      )}
    </div>
  )
}

export const MessageView = memo(function MessageView({ m }: { m: Message }) {
  return <ErrorBoundary fallback={() => <MessageFallback />}>{m.role === 'user' ? <UserMessage m={m} /> : <AssistantMessage m={m} />}</ErrorBoundary>
})
