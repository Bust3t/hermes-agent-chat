// Plugins — Hermes MCP servers: the optional-mcps catalog and whatever is already in config.yaml.
// The catalog, toggling and sign-in are gateway HTTP routes (/api/mcp/…); state and installation are its RPC.
//
// The OAuth sign-in lives in the memory of the gateway process, so the browser has to return there too. The gateway listens
// on loopback only, so the service sends the browser back to the chat address (/api/plugins/oauth/<name>), and the chat
// passes code and state to the gateway through the bridge. That is how sign-in completes from a phone too.
import type { Plugin, PluginAuthFlow, PluginStatus, PluginTest } from '../src/shared.ts'
import { PUBLIC_URL } from './config.ts'
import { emit } from './events.ts'
import { gateway } from './gateway.ts'
import { api, seg } from './hermesApi.ts'
import { HttpError } from './http.ts'
import { activeRunCount } from './live.ts'

type CatalogEntry = {
  name: string
  description: string
  source?: string | null
  transport: string
  auth_type: string
  url?: string | null
  required_env?: { name: string; prompt?: string; required?: boolean }[]
  suggest?: { hosts?: string[]; examples?: string[] }
}

type ServerRow = {
  name: string
  transport?: string
  url?: string | null
  auth?: string | null
  oauth_tokens_present?: boolean
  enabled?: boolean
  source?: string
  plugin?: string | null
}

type StatusRow = { name: string; status?: string; tools?: number }

type FlowSnapshot = { flow_id: string; server_name: string; status: PluginAuthFlow['status']; authorization_url?: string | null; error?: string | null }


/** The service domain: mcp.notion.com → notion.com. We do not expose the path and query (tokens are often there). */
function brandHost(url: string | null | undefined, hosts?: string[]): string | null {
  if (hosts?.[0]) return hosts[0]
  try {
    const parts = new URL(url ?? '').hostname.split('.')
    return parts.length > 2 ? parts.slice(-2).join('.') : parts.join('.') || null
  } catch {
    return null
  }
}

function status(row: StatusRow | undefined, server: ServerRow): PluginStatus {
  if (server.enabled === false) return 'disabled'
  const s = row?.status
  if (server.auth === 'oauth' && !server.oauth_tokens_present && s !== 'connected') return 'needs_auth'
  if (s === 'connected' || s === 'connecting' || s === 'failed' || s === 'disabled') return s
  return 'idle'
}

const authKind = (a: string | null | undefined): Plugin['auth'] => (a === 'oauth' ? 'oauth' : a === 'none' || !a ? 'none' : 'key')

export async function listPlugins(): Promise<Plugin[]> {
  const [catalog, servers, live] = await Promise.all([
    api<{ entries: CatalogEntry[] }>('GET', '/api/mcp/catalog'),
    gateway.rpc<{ servers: ServerRow[] }>('mcp.servers.list'),
    // The state comes from gateway memory; if it is missing, we show the plugins anyway.
    gateway.rpc<{ servers: StatusRow[] }>('mcp.servers.status').catch(() => ({ servers: [] as StatusRow[] })),
  ])
  const byStatus = new Map(live.servers.map((s) => [s.name, s]))
  const installed = new Map(servers.servers.map((s) => [s.name, s]))
  const out: Plugin[] = catalog.entries.map((e) => {
    const s = installed.get(e.name)
    installed.delete(e.name)
    return {
      name: e.name,
      description: e.description,
      catalog: true,
      installed: Boolean(s),
      enabled: s ? s.enabled !== false : false,
      auth: authKind(s?.auth ?? e.auth_type),
      transport: e.transport === 'stdio' ? 'stdio' : 'http',
      host: brandHost(e.url ?? e.source, e.suggest?.hosts),
      docs: e.source ?? null,
      env: (e.required_env ?? []).map((v) => ({ name: v.name, prompt: v.prompt || v.name, required: v.required !== false })),
      examples: e.suggest?.examples ?? [],
      status: s ? status(byStatus.get(e.name), s) : null,
      tools: byStatus.get(e.name)?.tools ?? null,
      fromPlugin: s?.plugin ?? null,
    }
  })
  // Own servers from config.yaml (and those brought by Hermes plugins).
  for (const s of installed.values()) {
    const stdio = s.transport === 'stdio'
    out.push({
      name: s.name,
      description: '',
      catalog: false,
      installed: true,
      enabled: s.enabled !== false,
      auth: authKind(s.auth),
      transport: stdio ? 'stdio' : 'http',
      host: stdio ? null : brandHost(s.url),
      docs: null,
      env: [],
      examples: [],
      status: status(byStatus.get(s.name), s),
      tools: byStatus.get(s.name)?.tools ?? null,
      fromPlugin: s.plugin ?? null,
    })
  }
  return out
}

