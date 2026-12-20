import {
  Bell,
  Bot,
  CalendarClock,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Database,
  Download,
  ExternalLink,
  FileDown,
  Info,
  Link2,
  Loader2,
  LogOut,
  MessageSquarePlus,
  Monitor,
  Moon,
  Palette,
  ShieldCheck,
  Sun,
  Trash2,
  UserRound,
  X,
  type LucideIcon,
} from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useEscapeLayer } from './ui/layers.ts'
import { Switch } from './ui/Switch.tsx'
import { api } from '../api.ts'
import { formatSize } from '../fileKind.ts'
import { t } from '../i18n/index.ts'
import { TEXT_SIZES, type Theme, setPrefs, usePrefs } from '../prefs.ts'
import { plural, relative } from '../schedule.ts'
import type { ChatPrefs, ModelOptions, SettingsInfo, ShareListItem, StorageInfo } from '../shared.ts'
import { MODES } from './Composer.tsx'
import { ModelPicker, prettyModel } from './ModelPicker.tsx'

type SectionId = 'appearance' | 'chats' | 'hermes' | 'account' | 'data' | 'about'

const SECTIONS: { id: SectionId; label: string; Icon: LucideIcon }[] = [
  { id: 'appearance', label: 'Appearance', Icon: Palette },
  { id: 'chats', label: 'New chats', Icon: MessageSquarePlus },
  { id: 'hermes', label: 'Hermes', Icon: Bot },
  { id: 'account', label: 'Account', Icon: UserRound },
  { id: 'data', label: 'Data', Icon: Database },
  { id: 'about', label: 'About the app', Icon: Info },
]

// ---------- Building blocks ----------

function Group({ title, foot, children }: { title?: string; foot?: ReactNode; children: ReactNode }) {
  return (
    <section className="set-group">
      {title && <h3 className="set-group-title">{title}</h3>}
      <div className="set-card">{children}</div>
      {foot && <p className="set-foot">{foot}</p>}
    </section>
  )
}

function ToggleRow({ title, hint, value, onChange }: { title: string; hint?: string; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="set-row">
      <span className="set-row-text">
        <span className="set-row-title">{title}</span>
        {hint && <span className="set-row-hint">{hint}</span>}
      </span>
      <Switch on={value} onChange={onChange} />
    </label>
  )
}

function NavRow({ Icon, title, hint, onClick, danger, href }: { Icon: LucideIcon; title: string; hint?: string; onClick?: () => void; danger?: boolean; href?: string }) {
  const body = (
    <>
      <span className={`set-row-icon ${danger ? 'is-danger' : ''}`}>
        <Icon size={18} />
      </span>
      <span className="set-row-text">
        <span className="set-row-title">{title}</span>
        {hint && <span className="set-row-hint">{hint}</span>}
      </span>
      {href ? (
        href.startsWith('/') ? <Download size={16} className="set-chevron" /> : <ExternalLink size={16} className="set-chevron" />
      ) : (
        !danger && <ChevronRight size={18} className="set-chevron" />
      )}
    </>
  )
  return href ? (
    <a className="set-row is-button" href={href} target={href.startsWith('/') ? undefined : '_blank'} rel="noreferrer" download={href.startsWith('/api/export') ? '' : undefined}>
      {body}
    </a>
  ) : (
    <button type="button" className={`set-row is-button ${danger ? 'is-danger' : ''}`} onClick={onClick}>
      {body}
    </button>
  )
}

// ---------- Appearance ----------

const THEMES: { id: Theme; label: string; Icon: LucideIcon }[] = [
  { id: 'system', label: 'System', Icon: Monitor },
  { id: 'light', label: 'Light', Icon: Sun },
  { id: 'dark', label: 'Dark', Icon: Moon },
]

const LANGUAGES: { id: 'auto' | 'uk' | 'en'; label: string }[] = [
  { id: 'auto', label: 'Automatic' },
  { id: 'uk', label: 'Ukrainian' },
  { id: 'en', label: 'English' },
]

