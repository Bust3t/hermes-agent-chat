// Setup check: npm run doctor. Changes nothing, only reports what is ready, what isn't and how to fix it.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parse as parseYaml } from 'yaml'
import {
  CONFIG_FILE,
  HERMES_AGENT_DIR,
  HERMES_HOME,
  HERMES_PYTHON,
  HERMES_URL,
  IS_MAC,
  PORT,
  PUBLIC_HOST,
  PUBLIC_URL,
  ROOT,
  ROUTER_URL,
  VAULT_PATH,
  hermesPath,
} from '../server/config.ts'

const DATA_DIR = process.env.DATA_DIR ?? join(ROOT, 'data')
/** Oldest Hermes Agent version the chat has been tested with. */
const HERMES_TESTED = '0.22'
const [TESTED_MAJOR, TESTED_MINOR] = HERMES_TESTED.split('.').map(Number) as [number, number]
let problems = 0
const ok = (m: string) => console.log(`  ✓ ${m}`)
const warn = (m: string, fix?: string) => console.log(`  ⚠ ${m}${fix ? `\n      → ${fix}` : ''}`)
const fail = (m: string, fix: string) => {
  problems++
  console.log(`  ✗ ${m}\n      → ${fix}`)
}
const section = (t: string) => console.log(`\n${t}`)

section('Chat')
const [major, minor] = process.versions.node.split('.').map(Number) as [number, number]
if (major > 22 || (major === 22 && minor >= 18)) ok(`Node ${process.versions.node}`)
else fail(`Node ${process.versions.node}`, 'Node 22.18 or newer is required (the server is TypeScript with no build step)')
if (existsSync(join(ROOT, 'node_modules'))) ok('dependencies installed')
else fail('no node_modules', 'npm ci')
if (existsSync(join(ROOT, 'dist', 'index.html'))) ok('frontend built')
else fail('frontend not built', 'npm run build')
const cfgFile = CONFIG_FILE
if (!existsSync(cfgFile)) fail(`no ${cfgFile} (username and password)`, 'npm run setup')
else {
  const c = parseYaml(readFileSync(cfgFile, 'utf8')) as { username?: string; password?: string } | null
  if (!c?.username || !c?.password) fail('config.yaml has no username or password', 'set both fields')
  else if (String(c.password).length < 12) warn('password is shorter than 12 characters', 'a long random one is better; after signing in, add a passkey (Face ID) and disable the password')
  else ok(`sign-in: ${c.username}`)
}
if (existsSync(join(ROOT, '.env'))) ok('.env found')
else warn('no .env — defaults are in effect', 'cp .env.example .env and fill in PUBLIC_HOST')
console.log(`    address: ${PUBLIC_URL} (the server listens on port ${PORT})`)
if (PUBLIC_HOST === 'localhost') warn('PUBLIC_HOST = localhost: the chat opens on this computer only', 'for a phone you need a domain with HTTPS (Cloudflare Tunnel, Caddy, etc.) and PUBLIC_HOST in .env')
if (ROUTER_URL) console.log(`    router: ${ROUTER_URL}`)

