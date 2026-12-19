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
    <Sheet title={t('Сповіщення')} onClose={onClose}>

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
            <p>{t('На iPhone сповіщення працюють лише в застосунку з Початкового екрана. Це займе пів хвилини:')}</p>
            <ol className="steps">
              <li>
                <span className="step-n">1</span>
                <span>
                  {t('Натисни')} <Share size={16} className="inline-icon" /> <b>{t('Поділитися')}</b> {t('внизу Safari')}
                </span>
              </li>
              <li>
                <span className="step-n">2</span>
                <span>
                  {t('Обери')} <SquarePlus size={16} className="inline-icon" /> <b>{t('На Початковий екран')}</b>
                </span>
              </li>
              <li>
                <span className="step-n">3</span>
                <span>
                  {t('Відкрий')} <b>Hermes</b> {t('з іконки й увімкни сповіщення тут')}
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
            <p>{t('Цей браузер не підтримує веб-сповіщення.')}</p>
          </div>
        )}

        {state === 'denied' && (
          <div className="notif-hero">
            <div className="notif-badge is-muted">
              <BellOff size={28} />
            </div>
            <p>
              {t('Сповіщення заборонені для цього сайту. Дозволь їх у налаштуваннях')}{' '}
              {push.isIOS() ? t('iPhone: Параметри → Сповіщення → Hermes') : t('браузера (значок замка біля адреси)')} {t('і відкрий це вікно знову.')}
            </p>
          </div>
        )}

        {state === 'off' && (
          <div className="notif-hero">
            <div className="notif-badge">
              <Bell size={28} />
            </div>
            <p>{t('Дізнавайся, коли Hermes закінчив задачу або чекає на твій дозвіл, навіть коли чат закритий.')}</p>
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
              {busy === 'enable' ? <Loader2 size={18} className="spin" /> : t('Увімкнути на цьому пристрої')}
            </button>
          </div>
        )}

        {state === 'on' && settings && (
          <>
            <div className="notif-list">
              <Row
                icon={<MessageSquareText size={18} />}
                title={t('Відповіді')}
                hint={t('Hermes закінчив задачу в чаті, який зараз не відкритий')}
                on={settings.replies}
                onChange={(v) => toggle('replies', v)}
              />
              <Row
                icon={<ShieldAlert size={18} />}
                title={t('Дозволи й уточнення')}
                hint={t('Hermes чекає на рішення. На Mac можна відповісти просто зі сповіщення')}
                on={settings.prompts}
                onChange={(v) => toggle('prompts', v)}
              />
              <Row
                icon={<CalendarClock size={18} />}
                title={t('Розклад')}
                hint={t('Hermes надіслав у чат результат задачі за розкладом')}
                on={settings.jobs}
                onChange={(v) => toggle('jobs', v)}
              />
            </div>
            <div className="notif-actions">
              <button type="button" className="btn" disabled={busy === 'test'} onClick={() => void run('test', async () => { await push.test(); setMsg(t('Надіслано — перевір сповіщення')) })}>
                {busy === 'test' ? <Loader2 size={16} className="spin" /> : t('Надіслати тестове')}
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
                {t('Вимкнути')}
              </button>
            </div>
            <p className="notif-foot">{t('Налаштування діють лише для цього пристрою.')}</p>
          </>
        )}
        {msg && <div className="notif-msg">{msg}</div>}
    </Sheet>
  )
}
