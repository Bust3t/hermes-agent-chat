import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test } from 'node:test'

// db.ts opens the database in DATA_DIR at import time: only a temp folder, never the real data.
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'chat-temp-test-'))
const { createChat, updateChat, listChats, getChat, insertMessage, searchMessages } = await import('../server/db.ts')
const { chatRoutes } = await import('../server/routes/chats.ts')
import type { MessageRow } from '../server/db.ts'

function seedMessage(chatId: string, id: string, text: string): void {
  const m: MessageRow = {
    id,
    chatId,
    role: 'user',
    text,
    attachments: [],
    parts: [],
    status: 'done',
    error: null,
    usage: null,
    model: null,
    runId: null,
    lastSeq: -1,
    createdAt: Date.now(),
    finishedAt: Date.now(),
  }
  insertMessage(m)
}

/** Unique fixture tokens: porter stemming collides across tests in one db. */
const uniq = () => Math.random().toString(36).slice(2, 10)

describe('temporary chats', () => {
  test('hidden from listChats, reachable by id, visible to an all-chats list', () => {
    const id = 'TMPH' + uniq()
    createChat(id, '', null)
    updateChat(id, { temporary: true })
    assert.equal(getChat(id)?.temporary, true, 'the chat is flagged temporary')
    assert.equal(listChats().some((c) => c.id === id), false, 'hidden from the sidebar list')
    assert.equal(listChats(true).some((c) => c.id === id), true, 'included when everything is asked for (delete-all, sync)')
  })

  test('search skips messages of temporary chats', () => {
    const token = 'zebrafruit' + uniq()
    const norm = 'TMPN' + uniq()
    const temp = 'TMPT' + uniq()
    createChat(norm, '', null)
    createChat(temp, '', null)
    updateChat(temp, { temporary: true })
    seedMessage(norm, norm + '-m1', `normal chat mentions ${token}`)
    seedMessage(temp, temp + '-m1', `temporary chat mentions ${token}`)
    const hits = searchMessages(token)
    assert.ok(hits.some((h) => h.chatId === norm), 'the normal chat is searchable')
    assert.equal(hits.some((h) => h.chatId === temp), false, 'the temporary chat is not')
  })

  test('GET /api/chats hides temporary chats; GET /api/chats/:id exposes the flag', async () => {
    const id = 'TMPR' + uniq()
    createChat(id, '', null)
    updateChat(id, { temporary: true })
    const out: { status: number; body: string } = { status: 0, body: '' }
    const res = {
      writeHead(status: number) {
        out.status = status
      },
      end(data?: string) {
        out.body = data ?? ''
      },
    } as unknown as ServerResponse
    const url = new URL('http://localhost/api/chats')
    await chatRoutes({ req: {} as unknown as IncomingMessage, res, url, path: url.pathname, method: 'GET' })
    assert.equal(out.status, 200)
    assert.equal((JSON.parse(out.body) as Array<{ id: string }>).some((c) => c.id === id), false, 'not in the list')

    const out2: { status: number; body: string } = { status: 0, body: '' }
    const res2 = {
      writeHead(status: number) {
        out2.status = status
      },
      end(data?: string) {
        out2.body = data ?? ''
      },
    } as unknown as ServerResponse
    const url2 = new URL(`http://localhost/api/chats/${id}`)
    await chatRoutes({ req: {} as unknown as IncomingMessage, res: res2, url: url2, path: url2.pathname, method: 'GET' })
    assert.equal(out2.status, 200)
    const view = JSON.parse(out2.body) as { chat: { id: string; temporary?: boolean } }
    assert.equal(view.chat.id, id)
    assert.equal(view.chat.temporary, true, 'the payload flags the chat as temporary')
  })
})