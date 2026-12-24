import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import type { IncomingMessage, ServerResponse } from 'node:http'

// db.ts opens the database in DATA_DIR at import time: only a temp folder, never the real data.
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'chat-search-test-'))
const { createChat, insertMessage, saveMessage, deleteMessagesFrom, searchMessages, updateChat } = await import('../server/db.ts')
const { searchRoutes } = await import('../server/routes/search.ts')
const { HttpError } = await import('../server/http.ts')
import type { MessageRow } from '../server/db.ts'

const msg = (chatId: string, at: number, seq: number, text: string, role: MessageRow['role'] = 'user'): MessageRow => ({
  id: `${chatId}-m${seq}`,
  chatId,
  role,
  text,
  attachments: [],
  parts: [],
  status: 'done',
  error: null,
  usage: null,
  model: null,
  createdAt: at,
  finishedAt: at,
  runId: null,
  lastSeq: -1,
})

/** A fresh chat with the given (text, role) pairs, createdAt increasing with position. */
function seed(chatId: string, title: string, texts: [string, MessageRow['role']][]) {
  createChat(chatId, `session-${chatId}`, null)
  updateChat(chatId, { title })
  texts.forEach(([text, role], i) => insertMessage(msg(chatId, 1000 + i, i + 1, text, role)))
}

describe('searchMessages', () => {
  test('finds a message by a word inside it and reports chat title and snippet', () => {
    seed('s-basic', 'Gateway fix', [
      ['the hermes gateway was inaccessible after the update', 'user'],
      ['fixed by repointing the bridge at the new package folder', 'assistant'],
    ])
    const hits = searchMessages('inaccessible')
    assert.equal(hits.length, 1)
    assert.equal(hits[0]!.chatId, 's-basic')
    assert.equal(hits[0]!.chatTitle, 'Gateway fix')
    assert.equal(hits[0]!.role, 'user')
    assert.match(hits[0]!.snippet, /«inaccessible»/)
  })

  test('porter stemming: searching "run" matches "running"', () => {
    seed('s-stem', 'Stem', [['the run is still running', 'user']])
    assert.equal(searchMessages('run').length, 1)
  })

  test('a multi-word query needs all terms', () => {
    seed('s-and', 'And', [
      ['alpha beta gamma', 'user'],
      ['alpha delta', 'user'],
    ])
    const hits = searchMessages('alpha beta')
    assert.equal(hits.length, 1)
    assert.equal(hits[0]!.messageId, 's-and-m1')
  })

  test('quotes and FTS operators in the query are neutralised, not fatal', () => {
    seed('s-safe', 'Safe', [['gateway AND or not real', 'user']])
    // An unbalanced quote plus operator words: all terms are quoted, so this is a plain
    // two-term AND that still matches — no syntax error, no accidental operator.
    const hits = searchMessages('"gateway AND')
    assert.equal(hits.length, 1)
    assert.equal(hits[0]!.messageId, 's-safe-m1')
  })

  test('an edited message is reindexed (saveMessage)', () => {
    // Unique tokens: porter stemming would otherwise collide "bridges" with "bridge" from another test.
    seed('s-edit', 'Edit', [['original text about qqbridges', 'user']])
    assert.equal(searchMessages('qqtunnels').length, 0)
    saveMessage({ ...msg('s-edit', 1000, 1, 'original text about qqbridges'), text: 'original text about qqtunnels' })
    assert.equal(searchMessages('qqtunnels').length, 1)
    assert.equal(searchMessages('qqbridges').length, 0)
  })

  test('deleted messages drop out of the index', () => {
    seed('s-del', 'Del', [['gone soon', 'user'], ['stays put', 'user']])
    deleteMessagesFrom('s-del', 1001)
    assert.equal(searchMessages('soon').length, 1)
    assert.equal(searchMessages('stays').length, 0)
  })

  test('empty or blank query returns no hits', () => {
    seed('s-empty', 'Empty', [['some text', 'user']])
    assert.deepEqual(searchMessages(''), [])
    assert.deepEqual(searchMessages('   '), [])
  })
})

describe('searchRoutes', () => {
  function run(q: string) {
    const out = { status: 0, body: '' }
    const res = {
      writeHead(status: number) {
        out.status = status
      },
      end(data?: string) {
        out.body = data ?? ''
      },
    } as unknown as ServerResponse
    const url = new URL(`http://chat.test/api/search?q=${encodeURIComponent(q)}`)
    return searchRoutes({ req: {} as IncomingMessage, res, url, path: url.pathname, method: 'GET' }).then(() => out)
  }

  test('returns results for a query', async () => {
    seed('s-route', 'Route', [['searchable zebracontent42 here', 'user']])
    const out = await run('zebracontent42')
    assert.equal(out.status, 200)
    const body = JSON.parse(out.body)
    assert.equal(body.results.length, 1)
    assert.equal(body.results[0].chatId, 's-route')
  })

  test('a blank query is a 400', async () => {
    await assert.rejects(run('  '), (e: unknown) => e instanceof HttpError && e.message.includes('Missing search query'))
  })
})