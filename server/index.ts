// The chat server: static files, API routes and background tasks. The routes themselves live in server/routes/.
import { existsSync, statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { type IncomingMessage, type ServerResponse, createServer, request as httpRequest } from 'node:http'
import { extname, join, normalize, sep } from 'node:path'
import { BIND_HOST, PORT, PUBLIC_HOST, PUBLIC_URL, ROOT, ROUTER_URL } from './config.ts'
import { closeDb, listChats, publicMessage } from './db.ts'
import { closeEvents, emit, emitChat, eventsRoute, syncJobLinks } from './events.ts'
import { gateway } from './gateway.ts'
import { type Ctx, HttpError, PAGE_HEADERS, type Routes, sameOrigin, send } from './http.ts'
import { activeRunCount, backfillMedia, setRunListeners, stopAll } from './live.ts'
import { sweepUploads } from './media.ts'
import { stopVoice, sweepSpeech } from './voice.ts'
import { initNative, onCronChanged } from './native.ts'
import { accountRoutes, loginRoutes } from './routes/auth.ts'
import { chatRoutes, removeChat } from './routes/chats.ts'
import { fileRoutes, serveDownloadLink } from './routes/files.ts'
import { hookRoutes } from './routes/hooks.ts'
import { jobRoutes } from './routes/jobs.ts'
import { extensionRoutes, pluginReturnRoute, pluginRoutes, skillRoutes } from './routes/plugins.ts'
import { kbRoutes } from './routes/kb.ts'
import { promptRoutes } from './routes/prompts.ts'
import { searchRoutes } from './routes/search.ts'
import { pushRoutes } from './routes/push.ts'
import { settingsRoutes } from './routes/settings.ts'
import { publicShareRoutes, sharePageMeta, shareRoutes } from './routes/share.ts'
import { authed, loadConfig } from './session.ts'
import { watchVault } from './vault.ts'

const DEV = process.env.NODE_ENV !== 'production'
const DIST = join(ROOT, 'dist')

// ---------- API ----------

/** Ping for the router: keeps the server alive while Hermes is working (see keepAlive below). */
const ping: Routes = ({ res, path }) => {
  if (path !== '/api/ping') return false
  res.writeHead(204, { 'Cache-Control': 'no-store' })
  res.end()
  return true
}

/** Without login: sign-in, public links, the Hermes hook. */
const PUBLIC: Routes[] = [loginRoutes, ping, publicShareRoutes, hookRoutes, pluginReturnRoute]
/** Requires login. */
const PRIVATE: Routes[] = [accountRoutes, eventsRoute, pushRoutes, settingsRoutes, shareRoutes, chatRoutes, kbRoutes, searchRoutes, promptRoutes, fileRoutes, jobRoutes, pluginRoutes, extensionRoutes, skillRoutes]

async function api(c: Ctx) {
  if (c.method !== 'GET' && c.method !== 'HEAD' && c.method !== 'OPTIONS' && !sameOrigin(c.req)) {
    throw new HttpError(403, 'Request from another site rejected')
  }
  for (const r of PUBLIC) if (await r(c)) return
  if (!authed(c.req)) throw new HttpError(401, 'Login required')
  for (const r of PRIVATE) if (await r(c)) return
  throw new HttpError(404, 'Unknown route')
}

// ---------- Page and static files ----------

const EXT_MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  // PDF.js worker.
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json',
  '.webp': 'image/webp',
}

let page: (req: IncomingMessage, res: ServerResponse, url: URL) => Promise<void> | void

