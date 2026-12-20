// HTTP utilities shared by all routes: responses, body reading, protection against foreign pages.
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

export class HttpError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

/** The request context every route group receives. */
export type Ctx = { req: IncomingMessage; res: ServerResponse; url: URL; path: string; method: string }
/** A route group: true — the request was handled, false — it is not ours. */
export type Routes = (c: Ctx) => Promise<boolean> | boolean

export function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): true {
  const data = JSON.stringify(body)
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers })
  res.end(data)
  return true
}

/** Stream a file as the response. A read error (file vanished, no access) does not take down the server, it just aborts the response. */
export function stream(src: Readable, res: ServerResponse): true {
  pipeline(src, res).catch((err: NodeJS.ErrnoException) => {
    if (err.code !== 'ERR_STREAM_PREMATURE_CLOSE') console.warn(`[file] ${err.message}`)
    if (!res.headersSent) send(res, 500, { error: 'Could not read the file' })
    else res.destroy()
  })
  return true
}

export async function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += (chunk as Buffer).length
    if (size > limit) throw new HttpError(413, `File is too large (up to ${Math.round(limit / 1024 / 1024)} MB)`)
    chunks.push(chunk as Buffer)
  }
  return Buffer.concat(chunks)
}

export async function readJson<T>(req: IncomingMessage): Promise<T> {
  const buf = await readBody(req, 1024 * 1024)
  // Real JSON only: a plain HTML form on a foreign page cannot set this type without CORS permission.
  if (buf.length && !/^application\/json\b/i.test(String(req.headers['content-type'] ?? ''))) {
    throw new HttpError(415, 'Content-Type: application/json is required')
  }
  try {
    return (buf.length ? JSON.parse(buf.toString('utf8')) : {}) as T
  } catch {
    throw new HttpError(400, 'Invalid JSON')
  }
}

/**
 * Protection against request forgery (CSRF). The browser treats sibling sites on the same domain as "the same site"
 * and sends them our cookie, so SameSite=Lax does not help here. Changes may only come from the chat page itself.
 */
export function sameOrigin(req: IncomingMessage): boolean {
  const site = req.headers['sec-fetch-site']
  if (site && site !== 'same-origin' && site !== 'none') return false
  const origin = req.headers.origin
  if (!origin) return true // not a browser (curl, router): it will not attach the cookie by itself
  try {
    return new URL(origin).host === req.headers.host
  } catch {
    return false
  }
}

const LOOPBACK = /^(127\.|::1$|::ffff:127\.)/

/**
 * The client address. We trust proxy headers only when the connection came from this same machine (tunnel, Caddy):
 * otherwise anyone could set themselves a new "address" and get around the login attempt limit.
 */
export function clientIp(req: IncomingMessage): string {
  const direct = req.socket.remoteAddress ?? ''
  if (!LOOPBACK.test(direct)) return direct
  return String(req.headers['cf-connecting-ip'] ?? req.headers['x-forwarded-for'] ?? direct).split(',')[0]!.trim()
}

export const escHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

/** Headers for the page and static files: no foreign scripts, no embedding in a frame. */
export const PAGE_HEADERS: Record<string, string> = {
  'Content-Security-Policy': [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "media-src 'self' blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "worker-src 'self'",
    "manifest-src 'self'",
    "frame-src 'self' https://www.youtube-nocookie.com",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; '),
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'Cross-Origin-Opener-Policy': 'same-origin',
}

/** User and Hermes files must not run scripts on our domain (SVG, HTML etc.). */
export const SANDBOX_CSP = "default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; sandbox"