function Appearance() {
  const prefs = usePrefs()
  const coarse = matchMedia('(pointer: coarse)').matches
  return (
    <>
      <Group title={t('Theme')}>
        <div className="theme-tiles">
          {THEMES.map((item) => (
            <button key={item.id} type="button" className={`theme-tile ${prefs.theme === item.id ? 'is-on' : ''}`} onClick={() => setPrefs({ theme: item.id })}>
              <span className={`theme-preview is-${item.id}`}>
                <span className="tp-side" />
                <span className="tp-main">
                  <span className="tp-bubble" />
                  <span className="tp-line" />
                  <span className="tp-line short" />
                </span>
              </span>
              <span className="theme-label">
                <item.Icon size={15} />
                {t(item.label)}
              </span>
            </button>
          ))}
        </div>
      </Group>

      <Group title={t('Language')}>
        <div className="theme-tiles">
          {LANGUAGES.map((l) => (
            <button key={l.id} type="button" className={`theme-tile ${prefs.lang === l.id ? 'is-on' : ''}`} onClick={() => setPrefs({ lang: l.id })}>
              <span className="theme-label">{t(l.label)}</span>
            </button>
          ))}
        </div>
      </Group>

      <Group title={t('Text size')} foot={t('Changes message text, the knowledge base and input fields on this device.')}>
        <div className="text-size">
          <div className="text-size-steps" role="radiogroup" aria-label={t('Text size')}>
            {TEXT_SIZES.map((s, i) => (
              <button
                key={s.label}
                type="button"
                role="radio"
                aria-checked={prefs.textSize === i}
                aria-label={t(s.label)}
                className={`text-size-step ${prefs.textSize === i ? 'is-on' : ''}`}
                style={{ fontSize: `${13 + i * 2.5}px` }}
                onClick={() => setPrefs({ textSize: i })}
              >
                {t('A')}
              </button>
            ))}
          </div>
          <div className="text-size-preview" style={{ fontSize: `calc(1rem * ${TEXT_SIZES[prefs.textSize]?.scale ?? 1})` }}>
            <span className="tsp-bubble">{t('Hi! How does this size look?')}</span>
            <span className="tsp-answer">{t('This is how Hermes replies will look. {label} size.', { label: t(TEXT_SIZES[prefs.textSize]?.label ?? '') })}</span>
          </div>
        </div>
      </Group>

      <Group title={t('Chat')}>
        {!coarse && (
          <ToggleRow
            title={t('Enter sends')}
            hint={prefs.enterSends ? t('Shift+Enter — new line') : t('Sends with ⌘+Enter, Enter adds a new line')}
            value={prefs.enterSends}
            onChange={(v) => setPrefs({ enterSends: v })}
          />
        )}
        <ToggleRow
          title={t('Show activity')}
          hint={t('Hermes\' steps stay expanded after the reply too')}
          value={prefs.expandActivity}
          onChange={(v) => setPrefs({ expandActivity: v })}
        />
        <ToggleRow title={t('Model and tokens under replies')} value={prefs.showMeta} onChange={(v) => setPrefs({ showMeta: v })} />
      </Group>
    </>
  )
}

// ---------- New chats ----------

function Chats({ prefs, models, onChange }: { prefs: ChatPrefs; models: ModelOptions | null; onChange: (p: Partial<ChatPrefs>) => void }) {
  const [draft, setDraft] = useState(prefs.instructions)
  const [saved, setSaved] = useState(false)
  useEffect(() => setDraft(prefs.instructions), [prefs.instructions])
  const dirty = draft.trim() !== prefs.instructions
  return (
    <>
      <Group title={t('Default mode')} foot={t('Each chat can change the mode in the input field or with Shift+Tab.')}>
        {MODES.map((m) => (
          <button key={m.mode} type="button" className="set-row is-button" onClick={() => onChange({ defaultMode: m.mode })}>
            <span className={`set-row-icon mode-ico is-${m.mode}`}>
              <m.Icon size={18} />
            </span>
            <span className="set-row-text">
              <span className="set-row-title">{t(m.label)}</span>
              <span className="set-row-hint">{t(m.hint)}</span>
            </span>
            {prefs.defaultMode === m.mode && <Check size={18} className="set-check" />}
          </button>
        ))}
      </Group>

      <Group title={t('Model and effort')} foot={t('"Auto" takes the model and effort from Hermes settings. Other Hermes channels are unaffected.')}>
        <div className="set-row set-model">
          <span className="set-row-text">
            <span className="set-row-title">{t('For new chats')}</span>
            <span className="set-row-hint">{prefs.defaultModel?.model ? prettyModel(prefs.defaultModel.model) : `${t('Same as Hermes')}${models ? ` · ${prettyModel(models.current.model)}` : ''}`}</span>
          </span>
          <ModelPicker value={prefs.defaultModel} options={models} onChange={(v) => onChange({ defaultModel: v })} narrow={matchMedia('(max-width: 768px)').matches} />
        </div>
      </Group>

      <Group title={t('Personal instructions')} foot={t('Added to every request from this chat. Other Hermes channels and scheduled jobs are unaffected.')}>
        <div className="set-instructions">
          <textarea
            value={draft}
            maxLength={4000}
            rows={5}
            placeholder={t('For example: answer briefly, no intros.\nPrefer tables to long lists.\nUse informal "you".')}
            onChange={(e) => {
              setDraft(e.target.value)
              setSaved(false)
            }}
            // Switching to another section removes this field: save it as soon as it loses focus.
            onBlur={() => {
              if (!dirty) return
              onChange({ instructions: draft.trim() })
              setSaved(true)
            }}
          />
          <div className="set-instructions-foot">
            <span>{draft.length} / 4000</span>
            <button
              type="button"
              className="btn btn-primary"
              disabled={!dirty}
              onClick={() => {
                onChange({ instructions: draft.trim() })
                setSaved(true)
              }}
            >
              {saved && !dirty ? t('Saved') : t('Save')}
            </button>
          </div>
        </div>
      </Group>

      <Group>
        <ToggleRow
          title={t('Automatic chat titles')}
          hint={prefs.autoTitles ? t('Hermes comes up with a title after the first messages') : t('The title is the start of the first message')}
          value={prefs.autoTitles}
          onChange={(v) => onChange({ autoTitles: v })}
        />
      </Group>
    </>
  )
}

