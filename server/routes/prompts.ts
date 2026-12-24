// Prompt library: reusable text snippets the person saves and invokes from the composer's "/" menu.
import { type Ctx, HttpError, readJson, send } from '../http.ts'
import { createPrompt, deletePrompt, listPrompts, updatePrompt } from '../db.ts'

/** Names double as slash commands, so they stay short and free of characters that would
 *  collide with the "/" trigger or look like shell metacharacters. */
const NAME_RE = /^[\p{L}\p{N}][\p{L}\p{N} _-]{0,39}$/u
const TEXT_MAX = 8000

function nameError(name: string) {
  if (!NAME_RE.test(name)) throw new HttpError(400, 'Prompt name must be 1-40 letters, digits, spaces, underscores or hyphens')
}

export async function promptRoutes({ req, res, path, method }: Ctx): Promise<boolean> {
  if (method === 'GET' && path === '/api/prompts') return send(res, 200, { prompts: listPrompts() })
  if (method === 'POST' && path === '/api/prompts') {
    const body = await readJson<{ name?: unknown; text?: unknown }>(req)
    const name = String(body.name ?? '').trim()
    const text = String(body.text ?? '').trim()
    nameError(name)
    if (!text) throw new HttpError(400, 'Prompt text is empty')
    if (text.length > TEXT_MAX) throw new HttpError(400, `Prompt text is too long (up to ${TEXT_MAX} characters)`)
    try {
      return send(res, 200, { prompt: createPrompt(name, text) })
    } catch (err) {
      // node:sqlite reports uniqueness as errcode 2067 (SQLITE_CONSTRAINT) with the name in the message.
      const e = err as { errcode?: number; message?: string }
      if (e.errcode === 2067 || /UNIQUE constraint/i.test(e.message ?? '')) throw new HttpError(409, 'A prompt with this name already exists')
      throw err
    }
  }
  const m = path.match(/^\/api\/prompts\/([\w-]+)$/)
  if (!m) return false
  const id = m[1]!
  if (method === 'PATCH') {
    const body = await readJson<{ name?: unknown; text?: unknown }>(req)
    const name = body.name === undefined ? undefined : String(body.name).trim()
    const text = body.text === undefined ? undefined : String(body.text).trim()
    if (name !== undefined) nameError(name)
    if (text !== undefined && (!text || text.length > TEXT_MAX)) throw new HttpError(400, `Prompt text must be 1-${TEXT_MAX} characters`)
    const prompt = updatePrompt(id, name, text)
    if (!prompt) throw new HttpError(404, 'Prompt not found')
    return send(res, 200, { prompt })
  }
  if (method === 'DELETE' && path === `/api/prompts/${id}`) {
    if (!deletePrompt(id)) throw new HttpError(404, 'Prompt not found')
    return send(res, 200, { ok: true })
  }
  return false
}