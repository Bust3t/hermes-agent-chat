// Scheduled jobs in the answer: a "Job name ›" badge above the result and chips for changes Hermes made.
import { AlarmClock, ChevronRight, Send } from 'lucide-react'
import { emit } from '../../bus.ts'
import type { Part } from '../../shared.ts'
import { t } from '../../i18n/index.ts'

/** Open the job over the chat; cmd/ctrl-click and a page with no handler — a plain link. */
function openJob(e: React.MouseEvent, id: string | undefined, href: string) {
  if (e.metaKey || e.ctrlKey) return
  if (id ? emit('job', id) : emit('navigate', href)) e.preventDefault()
}

/** Heading above a message Hermes sent on its own: like in ChatGPT, "Job name ›" leads to the job. */
export function DeliveredBadge({ d }: { d: Extract<Part, { type: 'delivered' }> }) {
  if (d.source !== 'cron') {
    return (
      <div className="msg-delivered">
        <Send size={14} />
        <span>{t('Hermes wrote this on its own')}</span>
      </div>
    )
  }
  const href = d.jobId ? `/jobs/${d.jobId}` : '/jobs'
  return (
    <a
      className="msg-delivered is-job"
      href={href}
      onClick={(e) => openJob(e, d.jobId, href)}
    >
      <span>{d.job || t('Scheduled task')}</span>
      <ChevronRight size={16} />
    </a>
  )
}

// Raw source strings, translated at render time — t() here would freeze the language at import.
const JOB_ACTIONS: Record<string, string> = {
  create: 'Job',
  update: 'Updated',
  pause: 'Paused',
  resume: 'Resumed',
  remove: 'Deleted',
  run: 'Started',
}

/** What Hermes did with scheduled jobs in this answer (the cronjob_manage tool). */
function jobActions(parts: Part[]): { action: string; id: string; name: string }[] {
  const out = new Map<string, { action: string; id: string; name: string }>()
  for (const p of parts) {
    if (p.type !== 'tool' || p.tool !== 'cronjob_manage' || p.status !== 'done') continue
    const raw = `${p.preview}\n${p.result ?? ''}`
    const action = /\bremoved_job\b/.test(raw) ? 'remove' : (/\b(create|update|pause|resume|remove|run)\b/.exec(p.preview)?.[1] ?? (/"job_id"/.test(raw) ? 'create' : ''))
    if (!action) continue
    const id = /"(?:job_id|id)"\s*:\s*"([\w-]{4,})"/.exec(raw)?.[1]
    if (!id) continue
    let name = /"name"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(raw)?.[1] ?? ''
    try {
      name = JSON.parse(`"${name}"`) as string
    } catch {
      /* leave as is */
    }
    out.set(id, { action, id, name: name || t('Scheduled task') })
  }
  return [...out.values()]
}

export function JobChips({ parts }: { parts: Part[] }) {
  const items = jobActions(parts)
  if (!items.length) return null
  return (
    <div className="job-chips">
      {items.map((j) => {
        const body = (
          <>
            <AlarmClock size={16} />
            <span className="job-chip-kind">{t(JOB_ACTIONS[j.action] ?? 'Job')}</span>
            <span className="job-chip-dot">·</span>
            <span className="job-chip-name">{j.name}</span>
          </>
        )
        return j.action === 'remove' ? (
          <span key={j.id} className="job-chip is-removed">
            {body}
          </span>
        ) : (
          <a
            key={j.id}
            className="job-chip"
            href={`/jobs/${j.id}`}
            onClick={(e) => openJob(e, j.id, `/jobs/${j.id}`)}
          >
            {body}
          </a>
        )
      })}
    </div>
  )
}
