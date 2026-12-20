// Translating descriptions (Hermes catalogs are in English) with the Hermes helper model — the one that writes session names.
// translate.py runs as a one-off process inside the Hermes environment itself: the command comes from the stock
// `hermes --print-runtime-command`; we only substitute our own script. Each text is translated once.
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { getTranslations, saveTranslation } from './db.ts'
import { HttpError } from './http.ts'
import { hermesEnv, hermesScript } from './runtime.ts'

const SCRIPT = join(import.meta.dirname, 'translate.py')
export const MAX_TEXTS = 20
export const MAX_LENGTH = 4000

async function runModel(texts: string[]): Promise<string[]> {
  const [cmd, ...args] = await hermesScript(SCRIPT)
  return new Promise((resolve, reject) => {
    const child = spawn(cmd!, args, { env: hermesEnv(), stdio: ['pipe', 'pipe', 'ignore'], timeout: 120_000 })
    let out = ''
    child.stdout.on('data', (d: Buffer) => (out += d.toString()))
    child.on('error', reject)
    child.on('close', () => {
      try {
        const r = JSON.parse(out.trim().split('\n').at(-1) ?? '') as { translations?: string[]; error?: string }
        if (r.translations) resolve(r.translations)
        else reject(new Error(r.error ?? 'empty answer'))
      } catch {
        reject(new Error('Hermes did not respond'))
      }
    })
    child.stdin.end(JSON.stringify({ texts, lang: 'Ukrainian' }))
  })
}

const keyOf = (text: string) => createHash('sha256').update(`uk\n${text}`).digest('hex')

/** Untranslated texts go to the model in one request; the rest come from cache. */
export async function translate(texts: string[]): Promise<string[]> {
  if (texts.length > MAX_TEXTS || texts.some((t) => t.length > MAX_LENGTH)) throw new HttpError(400, 'Too much text to translate')
  const keys = texts.map(keyOf)
  const cached = getTranslations(keys)
  const missing = [...new Set(texts.filter((_, i) => !cached.has(keys[i]!)))]
  if (missing.length) {
    let fresh: string[]
    try {
      fresh = await runModel(missing)
    } catch (err) {
      throw new HttpError(502, `Could not translate: ${(err as Error).message}`)
    }
    missing.forEach((t, i) => {
      const k = keyOf(t)
      saveTranslation(k, fresh[i]!)
      cached.set(k, fresh[i]!)
    })
  }
  return keys.map((k) => cached.get(k)!)
}
