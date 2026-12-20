// Усе, що залежить від машини й домену, в одному місці. Значення беруться зі змінних оточення;
// `npm start` і `npm run dev` підвантажують їх із файлу .env поруч із package.json (див. .env.example).
// За замовчуванням чат працює на http://localhost:5190 з Hermes у ~/.hermes.
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { homedir, platform } from 'node:os'
import { join, resolve } from 'node:path'

const env = (k: string) => process.env[k]?.trim() || undefined
const expand = (p: string) => p.replace(/^~(?=$|\/)/, homedir())

export const ROOT = resolve(import.meta.dirname, '..')
/** Логін і пароль єдиного користувача. За замовчуванням config.yaml поруч із package.json. */
export const CONFIG_FILE = expand(env('CHAT_CONFIG') ?? join(ROOT, 'config.yaml'))
export const PORT = Number(env('PORT') ?? 5190)
/** На якій адресі слухати. За замовчуванням лише цей комп'ютер: назовні — через проксі чи тунель з HTTPS. */
export const BIND_HOST = env('BIND_HOST') ?? '127.0.0.1'

/** Домен, на якому чат відкривають у браузері (chat.example.com). Від нього залежать ключі доступу, посилання й пуші. */
export const PUBLIC_HOST = (env('PUBLIC_HOST') ?? 'localhost').toLowerCase()
export const PUBLIC_URL = (env('PUBLIC_URL') ?? (PUBLIC_HOST === 'localhost' ? `http://localhost:${PORT}` : `https://${PUBLIC_HOST}`)).replace(/\/+$/, '')

/** Тека Hermes (як HERMES_HOME у самого Hermes): .env, config.yaml, кеш, код агента. */
export const HERMES_HOME = expand(env('HERMES_HOME') ?? join(homedir(), '.hermes'))
export const hermesPath = (...parts: string[]) => join(HERMES_HOME, ...parts)
const configuredAgentDir = expand(env('HERMES_AGENT_DIR') ?? env('HERMES_HOME_AGENT') ?? hermesPath('hermes-agent'))
const configuredPython = expand(env('HERMES_PYTHON') ?? join(configuredAgentDir, 'venv', 'bin', 'python'))

/** Hermes щоразу оновлюється в нову теку (версійна папка MSIX), а стару видаляє — .env застаріває.
 * Живий gateway записує власний argv до gateway_state.json, тож звідти беремо чинний шлях payload. */
function agentDirFromGatewayState(): string | null {
  try {
    const st = JSON.parse(readFileSync(hermesPath('gateway_state.json'), 'utf8')) as { argv?: string[] }
    const main = (st.argv ?? []).find((a) => a.endsWith('main.py'))
    if (!main) return null
    // main.py лежить у <agent-dir>/hermes_cli/: знімаємо два рівні.
    const dir = resolve(main, '..', '..')
    return existsSync(dir) ? dir : null
  } catch {
    return null
  }
}

/** Python із tools/ у теці Hermes (інсталятор керує ним сам, оновлення застосунку його не чіпає). */
function pythonFromTools(): string | null {
  try {
    const dirs = readdirSync(hermesPath('tools')).filter((d) => d.startsWith('python-')).sort()
    const exe = join(hermesPath('tools'), dirs[dirs.length - 1] ?? '', platform() === 'win32' ? 'python.exe' : 'bin/python')
    return existsSync(exe) ? exe : null
  } catch {
    return null
  }
}

/** Шлях до агента, що переживає оновлення Hermes: якщо путь із .env зник — беремо живий з gateway_state.json. */
export function resolveHermesAgentDir(): string {
  if (existsSync(configuredAgentDir)) return configuredAgentDir
  const live = agentDirFromGatewayState()
  if (live) {
    console.warn(`[config] HERMES_AGENT_DIR (${configuredAgentDir}) не існує — беру живий шлях: ${live}`)
    return live
  }
  return configuredAgentDir
}

/** Python для запуску bridge.py: спочатку .env, інакше tools-копія інсталятора Hermes. */
export function resolveHermesPython(agentDir: string): string {
  if (existsSync(configuredPython)) return configuredPython
  const tools = pythonFromTools()
  if (tools) {
    console.warn(`[config] HERMES_PYTHON (${configuredPython}) не існує — беру tools-Python: ${tools}`)
    return tools
  }
  return join(agentDir, 'venv', 'bin', 'python')
}

export const HERMES_AGENT_DIR = resolveHermesAgentDir()
export const HERMES_PYTHON = resolveHermesPython(HERMES_AGENT_DIR)
/** API-сервер Hermes (Runs API, задачі за розкладом). */
export const HERMES_URL = (env('HERMES_URL') ?? 'http://127.0.0.1:8642').replace(/\/+$/, '')
/** Сховище Obsidian для бази знань. Не задано — бази знань у чаті немає. */
export const VAULT_PATH = env('VAULT_PATH') ? resolve(expand(env('VAULT_PATH')!)) : ''

/**
 * Необов’язковий роутер, що запускає чат на вимогу й зупиняє після простою.
 * Якщо задано, поки Hermes працює, чат раз на 5 хвилин стукає до себе через нього, щоб його не зупинили.
 */
export const ROUTER_URL = (env('ROUTER_URL') ?? '').replace(/\/+$/, '')

/** Контакт для служб пушів (VAPID): mailto: або https-адреса. */
export const VAPID_SUBJECT = env('VAPID_SUBJECT') ?? (PUBLIC_URL.startsWith('https://') ? PUBLIC_URL : 'mailto:hermes-chat@localhost')

export const IS_MAC = platform() === 'darwin'
