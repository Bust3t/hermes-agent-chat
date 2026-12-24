import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { Readable } from 'node:stream'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import type { IncomingMessage, ServerResponse } from 'node:http'

// db.ts opens the database in DATA_DIR at import time: only a temp folder, never the real data.
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'chat-prompts-test-'))
const { listPrompts, createPrompt, updatePrompt, deletePrompt } = await import('../server/db.ts')
const { promptRoutes } = await import('../server/routes/prompts.ts')

/** Minimal req/res stand-ins: readBody iterates the req stream, send() ends the res. */
function call(method: string, path: string, body?: unknown) {
  const out = { status: 0, body: '' }
  const res = {
    writeHead(status: number) {
      out.status = status
    },
    end(data?: string) {
      out.body = data ?? ''
    },
  } as unknown as ServerResponse
  const payload = body === undefined ? '' : JSON.stringify(body)
  const req = Readable.from([Buffer.from(payload)]) as unknown as IncomingMessage
  ;(req as unknown as { headers: Record<string, string> }).headers = { 'content-type': 'application/json' }
  return { c: { req, res, url: new URL('http://test' + path), path, method }, out }
}

describe('prompt library', () => {
  test('create and list round-trip, names sorted case-insensitively', async () => {
    const created = createPrompt('deploy-check', 'run the deploy checklist')
    createPrompt('Alpha summary', 'summarise the week')
    const names = listPrompts().map((p) => p.name)
    assert.deepEqual(names, ['Alpha summary', 'deploy-check'])
    assert.equal(created.text, 'run the deploy checklist')
  })

  test('duplicate names are rejected with 409', async () => {
    const { c } = await call('POST', '/api/prompts', { name: 'deploy-check', text: 'other text' })
    await assert.rejects(() => promptRoutes(c), (e: unknown) => (e as { status?: number }).status === 409)
  })

  test('invalid names and empty text are rejected with 400', async () => {
    const badName = await call('POST', '/api/prompts', { name: 'has/slash', text: 'x' })
    await assert.rejects(() => promptRoutes(badName.c), (e: unknown) => (e as { status?: number }).status === 400)
    const empty = await call('POST', '/api/prompts', { name: 'fine name', text: '   ' })
    await assert.rejects(() => promptRoutes(empty.c), (e: unknown) => (e as { status?: number }).status === 400)
  })

  test('patch updates name and text; unknown ids are 404', async () => {
    const p = createPrompt('old name', 'old text')
    const patch = await call('PATCH', `/api/prompts/${p.id}`, { name: 'new name', text: 'new text' })
    await promptRoutes(patch.c)
    assert.equal(patch.out.status, 200)
    const updated = listPrompts().find((x) => x.id === p.id)
    assert.equal(updated?.name, 'new name')
    assert.equal(updated?.text, 'new text')
    const missing = await call('PATCH', '/api/prompts/does-not-exist', { name: 'x', text: 'y' })
    await assert.rejects(() => promptRoutes(missing.c), (e: unknown) => (e as { status?: number }).status === 404)
  })

  test('delete removes the prompt; deleting twice is 404', async () => {
    const p = createPrompt('doomed', 'bye')
    const del = await call('DELETE', `/api/prompts/${p.id}`)
    await promptRoutes(del.c)
    assert.equal(del.out.status, 200)
    assert.equal(deletePrompt(p.id), false)
    const again = await call('DELETE', `/api/prompts/${p.id}`)
    await assert.rejects(() => promptRoutes(again.c), (e: unknown) => (e as { status?: number }).status === 404)
    assert.equal(updatePrompt(p.id, undefined, undefined), null)
  })

  test('routes list prompts and ignore foreign paths', async () => {
    const list = await call('GET', '/api/prompts')
    const handled = await promptRoutes(list.c)
    assert.equal(handled, true)
    assert.equal(list.out.status, 200)
    assert.ok(JSON.parse(list.out.body).prompts.length >= 1)
    const foreign = await call('GET', '/api/whatever')
    assert.equal(await promptRoutes(foreign.c), false)
  })
})