// ---------- Hermes ----------

function Hermes({ info, models, onJobs }: { info: SettingsInfo | null; models: ModelOptions | null; onJobs: () => void }) {
  const dot = (ok: boolean | undefined) => <span className={`status-dot ${ok ? 'is-ok' : ok === false ? 'is-bad' : ''}`} />
  return (
    <>
      <Group title={t('Status')}>
        <div className="set-row">
          <span className="set-row-text">
            <span className="set-row-title">{t('Hermes connection')}</span>
          </span>
          <span className="set-value">
            {dot(info?.about.hermes)}
            {!info ? '…' : info.about.hermes ? t('Connected') : t('Not connected')}
          </span>
        </div>
        <div className="set-row">
          <span className="set-row-text">
            <span className="set-row-title">{t('Hermes model')}</span>
          </span>
          <span className="set-value">{models ? `${prettyModel(models.current.model)} · ${models.current.provider}` : '…'}</span>
        </div>
        {info?.about.vault != null && (
          <div className="set-row">
            <span className="set-row-text">
              <span className="set-row-title">{t('Knowledge base')}</span>
            </span>
            <span className="set-value">
              {dot(info.about.vault)}
              {info.about.vault ? t('Connected') : t('Unavailable')}
            </span>
          </div>
        )}
      </Group>
      <Group foot={t('Jobs usually live in their own chats. Here they all are — including ones that write to other Hermes channels, and service scripts.')}>
        <NavRow Icon={CalendarClock} title={t('All scheduled jobs')} onClick={onJobs} />
      </Group>
    </>
  )
}

// ---------- Account ----------

function Account({ username, onNotifications, onSecurity, onLogout }: { username: string; onNotifications: () => void; onSecurity: () => void; onLogout: () => void }) {
  return (
    <>
      <div className="set-user">
        <span className="avatar big">{username.slice(0, 1).toUpperCase()}</span>
        <span className="set-user-name">{username}</span>
      </div>
      <Group>
        <NavRow Icon={Bell} title={t('Notifications')} hint={t('Replies, permission requests, scheduled jobs')} onClick={onNotifications} />
        <NavRow Icon={ShieldCheck} title={t('Sign-in and security')} hint={t('Passkeys, password, devices')} onClick={onSecurity} />
      </Group>
      <Group>
        <NavRow Icon={LogOut} title={t('Sign out')} danger onClick={onLogout} />
      </Group>
    </>
  )
}

// ---------- Data ----------

