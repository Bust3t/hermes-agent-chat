// Connection to the native Hermes gateway protocol through the bridge.py bridge (the official Hermes client).
import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process'
import { delimiter, join } from 'node:path'
import { createInterface } from 'node:readline'
import { HERMES_HOME, resolveHermesAgentDir, resolveHermesPython } from './config.ts'

const BRIDGE = join(import.meta.dirname, 'bridge.py')

export class GatewayError extends Error {
  reason: string
  code: number | null
  data: Record<string, unknown>
  constructor(reason: string, message?: string, code: number | null = null, data: Record<string, unknown> = {}) {
    super(message || reason)
    this.reason = reason
    this.code = code
    this.data = data
  }
}

/** Gateway event envelope: {type, session_id, admission_id, execution_generation, payload, sequence, ...}. */
export type GatewayEvent = {
  type: string
  session_id?: string
  admission_id?: string
  execution_generation?: number
  sequence?: number
  replay_epoch?: string
  payload?: Record<string, unknown>
} & Record<string, unknown>

/** Response of a gateway HTTP route: the body is JSON if it parsed, otherwise text. */
export type HttpReply<T = unknown> = { status: number; body: T }

/** A session transcript row (as_wire_row): user/assistant — content, tool — tool_name + result content. */
export type WireRow = {
  id?: number
  role?: string
  content?: string
  tool_name?: string
  tool_call_id?: string
  timestamp?: number
  display_kind?: string
  display_metadata?: { submission_id?: string } | null
}
export type TranscriptPage = { rows: WireRow[]; has_more: boolean }

export type ServerRequest = { id: string; method: string; params: Record<string, unknown> }

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }

type Listeners = {
  event: (e: GatewayEvent) => void
  request: (r: ServerRequest) => void
  /** The bridge (re)connected: we must subscribe to the needed sessions again. */
  connected: () => void
}

class Gateway {
  private child: ChildProcessWithoutNullStreams | null = null
  private seq = 0
  private pending = new Map<number, Pending>()
  private readyWaiters: (() => void)[] = []
  private ready = false
  private backoff = 1000
  private stopped = false
  private listeners: Listeners = { event: () => {}, request: () => {}, connected: () => {} }
  /** Sessions the current bridge is subscribed to (empty after a restart). */
  attached = new Set<string>()

  /** The bridge to Hermes is up and ready to accept requests. */
  get connected() {
    return this.ready
  }

  /** Start the bridge if it is not running yet (it only starts on the first action), and report whether it worked. */
  async check(timeoutMs = 6000): Promise<boolean> {
    try {
      await this.whenReady(timeoutMs)
      return true
    } catch {
      return false
    }
  }

  on(l: Partial<Listeners>) {
    this.listeners = { ...this.listeners, ...l }
  }

