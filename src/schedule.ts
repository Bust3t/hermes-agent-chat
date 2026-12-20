// Schedule of cron tasks: description in human language, editing and relative time.
import type { Job, JobSchedule } from './shared.ts'
import { currentLang, t } from './i18n/index.ts'

export const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const
const EVERY_DAY = ['Every Monday', 'Every Tuesday', 'Every Wednesday', 'Every Thursday', 'Every Friday', 'Every Saturday', 'Every Sunday']
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

/** cron: 0 = Sunday (7 as well), here index 0 = Monday. */
const cronDayToIdx = (d: number) => (d + 6) % 7
const idxToCronDay = (i: number) => (i + 1) % 7

const pad = (n: number) => String(n).padStart(2, '0')
const hhmm = (h: number, m: number) => `${pad(h)}:${pad(m)}`

export type Draft =
  | { mode: 'daily'; time: string }
  | { mode: 'weekdays'; time: string }
  | { mode: 'days'; time: string; days: number[] }
  | { mode: 'interval'; every: number; unit: 'm' | 'h' | 'd' }
  | { mode: 'once'; at: string }
  | { mode: 'cron'; expr: string }

export const MODES: { mode: Draft['mode']; label: string }[] = [
  { mode: 'daily', label: 'Daily' },
  { mode: 'weekdays', label: 'Weekdays' },
  { mode: 'days', label: 'Days of week' },
  { mode: 'interval', label: 'Interval' },
  { mode: 'once', label: 'Once' },
  { mode: 'cron', label: 'Cron' },
]

function parseDays(field: string): number[] | null {
  const out = new Set<number>()
  for (const part of field.split(',')) {
    const range = /^(\d)-(\d)$/.exec(part)
    if (range) {
      for (let d = Number(range[1]); d <= Number(range[2]); d++) out.add(cronDayToIdx(d % 7))
    } else if (/^\d$/.test(part)) out.add(cronDayToIdx(Number(part) % 7))
    else return null
  }
  return [...out].sort((a, b) => a - b)
}

function simpleCron(expr: string): { m: number; h: number; days: number[] | 'all' } | null {
  const f = expr.trim().split(/\s+/)
  if (f.length !== 5 || !/^\d+$/.test(f[0]!) || !/^\d+$/.test(f[1]!) || f[2] !== '*' || f[3] !== '*') return null
  const days = f[4] === '*' ? 'all' : parseDays(f[4]!)
  return days ? { m: Number(f[0]), h: Number(f[1]), days } : null
}

function localInput(d: Date) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export function toDraft(s: JobSchedule | undefined): Draft {
  if (!s) return { mode: 'daily', time: '09:00' }
  if (s.kind === 'interval') {
    const m = s.minutes
    if (m % 1440 === 0) return { mode: 'interval', every: m / 1440, unit: 'd' }
    if (m % 60 === 0) return { mode: 'interval', every: m / 60, unit: 'h' }
    return { mode: 'interval', every: m, unit: 'm' }
  }
  if (s.kind === 'once') return { mode: 'once', at: localInput(new Date(s.run_at)) }
  const c = simpleCron(s.expr)
  if (!c) return { mode: 'cron', expr: s.expr }
  const time = hhmm(c.h, c.m)
  if (c.days === 'all' || c.days.length === 7) return { mode: 'daily', time }
  if (c.days.join() === '0,1,2,3,4') return { mode: 'weekdays', time }
  return { mode: 'days', time, days: c.days }
}

