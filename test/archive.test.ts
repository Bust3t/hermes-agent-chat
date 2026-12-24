import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { Readable } from 'node:stream'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import type { IncomingMessage, ServerResponse } from 'node:http'

// db.ts opens the database in DATA_DIR at import time: only a temp folder, never the real data.
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'chat-archive-test-'))
const { createChat, updateChat, listChats } = await import('../server/db.ts')
const { chatRoutes } = await import('../server/routes/chats.ts')

/** Run a PATCH through chatRoutes with a JSON body; captures status and body. */
async function patch(id: string, body: unknown) {
  const out = { status: 0, body: '' }
  const res = {
    writeHead(status: number) {
      out.status = status
    },
    end(data?: string) {
      out.body = data ?? ''
    },
  } as unknown as ServerResponse
  const req = Readable.from([Buffer.from(JSON.stringify(body))]) as unknown as IncomingMessage
  ;(req as unknown as { headers: Record<string, string> }).headers = { 'content-type': 'application/json' }
  const path = `/api/chats/${id}`
  const handled = await chatRoutes({ req, res, url: new URL('http://localhost' + path), path, method: 'PATCH' })
  assert.equal(handled, true, `route should handle PATCH ${path}`)
  return out
}

describe('chat archive', () => {
  test('new chats are not archived; updateChat flips the flag and listChats reports it', () => {
    const c = createChat('arc-1', 'sess-arc-1', null, 'api')
    assert.equal(c.archived, false)
    updateChat(c.id, { archived: true })
    const row = listChats().find((x) => x.id === c.id)
    assert.equal(row?.archived, true)
    updateChat(c.id, { archived: false })
    assert.equal(listChats().find((x) => x.id === c.id)?.archived, false)
  })

  test('PATCH /api/chats/:id accepts archived and ignores non-boolean values', async () => {
    const c = createChat('arc-2', 'sess-arc-2', null, 'api')
    const ok = await patch(c.id, { archived: true })
    assert.equal(ok.status, 200)
    assert.equal(listChats().find((x) => x.id === c.id)?.archived, true)
    const bad = await patch(c.id, { archived: 'yes' })
    assert.equal(bad.status, 200)
    assert.equal(listChats().find((x) => x.id === c.id)?.archived, true)
  })
})