  start() {
    if (this.child || this.stopped) return
    // We re-resolve the paths on every start: after a Hermes update the bridge picks up the new directory by itself.
    const hermes = resolveHermesAgentDir()
    const child = spawn(resolveHermesPython(hermes), [BRIDGE], {
      // Windows: keep the child's cwd out of the sealed WindowsApps directory.
      cwd: process.platform === 'win32' ? HERMES_HOME : hermes,
      // Windows: the sealed tools-python has no venv site-packages (websockets etc.); add them explicitly.
      env: { ...process.env, PYTHONPATH: process.platform === 'win32' ? [hermes, join(hermes, '..', 'venv', 'Lib', 'site-packages')].join(delimiter) : hermes, HERMES_HOME, PYTHONUNBUFFERED: '1' },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    this.child = child
    this.ready = false
    this.attached.clear()
    const rl = createInterface({ input: child.stdout, crlfDelay: Infinity })
    rl.on('line', (line) => this.onLine(line))
    child.stderr.on('data', (d: Buffer) => {
      const text = d.toString().trim()
      if (text) console.warn(`[gateway-bridge] ${text.slice(0, 500)}`)
    })
    // Without 'error' handlers, a failed Python start (ENOENT) or a write into a dead bridge (EPIPE) would take down the whole server.
    let gone = false
    const down = (why: string) => {
      if (gone) return
      gone = true
      if (this.child === child) this.child = null
      this.ready = false
      for (const [id, p] of this.pending) {
        clearTimeout(p.timer)
        p.reject(new GatewayError('disconnected', 'The connection to Hermes was lost'))
        this.pending.delete(id)
      }
      if (this.stopped) return
      console.warn(`[gateway] the bridge exited (${why}), reconnecting in ${this.backoff / 1000} s`)
      setTimeout(() => this.start(), this.backoff).unref()
      this.backoff = Math.min(this.backoff * 2, 30_000)
    }
    child.on('error', (err) => down(err.message))
    child.stdin.on('error', () => child.kill())
    child.on('exit', (code) => down(`code ${code}`))
  }

  stop() {
    this.stopped = true
    this.child?.stdin.end()
    this.child?.kill()
  }

  private onLine(line: string) {
    let msg: Record<string, unknown>
    try {
      msg = JSON.parse(line)
    } catch {
      return
    }
    if (msg.ready) {
      this.ready = true
      this.backoff = 1000
      for (const w of this.readyWaiters.splice(0)) w()
      this.listeners.connected()
      return
    }
    if (msg.closed) {
      console.warn(`[gateway] the connection was closed: ${String(msg.closed)}`)
      this.child?.kill()
      return
    }
    if (msg.event) return this.listeners.event(msg.event as GatewayEvent)
    if (msg.request) return this.listeners.request(msg.request as ServerRequest)
    if (typeof msg.id === 'number') {
      const p = this.pending.get(msg.id)
      if (!p) return
      this.pending.delete(msg.id)
      clearTimeout(p.timer)
      if (msg.error) {
        const e = msg.error as { reason?: string; message?: string; code?: number; data?: Record<string, unknown> }
        p.reject(new GatewayError(e.reason ?? 'error', e.message ?? e.reason, e.code ?? null, e.data ?? {}))
      } else p.resolve(msg.result)
    }
  }

  private whenReady(timeoutMs: number): Promise<void> {
    if (this.ready) return Promise.resolve()
    this.start()
    return new Promise((resolve, reject) => {
      const w = () => {
        clearTimeout(t)
        resolve()
      }
      const t = setTimeout(() => {
        this.readyWaiters = this.readyWaiters.filter((x) => x !== w)
        reject(new GatewayError('unavailable', 'Hermes gateway is unavailable'))
      }, timeoutMs)
      this.readyWaiters.push(w)
    })
  }

  async rpc<T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}, timeoutMs = 30_000): Promise<T> {
    return this.call<T>({ method, params }, method, timeoutMs)
  }

  /** A gateway HTTP route (/api/mcp/… etc.). The bridge adds the one-time ticket itself; the status is returned as is. */
  async http<T = unknown>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown, timeoutMs = 30_000): Promise<HttpReply<T>> {
    return this.call<HttpReply<T>>({ http: { method, path, body: body ?? null } }, `${method} ${path}`, timeoutMs)
  }

  /** The mcp_servers.<name> block for a Hermes catalog entry (with the tool filter), without writing to the config. */
  async catalogConfig(name: string): Promise<Record<string, unknown>> {
    return this.call({ catalog: name }, `catalog ${name}`, 30_000)
  }

  /** Full session transcript (DISPLAY + lineage down to compaction) — what the desktop reads history from.
   *  latest=false + offset: pages from the beginning; latest=true: the last page. */
  async transcriptPage(sessionId: string, limit: number, offset: number, latest: boolean): Promise<TranscriptPage> {
    return this.call({ transcript: { session_id: sessionId, limit, offset, latest } }, 'transcript', 60_000)
  }

  private async call<T>(payload: Record<string, unknown>, what: string, timeoutMs: number): Promise<T> {
    await this.whenReady(20_000)
    const id = ++this.seq
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new GatewayError('timeout', `Hermes did not answer ${what}`))
      }, timeoutMs + 2000)
      if (!this.child) {
        clearTimeout(timer)
        return reject(new GatewayError('disconnected', 'The connection to Hermes was lost'))
      }
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer })
      this.child.stdin.write(JSON.stringify({ id, ...payload, timeout: timeoutMs / 1000 }) + '\n')
    })
  }

  respond(requestId: string, result: unknown, error?: { code: number; message: string }) {
    if (!this.child) return
    this.child.stdin.write(JSON.stringify(error ? { respond: requestId, error } : { respond: requestId, result }) + '\n')
  }

  /** Subscribe to a session (resume). Returns a session snapshot. Re-subscribing within one bridge — no request sent. */
  async attach(sessionId: string, force = false): Promise<Record<string, unknown> | null> {
    if (!force && this.attached.has(sessionId)) return null
    const snap = await this.rpc('session.resume', { session_id: sessionId })
    this.attached.add(sessionId)
    return snap
  }
}

export const gateway = new Gateway()
