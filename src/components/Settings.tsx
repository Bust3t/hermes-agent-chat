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
  { id: 'appearance', label: 'Вигляд', Icon: Palette },
  { id: 'chats', label: 'Нові чати', Icon: MessageSquarePlus },
  { id: 'hermes', label: 'Hermes', Icon: Bot },
  { id: 'account', label: 'Обліковий запис', Icon: UserRound },
  { id: 'data', label: 'Дані', Icon: Database },
  { id: 'about', label: 'Про застосунок', Icon: Info },
]

// ---------- Будівельні блоки ----------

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

// ---------- Вигляд ----------

const THEMES: { id: Theme; label: string; Icon: LucideIcon }[] = [
  { id: 'system', label: 'Як у системі', Icon: Monitor },
  { id: 'light', label: 'Світла', Icon: Sun },
  { id: 'dark', label: 'Темна', Icon: Moon },
]

const LANGUAGES: { id: 'auto' | 'uk' | 'en'; label: string }[] = [
  { id: 'auto', label: 'Автоматично' },
  { id: 'uk', label: 'Українська' },
  { id: 'en', label: 'English' },
]

function Appearance() {
  const prefs = usePrefs()
  const coarse = matchMedia('(pointer: coarse)').matches
  return (
    <>
      <Group title={t('Тема')}>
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

      <Group title={t('Мова')}>
        <div className="theme-tiles">
          {LANGUAGES.map((l) => (
            <button key={l.id} type="button" className={`theme-tile ${prefs.lang === l.id ? 'is-on' : ''}`} onClick={() => setPrefs({ lang: l.id })}>
              <span className="theme-label">{t(l.label)}</span>
            </button>
          ))}
        </div>
      </Group>

      <Group title={t('Розмір тексту')} foot={t('Змінює текст повідомлень, бази знань і поля вводу на цьому пристрої.')}>
        <div className="text-size">
          <div className="text-size-steps" role="radiogroup" aria-label={t('Розмір тексту')}>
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
                {t('А')}
              </button>
            ))}
          </div>
          <div className="text-size-preview" style={{ fontSize: `calc(1rem * ${TEXT_SIZES[prefs.textSize]?.scale ?? 1})` }}>
            <span className="tsp-bubble">{t('Привіт! Як тобі такий розмір?')}</span>
            <span className="tsp-answer">{t('Так виглядатимуть відповіді Hermes. {label} розмір.', { label: t(TEXT_SIZES[prefs.textSize]?.label ?? '') })}</span>
          </div>
        </div>
      </Group>

      <Group title={t('Чат')}>
        {!coarse && (
          <ToggleRow
            title={t('Enter надсилає')}
            hint={prefs.enterSends ? t('Shift+Enter — новий рядок') : t('Надсилає ⌘+Enter, Enter — новий рядок')}
            value={prefs.enterSends}
            onChange={(v) => setPrefs({ enterSends: v })}
          />
        )}
        <ToggleRow
          title={t('Показувати хід роботи')}
          hint={t('Кроки Hermes лишаються розгорнутими і після відповіді')}
          value={prefs.expandActivity}
          onChange={(v) => setPrefs({ expandActivity: v })}
        />
        <ToggleRow title={t('Модель і токени під відповіддю')} value={prefs.showMeta} onChange={(v) => setPrefs({ showMeta: v })} />
      </Group>
    </>
  )
}

// ---------- Нові чати ----------

