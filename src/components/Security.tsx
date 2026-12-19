import { Fingerprint, KeyRound, Laptop, LogOut, Loader2, Pencil, ShieldCheck, Smartphone, Trash2, Usb, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { t } from '../i18n/index.ts'
import * as passkey from '../passkey.ts'
import type { PasskeyInfo, Security as SecurityState, SessionInfo } from '../passkey.ts'
import { relative } from '../schedule.ts'
import { Sheet } from './ui/Sheet.tsx'
import { Switch } from './ui/Switch.tsx'

function KeyRow({ k, onChange, onError }: { k: PasskeyInfo; onChange: (s: SecurityState) => void; onError: (m: string) => void }) {
  const [editing, setEditing] = useState(false)
  const [name, setName] = useState(k.name)
  const [confirm, setConfirm] = useState(false)
  const Icon = k.kind === 'security-key' ? Usb : Fingerprint
  return (
    <div className="key-row">
      <span className={`key-icon ${k.kind === 'security-key' ? 'is-hw' : ''}`}>
        <Icon size={18} />
      </span>
      <span className="key-text">
        {editing ? (
          <form
            onSubmit={(e) => {
              e.preventDefault()
              setEditing(false)
              if (name.trim() && name !== k.name) passkey.rename(k.id, name).then(onChange).catch((err: Error) => onError(err.message))
            }}
          >
            <input autoFocus value={name} onChange={(e) => setName(e.target.value)} onBlur={() => setEditing(false)} maxLength={60} />
          </form>
        ) : (
          <span className="key-name">{k.name}</span>
        )}
        <span className="key-meta">
          {k.kind === 'security-key' ? t('Фізичний ключ') : k.backedUp ? t('Ключ доступу · синхронізується') : t('Ключ доступу')} ·{' '}
          {k.lastUsedAt ? t('вхід {when}', { when: relative(k.lastUsedAt) }) : t('додано {when}', { when: relative(k.createdAt) })}
        </span>
      </span>
      {confirm ? (
        <span className="key-confirm">
          <button type="button" className="btn btn-danger-solid" onClick={() => passkey.remove(k.id).then(onChange).catch((err: Error) => onError(err.message))}>
            {t('Видалити')}
          </button>
          <button type="button" className="icon-btn round" aria-label={t('Скасувати')} onClick={() => setConfirm(false)}>
            <X size={16} />
          </button>
        </span>
      ) : (
        <>
          <button type="button" className="icon-btn round" aria-label={t('Перейменувати')} onClick={() => (setName(k.name), setEditing(true))}>
            <Pencil size={16} />
          </button>
          <button type="button" className="icon-btn round danger-icon" aria-label={t('Видалити')} onClick={() => setConfirm(true)}>
            <Trash2 size={16} />
          </button>
        </>
      )}
    </div>
  )
}

/** «iPhone · Safari» з User-Agent. */
function deviceLabel(ua: string): { name: string; phone: boolean } {
  const device = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Macintosh/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : t('Пристрій')
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox|FxiOS/.test(ua) ? 'Firefox' : /Chrome|CriOS/.test(ua) ? 'Chrome' : /Safari/.test(ua) ? 'Safari' : ''
  return { name: browser ? `${device} · ${browser}` : device, phone: /iPhone|Android/.test(ua) }
}

function SessionRow({ s, onChange, onError }: { s: SessionInfo; onChange: (s: SecurityState) => void; onError: (m: string) => void }) {
  const { name, phone } = deviceLabel(s.ua)
  const Icon = phone ? Smartphone : Laptop
  return (
    <div className="key-row">
      <span className="key-icon">
        <Icon size={18} />
      </span>
      <span className="key-text">
        <span className="key-name">{name}</span>
        <span className="key-meta">{s.current ? t('Цей пристрій') : t('активність {when}', { when: relative(s.lastSeen) })}{s.ip ? ` · ${s.ip}` : ''}</span>
      </span>
      {!s.current && (
        <button type="button" className="icon-btn round danger-icon" aria-label={t('Вийти на цьому пристрої')} onClick={() => passkey.revokeSession(s.id).then(onChange).catch((err: Error) => onError(err.message))}>
          <LogOut size={16} />
        </button>
      )}
    </div>
  )
}

export function Security({ onClose }: { onClose: () => void }) {
  const [state, setState] = useState<SecurityState | null>(null)
  const [busy, setBusy] = useState('')
  const [msg, setMsg] = useState('')
  const supported = passkey.supported()

  useEffect(() => {
    passkey.security().then(setState).catch((e: Error) => setMsg(e.message))
  }, [])

  const add = async (kind: 'device' | 'security-key') => {
    setBusy(kind)
    setMsg('')
    try {
      setState(await passkey.register(kind))
      setMsg(kind === 'security-key' ? t('Фізичний ключ додано') : t('Ключ доступу додано'))
    } catch (e) {
      setMsg((e as Error).message)
    } finally {
      setBusy('')
    }
  }

  return (
    <Sheet title={t('Вхід і безпека')} onClose={onClose}>

        {!state ? (
          <div className="jobs-loading">
            <Loader2 size={22} className="spin" />
          </div>
        ) : (
          <>
            <p className="sheet-lead">
              {t('Ключ доступу — це вхід через Face ID чи Touch ID, без пароля. Фізичний ключ (YubiKey тощо) торкаєш або вставляєш у телефон чи Mac.')}
            </p>
            {state.passkeys.length > 0 && (
              <div className="key-list">
                {state.passkeys.map((k) => (
                  <KeyRow key={k.id} k={k} onChange={setState} onError={setMsg} />
                ))}
              </div>
            )}
            {supported ? (
              <div className="key-add">
                <button type="button" className="key-add-btn" disabled={!!busy} onClick={() => void add('device')}>
                  <span className="key-icon">{busy === 'device' ? <Loader2 size={18} className="spin" /> : <Fingerprint size={18} />}</span>
                  <span className="key-text">
                    <span className="key-name">{t('Додати ключ доступу')}</span>
                    <span className="key-meta">{t('Face ID, Touch ID або менеджер паролів')}</span>
                  </span>
                </button>
                <button type="button" className="key-add-btn" disabled={!!busy} onClick={() => void add('security-key')}>
                  <span className="key-icon is-hw">{busy === 'security-key' ? <Loader2 size={18} className="spin" /> : <KeyRound size={18} />}</span>
                  <span className="key-text">
                    <span className="key-name">{t('Додати фізичний ключ')}</span>
                    <span className="key-meta">{t('YubiKey чи інший ключ через USB, NFC або Bluetooth')}</span>
                  </span>
                </button>
              </div>
            ) : (
              <div className="notif-msg">{t('Цей браузер не підтримує ключі доступу.')}</div>
            )}

            <label className={`notif-row pw-row ${state.passkeys.length ? '' : 'is-disabled'}`}>
              <span className="notif-row-icon">
                <ShieldCheck size={18} />
              </span>
              <span className="notif-row-text">
                <span className="notif-row-title">{t('Вхід за паролем')}</span>
                <span className="notif-row-hint">
                  {state.passkeys.length
                    ? state.passwordLogin
                      ? t('Вимкни, щоб увійти можна було лише з ключем')
                      : t('Вимкнено: увійти можна лише з ключем')
                    : t('Щоб вимкнути пароль, спершу додай ключ')}
                </span>
              </span>
              <Switch
                on={state.passwordLogin}
                busy={busy === 'pw'}
                disabled={!state.passkeys.length}
                onChange={(v) => {
                  setBusy('pw')
                  passkey
                    .setPasswordLogin(v)
                    .then(setState)
                    .catch((e: Error) => setMsg(e.message))
                    .finally(() => setBusy(''))
                }}
              />
            </label>
            {!state.passwordLogin && (
              <p className="notif-foot">{t('Якщо загубиш усі ключі: додай рядок allow_password: true у config.yaml чату на сервері.')}</p>
            )}

            <div className="sec-label">{t('Де виконано вхід')}</div>
            <div className="key-list">
              {state.sessions.map((s) => (
                <SessionRow key={s.id} s={s} onChange={setState} onError={setMsg} />
              ))}
            </div>
            {state.sessions.some((s) => !s.current) && (
              <button
                type="button"
                className="sec-revoke"
                disabled={busy === 'revoke'}
                onClick={() => {
                  setBusy('revoke')
                  passkey
                    .revokeOtherSessions()
                    .then(setState)
                    .catch((e: Error) => setMsg(e.message))
                    .finally(() => setBusy(''))
                }}
              >
                {t('Вийти на всіх інших пристроях')}
              </button>
            )}
          </>
        )}
        {msg && <div className="notif-msg">{msg}</div>}
    </Sheet>
  )
}