async function findPlugin(name: string): Promise<Plugin> {
  const p = (await listPlugins()).find((x) => x.name === name)
  if (!p) throw new HttpError(404, 'No such plugin')
  return p
}

function editable(p: Plugin) {
  if (p.fromPlugin) throw new HttpError(409, `This server was added by the Hermes plugin "${p.fromPlugin}", change it there`)
}

// ---------- Reconnect ----------

/**
 * Hermes only picks up new MCP servers after reload.mcp. It rebuilds the tools of all sessions,
 * so we wait until no reply is running in the chat, and merge several changes in a row into one reconnect.
 */
let reloadTimer: NodeJS.Timeout | null = null
const RELOAD_DEBOUNCE = 1500
const RELOAD_MAX_WAIT = 10 * 60_000

function queueReload(): 'now' | 'after-run' {
  if (reloadTimer) clearTimeout(reloadTimer)
  const started = Date.now()
  const tick = () => {
    if (activeRunCount() > 0 && Date.now() - started < RELOAD_MAX_WAIT) {
      reloadTimer = setTimeout(tick, 5000)
      return
    }
    reloadTimer = null
    gateway
      .rpc('reload.mcp', { confirm: true }, 120_000)
      .catch((err: Error) => console.warn(`[plugins] reload.mcp: ${err.message}`))
      .finally(() => emit({ type: 'plugins' }))
  }
  reloadTimer = setTimeout(tick, RELOAD_DEBOUNCE)
  return activeRunCount() > 0 ? 'after-run' : 'now'
}

// ---------- Actions ----------

/** Where the service returns the browser after sign-in: the public address of the chat. */
export const oauthReturnUrl = (name: string) => `${PUBLIC_URL}/api/plugins/oauth/${seg(name)}`

export async function installPlugin(name: string, env: Record<string, string>) {
  const p = await findPlugin(name)
  if (!p.catalog) throw new HttpError(400, 'This server is not in the Hermes catalog')
  if (p.installed) return { reload: queueReload() }
  if (p.env.length) {
    // Entries with their own fields (asana, n8n): Hermes sorts the values out between .env and config.yaml itself.
    for (const v of p.env) if (v.required && !env[v.name]?.trim()) throw new HttpError(400, `Fill in "${v.prompt}"`)
    const values = Object.fromEntries(p.env.filter((v) => env[v.name]?.trim()).map((v) => [v.name, env[v.name]!.trim()]))
    await api('POST', '/api/mcp/catalog/install', { name, env: values, enable: true }, 120_000)
    return { reload: queueReload() }
  }
  const config = await gateway.catalogConfig(name)
  const oauth = (config.oauth ?? {}) as Record<string, unknown>
  // A service with a hardcoded loopback address (redirect_port) stays as is: there the address is pasted by hand.
  if (p.auth === 'oauth' && !oauth.redirect_port) config.oauth = { ...oauth, redirect_uri: oauthReturnUrl(name) }
  try {
    await gateway.rpc('mcp.servers.add', { name, preset: name, config })
  } catch (err) {
    throw new HttpError(400, (err as Error).message)
  }
  return { reload: queueReload() }
}

export async function setPluginEnabled(name: string, enabled: boolean) {
  const p = await findPlugin(name)
  if (!p.installed) throw new HttpError(400, 'The plugin is not installed yet')
  editable(p)
  await api('PUT', `/api/mcp/servers/${seg(name)}/enabled`, { enabled })
  return { reload: queueReload() }
}

/** Only a plugin from the catalog can be deleted: we do not lose your own server from config.yaml here. */
export async function removePlugin(name: string) {
  const p = await findPlugin(name)
  if (!p.catalog) throw new HttpError(400, 'Remove your own servers in the Hermes config.yaml')
  editable(p)
  if (p.installed) await api('DELETE', `/api/mcp/servers/${seg(name)}`)
  return { reload: queueReload() }
}

