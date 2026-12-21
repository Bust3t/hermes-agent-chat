import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test } from 'node:test'

// db.ts opens the database in DATA_DIR at import time: only a temp folder, never the real data.
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'chat-routes-test-'))
const { createChat, insertMessage } = await import('../server/db.ts')
const { chatRoutes } = await import('../server/routes/chats.ts')
const { HttpError } = await import('../server/http.ts')
import type { MessageRow } from '../server/db.ts'
import type { Attachment } from '../src/shared.ts'

/** The bits of ServerResponse that send() touches; captures status and body for assertions. */
function mockRes() {
  const out = { status: 0, body: '' }
  const res = {
    writeHead(status: number) {
      out.status = status
    },
    end(data?: string) {
      out.body = data ?? ''
    },
  }
  return { out, res: res as unknown as ServerResponse }
}

/** Run a GET through chatRoutes. The login check lives in the dispatcher, not here, so this reaches the route directly. */
async function get(path: string) {
  const { out, res } = mockRes()
  const url = new URL('http://localhost' + path)
  const handled = await chatRoutes({ req: {} as unknown as IncomingMessage, res, url, path: url.pathname, method: 'GET' })
  assert.equal(handled, true, `route should handle ${path}`)
  return { status: out.status, body: out.body }
}

/** Seed a chat; message n gets id `<chatId>-m<n>` and an increasing createdAt so page order is deterministic. */
function seed(chatId: string, messages: Array<Partial<MessageRow>>): void {
  createChat(chatId, '', null)
  messages.forEach((m, i) => {
    insertMessage({
      id: `${chatId}-m${i + 1}`,
      chatId,
      role: 'user',
      text: '',
      attachments: [],
      parts: [],
      status: 'done',
      error: null,
      usage: null,
      model: null,
      createdAt: 1000 + i,
      finishedAt: 1000 + i,
      runId: null,
      lastSeq: -1,
      ...m,
    })
  })
}

const IMG: Attachment = { id: 'att-img', name: 'photo.png', mime: 'image/png', size: 123 }
const PDF: Attachment = { id: 'att-pdf', name: 'doc.pdf', mime: 'application/pdf', size: 456 }

describe('lazy-loading chat routes', () => {
  test('GET /api/chats/:id returns the newest page plus the cursor', async () => {
    seed('rt-view', Array.from({ length: 5 }, (_, i) => ({ text: `message ${i + 1}` })))
    const { status, body } = await get('/api/chats/rt-view')
    assert.equal(status, 200)
    const view = JSON.parse(body) as { chat: { id: string }; messages: { id: string }[]; hasMore: boolean; nextBefore: string | null }
    assert.equal(view.chat.id, 'rt-view')
    assert.equal(view.messages.length, 5) // fits in the default page (50)
    assert.equal(view.hasMore, false)
    assert.equal(view.nextBefore, 'rt-view-m1') // the oldest loaded id is the cursor for older pages
  })

  test('GET /api/chats/:id/messages walks older pages without overlap', async () => {
    seed('rt-page', Array.from({ length: 5 }, (_, i) => ({ text: `message ${i + 1}` })))
    const first = JSON.parse((await get('/api/chats/rt-page/messages?limit=2')).body) as {
      messages: { id: string }[]
      hasMore: boolean
      nextBefore: string | null
    }
    assert.equal(first.messages.length, 2)
    assert.equal(first.hasMore, true)
    // Newest two (m4, m5), ascending; the cursor is the oldest of those (m4).
    assert.deepEqual(first.messages.map((m) => m.id), ['rt-page-m4', 'rt-page-m5'])
    assert.equal(first.nextBefore, 'rt-page-m4')

    const second = JSON.parse((await get(`/api/chats/rt-page/messages?limit=2&before=${first.nextBefore}`)).body) as {
      messages: { id: string }[]
      hasMore: boolean
    }
    // Older than m4 -> m2, m3 ascending; m1 is still further back.
    assert.deepEqual(second.messages.map((m) => m.id), ['rt-page-m2', 'rt-page-m3'])
    assert.equal(second.hasMore, true)
  })

  test('GET /api/chats/:id/resources collects media, files and links from the whole chat', async () => {
    seed('rt-res', [
      { text: 'look at https://example.com/page', attachments: [IMG] },
      { role: 'assistant', text: 'see https://example.com/other too', attachments: [PDF] },
      { text: 'nothing to collect here' },
    ])
    const { status, body } = await get('/api/chats/rt-res/resources')
    assert.equal(status, 200)
    const res = JSON.parse(body) as {
      media: { messageId: string; attachment: Attachment }[]
      files: { messageId: string; attachment: Attachment }[]
      links: { messageId: string; url: string }[]
    }
    assert.equal(res.media.length, 1)
    assert.equal(res.media[0]!.attachment.id, 'att-img')
    assert.equal(res.files.length, 1)
    assert.equal(res.files[0]!.attachment.id, 'att-pdf')
    assert.equal(res.links.length, 2)
    assert.deepEqual(res.links.map((l) => l.url).sort(), ['https://example.com/other', 'https://example.com/page'])
    // Every item points back at its message for "show in chat".
    assert.ok(res.links.every((l) => typeof l.messageId === 'string' && l.messageId.length > 0))
  })

  test('an unknown chat is a 404 on both new routes', async () => {
    await assert.rejects(() => get('/api/chats/no-such-chat/messages'), (e: unknown) => e instanceof HttpError && e.status === 404)
    await assert.rejects(() => get('/api/chats/no-such-chat/resources'), (e: unknown) => e instanceof HttpError && e.status === 404)
  })
})