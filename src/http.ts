// The single path to the server API: JSON, errors with a status code, and a jump to the sign-in screen when the session has ended.
import { emit } from './bus.ts'
import { t } from './i18n/index.ts'

export class ApiError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

/** Here a 401 is the answer to the sign-in itself or a public page, not the end of a session. */
const NO_SESSION = /^\/api\/(login|auth\/passkey\/|auth\/methods|public\/)/

type Options = { body?: unknown; raw?: BodyInit; headers?: Record<string, string> }

export async function request<T>(method: string, path: string, opts: Options = {}): Promise<T> {
  const json = opts.body !== undefined
  const res = await fetch(path, {
    method,
    headers: { ...(json ? { 'Content-Type': 'application/json' } : {}), ...opts.headers },
    body: json ? JSON.stringify(opts.body) : opts.raw,
    credentials: 'same-origin',
  })
  const data = (await res.json().catch(() => ({}))) as T & { error?: string }
  if (!res.ok) {
    if (res.status === 401 && !NO_SESSION.test(path)) emit('unauthorized')
    throw new ApiError(res.status, data.error ?? t('Error {status}', { status: res.status }))
  }
  return data
}
