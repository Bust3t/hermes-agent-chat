import { ArrowUp, BookMarked, Check, ChevronDown, FileText, Ghost, Hand, ListChecks, Loader2, MessageCircleQuestion, MessageSquarePlus, Mic, Paperclip, Plus, Sparkles, Square, SquareSlash, X, Zap, type LucideIcon } from 'lucide-react'
import { useEffect, useImperativeHandle, useMemo, useRef, useState, type ReactNode, type Ref } from 'react'
import { type CommandInfo, api, uploadUrl } from '../api.ts'
import { draftStore as drafts, quoteStore as quotes } from '../drafts.ts'
import { useAutosize } from '../hooks/useAutosize.ts'
import { canRecord, useRecorder } from '../hooks/useRecorder.ts'
import { t } from '../i18n/index.ts'
import { getPrefs } from '../prefs.ts'
import type { Attachment, ChatMode } from '../shared.ts'

type Pending = { key: string; name: string; mime: string; preview?: string; att?: Attachment; error?: string }

export type ComposerHandle = { addFiles: (files: FileList | File[]) => void; focus: () => void; insertQuote: (text: string) => void }

type Props = {
  ref?: Ref<ComposerHandle>
  running: boolean
  /** Hermes is waiting for an answer to a question: what is sent from the field becomes its answer. */
  answering?: boolean
  onSend: (text: string, attachments: Attachment[]) => Promise<boolean>
  onStop: () => void
  onSteer: (text: string) => Promise<boolean>
  /** A question "by the way" during work: a separate answer without interrupting the task. */
  onBtw?: (text: string) => Promise<boolean>
  /** Show an error (microphone, recognition). */
  onError?: (e: unknown) => void
  draftKey: string
  /** Hermes commands for the "/" menu (only in chats on the native protocol). */
  commands?: CommandInfo[] | null
  /** Opens the prompt library sheet from the "/" menu footer. */
  onManagePrompts?: () => void
  /** Chat mode (like in Claude Code); without it there is no switcher (old chats). */
  mode?: ChatMode
  onMode?: (m: ChatMode) => void
  /** Temporary chat toggle: the next new chat is not kept in history. Active state and click handler. */
  tempActive?: boolean
  onTemp?: () => void
  /** Model and effort selection (sits next to the send button, like in Claude). */
  modelSlot?: ReactNode
}

export const MODES: { mode: ChatMode; label: string; hint: string; Icon: LucideIcon }[] = [
  { mode: 'ask', label: 'Ask for approval', hint: 'Hermes stops at risky commands and waits for your decision', Icon: Hand },
  { mode: 'auto', label: 'Allow everything', hint: 'Commands run without prompts; the task is never interrupted', Icon: Zap },
  { mode: 'plan', label: 'Plan only', hint: 'Hermes writes a plan and runs nothing', Icon: ListChecks },
]