/** A schedule string in the format Hermes understands (cron, `every Nm`, ISO time). */
export function fromDraft(d: Draft): string {
  const [h, m] = 'time' in d ? d.time.split(':').map(Number) : [0, 0]
  switch (d.mode) {
    case 'daily':
      return `${m} ${h} * * *`
    case 'weekdays':
      return `${m} ${h} * * 1-5`
    case 'days':
      return `${m} ${h} * * ${d.days.map(idxToCronDay).sort((a, b) => a - b).join(',')}`
    case 'interval':
      return `every ${Math.max(1, Math.round(d.every)) * (d.unit === 'd' ? 1440 : d.unit === 'h' ? 60 : 1)}m`
    case 'once': {
      const date = new Date(d.at)
      const off = -date.getTimezoneOffset()
      const sign = off >= 0 ? '+' : '-'
      return `${d.at}:00${sign}${pad(Math.floor(Math.abs(off) / 60))}:${pad(Math.abs(off) % 60)}`
    }
    case 'cron':
      return d.expr.trim()
  }
}

export function draftValid(d: Draft): string | null {
  if ('time' in d && !/^\d{2}:\d{2}$/.test(d.time)) return t('Enter a time')
  if (d.mode === 'days' && !d.days.length) return t('Pick at least one day')
  if (d.mode === 'interval' && !(d.every >= 1)) return t('Interval must be greater than zero')
  if (d.mode === 'once' && !(new Date(d.at).getTime() > Date.now())) return t('Pick a time in the future')
  if (d.mode === 'cron' && d.expr.trim().split(/\s+/).length < 5) return t('A cron expression has 5 fields')
  return null
}

function describeDays(days: number[]) {
  if (days.length === 1) return t(EVERY_DAY[days[0]!]!)
  if (days.join() === '0,1,2,3,4') return t('On weekdays')
  if (days.join() === '5,6') return t('On weekends')
  return days.map((d) => t(DAYS[d]!)).join(', ')
}

function describeCron(expr: string): string {
  const c = simpleCron(expr)
  if (c) {
    const at = t('at {time}', { time: hhmm(c.h, c.m) })
    if (c.days === 'all' || c.days.length === 7) return t('Daily {at}', { at })
    return `${describeDays(c.days)} ${at}`
  }
  // "0 8-16 * * 3" → every Wednesday, hourly from 08:00 to 16:00
  const f = expr.trim().split(/\s+/)
  const range = f.length === 5 ? /^(\d+)-(\d+)$/.exec(f[1]!) : null
  if (range && /^\d+$/.test(f[0]!) && f[2] === '*' && f[3] === '*') {
    const days = f[4] === '*' ? null : parseDays(f[4]!)
    const span = t('hourly from {from} to {to}', { from: hhmm(Number(range[1]), Number(f[0])), to: hhmm(Number(range[2]), Number(f[0])) })
    return days ? `${describeDays(days)} ${span}` : span[0]!.toUpperCase() + span.slice(1)
  }
  if (f.length === 5 && /^\*\/(\d+)$/.test(f[0]!) && f.slice(1).every((x) => x === '*')) return t('Every {n} min', { n: f[0]!.slice(2) })
  return `Cron: ${expr}`
}

/** Ukrainian plural: 1 day, 2 days, 5 days, 21 days. */
export function plural(n: number, one: string, few: string, many: string) {
  const m10 = n % 10
  const m100 = n % 100
  if (m10 === 1 && m100 !== 11) return one
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few
  return many
}

export function describeSchedule(s: JobSchedule): string {
  if (s.kind === 'interval') {
    const m = s.minutes
    if (m === 60) return t('Hourly')
    if (m === 1440) return t('Daily')
    if (m % 1440 === 0) return t('Every {n} {form}', { n: m / 1440, form: plural(m / 1440, t('day'), t('days'), t('days')) })
    if (m % 60 === 0) return t('Every {n} hours', { n: m / 60 })
    return t('Every {n} min', { n: m })
  }
  if (s.kind === 'once') return t('Once · {when}', { when: formatDate(new Date(s.run_at), true) })
  return describeCron(s.expr)
}

export function describeDraft(d: Draft): string {
  const err = draftValid(d)
  if (err) return err
  const s = fromDraft(d)
  if (d.mode === 'interval') return describeSchedule({ kind: 'interval', minutes: Number(s.match(/\d+/)![0]) })
  if (d.mode === 'once') return describeSchedule({ kind: 'once', run_at: d.at })
  return describeCron(s)
}

