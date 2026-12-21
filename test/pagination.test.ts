import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test } from 'node:test'

// db.ts opens the database in DATA_DIR at import time: only a temp folder, never the real data.
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'chat-test-'))
const { createChat, insertMessage, listMessagesPage } = await import('../server/db.ts')
import type { MessageRow } from '../server/db.ts'

/** A message at a chosen createdAt so page order is deterministic; ids follow the unread-test style. */
const msg = (chatId: string, at: number, seq: number): MessageRow => ({
  id: `${chatId}-m${seq}`,
  chatId,
  role: 'user',
  text: `message ${seq}`,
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

/** Insert `count` messages into a fresh chat, createdAt increasing with seq; returns them oldest-first. */
function seed(chatId: string, count: number): MessageRow[] {
  createChat(chatId, '', null)
  const rows = Array.from({ length: count }, (_, i) => msg(chatId, 1000 + i, i + 1))
  for (const r of rows) insertMessage(r)
  return rows
}

describe('listMessagesPage', () => {
  test('without a cursor returns the newest page, oldest-last, and flags older ones', () => {
    const rows = seed('page-latest', 5)
    const { rows: page, hasMore } = listMessagesPage('page-latest', { limit: 3 })
    assert.equal(hasMore, true)
    // Newest 3 (seq 3,4,5), ascending so the thread renders oldest on top.
    assert.deepEqual(
      page.map((m) => m.id),
      [rows[2]!.id, rows[3]!.id, rows[4]!.id],
    )
  })

  test('a chat that fits in one page reports hasMore=false', () => {
    seed('page-small', 2)
    const { rows, hasMore } = listMessagesPage('page-small', { limit: 50 })
    assert.equal(hasMore, false)
    assert.equal(rows.length, 2)
  })

  test('the oldest id on a page is the cursor for the next older page', () => {
    const rows = seed('page-cursor', 5)
    const first = listMessagesPage('page-cursor', { limit: 3 })
    // First page = seq 3,4,5; its oldest (rows[0]) is seq 3.
    assert.equal(first.rows[0]!.id, rows[2]!.id)
    const second = listMessagesPage('page-cursor', { beforeId: first.rows[0]!.id, limit: 3 })
    assert.equal(second.hasMore, false)
    // Older than seq 3 -> seq 1,2 ascending.
    assert.deepEqual(
      second.rows.map((m) => m.id),
      [rows[0]!.id, rows[1]!.id],
    )
  })

  test('paging through every message yields each exactly once and terminates', () => {
    const rows = seed('page-walk', 7)
    const seen: string[] = []
    let cursor: string | undefined
    let pages = 0
    for (;;) {
      const { rows: page, hasMore } = listMessagesPage('page-walk', { beforeId: cursor, limit: 3 })
      seen.push(...page.map((m) => m.id))
      pages += 1
      assert.ok(pages < 10, 'pagination must terminate')
      if (!hasMore) break
      cursor = page[0]!.id
    }
    assert.equal(pages, 3) // 3 + 3 + 1
    assert.equal(new Set(seen).size, 7)
    assert.deepEqual(
      [...seen].sort(),
      rows.map((m) => m.id).sort(),
    )
  })

  test('hasMore flips exactly at the limit boundary', () => {
    seed('page-boundary', 4)
    assert.equal(listMessagesPage('page-boundary', { limit: 4 }).hasMore, false)
    assert.equal(listMessagesPage('page-boundary', { limit: 3 }).hasMore, true)
  })

  test('an empty chat and an unknown cursor both return an empty page', () => {
    createChat('page-empty', '', null)
    assert.deepEqual(listMessagesPage('page-empty', { limit: 50 }), { rows: [], hasMore: false })
    assert.deepEqual(listMessagesPage('page-empty', { beforeId: 'no-such-id', limit: 50 }), { rows: [], hasMore: false })
  })

  test('a cursor that is not in the chat yields an empty page, never another chat’s messages', () => {
    const a = seed('page-other-a', 3)
    seed('page-other-b', 3)
    const { rows } = listMessagesPage('page-other-b', { beforeId: a[0]!.id, limit: 50 })
    assert.equal(rows.length, 0)
  })
})