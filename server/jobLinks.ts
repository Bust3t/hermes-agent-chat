// Which scheduled jobs deliver results into which chat. Hermes stores this in the deliver field:
// "webchat" — the "Schedule" chat, "webchat:<chat id or channel name>" — a specific chat.
// From this the sidebar builds the "Jobs" group, and Hermes sees the current chat's jobs in the request.
import type { ChatJob, Job } from '../src/shared.ts'
import { findChannelChat } from './inbox.ts'
import { listJobs } from './jobs.ts'

let byChat = new Map<string, ChatJob[]>()
let jobChat = new Map<string, string>()
let running: Promise<string[]> | null = null
let queued: Promise<string[]> | null = null

const finished = (j: Job) => j.state === 'completed' || (j.repeat?.times != null && j.repeat.completed >= j.repeat.times && !j.enabled)

function chatsOf(deliver: string): string[] {
  const out: string[] = []
  for (const raw of (deliver || '').split(',')) {
    const t = raw.trim()
    if (t !== 'webchat' && !t.startsWith('webchat:')) continue
    const id = findChannelChat(t === 'webchat' ? '' : t.slice('webchat:'.length))
    if (id && !out.includes(id)) out.push(id)
  }
  return out
}

/**
 * Re-read the jobs from Hermes. Returns the chats whose job list changed. If a read is already in flight, it may have
 * started before the change, so we read once more afterwards (one read shared by everyone waiting).
 */
export function refreshJobLinks(): Promise<string[]> {
  if (!running) return start()
  queued ??= running.then(() => {
    queued = null
    return start()
  })
  return queued
}

function start(): Promise<string[]> {
  running = (async () => {
    let jobs: Job[]
    try {
      jobs = await listJobs()
    } catch {
      return []
    }
    const next = new Map<string, ChatJob[]>()
    const nextJob = new Map<string, string>()
    for (const j of jobs) {
      if (finished(j)) continue
      for (const chatId of chatsOf(j.deliver)) {
        const brief: ChatJob = { id: j.id, name: j.name || j.id, enabled: j.enabled, schedule: j.schedule_display || j.schedule?.display || '', spec: j.schedule, nextRunAt: j.next_run_at }
        next.set(chatId, [...(next.get(chatId) ?? []), brief])
        nextJob.set(j.id, chatId)
      }
    }
    const changed: string[] = []
    for (const id of new Set([...byChat.keys(), ...next.keys()])) {
      if (JSON.stringify(byChat.get(id) ?? []) !== JSON.stringify(next.get(id) ?? [])) changed.push(id)
    }
    byChat = next
    jobChat = nextJob
    return changed
  })().finally(() => {
    running = null
  })
  return running
}

export const jobsForChat = (chatId: string): ChatJob[] => byChat.get(chatId) ?? []
export const chatForJob = (jobId: string): string | null => jobChat.get(jobId) ?? null
/** Chats that at least one job currently writes into. */
export const linkedChats = (): string[] => [...byChat.keys()]

/**
 * What Hermes must know about the jobs in this chat: where to deliver new ones and which ones it can already manage.
 * It is appended to the chat request, so "disable it" or "move it to 9:00" Hermes can carry out itself via cronjob_manage.
 */
export function jobContext(chatId: string): string {
  const jobs = jobsForChat(chatId)
  const lines = [
    `[Web chat: this conversation's id is ${chatId}. If you create a scheduled job (cronjob_manage) from this conversation, ` +
      `set deliver="webchat:${chatId}" so results come here, into this same conversation (unless the user asks otherwise).`,
  ]
  if (jobs.length) {
    lines.push('Jobs that currently deliver results into this conversation:')
    for (const j of jobs) lines.push(`- "${j.name}" (job_id ${j.id}; ${j.schedule || 'schedule unknown'}; ${j.enabled ? 'enabled' : 'paused'})`)
    lines.push('When the user asks to change, pause, resume or delete such a job, do it through cronjob_manage with this job_id.')
  }
  return `${lines.join('\n')}]`
}