export async function testPlugin(name: string): Promise<PluginTest> {
  const r = await api<{ ok: boolean; tools?: { name: string; description?: string }[]; error?: string | null; oauth_needed?: boolean }>(
    'POST',
    `/api/mcp/servers/${seg(name)}/test`,
    undefined,
    90_000,
  )
  const needsAuth = Boolean(r.oauth_needed) || /oauth/i.test(r.error ?? '')
  return {
    ok: r.ok,
    tools: (r.tools ?? []).map((t) => ({ name: t.name, description: (t.description ?? '').split('\n')[0]!.slice(0, 240) })),
    error: r.ok ? null : needsAuth ? 'You need to sign in to the service' : (r.error ?? 'Could not connect'),
    needsAuth,
  }
}

const LOOPBACK = /^(127\.\d+\.\d+\.\d+|localhost|\[::1\])$/

function toFlow(s: FlowSnapshot): PluginAuthFlow {
  let loopback = false
  try {
    const back = new URL(s.authorization_url ?? '').searchParams.get('redirect_uri')
    if (back) loopback = LOOPBACK.test(new URL(back).hostname)
  } catch {
    /* no address yet */
  }
  return { id: s.flow_id, name: s.server_name, status: s.status, url: s.authorization_url ?? null, error: s.error ?? null, loopback }
}

/** Start sign-in: Hermes prepares the service page; we collect the result by polling pluginFlow. */
export async function startPluginAuth(name: string): Promise<PluginAuthFlow> {
  editable(await findPlugin(name))
  return toFlow(await api<FlowSnapshot>('POST', `/api/mcp/servers/${seg(name)}/auth`, undefined, 45_000))
}

/** After a successful sign-in Hermes reconnects the server itself; all we have to do is tell the tabs to refresh. */
export async function pluginFlow(id: string): Promise<PluginAuthFlow> {
  const flow = toFlow(await api<FlowSnapshot>('GET', `/api/mcp/oauth/flows/${seg(id)}`))
  if (flow.status === 'approved') emit({ type: 'plugins' })
  return flow
}

export async function cancelPluginFlow(id: string) {
  await api('DELETE', `/api/mcp/oauth/flows/${seg(id)}`)
}

/**
 * The service returned the browser to 127.0.0.1 on another device: the person pastes that address, and we pass
 * code and state to Hermes callback address. Hermes checks state against the expected one itself.
 */
export async function finishPluginFlow(id: string, pasted: string): Promise<PluginAuthFlow> {
  let q: URLSearchParams
  try {
    q = new URL(pasted.trim()).searchParams
  } catch {
    throw new HttpError(400, 'Paste the full address of the page you were redirected to after signing in')
  }
  if (!q.get('state') || !(q.get('code') || q.get('error'))) throw new HttpError(400, 'The address has no sign-in code')
  const flow = toFlow(await api<FlowSnapshot>('GET', `/api/mcp/oauth/flows/${seg(id)}`))
  const params = new URLSearchParams()
  for (const k of ['code', 'state', 'error', 'iss']) {
    const v = q.get(k)
    if (v) params.set(k, v)
  }
  const r = await gateway.http('GET', `/api/mcp/oauth/callback/${seg(flow.name)}?${params}`)
  if (r.status === 404) throw new HttpError(410, 'The sign-in expired, start over')
  if (r.status >= 400) throw new HttpError(400, 'Hermes did not accept this address: it is wrong or already used')
  return flow
}

/**
 * The service returns the browser here after sign-in. The route is public: on a phone the sign-in page opens
 * in a browser without the chat cookie. That is safe because Hermes only accepts a state it issued for this sign-in itself.
 */
export async function oauthReturn(name: string, query: URLSearchParams): Promise<{ ok: boolean; text: string }> {
  const params = new URLSearchParams()
  for (const k of ['code', 'state', 'error', 'iss']) {
    const v = query.get(k)
    if (v) params.set(k, v.slice(0, 4096))
  }
  if (!params.get('state')) return { ok: false, text: 'The address has no sign-in data.' }
  try {
    const r = await gateway.http('GET', `/api/mcp/oauth/callback/${seg(name)}?${params}`)
    if (r.status === 404) return { ok: false, text: 'This sign-in has expired. Go back to the chat and start over.' }
    if (r.status >= 400) return { ok: false, text: params.get('error') ? 'Access was not granted.' : 'Hermes did not accept the service response. Try again.' }
    return { ok: true, text: 'Hermes is finishing the connection. You can close this tab and go back to the chat: it shows whether it worked.' }
  } catch {
    return { ok: false, text: 'Hermes is unavailable right now. Try again in a minute.' }
  }
}