function Data({ onDeletedAll }: { onDeletedAll: () => void }) {
  const [shares, setShares] = useState<ShareListItem[] | null>(null)
  const [storage, setStorage] = useState<StorageInfo | null>(null)
  const [copied, setCopied] = useState('')
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState('')
  const [msg, setMsg] = useState('')

  useEffect(() => {
    api.shares().then(setShares).catch((e: Error) => setMsg(e.message))
    api.storage().then(setStorage).catch((e: Error) => setMsg(e.message))
  }, [])

  return (
    <>
      <Group title={t('Links you have shared')} foot={shares?.length ? t('A deleted link stops working right away.') : undefined}>
        {!shares ? (
          <div className="set-row set-muted">{t('Loading…')}</div>
        ) : !shares.length ? (
          <div className="set-row set-muted">{t('None yet. You can share a chat with the button at the top of the chat.')}</div>
        ) : (
          shares.map((s) => (
            <div key={s.chatId} className="set-row">
              <span className="set-row-icon">
                <Link2 size={17} />
              </span>
              <span className="set-row-text">
                <span className="set-row-title">{s.title}</span>
                <span className="set-row-hint">{t('updated {when}', { when: relative(s.updatedAt) })}</span>
              </span>
              <button
                type="button"
                className="icon-btn round"
                aria-label={t('Copy link')}
                title={t('Copy link')}
                onClick={() =>
                  void navigator.clipboard.writeText(s.url).then(() => {
                    setCopied(s.chatId)
                    setTimeout(() => setCopied(''), 1500)
                  })
                }
              >
                {copied === s.chatId ? <Check size={16} /> : <Copy size={16} />}
              </button>
              <button
                type="button"
                className="icon-btn round danger-icon"
                aria-label={t('Delete link')}
                title={t('Delete link')}
                onClick={() =>
                  void api
                    .deleteShare(s.chatId)
                    .then(() => setShares((l) => l?.filter((x) => x.chatId !== s.chatId) ?? null))
                    .catch((e: Error) => setMsg(e.message))
                }
              >
                <Trash2 size={16} />
              </button>
            </div>
          ))
        )}
      </Group>

      <Group title={t('Server storage')}>
        <div className="set-row">
          <span className="set-row-text">
            <span className="set-row-title">{t('Files in chats')}</span>
            {storage && storage.macFiles > 0 && <span className="set-row-hint">{t('{n} more {form} straight from disk', { n: storage.macFiles, form: plural(storage.macFiles, t('file opens'), t('files open'), t('files open')) })}</span>}
          </span>
          <span className="set-value">{storage ? `${storage.files} · ${formatSize(storage.bytes)}` : '…'}</span>
        </div>
        <div className="set-row">
          <span className="set-row-text">
            <span className="set-row-title">{t('Chat history')}</span>
          </span>
          <span className="set-value">{storage ? formatSize(storage.dbBytes) : '…'}</span>
        </div>
        <div className="set-row">
          <span className="set-row-text">
            <span className="set-row-title">{t('Link cards')}</span>
            <span className="set-row-hint">{t('Saved page titles and images')}</span>
          </span>
          <button
            type="button"
            className="btn"
            disabled={!storage?.linkCache || busy === 'cache'}
            onClick={() => {
              setBusy('cache')
              api
                .clearLinkCache()
                .then(setStorage)
                .catch((e: Error) => setMsg(e.message))
                .finally(() => setBusy(''))
            }}
          >
            {storage?.linkCache ? t('Clear ({n})', { n: storage.linkCache }) : t('Empty')}
          </button>
        </div>
      </Group>

      <Group foot={t('All chats as one Markdown file: who wrote what and the names of attached files.')}>
        <NavRow Icon={FileDown} title={t('Export all chats')} hint={t('.md file with all conversations')} href="/api/export" />
      </Group>

      <Group>
        {confirm ? (
          <div className="set-row set-danger-confirm">
            <span className="set-row-text">
              <span className="set-row-title">{t('Delete all chats permanently?')}</span>
              <span className="set-row-hint">{t('Along with files, Hermes sessions and links. This cannot be undone.')}</span>
            </span>
            <span className="set-confirm-actions">
              <button
                type="button"
                className="btn btn-danger-solid"
                disabled={busy === 'all'}
                onClick={() => {
                  setBusy('all')
                  api
                    .deleteAllChats()
                    .then((r) => {
                      setMsg(t('Chats deleted: {n}', { n: r.deleted }))
                      setConfirm(false)
                      setShares([])
                      onDeletedAll()
                      return api.storage().then(setStorage)
                    })
                    .catch((e: Error) => setMsg(e.message))
                    .finally(() => setBusy(''))
                }}
              >
                {busy === 'all' ? <Loader2 size={16} className="spin" /> : t('Delete all')}
              </button>
              <button type="button" className="icon-btn round" aria-label={t('Cancel')} onClick={() => setConfirm(false)}>
                <X size={16} />
              </button>
            </span>
          </div>
        ) : (
          <NavRow Icon={Trash2} title={t('Delete all chats')} danger onClick={() => setConfirm(true)} />
        )}
      </Group>
      {msg && <div className="notif-msg">{msg}</div>}
    </>
  )
}