function Chats({ prefs, models, onChange }: { prefs: ChatPrefs; models: ModelOptions | null; onChange: (p: Partial<ChatPrefs>) => void }) {
  const [draft, setDraft] = useState(prefs.instructions)
  const [saved, setSaved] = useState(false)
  useEffect(() => setDraft(prefs.instructions), [prefs.instructions])
  const dirty = draft.trim() !== prefs.instructions
  return (
    <>
      <Group title={t('Режим за замовчуванням')} foot={t('У кожному чаті режим можна змінити в полі вводу або через Shift+Tab.')}>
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

      <Group title={t('Модель і зусилля')} foot={t('«Авто» бере модель і зусилля з налаштувань Hermes. Інших каналів Hermes це не стосується.')}>
        <div className="set-row set-model">
          <span className="set-row-text">
            <span className="set-row-title">{t('Для нових чатів')}</span>
            <span className="set-row-hint">{prefs.defaultModel?.model ? prettyModel(prefs.defaultModel.model) : `${t('Як у Hermes')}${models ? ` · ${prettyModel(models.current.model)}` : ''}`}</span>
          </span>
          <ModelPicker value={prefs.defaultModel} options={models} onChange={(v) => onChange({ defaultModel: v })} narrow={matchMedia('(max-width: 768px)').matches} />
        </div>
      </Group>

      <Group title={t('Особисті інструкції')} foot={t('Додаються до кожного запиту з цього чату. Інші канали Hermes і задачі за розкладом не зачіпають.')}>
        <div className="set-instructions">
          <textarea
            value={draft}
            maxLength={4000}
            rows={5}
            placeholder={t('Наприклад: відповідай коротко, без вступів.\nТаблиці краще за довгі списки.\nЗвертайся на «ти».')}
            onChange={(e) => {
              setDraft(e.target.value)
              setSaved(false)
            }}
            // Перехід в інший розділ прибирає це поле: зберігаємо, щойно воно втратило фокус.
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
              {saved && !dirty ? t('Збережено') : t('Зберегти')}
            </button>
          </div>
        </div>
      </Group>

      <Group>
        <ToggleRow
          title={t('Автоматичні назви чатів')}
          hint={prefs.autoTitles ? t('Hermes придумує назву після перших повідомлень') : t('Назва — початок першого повідомлення')}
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
      <Group title={t('Стан')}>
        <div className="set-row">
          <span className="set-row-text">
            <span className="set-row-title">{t('Зв’язок з Hermes')}</span>
          </span>
          <span className="set-value">
            {dot(info?.about.hermes)}
            {!info ? '…' : info.about.hermes ? t('На зв’язку') : t('Немає зв’язку')}
          </span>
        </div>
        <div className="set-row">
          <span className="set-row-text">
            <span className="set-row-title">{t('Модель Hermes')}</span>
          </span>
          <span className="set-value">{models ? `${prettyModel(models.current.model)} · ${models.current.provider}` : '…'}</span>
        </div>
        {info?.about.vault != null && (
          <div className="set-row">
            <span className="set-row-text">
              <span className="set-row-title">{t('База знань')}</span>
            </span>
            <span className="set-value">
              {dot(info.about.vault)}
              {info.about.vault ? t('Підключена') : t('Недоступна')}
            </span>
          </div>
        )}
      </Group>
      <Group foot={t('Задачі зазвичай живуть у своїх чатах. Тут — усі разом, зокрема ті, що пишуть в інші канали Hermes, і службові скрипти.')}>
        <NavRow Icon={CalendarClock} title={t('Усі задачі за розкладом')} onClick={onJobs} />
      </Group>
    </>
  )
}

// ---------- Обліковий запис ----------

function Account({ username, onNotifications, onSecurity, onLogout }: { username: string; onNotifications: () => void; onSecurity: () => void; onLogout: () => void }) {
  return (
    <>
      <div className="set-user">
        <span className="avatar big">{username.slice(0, 1).toUpperCase()}</span>
        <span className="set-user-name">{username}</span>
      </div>
      <Group>
        <NavRow Icon={Bell} title={t('Сповіщення')} hint={t('Відповіді, запити на дозвіл, задачі за розкладом')} onClick={onNotifications} />
        <NavRow Icon={ShieldCheck} title={t('Вхід і безпека')} hint={t('Ключі доступу, пароль, пристрої')} onClick={onSecurity} />
      </Group>
      <Group>
        <NavRow Icon={LogOut} title={t('Вийти')} danger onClick={onLogout} />
      </Group>
    </>
  )
}

