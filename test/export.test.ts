// Chat export: pure Markdown assembler + the download route.
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

// db.ts opens the database in DATA_DIR at import time: only a temp folder, never the real data.
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'chat-export-test-'))
const { createChat, insertMessage } = await import('../server/db.ts')
const { chatRoutes } = await import('../server/routes/chats.ts')
const { chatMarkdown } = await import('../server/export.ts')
import type { MessageRow } from '../server/db.ts'

const NOW = Date.parse('2026-12-24T12:00:00.000Z')

function msg(partial: Partial<MessageRow>): MessageRow {
  return {
    id: partial.id ?? 'm1',
    chatId: 'c1',
    role: 'user',
    text: '',
    attachments: [],
    parts: [],
    status: 'done',
    error: null,
    usage: null,
    model: null,
    runId: null,
    lastSeq: -1,
    createdAt: NOW,
    finishedAt: NOW,
    ...partial,
  }
}

/** The bits of ServerResponse the export route touches; captures status, headers and body. */
function mockRes() {
  const out = { status: 0, headers: {} as Record<string, string>, body: '' }
  const res = {
    writeHead(status: number, headers?: Record<string, string>) {
      out.status = status
      for (const [k, v] of Object.entries(headers ?? {})) out.headers[k.toLowerCase()] = String(v)
    },
    end(data?: string) {
      out.body = data ?? ''
    },
  }
  return { out, res: res as unknown as ServerResponse }
}

async function get(path: string) {
  const { out, res } = mockRes()
  const url = new URL('http://localhost' + path)
  const handled = await chatRoutes({ req: {} as unknown as IncomingMessage, res, url, path: url.pathname, method: 'GET' })
  assert.equal(handled, true, `route should handle ${path}`)
  return out
}

test('assembler: header carries title, count and export date; roles become headings', () => {
  const md = chatMarkdown(
    { title: 'My chat' },
    [msg({ id: 'a', role: 'user', text: 'hello' }), msg({ id: 'b', role: 'assistant', text: 'hi', model: 'gpt-x' })],
    NOW,
  )
  assert.ok(md.startsWith('# My chat'), md.slice(0, 80))
  assert.ok(md.includes('2 messages'))
  assert.ok(md.includes('2026-12-24'))
  assert.ok(md.includes('## You'))
  assert.ok(md.includes('## Hermes'))
  assert.ok(md.includes('hello'))
  assert.ok(md.includes('hi'))
  assert.ok(md.includes('gpt-x'), 'model of the answer is part of the export')
})

test('assembler: attachments become links to the uploads route', () => {
  const md = chatMarkdown(
    { title: 't' },
    [msg({ id: 'a', role: 'user', text: 'see', attachments: [{ id: 'up1', name: 'notes.md', mime: 'text/markdown', size: 10 }] })],
    NOW,
  )
  assert.ok(md.includes('[notes.md](/api/uploads/up1)'), md)
})

test('assembler: empty chat exports just the header', () => {
  const md = chatMarkdown({ title: 'Empty' }, [], NOW)
  assert.ok(md.startsWith('# Empty'))
  assert.ok(md.includes('0 messages'))
})

test('route: 200 with markdown content type and attachment filename', async () => {
  createChat('exp-chat', 'Export me', null)
  insertMessage(msg({ id: 'e1', chatId: 'exp-chat', role: 'user', text: 'first' }))
  const out = await get('/api/chats/exp-chat/export')
  assert.equal(out.status, 200)
  assert.match(out.headers['content-type'] ?? '', /text\/markdown/)
  assert.match(out.headers['content-disposition'] ?? '', /^attachment; /)
  assert.ok(out.headers['content-disposition']?.includes('.md'), 'filename ends in .md')
  assert.ok(out.body.includes('first'))
})

test('route: unknown chat rejects with 404', async () => {
  const { out, res } = mockRes()
  const url = new URL('http://localhost/api/chats/nope/export')
  await assert.rejects(
    chatRoutes({ req: {} as unknown as IncomingMessage, res, url, path: url.pathname, method: 'GET' }),
    (e: { status?: number }) => e?.status === 404,
  )
  assert.equal(out.status, 0)
})