function ModePicker({ mode, onMode }: { mode: ChatMode; onMode: (m: ChatMode) => void }) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false)
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [open])
  const cur = MODES.find((m) => m.mode === mode) ?? MODES[1]!
  return (
    <div className="mode-picker" ref={box}>
      <button type="button" className={`mode-chip is-${mode}`} onClick={() => setOpen((o) => !o)} title={t('Mode (Shift+Tab)')}>
        <cur.Icon size={15} />
        <span className="mode-chip-label">{t(cur.label)}</span>
        <ChevronDown size={14} />
      </button>
      {open && (
        <div className="menu mode-menu">
          {MODES.map((m) => (
            <button
              key={m.mode}
              type="button"
              className="menu-item"
              onClick={() => {
                onMode(m.mode)
                setOpen(false)
              }}
            >
              <span className={`mode-icon is-${m.mode}`}>
                <m.Icon size={16} />
              </span>
              <span className="menu-item-main">
                {t(m.label)}
                <span className="menu-item-sub">{t(m.hint)}</span>
              </span>
              {m.mode === mode && <Check size={16} />}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

// Drafts and quotes live in src/drafts.ts: the same key/value shape as the old in-memory Maps,
// mirrored into localStorage so a reload does not eat a half-written message.
// The quote stays separate from the text: it goes into the message as "> …" lines before it.

const quoteBlock = (quote: string) =>
  quote
    .split('\n')
    .map((l) => `> ${l}`.trimEnd())
    .join('\n')

/** Prepare text in the chat input field (e.g. "Discuss with Hermes" from the knowledge base). */
export const setDraft = (key: string, text: string) => drafts.set(key, text)

export function Composer({ ref, running, answering, onSend, onStop, onSteer, onBtw, onError, draftKey, commands, onManagePrompts, mode, onMode, tempActive, onTemp, modelSlot }: Props) {
  const [text, setText] = useState(() => drafts.get(draftKey) ?? '')
  const [quote, setQuoteState] = useState(() => quotes.get(draftKey) ?? '')
  const setQuote = (key: string, q: string) => {
    if (q) quotes.set(key, q)
    else quotes.delete(key)
    if (key === keyRef.current) setQuoteState(q)
  }
  const [files, setFiles] = useState<Pending[]>([])
  const [busy, setBusy] = useState(false)
  const area = useRef<HTMLTextAreaElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  /** The chat the field is in right now: sending may have finished after switching to another one. */
  const keyRef = useRef(draftKey)
  keyRef.current = draftKey

  useEffect(() => {
    setText(drafts.get(draftKey) ?? '')
    setQuoteState(quotes.get(draftKey) ?? '')
    setFiles([])
    // On the phone, focus would open the keyboard and cover half the answer: there the field is focused only by "New chat".
    if (!matchMedia('(pointer: coarse)').matches) area.current?.focus()
  }, [draftKey])

  // Image previews are blob URLs: free memory as soon as a file is removed from the field.
  const previews = useRef(new Set<string>())
  useEffect(() => {
    const live = new Set(files.map((f) => f.preview))
    for (const u of previews.current) {
      if (live.has(u)) continue
      URL.revokeObjectURL(u)
      previews.current.delete(u)
    }
  }, [files])
  useEffect(() => () => previews.current.forEach((u) => URL.revokeObjectURL(u)), [])

  useAutosize(area, text, 240)

  // Voice: recording → Hermes' text is appended to the field (not sent immediately, so it can be corrected).
  const [transcribing, setTranscribing] = useState(false)
  const recorder = useRecorder(
    async (audio) => {
      const key = keyRef.current
      setTranscribing(true)
      try {
        const { text: heard } = await api.transcribe(audio)
        if (!heard.trim()) throw new Error(t('Nothing recognized: try again, closer to the microphone'))
        if (keyRef.current !== key) return
        setText((prev) => {
          const next = prev.trim() ? `${prev.replace(/\s+$/, '')} ${heard.trim()}` : heard.trim()
          drafts.set(key, next)
          return next
        })
      } catch (e) {
        onError?.(e)
      } finally {
        setTranscribing(false)
      }
    },
    (e) => onError?.(e),
  )
  // Switched to another chat in the middle of recording: discard the recording.
  useEffect(() => () => recorder.stop(false), [draftKey]) // eslint-disable-line react-hooks/exhaustive-deps

  const addFiles = (list: FileList | File[]) => {
    for (const file of Array.from(list)) {
      const key = Math.random().toString(36).slice(2)
      const preview = file.type.startsWith('image/') ? URL.createObjectURL(file) : undefined
      if (preview) previews.current.add(preview)
      setFiles((f) => [...f, { key, name: file.name || 'image.png', mime: file.type, preview }])
      const named = file.name ? file : new File([file], `image-${Date.now()}.png`, { type: file.type })
      api
        .upload(named)
        .then((att) => setFiles((f) => f.map((x) => (x.key === key ? { ...x, att } : x))))
        .catch((e: Error) => setFiles((f) => f.map((x) => (x.key === key ? { ...x, error: e.message } : x))))
    }
  }

  /** A quote from the answer becomes a block above the field (a new one replaces the previous), cursor at the end of the text. */
  const insertQuote = (q: string) => {
    setQuote(draftKey, q.trim())
    requestAnimationFrame(() => {
      const el = area.current
      if (!el) return
      el.focus()
      el.setSelectionRange(el.value.length, el.value.length)
      el.scrollTop = el.scrollHeight
    })
  }

  useImperativeHandle(ref, () => ({ addFiles, focus: () => area.current?.focus(), insertQuote }))

  const [menuIndex, setMenuIndex] = useState(0)
  const [menuClosed, setMenuClosed] = useState(false)
  const slashQuery = !running && commands && /^\/[^\s]*$/.test(text) ? text.slice(1).toLowerCase() : null
  const matches = useMemo(() => {
    if (slashQuery == null || !commands) return []
    const starts = commands.filter((c) => c.name.toLowerCase().startsWith(slashQuery))
    const contains = commands.filter((c) => !c.name.toLowerCase().startsWith(slashQuery) && c.name.toLowerCase().includes(slashQuery))
    return [...starts, ...contains].slice(0, 60)
  }, [slashQuery, commands])
  const menuOpen = matches.length > 0 && !menuClosed
  useEffect(() => {
    setMenuIndex(0)
    setMenuClosed(false)
  }, [slashQuery])
  const listRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    listRef.current?.querySelector('.is-active')?.scrollIntoView({ block: 'nearest' })
  }, [menuIndex])

  const pick = (c: CommandInfo) => {
    // Saved prompts expand to their full text; gateway commands and skills insert "/name ".
    const next = c.expand != null ? c.expand : `/${c.name}${c.hint || c.skill ? ' ' : ''}`
    setText(next)
    drafts.set(draftKey, next)
    setMenuClosed(true)
    area.current?.focus()
  }

  const uploading = files.some((f) => !f.att && !f.error)
  const ready = files.filter((f) => f.att).map((f) => f.att!)
  const canSend = !busy && !uploading && (text.trim().length > 0 || (!running && ready.length > 0))

  const submit = async (aside = false) => {
    if (!canSend) return
    const key = draftKey
    const steering = running
    const body = quote ? `${quoteBlock(quote)}\n\n${text.trim()}`.trimEnd() : text.trim()
    setBusy(true)
    const ok = steering ? await (aside && onBtw ? onBtw(body) : onSteer(body)) : await onSend(body, ready)
    setBusy(false)
    if (!ok) return
    drafts.delete(key)
    setQuote(key, '')
    // While sending was in progress, the person may have switched to another chat: don't touch its draft.
    if (keyRef.current !== key) return
    setText('')
    if (!steering) setFiles([])
    area.current?.focus()
  }

  return (
    <div className="composer-wrap">
      {menuOpen && (
        <div className="slash-menu" ref={listRef} role="listbox">
          {matches.map((c, i) => {
            const firstSkill = c.skill && !matches[i - 1]?.skill
            const firstPrompt = c.prompt && !matches[i - 1]?.prompt
            return (
              <div key={c.name}>
                {i === 0 && !c.skill && !c.prompt && <div className="slash-group">{t('Commands')}</div>}
                {firstSkill && <div className="slash-group">{t('Skills')}</div>}
                {firstPrompt && <div className="slash-group">{t('My prompts')}</div>}
                <button
                  type="button"
                  role="option"
                  aria-selected={i === menuIndex}
                  className={`slash-item ${i === menuIndex ? 'is-active' : ''}`}
                  onMouseEnter={() => setMenuIndex(i)}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => pick(c)}
                >
                  <span className="slash-icon">{c.prompt ? <BookMarked size={15} /> : c.skill ? <Sparkles size={15} /> : <SquareSlash size={15} />}</span>
                  <span className="slash-text">
                    <span className="slash-name">
                      /{c.name}
                      {c.hint && <span className="slash-hint"> {c.hint}</span>}
                    </span>
                    <span className="slash-desc">{c.description}</span>
                  </span>
                </button>
              </div>
            )
          })}
          {onManagePrompts && (
            <button
              type="button"
              className="slash-item"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onManagePrompts()}
            >
              <span className="slash-icon"><Plus size={15} /></span>
              <span className="slash-text">
                <span className="slash-name">{t('Manage prompts…')}</span>
                <span className="slash-desc">{t('Save, edit or delete your saved prompts')}</span>
              </span>
            </button>
          )}
        </div>
      )}
      <div className="composer">
        {files.length > 0 && (
          <div className="composer-files">
            {files.map((f) => (
              <div key={f.key} className={`chip ${f.error ? 'is-error' : ''}`} title={f.error ?? f.name}>
                {f.preview || (f.att && f.mime.startsWith('image/')) ? (
                  <img src={f.preview ?? uploadUrl(f.att!.id)} alt="" />
                ) : (
                  <span className="chip-icon">
                    <FileText size={18} />
                  </span>
                )}
                {!f.mime.startsWith('image/') && <span className="chip-name">{f.name}</span>}
                {!f.att && !f.error && (
                  <span className="chip-loading">
                    <Loader2 size={16} className="spin" />
                  </span>
                )}
                <button type="button" className="chip-x" aria-label={t('Remove')} onClick={() => setFiles((x) => x.filter((y) => y.key !== f.key))}>
                  <X size={12} />
                </button>
              </div>
            ))}
          </div>
        )}
        {quote && (
          <div className="composer-quote">
            <span className="composer-quote-text">{quote.replace(/\n\s*\n+/g, '\n')}</span>
            <button type="button" className="icon-btn composer-quote-x" title={t('Remove quote')} aria-label={t('Remove quote')} onMouseDown={(e) => e.preventDefault()} onClick={() => setQuote(draftKey, '')}>
              <X size={14} />
            </button>
          </div>
        )}
        <textarea
          ref={area}
          rows={1}
          value={text}
          placeholder={recorder.recording ? t('Listening…') : transcribing ? t('Transcribing…') : answering ? t('Your answer…') : running ? t('Steer the task or ask by the way…') : commands ? t('Message Hermes or "/" for commands') : t('Message Hermes')}
          onChange={(e) => {
            setText(e.target.value)
            drafts.set(draftKey, e.target.value)
          }}
          onKeyDown={(e) => {
            // Backspace in an empty field removes the quote, like in messengers.
            if (e.key === 'Backspace' && quote && !text && !e.nativeEvent.isComposing) {
              e.preventDefault()
              return setQuote(draftKey, '')
            }
            if (menuOpen) {
              if (e.key === 'ArrowDown') {
                e.preventDefault()
                return setMenuIndex((i) => (i + 1) % matches.length)
              }
              if (e.key === 'ArrowUp') {
                e.preventDefault()
                return setMenuIndex((i) => (i - 1 + matches.length) % matches.length)
              }
              if (e.key === 'Escape') return setMenuClosed(true)
              const exact = matches[menuIndex]?.name.toLowerCase() === slashQuery
              if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && !exact)) {
                e.preventDefault()
                return pick(matches[menuIndex]!)
              }
            }
            if (e.key === 'Tab' && e.shiftKey && mode && onMode) {
              // Like in Claude Code: Shift+Tab cycles the mode.
              e.preventDefault()
              const i = MODES.findIndex((m) => m.mode === mode)
              return onMode(MODES[(i + 1) % MODES.length]!.mode)
            }
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && !matchMedia('(pointer: coarse)').matches) {
              // "Enter sends" is turned off in settings: ⌘/Ctrl+Enter sends, Enter adds a new line.
              if (!getPrefs().enterSends && !e.metaKey && !e.ctrlKey) return
              e.preventDefault()
              void submit()
            }
          }}
          onPaste={(e) => {
            const list = Array.from(e.clipboardData.files)
            if (list.length) {
              e.preventDefault()
              addFiles(list)
            }
          }}
        />
        <div
          className="composer-bar"
          onMouseDown={(e) => {
            // Buttons don't take focus from the field: otherwise the first tap only hides the keyboard, the field
            // shifts (jumps to the middle on the start screen), and the tap misses the button.
            if (document.activeElement === area.current && (e.target as Element).closest('button')) e.preventDefault()
          }}
        >
          <button type="button" className="icon-btn round" title={t('Attach file')} aria-label={t('Attach file')} onClick={() => {
              // Choosing a photo on iPhone hides the keyboard, but the field would stay focused without it: the start screen
              // would keep the field at the bottom as if the keyboard were still open. We blur it ourselves.
              area.current?.blur()
              picker.current?.click()
            }}>
            <Paperclip size={18} />
          </button>
          <input
            ref={picker}
            type="file"
            multiple
            hidden
            onChange={(e) => {
              if (e.target.files) addFiles(e.target.files)
              e.target.value = ''
            }}
          />
          {mode && onMode && <ModePicker mode={mode} onMode={onMode} />}
          {onTemp && (
            <button
              type="button"
              className={`mode-chip temp-chip${tempActive ? ' is-temp' : ''}`}
              onClick={onTemp}
              title={t('Temporary chat: this conversation is not kept in history')}
            >
              <Ghost size={15} />
              <span className="mode-chip-label">{t('Temporary')}</span>
            </button>
          )}
          <div className="composer-spacer" />
          {recorder.recording ? (
            <span className="rec-time" aria-live="polite">
              <span className="rec-dot" />
              {Math.floor(recorder.seconds / 60)}:{String(recorder.seconds % 60).padStart(2, '0')}
            </span>
          ) : (
            modelSlot
          )}
          {recorder.recording ? (
            <>
              <button type="button" className="icon-btn round" title={t('Cancel recording')} aria-label={t('Cancel recording')} onClick={() => recorder.stop(false)}>
                <X size={18} />
              </button>
              <button type="button" className="send-btn is-rec" title={t('Done: transcribe')} aria-label={t('Stop recording and transcribe')} onClick={() => recorder.stop()}>
                <Check size={18} strokeWidth={2.6} />
              </button>
            </>
          ) : (
            canRecord() &&
            !(running && text.trim()) && (
              <button
                type="button"
                className="icon-btn round mic-btn"
                title={t('Dictate')}
                aria-label={t('Dictate')}
                disabled={transcribing}
                onClick={() => void recorder.start()}
              >
                {transcribing ? <Loader2 size={18} className="spin" /> : <Mic size={18} />}
              </button>
            )
          )}
          {recorder.recording ? null : running && answering && text.trim() ? (
            <button type="button" className="send-btn" title={t('Answer')} aria-label={t('Answer')} disabled={!canSend} onClick={() => void submit()}>
              {busy ? <Loader2 size={18} className="spin" /> : <ArrowUp size={20} strokeWidth={2.4} />}
            </button>
          ) : running && text.trim() ? (
            <>
              {onBtw && (
                <button type="button" className="send-btn is-aside" title={t('Ask by the way: a separate answer, the task keeps running')} aria-label={t('Ask by the way')} disabled={!canSend} onClick={() => void submit(true)}>
                  <MessageCircleQuestion size={17} />
                  <span>{t('By the way')}</span>
                </button>
              )}
              <button type="button" className="send-btn" title={t('Add to the current task')} aria-label={t('Add to task')} disabled={!canSend} onClick={() => void submit()}>
                {busy ? <Loader2 size={18} className="spin" /> : <MessageSquarePlus size={18} />}
              </button>
            </>
          ) : running ? (
            <button type="button" className="send-btn" title={t('Stop')} aria-label={t('Stop')} onClick={onStop}>
              <Square size={14} fill="currentColor" />
            </button>
          ) : (
            <button type="button" className="send-btn" title={t('Send')} aria-label={t('Send')} disabled={!canSend} onClick={() => void submit()}>
              {busy ? <Loader2 size={18} className="spin" /> : <ArrowUp size={20} strokeWidth={2.4} />}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