// ---------- Дані ----------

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
      <Group title={t('Посилання, якими ти поділився')} foot={shares?.length ? t('Видалене посилання одразу перестає працювати.') : undefined}>
        {!shares ? (
          <div className="set-row set-muted">{t('Завантажую…')}</div>
        ) : !shares.length ? (
          <div className="set-row set-muted">{t('Поки що немає. Поділитися чатом можна кнопкою вгорі чату.')}</div>
        ) : (
          shares.map((s) => (
            <div key={s.chatId} className="set-row">
              <span className="set-row-icon">
                <Link2 size={17} />
              </span>
              <span className="set-row-text">
                <span className="set-row-title">{s.title}</span>
                <span className="set-row-hint">{t('оновлено {when}', { when: relative(s.updatedAt) })}</span>
              </span>
              <button
                type="button"
                className="icon-btn round"
                aria-label={t('Копіювати посилання')}
                title={t('Копіювати посилання')}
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
                aria-label={t('Видалити посилання')}
                title={t('Видалити посилання')}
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

      <Group title={t('Місце на сервері')}>
        <div className="set-row">
          <span className="set-row-text">
            <span className="set-row-title">{t('Файли в чатах')}</span>
            {storage && storage.macFiles > 0 && <span className="set-row-hint">{t('Ще {n} {form} прямо з диска', { n: storage.macFiles, form: plural(storage.macFiles, t('файл відкривається'), t('файли відкриваються'), t('файлів відкриваються')) })}</span>}
          </span>
          <span className="set-value">{storage ? `${storage.files} · ${formatSize(storage.bytes)}` : '…'}</span>
        </div>
        <div className="set-row">
          <span className="set-row-text">
            <span className="set-row-title">{t('Історія чатів')}</span>
          </span>
          <span className="set-value">{storage ? formatSize(storage.dbBytes) : '…'}</span>
        </div>
        <div className="set-row">
          <span className="set-row-text">
            <span className="set-row-title">{t('Картки посилань')}</span>
            <span className="set-row-hint">{t('Збережені заголовки й картинки сторінок')}</span>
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
            {storage?.linkCache ? t('Очистити ({n})', { n: storage.linkCache }) : t('Порожньо')}
          </button>
        </div>
      </Group>

      <Group foot={t('Усі чати одним файлом Markdown: хто що написав і назви прикріплених файлів.')}>
        <NavRow Icon={FileDown} title={t('Експортувати всі чати')} hint={t('Файл .md з усіма розмовами')} href="/api/export" />
      </Group>

      <Group>
        {confirm ? (
          <div className="set-row set-danger-confirm">
            <span className="set-row-text">
              <span className="set-row-title">{t('Видалити всі чати назавжди?')}</span>
              <span className="set-row-hint">{t('Разом із файлами, сесіями Hermes і посиланнями. Відновити не вийде.')}</span>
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
                      setMsg(t('Видалено чатів: {n}', { n: r.deleted }))
                      setConfirm(false)
                      setShares([])
                      onDeletedAll()
                      return api.storage().then(setStorage)
                    })
                    .catch((e: Error) => setMsg(e.message))
                    .finally(() => setBusy(''))
                }}
              >
                {busy === 'all' ? <Loader2 size={16} className="spin" /> : t('Видалити все')}
              </button>
              <button type="button" className="icon-btn round" aria-label={t('Скасувати')} onClick={() => setConfirm(false)}>
                <X size={16} />
              </button>
            </span>
          </div>
        ) : (
          <NavRow Icon={Trash2} title={t('Видалити всі чати')} danger onClick={() => setConfirm(true)} />
        )}
      </Group>
      {msg && <div className="notif-msg">{msg}</div>}
    </>
  )
}

// ---------- Про застосунок ----------

function About({ info }: { info: SettingsInfo | null }) {
  return (
    <Group>
      <div className="set-row">
        <span className="set-row-text">
          <span className="set-row-title">{t('Версія')}</span>
        </span>
        <span className="set-value mono">{info?.about.version ?? '…'}</span>
      </div>
    </Group>
  )
}

// ---------- Екран налаштувань ----------

type Props = {
  narrow: boolean
  username: string
  models: ModelOptions | null
  onClose: () => void
  onNotifications: () => void
  onJobs: () => void
  onSecurity: () => void
  onLogout: () => void
  /** Змінились спільні налаштування (режим, модель нових чатів). */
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
  // Escape закриває налаштування, якщо поверх не відкрита шторка (сповіщення, безпека, модель).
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

  // Телефон: увесь екран, розділи один під одним. Комп'ютер: вікно з розділами ліворуч.
  if (p.narrow) {
    return createPortal(
      <div className="settings-page" role="dialog" aria-modal="true" aria-label={t('Налаштування')}>
        <header className="settings-top">
          <button type="button" className="icon-btn round" aria-label={t('Назад')} onClick={p.onClose}>
            <ChevronLeft size={22} />
          </button>
          <h2>{t('Налаштування')}</h2>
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
      <div className="settings-modal" role="dialog" aria-modal="true" aria-label={t('Налаштування')} onClick={(e) => e.stopPropagation()}>
        <nav className="settings-nav">
          <div className="settings-nav-head">
            <button type="button" className="icon-btn round" aria-label={t('Закрити')} onClick={p.onClose}>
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
