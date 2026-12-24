// Full-text search over chat messages. The FTS index (messages_fts) is kept in step with the
// messages table by db triggers, so this route only reads.
import { type Ctx, HttpError, send } from '../http.ts'
import { searchMessages } from '../db.ts'

export async function searchRoutes({ res, url, path }: Ctx): Promise<boolean> {
  if (path !== '/api/search') return false
  const q = url.searchParams.get('q') ?? ''
  if (!q.trim()) throw new HttpError(400, 'Missing search query')
  const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit')) || 50))
  return send(res, 200, { results: searchMessages(q, limit) })
}