// ---------- About the app ----------

function About({ info }: { info: SettingsInfo | null }) {
  return (
    <Group>
      <div className="set-row">
        <span className="set-row-text">
          <span className="set-row-title">{t('Version')}</span>
        </span>
        <span className="set-value mono">{info?.about.version ?? '…'}</span>
      </div>
    </Group>
  )
}

// ---------- Settings screen ----------

type Props = {
  narrow: boolean
  username: string
  models: ModelOptions | null
  onClose: () => void
  onNotifications: () => void
  onJobs: () => void
  onSecurity: () => void
  onLogout: () => void
  /** Shared settings changed (mode, model for new chats). */
  onPrefs: (p: ChatPrefs) => void
  onDeletedAll: () => void
}

export function Settings(p: Props) {
  const [section, setSection] = useState<SectionId>('appearance')
  const [info, setInfo] = useState<SettingsInfo | null>(null)
  const [err, setErr] = useState('')

  const close = useRef(p.onClose)
  close.current = p.onClose

  useEffect(() => {
    api.settings().then(setInfo).catch((e: Error) => setErr(e.message))
  }, [])
  // Escape closes settings if no sheet is open on top (notifications, security, model).
  useEscapeLayer(() => close.current())

  const change = (patch: Partial<ChatPrefs>) => {
    if (!info) return
    const prefs = { ...info.prefs, ...patch }
    setInfo({ ...info, prefs })
    p.onPrefs(prefs)
    api
      .patchSettings(patch)
      .then((saved) => {
        setInfo((i) => (i ? { ...i, prefs: saved } : i))
        p.onPrefs(saved)
      })
      .catch((e: Error) => setErr(e.message))
  }

  const render = (id: SectionId) => {
    switch (id) {
      case 'appearance':
        return <Appearance />
      case 'chats':
        return info ? <Chats prefs={info.prefs} models={p.models} onChange={change} /> : <Loader2 size={22} className="spin set-loading" />
      case 'hermes':
        return <Hermes info={info} models={p.models} onJobs={p.onJobs} />
      case 'account':
        return <Account username={p.username} onNotifications={p.onNotifications} onSecurity={p.onSecurity} onLogout={p.onLogout} />
      case 'data':
        return <Data onDeletedAll={p.onDeletedAll} />
      case 'about':
        return <About info={info} />
    }
  }

  // Phone: the whole screen, sections one under another. Computer: a window with sections on the left.
  if (p.narrow) {
    return createPortal(
      <div className="settings-page" role="dialog" aria-modal="true" aria-label={t('Settings')}>
        <header className="settings-top">
          <button type="button" className="icon-btn round" aria-label={t('Back')} onClick={p.onClose}>
            <ChevronLeft size={22} />
          </button>
          <h2>{t('Settings')}</h2>
          <span style={{ width: 40 }} />
        </header>
        <div className="settings-scroll">
          {(['account', 'appearance', 'chats', 'hermes', 'data', 'about'] as SectionId[]).map((id) => (
            <div key={id} className="settings-section">
              <h2 className="settings-section-title">{t(SECTIONS.find((s) => s.id === id)!.label)}</h2>
              {render(id)}
            </div>
          ))}
          {err && <div className="notif-msg">{err}</div>}
        </div>
      </div>,
      document.body,
    )
  }

  return createPortal(
    <div className="settings-backdrop" onClick={p.onClose}>
      <div className="settings-modal" role="dialog" aria-modal="true" aria-label={t('Settings')} onClick={(e) => e.stopPropagation()}>
        <nav className="settings-nav">
          <div className="settings-nav-head">
            <button type="button" className="icon-btn round" aria-label={t('Close')} onClick={p.onClose}>
              <X size={20} />
            </button>
          </div>
          {SECTIONS.map((s) => (
            <button key={s.id} type="button" className={`settings-nav-item ${section === s.id ? 'is-on' : ''}`} onClick={() => setSection(s.id)}>
              <s.Icon size={18} />
              {t(s.label)}
            </button>
          ))}
        </nav>
        <div className="settings-body">
          <h2 className="settings-body-title">{t(SECTIONS.find((s) => s.id === section)!.label)}</h2>
          {render(section)}
          {err && <div className="notif-msg">{err}</div>}
        </div>
      </div>
    </div>,
    document.body,
  )
}
