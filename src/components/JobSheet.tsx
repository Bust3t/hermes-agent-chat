import { Bell, BellOff, CalendarClock, ChevronRight, Loader2, Pause, Play, Repeat, Trash2, Zap } from 'lucide-react'
import { useRef, useState } from 'react'
import { api } from '../api.ts'
import { emit } from '../bus.ts'
import { useAutosize } from '../hooks/useAutosize.ts'
import { useJobForm } from '../hooks/useJobForm.ts'
import { useTick } from '../hooks/useTick.ts'
import { t } from '../i18n/index.ts'
import { describeSchedule, jobStatus, nextRun, relative } from '../schedule.ts'
import type { Chat } from '../shared.ts'
import { ScheduleEditor } from './ScheduleEditor.tsx'
import { Sheet } from './ui/Sheet.tsx'
import { Switch } from './ui/Switch.tsx'

/** Open job settings from anywhere in the chat (bar, badge above the result, chips). */
export const openJob = (id: string) => void emit('job', id)

/** Bar under the chat title of a job chat: when it runs and whether it is paused. */
export function JobBar({ chat }: { chat: Chat }) {
  const now = useTick()
  if (!chat.jobs?.length) return null
  return (
    <div className="job-bar">
      {chat.jobs.map((j) => (
        <button key={j.id} type="button" className={`job-bar-item ${j.enabled ? '' : 'is-paused'}`} onClick={() => openJob(j.id)} title={j.name}>
          {j.spec?.kind === 'once' ? <CalendarClock size={16} /> : <Repeat size={16} />}
          <span className="job-bar-text">
            <b>{j.spec ? describeSchedule(j.spec) : j.schedule || t('On schedule')}</b>
            {j.enabled ? (j.spec?.kind === 'once' ? '' : ` · ${t('next {when}', { when: nextRun(j.nextRunAt, now) })}`) : t(' · paused')}
          </span>
          {chat.muted && <BellOff size={15} className="job-bar-muted" aria-label={t('Muted')} />}
          <ChevronRight size={16} className="job-bar-go" />
        </button>
      ))}
    </div>
  )
}

/** Job settings right from the chat: time, pause, notifications, what it does. */
export function JobSheet({ id, chat, onClose, flash }: { id: string; chat: Chat | null; onClose: () => void; flash: (e: unknown) => void }) {
  const { job, form, setForm, reset, dirty, invalid, busy, notice, show, run, save, act, remove } = useJobForm(id, { flash, onMissing: onClose })
  const [confirm, setConfirm] = useState(false)
  const [confirmClose, setConfirmClose] = useState(false)
  const area = useRef<HTMLTextAreaElement>(null)
  useAutosize(area, form.prompt, 240)

  /** Close; unsaved changes — ask first. */
  const close = () => (dirty ? setConfirmClose(true) : onClose())
  const status = job ? jobStatus(job) : 'active'

  const onAct = async (action: 'pause' | 'resume' | 'run') => {
    if (await act(action)) show(action === 'run' ? t('Started — the result will arrive in this chat') : action === 'pause' ? t('Job paused') : t('Job resumed'))
  }
  const mute = (muted: boolean) => run('mute', async () => chat && api.patchChat(chat.id, { muted }))
  const onRemove = async () => {
    if (await remove()) onClose()
  }

  return (
    <Sheet title={job?.name ?? t('Task')} label={t('Scheduled task')} className="job-sheet" onClose={close}>
      {!job ? (
        <div className="jobs-loading">
          <Loader2 size={22} className="spin" />
        </div>
      ) : (
        <>
          <p className="sheet-lead">
            {status === 'paused'
              ? t('Paused — it will not run until you resume it.')
              : status === 'done'
                ? t('Done {when}.', { when: relative(job.last_run_at, Date.now()) })
                : t('Next run {when}.', { when: nextRun(job.next_run_at) })}
            {job.last_run_at && status !== 'done' ? t(' Last {when}.', { when: relative(job.last_run_at) }) : ''}
          </p>

          <div className="job-sheet-actions">
            {status !== 'done' && (
              <button type="button" className="btn" disabled={!!busy} onClick={() => void onAct(status === 'paused' ? 'resume' : 'pause')}>
                {busy === 'pause' || busy === 'resume' ? <Loader2 size={16} className="spin" /> : status === 'paused' ? <Play size={16} /> : <Pause size={16} />}
                {status === 'paused' ? t('Resume') : t('Pause')}
              </button>
            )}
            <button type="button" className="btn" disabled={!!busy} onClick={() => void onAct('run')}>
              {busy === 'run' ? <Loader2 size={16} className="spin" /> : <Zap size={16} />}
              {t('Run')}
            </button>
          </div>

          {chat && (
            <div className="job-sheet-row">
              {chat.muted ? <BellOff size={18} /> : <Bell size={18} />}
              <span>
                <b>{t('Notifications')}</b>
                <small>{chat.muted ? t('Results appear quietly in the chat') : t('A push when the result arrives')}</small>
              </span>
              <Switch on={!chat.muted} busy={busy === 'mute'} label={t('Notifications')} onChange={(v) => void mute(!v)} />
            </div>
          )}

          <div className="form-card">
            <span className="field-label">{t('When')}</span>
            <ScheduleEditor value={form.draft} onChange={(draft) => setForm({ ...form, draft })} />
          </div>

          <div className="form-card">
            <label className="field">
              <span className="field-label">{t('Name')}</span>
              <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </label>
            <label className="field">
              <span className="field-label">{job.no_agent ? t('Description') : t('What it does')}</span>
              <textarea ref={area} rows={3} value={form.prompt} onChange={(e) => setForm({ ...form, prompt: e.target.value })} />
            </label>
            {job.repeat.completed > 0 && <span className="field-hint">{t('Times run: {n}', { n: job.repeat.completed })}</span>}
          </div>

          {confirm ? (
            <div className="confirm">
              <span>{t('Delete the job «{name}»? The chat stays.', { name: job.name })}</span>
              <div>
                <button type="button" className="btn" onClick={() => setConfirm(false)}>
                  {t('Cancel')}
                </button>
                <button type="button" className="btn btn-danger-solid" disabled={busy === 'delete'} onClick={() => void onRemove()}>
                  {busy === 'delete' ? <Loader2 size={16} className="spin" /> : t('Delete')}
                </button>
              </div>
            </div>
          ) : (
            <button type="button" className="job-sheet-delete" onClick={() => setConfirm(true)}>
              <Trash2 size={16} /> {t('Delete job')}
            </button>
          )}

          {confirmClose ? (
            <div className="job-sheet-save is-warn">
              <span className="save-hint">{t('Changes are unsaved. Close without saving?')}</span>
              <button type="button" className="btn" onClick={() => setConfirmClose(false)}>
                {t('Stay')}
              </button>
              <button type="button" className="btn btn-danger-solid" onClick={onClose}>
                {t('Don\'t save')}
              </button>
            </div>
          ) : (
            dirty && (
              <div className="job-sheet-save">
                <span className="save-hint">{invalid || t('Unsaved changes')}</span>
                <button type="button" className="btn" onClick={reset}>
                  {t('Cancel')}
                </button>
                <button type="button" className="btn btn-primary" disabled={!!invalid || busy === 'save'} onClick={() => void save()}>
                  {busy === 'save' ? <Loader2 size={16} className="spin" /> : t('Save')}
                </button>
              </div>
            )
          )}
          {notice && <div className="toast toast-ok">{notice}</div>}
        </>
      )}
    </Sheet>
  )
}