section(`Hermes (${HERMES_HOME})`)
if (!existsSync(HERMES_HOME)) fail('no Hermes directory', 'install Hermes Agent or set HERMES_HOME in .env')
else {
  ok('Hermes directory exists')
  let key = ''
  try {
    key = /^API_SERVER_KEY=["']?([^"'\n]+)/m.exec(readFileSync(hermesPath('.env'), 'utf8'))?.[1] ?? ''
  } catch {
    /* no .env */
  }
  if (key) ok('API_SERVER_KEY is in Hermes\' .env')
  else fail('no API_SERVER_KEY in Hermes\' .env', 'enable the Hermes API server and set API_SERVER_KEY (see the Hermes docs)')
  try {
    const r = await fetch(`${HERMES_URL}/health`, { signal: AbortSignal.timeout(4000) })
    if (r.ok) ok(`API server is responding (${HERMES_URL})`)
    else fail(`API server answered ${r.status}`, 'check that the Hermes gateway is running with the API server')
  } catch {
    fail(`API server is not responding (${HERMES_URL})`, 'start the Hermes gateway: hermes gateway start')
  }
  if (existsSync(hermesPath('gateway.sock'))) ok('gateway.sock exists (native protocol)')
  else fail('no gateway.sock', 'the Hermes gateway is not running: hermes gateway start')
  if (!existsSync(HERMES_PYTHON)) fail(`no Hermes Python: ${HERMES_PYTHON}`, 'set HERMES_PYTHON or HERMES_AGENT_DIR in .env')
  else {
    try {
      execFileSync(HERMES_PYTHON, ['-c', 'import hermes_cli.gateway_client'], {
        env: { ...process.env, PYTHONPATH: HERMES_AGENT_DIR, HERMES_HOME },
        stdio: 'ignore',
        timeout: 20_000,
      })
      ok('the bridge to the gateway imports')
    } catch {
      fail('Hermes Python does not import hermes_cli.gateway_client', 'update Hermes Agent or check HERMES_AGENT_DIR')
    }
  }

  // The chat speaks the Hermes gateway's internal protocol; tested with this version.
  let version = ''
  try {
    version = execFileSync('git', ['describe', '--tags'], { cwd: HERMES_AGENT_DIR, timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim()
  } catch {
    /* not a git copy */
  }
  const [vMajor = 0, vMinor = 0] = (/^v?(\d+)\.(\d+)/.exec(version)?.slice(1) ?? []).map(Number)
  if (!version) warn('Hermes version not determined', `the chat has been tested with Hermes ${HERMES_TESTED}; other versions may speak a different gateway protocol`)
  else if (vMajor > TESTED_MAJOR || (vMajor === TESTED_MAJOR && vMinor >= TESTED_MINOR)) ok(`Hermes ${version}`)
  else fail(`Hermes ${version} is older than ${HERMES_TESTED}`, 'update Hermes Agent: hermes update')

  let tz = process.env.HERMES_TIMEZONE ?? ''
  try {
    tz ||= String((parseYaml(readFileSync(hermesPath('config.yaml'), 'utf8')) as { timezone?: unknown } | null)?.timezone ?? '')
  } catch {
    /* no config.yaml */
  }
  const local = Intl.DateTimeFormat().resolvedOptions().timeZone
  if (tz.trim()) ok(`schedule time zone: ${tz}`)
  else warn('no time zone set in Hermes: after a daylight saving switch the first job run may shift by an hour', `add timezone: ${local} to ${hermesPath('config.yaml')}`)
}

section('Hermes writes to the chat (webchat plugin, optional)')
const pluginCfg = hermesPath('plugins', 'webchat', 'config.json')
if (!existsSync(pluginCfg)) warn('plugin not installed: scheduled job results will not arrive in the chat', 'npm run setup:hermes')
else {
  const mine = join(DATA_DIR, '.hermes-hook-token')
  let cfg: { url?: string; token_file?: string } = {}
  try {
    cfg = JSON.parse(readFileSync(pluginCfg, 'utf8')) as typeof cfg
  } catch {
    /* corrupted file — below we say to reinstall */
  }
  if (!existsSync(mine)) warn('the chat has not run yet, so there is no token for the plugin', 'npm start, then npm run setup:hermes')
  else if (!cfg.token_file || !existsSync(cfg.token_file) || readFileSync(cfg.token_file, 'utf8').trim() !== readFileSync(mine, 'utf8').trim())
    warn('the plugin is configured for another chat or has no token', 'npm run setup:hermes')
  else ok(`the plugin is configured for ${cfg.url}`)
}

section('Knowledge base (Obsidian, optional)')
if (!VAULT_PATH) console.log('    disabled: to enable it, set VAULT_PATH in the chat .env (the path to the Obsidian vault)')
else {
  console.log(`    vault: ${VAULT_PATH}`)
  let mirror = ''
  try {
    mirror = String((JSON.parse(readFileSync(join(DATA_DIR, 'vault', '.mirror.json'), 'utf8')) as { source?: unknown }).source ?? '')
  } catch {
    /* no mirror */
  }
  if (mirror && resolve(mirror) === VAULT_PATH) ok('the vault copy for the chat is being updated (mirror)')
  else if (IS_MAC && VAULT_PATH.includes('/Library/Mobile Documents/')) warn('the vault is in iCloud: the chat service has no access there', 'npm run setup:vault-mirror (a copy for the chat)')
  else if (existsSync(VAULT_PATH)) ok('the vault directory exists')
  else fail('no vault directory', 'check VAULT_PATH in the chat .env')
}

console.log(problems ? `\nProblems: ${problems}. Fix what is marked ✗ and run it again.` : '\nAll set. Start with: npm start')
process.exit(problems ? 1 : 0)