export function formatDate(d: Date, withYear = false) {
  const now = new Date()
  const year = withYear || d.getFullYear() !== now.getFullYear() ? ` ${d.getFullYear()}` : ''
  return `${d.getDate()} ${t(MONTHS[d.getMonth()])}${year}, ${hhmm(d.getHours(), d.getMinutes())}`
}

function dayDiff(a: Date, b: Date) {
  const x = new Date(a.getFullYear(), a.getMonth(), a.getDate()).getTime()
  const y = new Date(b.getFullYear(), b.getMonth(), b.getDate()).getTime()
  return Math.round((x - y) / 86400_000)
}

/** Next run: if the time has already come, Hermes will run it any moment now. */
export function nextRun(iso: string | null | undefined, now = Date.now()): string {
  if (iso && new Date(iso).getTime() <= now) return t('now')
  return relative(iso, now)
}

/** "in 15 min", "tomorrow at 07:20", "yesterday at 10:10", "5 November, 09:00". */
export function relative(iso: string | number | null | undefined, now = Date.now()): string {
  if (iso == null || iso === '') return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '—'
  const diff = d.getTime() - now
  const at = t('at {time}', { time: hhmm(d.getHours(), d.getMinutes()) })
  const days = dayDiff(d, new Date(now))
  if (diff > 0 && diff < 60_000) return t('in less than a minute')
  if (diff > 0 && diff < 3600_000) return t('in {n} min', { n: Math.round(diff / 60_000) })
  if (diff <= 0 && diff > -60_000) return t('just now')
  if (diff < 0 && diff > -3600_000) return t('{n} min ago', { n: Math.max(1, Math.round(-diff / 60_000)) })
  if (days === 0) return t('today {at}', { at })
  if (days === 1) return t('tomorrow {at}', { at })
  if (days === -1) return t('yesterday {at}', { at })
  if (days > 1 && days < 7) {
    const day = t(DAYS[(d.getDay() + 6) % 7]!)
    return `${currentLang() === 'uk' ? day.toLowerCase() : day} ${at}`
  }
  return formatDate(d)
}

export type JobStatus = 'active' | 'paused' | 'done' | 'error' | 'running'

export function jobStatus(j: Job): JobStatus {
  if (j.state === 'running') return 'running'
  if (j.state === 'completed' || (j.repeat.times != null && j.repeat.completed >= j.repeat.times && !j.next_run_at)) return 'done'
  if (j.schedule.kind === 'once' && j.repeat.completed >= (j.repeat.times ?? 1)) return 'done'
  if (!j.enabled || j.state === 'paused' || j.paused_at) return 'paused'
  if (j.last_status && !/^(ok|success|completed|skipped)$/i.test(j.last_status)) return 'error'
  return 'active'
}

export const STATUS_LABEL: Record<JobStatus, string> = {
  active: 'Active',
  paused: 'Paused',
  done: 'Done',
  error: 'Error',
  running: 'Running',
}

export function deliverLabel(j: Pick<Job, 'deliver' | 'origin'>): string {
  const v = (j.deliver || 'local').toLowerCase()
  const platform = (p?: string) =>
    p ? (p === 'telegram' ? 'Telegram' : p === 'webchat' ? t('Web chat') : p[0]!.toUpperCase() + p.slice(1)) : t('where it was created')
  if (v === 'local') return t('Save only')
  if (v === 'origin') return platform(j.origin?.platform)
  return v.split(',').map((x) => platform(x.split(':')[0])).join(', ')
}

export function duration(ms: number) {
  const s = Math.round(ms / 1000)
  if (s < 60) return t('{n} s', { n: s })
  const m = Math.round(s / 60)
  if (m < 60) return t('{n} min', { n: m })
  return t('{n} hr {m} min', { n: Math.floor(m / 60), m: m % 60 })
}
