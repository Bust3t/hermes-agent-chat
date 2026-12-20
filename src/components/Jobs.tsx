import {
  AlertTriangle,
  CalendarClock,
  ChevronDown,
  ChevronRight,
  FileCode2,
  Loader2,
  MessageSquare,
  MessageSquarePlus,
  Pause,
  Play,
  Plus,
  Repeat,
  Send,
  Trash2,
  Zap,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { api } from '../api.ts'
import { useAutosize } from '../hooks/useAutosize.ts'
import { useJobForm } from '../hooks/useJobForm.ts'
import { useTick } from '../hooks/useTick.ts'
import { t } from '../i18n/index.ts'
import { navigateTo } from '../router.ts'
import { STATUS_LABEL, deliverLabel, describeSchedule, duration, jobStatus, nextRun, plural, relative } from '../schedule.ts'
import type { Job, JobChatInfo, JobRun } from '../shared.ts'
import { Markdown } from './Markdown.tsx'
import { ScheduleEditor } from './ScheduleEditor.tsx'
import { Switch } from './ui/Switch.tsx'
import { TopBar } from './ui/TopBar.tsx'

export type JobsRoute = { kind: 'list' } | { kind: 'job'; id: string } | { kind: 'new' }

type Props = {
  route: JobsRoute
  go: (r: JobsRoute | null) => void
  sidebarOpen: boolean
  openSidebar: () => void
  flash: (e: unknown) => void
}

function StatusPill({ job }: { job: Job }) {
  const s = jobStatus(job)
  return <span className={`pill pill-${s}`}>{t(STATUS_LABEL[s])}</span>
}

// ---------- List ----------

/** Go to the app chat without reloading the page (cmd/ctrl-click — in a new tab). */
function openChat(e: React.MouseEvent, chatId: string) {
  if (e.metaKey || e.ctrlKey) return
  e.preventDefault()
  navigateTo(`/c/${chatId}`)
}

function JobRow({ job, now, onOpen, onToggle, extra }: { job: Job; now: number; onOpen: () => void; onToggle: (on: boolean) => Promise<void>; extra?: ReactNode }) {
  const [busy, setBusy] = useState(false)
  const status = jobStatus(job)
  const toggleable = status !== 'done'
  const isOn = status !== 'paused' && status !== 'done'
  const when =
    status === 'done' ? t('done {when}', { when: relative(job.last_run_at, now) }) : status === 'paused' ? t('paused') : nextRun(job.next_run_at, now)
  return (
    <div className={`job-row is-${status}`}>
      {/* The whole row opens the job (the button's ::after), while the switch and "Open chat" are separate buttons on top. */}
      <button type="button" className="job-row-open" onClick={onOpen}>
      <span className="job-row-icon">
        {status === 'error' ? <AlertTriangle size={16} /> : job.no_agent ? <FileCode2 size={16} /> : job.schedule.kind === 'once' ? <CalendarClock size={16} /> : <Repeat size={16} />}
      </span>
      <span className="job-row-main">
        <span className="job-row-name">{job.name}</span>
        <span className="job-row-sub">
          {describeSchedule(job.schedule)}
          {/* For a one-off job the schedule is already the run time. */}
          {(status !== 'active' || job.schedule.kind !== 'once') && (
            <>
              {' · '}
              <span className={status === 'error' ? 'is-error' : ''}>{status === 'error' ? t('last attempt failed') : when}</span>
            </>
          )}
        </span>
      </span>
      </button>
      {extra}
      {toggleable && (
        <Switch
          on={isOn}
          busy={busy}
          label={isOn ? t('Pause') : t('Resume')}
          onChange={async (v) => {
            setBusy(true)
            await onToggle(v)
            setBusy(false)
          }}
        />
      )}
    </div>
  )
}

/** The chat jobs write to: the latest result and the jobs themselves. */
function ChatCard({ chat, jobs, now, row }: { chat: JobChatInfo; jobs: Job[]; now: number; row: (j: Job) => ReactNode }) {
  return (
    <div className="chat-card">
      <a className="chat-card-head" href={`/c/${chat.id}`} onClick={(e) => openChat(e, chat.id)}>
        <span className="chat-card-icon">
          <MessageSquare size={18} />
        </span>
        <span className="chat-card-title">{chat.title}</span>
        {chat.last && <span className="chat-card-time">{relative(new Date(chat.last.at).toISOString(), now)}</span>}
        <ChevronRight size={18} className="chat-card-go" />
      </a>
      <a className="chat-card-last" href={`/c/${chat.id}`} onClick={(e) => openChat(e, chat.id)}>
        {chat.last ? chat.last.text : t('Nothing sent yet — the first message arrives after the job runs.')}
      </a>
      <div className="job-rows">{jobs.map(row)}</div>
    </div>
  )
}

/** Collapsible group (service, completed). */
function Fold({ title, hint, count, children }: { title: string; hint: string; count: number; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <section className={`jobs-section jobs-fold ${open ? 'is-open' : ''}`}>
      <button type="button" className="jobs-fold-head" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <span>
          <b>{title}</b> · {count}
        </span>
        <span className="jobs-fold-hint">{hint}</span>
        <ChevronDown size={18} className="jobs-fold-chevron" />
      </button>
      {open && <div className="job-list">{children}</div>}
    </section>
  )
}

const nextAt = (j: Job) => (j.next_run_at ? new Date(j.next_run_at).getTime() : Infinity)
const byNext = (a: Job, b: Job) => Number(jobStatus(a) === 'paused') - Number(jobStatus(b) === 'paused') || nextAt(a) - nextAt(b)

function JobsList({ go, sidebarOpen, openSidebar, flash }: Props) {
  const [jobs, setJobs] = useState<Job[] | null>(null)
  const [chats, setChats] = useState<JobChatInfo[]>([])
  const [moving, setMoving] = useState<string | null>(null)
  const [notice, setNotice] = useState('')
  const now = useTick()
  const load = useCallback(
    () =>
      Promise.all([api.jobChats().then(setChats), api.jobs().then(setJobs)]).catch(flash),
    [flash],
  )
  useEffect(() => {
    void load()
    const timer = setInterval(() => void load(), 60_000)
    return () => clearInterval(timer)
  }, [load])

  const groups = useMemo(() => {
    const chatIds = new Set(chats.map((c) => c.id))
    const byChat = new Map<string, Job[]>()
    const elsewhere = new Map<string, Job[]>()
    const service: Job[] = []
    const done: Job[] = []
    let active = 0
    let paused = 0
    for (const j of jobs ?? []) {
      const s = jobStatus(j)
      if (s === 'done') {
        done.push(j)
        continue
      }
      if (s === 'paused') paused++
      else active++
      if (j.chatId && chatIds.has(j.chatId)) byChat.set(j.chatId, [...(byChat.get(j.chatId) ?? []), j])
      else if (j.no_agent || (j.deliver || 'local') === 'local') service.push(j)
      else {
        const label = deliverLabel(j)
        elsewhere.set(label, [...(elsewhere.get(label) ?? []), j])
      }
    }
    for (const list of [...byChat.values(), ...elsewhere.values(), service]) list.sort(byNext)
    done.sort((a, b) => (b.last_run_at ?? '').localeCompare(a.last_run_at ?? ''))
    return { byChat, elsewhere: [...elsewhere.entries()], service, done, active, paused }
  }, [jobs, chats])

  const toggle = async (job: Job, on: boolean) => {
    try {
      const updated = await api.jobAction(job.id, on ? 'resume' : 'pause')
      setJobs((list) => list?.map((j) => (j.id === job.id ? { ...j, ...updated } : j)) ?? null)
    } catch (e) {
      flash(e)
    }
  }

  /** Move the job to a separate chat: after that it writes there, not to Telegram. */
  const moveToChat = async (job: Job) => {
    setMoving(job.id)
    try {
      await api.updateJob(job.id, { deliver: 'webchat:new' })
      await load()
      setNotice(t('«{name}» now writes to a separate chat', { name: job.name }))
      setTimeout(() => setNotice(''), 3000)
    } catch (e) {
      flash(e)
    } finally {
      setMoving(null)
    }
  }

  const row = (j: Job, extra?: ReactNode) => (
    <JobRow key={j.id} job={j} now={now} onOpen={() => go({ kind: 'job', id: j.id })} onToggle={(on) => toggle(j, on)} extra={extra} />
  )
  const moveButton = (j: Job) => (
    <button
      type="button"
      className="job-move"
      disabled={moving != null}
      title={t('Results will arrive in a separate chat instead of the current destination')}
      onClick={(e) => {
        e.stopPropagation()
        void moveToChat(j)
      }}
    >
      {moving === j.id ? <Loader2 size={14} className="spin" /> : <MessageSquarePlus size={14} />}
      <span>{t('To chat')}</span>
    </button>
  )

  const soonest = (jobs ?? []).filter((j) => jobStatus(j) === 'active' && j.next_run_at).sort(byNext)[0]
  const chatCards = chats.filter((c) => groups.byChat.has(c.id))
  return (
    <>
      <TopBar
        title={t('Schedule')}
        sidebarOpen={sidebarOpen}
        openSidebar={openSidebar}
        right={
          <button type="button" className="icon-btn only-wide" aria-label={t('New job')} title={t('New job')} onClick={() => go({ kind: 'new' })}>
            <Plus size={22} />
          </button>
        }
      />
      <div className="jobs-scroll">
        <div className="jobs-inner">
          <div className="jobs-hero">
            <h1>{t('Schedule')}</h1>
            <p>
              {jobs == null
                ? t('Loading Hermes jobs…')
                : jobs.length === 0
                  ? t('Jobs that Hermes runs on its own, on a schedule.')
                  : `${t('{n} active', { n: groups.active })}${groups.paused ? ` · ${t('{n} paused', { n: groups.paused })}` : ''}${soonest ? ` · ${t('next {when}', { when: nextRun(soonest.next_run_at, now) })}` : ''}`}
            </p>
          </div>
          {jobs == null && (
            <div className="jobs-loading">
              <Loader2 size={22} className="spin" />
            </div>
          )}
          {jobs?.length === 0 && (
            <div className="jobs-empty">
              <div className="jobs-empty-icon">
                <CalendarClock size={30} />
              </div>
              <p>{t('No jobs yet. Ask Hermes in any chat to remind, check or collect something regularly — or create one here.')}</p>
              <button type="button" className="btn btn-primary" onClick={() => go({ kind: 'new' })}>
                <Plus size={16} /> {t('New job')}
              </button>
            </div>
          )}
          {jobs != null && jobs.length > 0 && (
            <section className="jobs-section">
              <h2>{t('Chats')}</h2>
              {chatCards.length ? (
                <div className="jobs-grid">
                  {chatCards.map((c) => (
                    <ChatCard key={c.id} chat={c} jobs={groups.byChat.get(c.id)!} now={now} row={(j) => row(j)} />
                  ))}
                </div>
              ) : (
                <div className="jobs-tip">
                  <MessageSquare size={20} />
                  <p>
                    {t('A job can write to a separate chat: results collect in one conversation, where you can ask about them and change or disable the job in words. Tap «To chat» next to a job below, or create a new one.')}
                  </p>
                </div>
              )}
            </section>
          )}
          {groups.elsewhere.map(([label, list]) => (
            <section key={label} className="jobs-section">
              <h2>{label}</h2>
              <div className="job-list">{list.map((j) => row(j, moveButton(j)))}</div>
            </section>
          ))}
          {groups.service.length > 0 && (
            <Fold title={t('Service')} hint={t('scripts and jobs without notifications')} count={groups.service.length}>
              {groups.service.map((j) => row(j))}
            </Fold>
          )}
          {groups.done.length > 0 && (
            <Fold title={t('Completed')} hint={t('one-offs that already ran')} count={groups.done.length}>
              {groups.done.map((j) => row(j))}
            </Fold>
          )}
        </div>
      </div>
      <button type="button" className="fab only-narrow" onClick={() => go({ kind: 'new' })} aria-label={t('New job')}>
        <Plus size={24} />
      </button>
      {notice && <div className="toast toast-ok">{notice}</div>}
    </>
  )
}

// ---------- Job ----------

function RunRow({ run, now }: { run: JobRun; now: number }) {
  const [open, setOpen] = useState(false)
  const [output, setOutput] = useState<string | null>(null)
  const [error, setError] = useState('')
  const ok = !run.endReason || /complete|ok|success/i.test(run.endReason)
  useEffect(() => {
    if (!open || output != null) return
    api
      .runOutput(run.sessionId)
      .then((r) => setOutput(r.output))
      .catch((e: Error) => setError(e.message))
  }, [open, output, run.sessionId])
  return (
    <div className={`run ${open ? 'is-open' : ''}`}>
      <button type="button" className="run-head" onClick={() => setOpen((o) => !o)}>
        <span className={`run-dot ${run.endedAt ? (ok ? 'is-ok' : 'is-bad') : 'is-live'}`} />
        <span className="run-when">{relative(run.startedAt, now)}</span>
        <span className="run-meta">
          {run.endedAt ? duration(run.endedAt - run.startedAt) : t('running')}
          {run.tools ? ` · ${run.tools} ${plural(run.tools, t('action'), t('actions'), t('actions'))}` : ''}
        </span>
        <ChevronDown size={16} className="run-chevron" />
      </button>
      {open && (
        <div className="run-body">
          {error ? (
            <div className="msg-error">{error}</div>
          ) : output == null ? (
            <Loader2 size={18} className="spin" />
          ) : output ? (
            <Markdown text={output} />
          ) : (
            <span className="muted">{t('No text result.')}</span>
          )}
        </div>
      )}
    </div>
  )
}

function JobPage({ route, go, sidebarOpen, openSidebar, flash }: Props) {
  const id = route.kind === 'job' ? route.id : null
  const toList = useCallback(() => go({ kind: 'list' }), [go])
  const { job, form, setForm, reset, dirty, invalid, busy, notice, show, save, act, remove } = useJobForm(id, { flash, onMissing: toList })
  const [runs, setRuns] = useState<JobRun[] | null>(null)
  const [chats, setChats] = useState<JobChatInfo[]>([])
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [confirmLeave, setConfirmLeave] = useState(false)
  const area = useRef<HTMLTextAreaElement>(null)
  const now = useTick()
  useAutosize(area, form.prompt, 360)

  // Chats with jobs: to show "Chat «name»" among delivery options. Re-read when the connection changed.
  useEffect(() => {
    api.jobChats().then(setChats).catch(() => {})
  }, [job?.chatId])
  const loadRuns = useCallback(() => {
    if (id) api.jobRuns(id).then(setRuns).catch(() => setRuns([]))
  }, [id])
  useEffect(loadRuns, [loadRuns])

  const status = job ? jobStatus(job) : 'active'
  /** Back to the list; unsaved changes — ask first. */
  const back = () => (dirty ? setConfirmLeave(true) : toList())

  const onSave = async () => {
    const r = await save()
    if (r && !job) go({ kind: 'job', id: r.id })
  }
  const onAct = async (action: 'pause' | 'resume' | 'run') => {
    if (!(await act(action)) || action !== 'run') return
    show(t('Started — the result goes wherever the job delivers'), 4000)
    setTimeout(loadRuns, 4000)
  }
  const onRemove = async () => {
    if (await remove()) toList()
  }

  if (id && !job) {
    return (
      <>
        <TopBar title={t('Task')} back={toList} sidebarOpen={sidebarOpen} openSidebar={openSidebar} />
        <div className="jobs-loading">
          <Loader2 size={22} className="spin" />
        </div>
      </>
    )
  }

  const linked = job?.chatId ? chats.find((c) => c.id === job.chatId) : undefined
  const deliverOptions = [
    ...(linked && job ? [{ v: job.deliver, label: t('Chat «{title}»', { title: linked.title }) }] : []),
    { v: 'webchat:new', label: linked ? t('New chat') : t('Separate chat') },
    { v: 'telegram', label: 'Telegram' },
    ...(job?.origin?.platform && !['telegram', 'api_server', 'local'].includes(job.origin.platform) ? [{ v: 'origin', label: deliverLabel({ deliver: 'origin', origin: job.origin }) }] : []),
    { v: 'local', label: t('Save only') },
  ]
  if (!deliverOptions.some((o) => o.v === form.deliver)) deliverOptions.unshift({ v: form.deliver, label: deliverLabel({ deliver: form.deliver, origin: job?.origin ?? null }) })

  return (
    <>
      <TopBar title={job ? t('Task') : t('New job')} back={back} sidebarOpen={sidebarOpen} openSidebar={openSidebar} />
      <div className="jobs-scroll">
        <div className="jobs-inner job-page">
          {job && (
            <div className="job-hero">
              <div className="job-hero-row">
                <StatusPill job={job} />
                {job.no_agent && (
                  <span className="job-tag">
                    <FileCode2 size={12} /> {t('script')} {job.script}
                  </span>
                )}
              </div>
              <h1>{job.name}</h1>
              <div className="job-hero-next">
                {status === 'paused' ? (
                  t('Paused')
                ) : status === 'done' ? (
                  t('Done {when}', { when: relative(job.last_run_at, now) })
                ) : (
                  <>
                    {t('Next run')} <b>{nextRun(job.next_run_at, now)}</b>
                  </>
                )}
              </div>
              <div className="job-actions">
                <button type="button" className="job-action" disabled={!!busy} onClick={() => void onAct('run')}>
                  <span>{busy === 'run' ? <Loader2 size={20} className="spin" /> : <Zap size={20} />}</span>
                  {t('Run')}
                </button>
                {status !== 'done' && (
                  <button type="button" className="job-action" disabled={!!busy} onClick={() => void onAct(status === 'paused' ? 'resume' : 'pause')}>
                    <span>{status === 'paused' ? <Play size={20} /> : <Pause size={20} />}</span>
                    {status === 'paused' ? t('Resume') : t('Pause')}
                  </button>
                )}
                {job.chatId && (
                  <a
                    className="job-action"
                    href={`/c/${job.chatId}`}
                    onClick={(e) => openChat(e, job.chatId!)}
                  >
                    <span>
                      <MessageSquare size={20} />
                    </span>
                    {t('Chat')}
                  </a>
                )}
                <button type="button" className="job-action is-danger" disabled={!!busy} onClick={() => setConfirmDelete(true)}>
                  <span>
                    <Trash2 size={20} />
                  </span>
                  {t('Delete')}
                </button>
              </div>
              {confirmDelete && (
                <div className="confirm">
                  <span>{t('Delete the job «{name}» permanently?', { name: job.name })}</span>
                  <div>
                    <button type="button" className="btn" onClick={() => setConfirmDelete(false)}>
                      {t('Cancel')}
                    </button>
                    <button type="button" className="btn btn-danger-solid" disabled={busy === 'delete'} onClick={() => void onRemove()}>
                      {busy === 'delete' ? <Loader2 size={16} className="spin" /> : t('Delete')}
                    </button>
                  </div>
                </div>
              )}
              {(job.last_error || job.last_delivery_error) && status !== 'done' && (
                <div className="msg-error">
                  <AlertTriangle size={16} />
                  <span>{job.last_error || t('Could not deliver: {error}', { error: job.last_delivery_error ?? '' })}</span>
                </div>
              )}
            </div>
          )}

          <div className="form-card">
            <label className="field">
              <span className="field-label">{t('Name')}</span>
              <input value={form.name} placeholder={t('For example, morning digest')} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </label>
            <label className="field">
              <span className="field-label">{job?.no_agent ? t('Description') : t('What to do')}</span>
              <textarea
                ref={area}
                rows={4}
                value={form.prompt}
                placeholder={t('What Hermes should do each time. Write it like in a chat: "Collect the main AI news of the day and summarize it briefly".')}
                onChange={(e) => setForm({ ...form, prompt: e.target.value })}
              />
              {job?.no_agent && <span className="field-hint">{t('This job runs a script without an agent; the text only describes it.')}</span>}
            </label>
          </div>

          <div className="form-card">
            <span className="field-label">{t('When')}</span>
            <ScheduleEditor value={form.draft} onChange={(draft) => setForm({ ...form, draft })} />
          </div>

          <div className="form-card">
            <span className="field-label">
              <Send size={13} /> {t('Where to send the result')}
            </span>
            <div className="seg seg-wide">
              {deliverOptions.map((o) => (
                <button key={o.v} type="button" aria-pressed={form.deliver === o.v} className={form.deliver === o.v ? 'is-on' : ''} onClick={() => setForm({ ...form, deliver: o.v })}>
                  {o.label}
                </button>
              ))}
            </div>
            {form.deliver === 'webchat:new' && (
              <span className="field-hint">
                {t("{after}, a chat «{name}» appears in the «Jobs» group. Results arrive there, and you can ask to change or disable the job from there.", { after: job ? t('After saving') : t('After creation'), name: form.name.trim() || t('Task') })}
              </span>
            )}
            {form.draft.mode !== 'once' && (
              <div className="field-inline repeat-row">
                <span>{t('Repeats')}</span>
                <div className="seg seg-small">
                  <button type="button" aria-pressed={form.repeat == null} className={form.repeat == null ? 'is-on' : ''} onClick={() => setForm({ ...form, repeat: null })}>
                    {t('No limit')}
                  </button>
                  <button type="button" aria-pressed={form.repeat != null} className={form.repeat != null ? 'is-on' : ''} onClick={() => setForm({ ...form, repeat: form.repeat ?? 10 })}>
                    {t('Limit')}
                  </button>
                </div>
                {form.repeat != null && (
                  <input type="number" inputMode="numeric" min={1} value={form.repeat} onChange={(e) => setForm({ ...form, repeat: Math.max(1, Number(e.target.value) || 1) })} />
                )}
              </div>
            )}
            {job && job.repeat.completed > 0 && <span className="field-hint">{t('Times run: {n}', { n: job.repeat.completed })}</span>}
          </div>

          {job && (
            <section className="runs">
              <h2>{t('Run history')}</h2>
              {runs == null ? (
                <Loader2 size={18} className="spin" />
              ) : runs.length === 0 ? (
                <p className="muted">{job.no_agent ? t('The script does not keep history in Hermes.') : t('Has not run yet.')}</p>
              ) : (
                runs.map((r) => <RunRow key={r.sessionId} run={r} now={now} />)
              )}
            </section>
          )}
        </div>
      </div>

      {!confirmLeave && (dirty || !job) && (
        <div className="save-bar">
          {invalid && (dirty || form.name) ? <span className="save-hint">{invalid}</span> : <span className="save-hint">{job ? t('Unsaved changes') : t('New job')}</span>}
          {job && (
            <button type="button" className="btn" onClick={reset}>
              {t('Cancel')}
            </button>
          )}
          <button type="button" className="btn btn-primary" disabled={!!invalid || busy === 'save'} onClick={() => void onSave()}>
            {busy === 'save' ? <Loader2 size={16} className="spin" /> : job ? t('Save') : t('Create')}
          </button>
        </div>
      )}
      {confirmLeave && (
        <div className="save-bar is-warn">
          <span className="save-hint">{t('Changes are unsaved. Leave without saving?')}</span>
          <button type="button" className="btn" onClick={() => setConfirmLeave(false)}>
            {t('Stay')}
          </button>
          <button type="button" className="btn btn-danger-solid" onClick={toList}>
            {t('Don\'t save')}
          </button>
        </div>
      )}
      {notice && <div className="toast toast-ok">{notice}</div>}
    </>
  )
}

export function JobsView(props: Props) {
  return <div className="jobs-view">{props.route.kind === 'list' ? <JobsList {...props} /> : <JobPage key={props.route.kind === 'job' ? props.route.id : 'new'} {...props} />}</div>
}
