// Everything that depends on the machine and the domain in one place. Values come from environment variables;
// `npm start` and `npm run dev` load them from the .env file next to package.json (see .env.example).
// By default the chat runs on http://localhost:5190 with Hermes in ~/.hermes.
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { homedir, platform } from 'node:os'
import { join, resolve } from 'node:path'

const env = (k: string) => process.env[k]?.trim() || undefined
const expand = (p: string) => p.replace(/^~(?=$|\/)/, homedir())

export const ROOT = resolve(import.meta.dirname, '..')
/** Login and password of the single user. Defaults to config.yaml next to package.json. */
export const CONFIG_FILE = expand(env('CHAT_CONFIG') ?? join(ROOT, 'config.yaml'))
export const PORT = Number(env('PORT') ?? 5190)
/** Which address to listen on. Defaults to this computer only: expose it through a proxy or an HTTPS tunnel. */
export const BIND_HOST = env('BIND_HOST') ?? '127.0.0.1'

/** The domain the chat is opened on in a browser (chat.example.com). Passkeys, links and pushes depend on it. */
export const PUBLIC_HOST = (env('PUBLIC_HOST') ?? 'localhost').toLowerCase()
export const PUBLIC_URL = (env('PUBLIC_URL') ?? (PUBLIC_HOST === 'localhost' ? `http://localhost:${PORT}` : `https://${PUBLIC_HOST}`)).replace(/\/+$/, '')

/** The Hermes directory (like HERMES_HOME in Hermes itself): .env, config.yaml, cache, agent code. */
export const HERMES_HOME = expand(env('HERMES_HOME') ?? join(homedir(), '.hermes'))
export const hermesPath = (...parts: string[]) => join(HERMES_HOME, ...parts)
const configuredAgentDir = expand(env('HERMES_AGENT_DIR') ?? env('HERMES_HOME_AGENT') ?? hermesPath('hermes-agent'))
const configuredPython = expand(env('HERMES_PYTHON') ?? join(configuredAgentDir, 'venv', 'bin', 'python'))

/** Hermes updates into a new directory every time (a versioned MSIX folder) and deletes the old one — so .env goes stale.
 * A live gateway writes its own argv to gateway_state.json, so we take the current payload path from there. */
function agentDirFromGatewayState(): string | null {
  try {
    const st = JSON.parse(readFileSync(hermesPath('gateway_state.json'), 'utf8')) as { argv?: string[] }
    const main = (st.argv ?? []).find((a) => a.endsWith('main.py'))
    if (!main) return null
    // main.py lives in <agent-dir>/hermes_cli/: we strip two levels.
    const dir = resolve(main, '..', '..')
    return existsSync(dir) ? dir : null
  } catch {
    return null
  }
}

/** Python from tools/ in the Hermes directory (the installer manages it itself; app updates leave it alone). */
function pythonFromTools(): string | null {
  try {
    const dirs = readdirSync(hermesPath('tools')).filter((d) => d.startsWith('python-')).sort()
    const exe = join(hermesPath('tools'), dirs[dirs.length - 1] ?? '', platform() === 'win32' ? 'python.exe' : 'bin/python')
    return existsSync(exe) ? exe : null
  } catch {
    return null
  }
}

/** Path to the agent that survives Hermes updates: if the path from .env is gone — take the live one from gateway_state.json. */
export function resolveHermesAgentDir(): string {
  if (existsSync(configuredAgentDir)) return configuredAgentDir
  const live = agentDirFromGatewayState()
  if (live) {
    console.warn(`[config] HERMES_AGENT_DIR (${configuredAgentDir}) does not exist — using the live path: ${live}`)
    return live
  }
  return configuredAgentDir
}

/** Python to run bridge.py: .env first, otherwise the installer's tools copy of Hermes. */
export function resolveHermesPython(agentDir: string): string {
  if (existsSync(configuredPython)) return configuredPython
  const tools = pythonFromTools()
  if (tools) {
    console.warn(`[config] HERMES_PYTHON (${configuredPython}) does not exist — using tools-Python: ${tools}`)
    return tools
  }
  return join(agentDir, 'venv', 'bin', 'python')
}

export const HERMES_AGENT_DIR = resolveHermesAgentDir()
export const HERMES_PYTHON = resolveHermesPython(HERMES_AGENT_DIR)
/** Hermes API server (Runs API, scheduled jobs). */
export const HERMES_URL = (env('HERMES_URL') ?? 'http://127.0.0.1:8642').replace(/\/+$/, '')
/** The Obsidian vault for the knowledge base. If unset — the chat has no knowledge base. */
export const VAULT_PATH = env('VAULT_PATH') ? resolve(expand(env('VAULT_PATH')!)) : ''

/**
 * Optional router that starts the chat on demand and stops it when idle.
 * If set, while Hermes is working the chat pings itself through it every 5 minutes so it is not stopped.
 */
export const ROUTER_URL = (env('ROUTER_URL') ?? '').replace(/\/+$/, '')

/** Contact for push services (VAPID): a mailto: or https address. */
export const VAPID_SUBJECT = env('VAPID_SUBJECT') ?? (PUBLIC_URL.startsWith('https://') ? PUBLIC_URL : 'mailto:hermes-chat@localhost')

export const IS_MAC = platform() === 'darwin'
