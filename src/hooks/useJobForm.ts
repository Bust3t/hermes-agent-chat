// The scheduled task form: shared by the task page and the sheet in the chat.
import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '../api.ts'
import { t } from '../i18n/index.ts'
import { type Draft, draftValid, fromDraft, toDraft } from '../schedule.ts'
import type { Job } from '../shared.ts'

export type JobForm = { name: string; prompt: string; draft: Draft; deliver: string; repeat: number | null }

export function formOf(job: Job | null): JobForm {
  return {
    name: job?.name ?? '',
    prompt: job?.prompt ?? '',
    draft: toDraft(job?.schedule),
    deliver: job?.deliver ?? 'webchat:new',
    repeat: job?.repeat.times ?? null,
  }
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

type Options = {
  flash: (e: unknown) => void
  /** The task could not be loaded (deleted or no connection to Hermes). */
  onMissing: () => void
}

/**
 * The task and its edit form. While the page is open, the task updates by itself (next run, state),
 * and the form only if the person has not changed anything.
 */
export function useJobForm(id: string | null, { flash, onMissing }: Options) {
  const [job, setJob] = useState<Job | null>(null)
  const [form, setForm] = useState<JobForm>(() => formOf(null))
  const [saved, setSaved] = useState<JobForm>(() => formOf(null))
  const [busy, setBusy] = useState('')
  const [notice, setNotice] = useState('')
  const opts = useRef({ flash, onMissing })
  opts.current = { flash, onMissing }
  const dirtyRef = useRef(false)

  const dirty = !same(form, saved)
  dirtyRef.current = dirty

  const adopt = useCallback((j: Job, keepForm = false) => {
    setJob(j)
    if (keepForm) return
    setForm(formOf(j))
    setSaved(formOf(j))
  }, [])

  useEffect(() => {
    if (!id) return
    let alive = true
    api
      .job(id)
      .then((j) => alive && adopt(j))
      .catch((e) => {
        if (!alive) return
        opts.current.flash(e)
        opts.current.onMissing()
      })
    const t = setInterval(() => {
      api
        .job(id)
        .then((j) => alive && adopt(j, dirtyRef.current))
        .catch(() => {})
    }, 60_000)
    return () => {
      alive = false
      clearInterval(t)
    }
  }, [id, adopt])

  const noticeTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(noticeTimer.current), [])
  const show = useCallback((text: string, ms = 2500) => {
    setNotice(text)
    clearTimeout(noticeTimer.current)
    noticeTimer.current = setTimeout(() => setNotice(''), ms)
  }, [])

  const run = async <T>(kind: string, fn: () => Promise<T>): Promise<T | null> => {
    setBusy(kind)
    try {
      return await fn()
    } catch (e) {
      opts.current.flash(e)
      return null
    } finally {
      setBusy('')
    }
  }

  // We check the schedule only if it was changed: a long-finished one-off task can be renamed.
  const draftChanged = !job || !same(form.draft, saved.draft)
  const invalid = !form.name.trim()
    ? t('Give the job a name')
    : !form.prompt.trim() && !job?.no_agent
      ? t('Describe what to do')
      : draftChanged
        ? draftValid(form.draft)
        : ''

  /** Create (new) or save the changes. Returns the task after saving. */
  const save = () =>
    run('save', async () => {
      if (invalid) return null
      const body = { name: form.name.trim(), prompt: form.prompt.trim(), schedule: fromDraft(form.draft), deliver: form.deliver, repeat: form.repeat }
      if (!job) return api.createJob({ ...body, repeat: body.repeat ?? undefined })
      const patch: Record<string, unknown> = {}
      if (form.name !== saved.name) patch.name = body.name
      if (form.prompt !== saved.prompt) patch.prompt = body.prompt
      if (draftChanged) patch.schedule = body.schedule
      if (form.deliver !== saved.deliver) patch.deliver = body.deliver
      if (form.repeat !== saved.repeat) patch.repeat = body.repeat
      const updated = await api.updateJob(job.id, patch)
      adopt(updated)
      show(t('Saved'), 2000)
      return updated
    })

  const act = (action: 'pause' | 'resume' | 'run') =>
    run(action, async () => {
      if (!job) return null
      const updated = await api.jobAction(job.id, action)
      adopt({ ...job, ...updated }, true)
      return updated
    })

  const remove = () =>
    run('delete', async () => {
      if (!job) return false
      await api.deleteJob(job.id)
      return true
    })

  return { job, form, setForm, saved, reset: () => setForm(saved), dirty, invalid, busy, notice, show, run, save, act, remove }
}
