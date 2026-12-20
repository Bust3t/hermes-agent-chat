// Single-user sign-in: config.yaml, session cookies, limits on failed attempts.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import type { IncomingMessage } from 'node:http'
import { join } from 'node:path'
import { parse as parseYaml } from 'yaml'
import { CONFIG_FILE } from './config.ts'
import { DATA_DIR, createLoginSession, getLoginSession, getSetting, setSetting, touchLoginSession } from './db.ts'
import { HttpError, clientIp } from './http.ts'

const SESSION_DAYS = 90

type Config = { username: string; password: string; allowPassword: boolean }
let configCache: { mtime: number; value: Config } | null = null

/**
 * The single user login and password live in config.yaml next to package.json (not in git).
 * The file is re-read only when it changed: editing the password takes effect without a restart.
 */
export function loadConfig(): Config {
  if (!existsSync(CONFIG_FILE)) throw new Error(`Missing ${CONFIG_FILE}: create it with the fields username and password (see config.example.yaml)`)
  const mtime = statSync(CONFIG_FILE).mtimeMs
  if (configCache?.mtime === mtime) return configCache.value
  const c = parseYaml(readFileSync(CONFIG_FILE, 'utf8')) as (Partial<Config> & { allow_password?: unknown }) | null
  if (!c?.username || !c?.password) {
    // The file is halfway through being saved: we keep the previous data if there was any.
    if (configCache) return configCache.value
    throw new Error('config.yaml: username and password are required')
  }
  // allow_password: true — emergency password sign-in, even if "passkeys only" is enabled in the chat.
  const value = { username: String(c.username), password: String(c.password), allowPassword: c.allow_password === true }
  configCache = { mtime, value }
  return value
}

const SECRET_FILE = join(DATA_DIR, '.session-secret')
if (!existsSync(SECRET_FILE)) writeFileSync(SECRET_FILE, randomBytes(32).toString('hex'), { mode: 0o600 })
const SECRET = readFileSync(SECRET_FILE, 'utf8').trim()

const sign = (payload: string) => createHmac('sha256', SECRET).update(payload).digest('base64url')

/**
 * The sign-in cookie: <session id>.<signature>. The session lives in the database, so signing out really revokes it.
 * The password is part of the signature: changing the password in config.yaml logs out all devices.
 */
const cookieMac = (id: string) => sign(`${id}|${loadConfig().password}`)

/** The session id from the cookie, if it is valid. */
export function sessionId(req: IncomingMessage): string | null {
  const raw = req.headers.cookie?.match(/(?:^|;\s*)chat_session=([^;]+)/)?.[1]
  if (!raw) return null
  const [id, mac] = raw.split('.')
  if (!id || !mac) return null
  const expected = Buffer.from(cookieMac(id))
  const got = Buffer.from(mac)
  if (got.length !== expected.length || !timingSafeEqual(got, expected)) return null
  const s = getLoginSession(id)
  if (!s || s.expiresAt < Date.now()) return null
  if (Date.now() - s.lastSeen > 5 * 60_000) touchLoginSession(id, clientIp(req))
  return id
}

export const authed = (req: IncomingMessage) => sessionId(req) !== null

/** Comparison without leaking length or timing. */
export function same(a: string, b: string) {
  const x = createHmac('sha256', SECRET).update(a).digest()
  const y = createHmac('sha256', SECRET).update(b).digest()
  return timingSafeEqual(x, y)
}

/** A new session and a cookie for it. */
export function loginCookie(req: IncomingMessage) {
  const id = randomBytes(24).toString('base64url')
  createLoginSession(id, Date.now() + SESSION_DAYS * 86400_000, String(req.headers['user-agent'] ?? '').slice(0, 200), clientIp(req))
  const secure = req.headers['x-forwarded-proto'] === 'https' || Boolean(req.headers['cf-connecting-ip'])
  return `chat_session=${id}.${cookieMac(id)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${secure ? '; Secure' : ''}`
}

export const LOGOUT_COOKIE = 'chat_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0'

// ---------- Failed attempt limits ----------

/** Per address: after 5 failures — a one-minute pause. The map is bounded so it cannot be blown up. */
const fails = new Map<string, { n: number; until: number; at: number }>()
const MAX_TRACKED = 5000

/**
 * A global limit on failed logins across all addresses, kept in the database: brute-forcing from many IPs
 * or across server restarts will not help. 20 failures in 15 min — password sign-in is blocked for 15 min.
 */
const GLOBAL_FAILS = 20
const GLOBAL_WINDOW = 15 * 60_000

function globalState() {
  try {
    return JSON.parse(getSetting('login_fails') ?? '{}') as { start?: number; n?: number }
  } catch {
    return {}
  }
}

/** Throw 429 if this address (or overall, for the password) has too many failed attempts. */
export function checkAttempts(req: IncomingMessage, password = false) {
  const f = fails.get(clientIp(req))
  if (f && f.until > Date.now()) throw new HttpError(429, 'Too many attempts. Try again in a minute.')
  if (!password) return
  const g = globalState()
  if ((g.n ?? 0) >= GLOBAL_FAILS && Date.now() - (g.start ?? 0) < GLOBAL_WINDOW) {
    throw new HttpError(429, 'Too many failed attempts. Password sign-in is paused for 15 minutes.')
  }
}

export function recordFailure(req: IncomingMessage, password = false) {
  const ip = clientIp(req)
  const now = Date.now()
  if (fails.size >= MAX_TRACKED && !fails.has(ip)) {
    for (const [k, v] of fails) if (now - v.at > 10 * 60_000) fails.delete(k)
    if (fails.size >= MAX_TRACKED) fails.delete(fails.keys().next().value!)
  }
  const n = (fails.get(ip)?.n ?? 0) + 1
  fails.set(ip, { n, until: n >= 5 ? now + 60_000 : 0, at: now })
  if (!password) return
  const g = globalState()
  const fresh = !g.start || now - g.start > GLOBAL_WINDOW
  setSetting('login_fails', JSON.stringify(fresh ? { start: now, n: 1 } : { start: g.start, n: (g.n ?? 0) + 1 }))
}

export const recordSuccess = (req: IncomingMessage) => void fails.delete(clientIp(req))
