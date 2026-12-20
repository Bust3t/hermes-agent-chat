import { Bell, BellOff, CalendarClock, Loader2, MessageSquareText, Share, ShieldAlert, SquarePlus } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { t } from '../i18n/index.ts'
import * as push from '../push.ts'
import type { PushSettings } from '../shared.ts'
import { Sheet } from './ui/Sheet.tsx'
import { Switch } from './ui/Switch.tsx'

type State = 'loading' | 'install' | 'unsupported' | 'denied' | 'off' | 'on'

function Row({ icon, title, hint, on, onChange }: { icon: ReactNode; title: string; hint: string; on: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="notif-row">
      <span className="notif-row-icon">{icon}</span>
      <span className="notif-row-text">
        <span className="notif-row-title">{title}</span>
        <span className="notif-row-hint">{hint}</span>
      </span>
      <Switch on={on} onChange={onChange} />
    </label>
  )
}

export function Notifications({ onClose }: { onClose: () => void }) {
  const [state, setState] = useState<State>('loading')
  const [settings, setSettings] = useState<PushSettings | null>(null)
  const [busy, setBusy] = useState('')
  const [msg, setMsg] = useState('')

  useEffect(() => {
    void (async () => {
      if (!push.pushSupported()) return setState(push.isIOS() && !push.isStandalone() ? 'install' : 'unsupported')
      if (Notification.permission === 'denied') return setState('denied')
      try {
        const s = await push.status()
        setSettings(s)
        setState(s ? 'on' : 'off')
      } catch {
        setState('off')
      }
    })()
  }, [])

  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key)
    setMsg('')
    try {
      await fn()
    } catch (e) {
      setMsg((e as Error).message)
      if (Notification.permission === 'denied') setState('denied')
    } finally {
      setBusy('')
    }
  }

  const toggle = (k: keyof PushSettings, v: boolean) => {
    setSettings((s) => (s ? { ...s, [k]: v } : s))
    push.update({ [k]: v }).then(setSettings).catch((e: Error) => setMsg(e.message))
  }

  return (
    <Sheet title={t('Notifications')} onClose={onClose}>

        {state === 'loading' && (
          <div className="jobs-loading">
            <Loader2 size={22} className="spin" />
          </div>
        )}

        {state === 'install' && (
          <div className="notif-hero">
            <div className="notif-badge">
              <Bell size={28} />
            </div>
            <p>{t('On iPhone, notifications only work in the Home Screen app. It takes half a minute:')}</p>
            <ol className="steps">
              <li>
                <span className="step-n">1</span>
                <span>
                  {t('Tap')} <Share size={16} className="inline-icon" /> <b>{t('Share')}</b> {t('at the bottom of Safari')}
                </span>
              </li>
              <li>
                <span className="step-n">2</span>
                <span>
                  {t('Choose')} <SquarePlus size={16} className="inline-icon" /> <b>{t('Add to Home Screen')}</b>
                </span>
              </li>
              <li>
                <span className="step-n">3</span>
                <span>
                  {t('Open')} <b>Hermes</b> {t('from the icon and turn on notifications here')}
                </span>
              </li>
            </ol>
          </div>
        )}

        {state === 'unsupported' && (
          <div className="notif-hero">
            <div className="notif-badge is-muted">
              <BellOff size={28} />
            </div>
            <p>{t('This browser does not support web notifications.')}</p>
          </div>
        )}

        {state === 'denied' && (
          <div className="notif-hero">
            <div className="notif-badge is-muted">
              <BellOff size={28} />
            </div>
            <p>
              {t('Notifications are blocked for this site. Allow them in')}{' '}
              {push.isIOS() ? t('iPhone: Settings → Notifications → Hermes') : t('your browser settings (the lock icon next to the address)')} {t('and reopen this window.')}
            </p>
          </div>
        )}

        {state === 'off' && (
          <div className="notif-hero">
            <div className="notif-badge">
              <Bell size={28} />
            </div>
            <p>{t('Know when Hermes finishes a task or waits for your approval, even when the chat is closed.')}</p>
            <button
              type="button"
              className="btn btn-primary btn-wide"
              disabled={busy === 'enable'}
              onClick={() =>
                void run('enable', async () => {
                  setSettings(await push.enable())
                  setState('on')
                })
              }
            >
              {busy === 'enable' ? <Loader2 size={18} className="spin" /> : t('Turn on for this device')}
            </button>
          </div>
        )}

        {state === 'on' && settings && (
          <>
            <div className="notif-list">
              <Row
                icon={<MessageSquareText size={18} />}
                title={t('Replies')}
                hint={t('Hermes finished a task in a chat that is not currently open')}
                on={settings.replies}
                onChange={(v) => toggle('replies', v)}
              />
              <Row
                icon={<ShieldAlert size={18} />}
                title={t('Approvals and clarifications')}
                hint={t('Hermes is waiting for a decision. On Mac you can answer right from the notification')}
                on={settings.prompts}
                onChange={(v) => toggle('prompts', v)}
              />
              <Row
                icon={<CalendarClock size={18} />}
                title={t('Schedule')}
                hint={t('Hermes sent a scheduled task result to the chat')}
                on={settings.jobs}
                onChange={(v) => toggle('jobs', v)}
              />
            </div>
            <div className="notif-actions">
              <button type="button" className="btn" disabled={busy === 'test'} onClick={() => void run('test', async () => { await push.test(); setMsg(t('Sent — check your notifications')) })}>
                {busy === 'test' ? <Loader2 size={16} className="spin" /> : t('Send a test')}
              </button>
              <button
                type="button"
                className="btn btn-danger"
                disabled={busy === 'off'}
                onClick={() =>
                  void run('off', async () => {
                    await push.disable()
                    setSettings(null)
                    setState('off')
                  })
                }
              >
                {t('Turn off')}
              </button>
            </div>
            <p className="notif-foot">{t('These settings apply to this device only.')}</p>
          </>
        )}
        {msg && <div className="notif-msg">{msg}</div>}
    </Sheet>
  )
}