if (DEV) {
  const { createServer: createVite } = await import('vite')
  const vite = await createVite({ root: ROOT, server: { middlewareMode: true }, appType: 'spa' })
  page = (req, res) => vite.middlewares(req, res)
} else {
  if (!existsSync(join(DIST, 'index.html'))) throw new Error('No dist/index.html: build the UI first (npm run build)')
  const index = (await readFile(join(DIST, 'index.html'))).toString('utf8')
  page = async (_req, res, url) => {
    const file = normalize(join(DIST, decodeURIComponent(url.pathname)))
    if (file.startsWith(DIST + sep) && extname(file) && statSync(file, { throwIfNoEntry: false })?.isFile()) {
      const immutable = url.pathname.startsWith('/assets/')
      res.writeHead(200, {
        'Content-Type': EXT_MIME[extname(file)] ?? 'application/octet-stream',
        'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
        ...PAGE_HEADERS,
      })
      res.end(await readFile(file))
      return
    }
    const share = /^\/s\/([\w-]{20,})\/?$/.exec(url.pathname)
    if (share) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow', ...PAGE_HEADERS })
      res.end(index.replace('<title>Hermes</title>', sharePageMeta(share[1]!)))
      return
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache', ...PAGE_HEADERS })
    res.end(index)
  }
}

// ---------- Server ----------

function fail(res: ServerResponse, err: unknown) {
  // A malformed URL (%E0 etc.) is a client error, not a server error.
  const badUrl = err instanceof URIError || (err as NodeJS.ErrnoException).code === 'ERR_INVALID_URL'
  const status = err instanceof HttpError ? err.status : badUrl ? 400 : 500
  if (status === 500) console.error(err)
  if (!res.headersSent) send(res, status, { error: badUrl ? 'Malformed address' : (err as Error).message })
  else res.end()
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? '/', 'http://x')
    const dl = /^\/dl\/([\w-]{20,})(?:\/|$)/.exec(url.pathname)
    if (dl && (req.method === 'GET' || req.method === 'HEAD')) return serveDownloadLink(req, res, dl[1]!)
    if (!url.pathname.startsWith('/api/')) return await page(req, res, url)
    await api({ req, res, url, path: url.pathname, method: req.method ?? 'GET' })
  } catch (err) {
    fail(res, err)
  }
})

// An error in some background handler must not take the chat down for everyone: we log it and keep going.
process.on('unhandledRejection', (err) => console.error('[unhandled]', err))

// The router (if the chat runs behind one) stops the server when idle. While Hermes is working on a task, we ping ourselves
// through the router so we do not miss an event or a push. Not needed without a router. Hermes brings schedule results by itself
// (the webchat plugin) — the router will bring the chat up for that request.
if (!DEV && ROUTER_URL) {
  setInterval(() => {
    if (!activeRunCount()) return
    const r = httpRequest(`${ROUTER_URL}/api/ping`, { headers: { Host: PUBLIC_HOST }, timeout: 10_000 }, (res) => res.resume())
    r.on('error', () => {})
    r.on('timeout', () => r.destroy())
    r.end()
  }, 5 * 60_000).unref()
}

loadConfig()
setRunListeners((m) => emit({ type: 'message', message: publicMessage(m) }), emitChat)
initNative(emitChat)
onCronChanged(syncJobLinks)
syncJobLinks()
setInterval(syncJobLinks, 2 * 60_000).unref()
backfillMedia()
sweepUploads()
setInterval(() => sweepUploads(), 6 * 3600_000).unref()
void sweepSpeech()
setInterval(() => void sweepSpeech(), 24 * 3600_000).unref()

// Temporary chats are ephemeral by design: anything left over from a previous run is removed on startup.
void (async () => {
  for (const c of listChats(true).filter((x) => x.temporary)) await removeChat(c).catch(() => {})
})()

server.listen(PORT, BIND_HOST, () => {
  console.log(`chat: http://${BIND_HOST}:${PORT}${DEV ? ' (dev)' : ''} → ${PUBLIC_URL}`)
  // We read the vault only after startup: iCloud Drive access must not delay the server.
  void watchVault((paths) => emit({ type: 'kb', paths }))
})

function shutdown() {
  stopAll()
  stopVoice()
  gateway.stop()
  closeEvents()
  server.close()
  closeDb()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
