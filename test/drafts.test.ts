// Composer drafts and quotes that survive a reload: injectable storage, corrupt-data tolerance, sweep.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createDraftStore } from '../src/drafts.ts'

/** A minimal Web Storage double. */
function fakeStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial))
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  }
}

test('drafts round-trip through storage and survive a fresh store over the same storage', () => {
  const storage = fakeStorage()
  const a = createDraftStore(storage)
  a.set('chat-1', 'half a thought')
  a.set('chat-2', 'another')
  // "Reload": a brand-new store reading the same storage.
  const b = createDraftStore(storage)
  assert.equal(b.get('chat-1'), 'half a thought')
  assert.equal(b.get('chat-2'), 'another')
  assert.equal(b.get('chat-3'), undefined)
})

test('setting empty text deletes the entry instead of storing it', () => {
  const storage = fakeStorage()
  const s = createDraftStore(storage)
  s.set('k', 'text')
  s.set('k', '')
  assert.equal(s.get('k'), undefined)
  s.set('k', 'again')
  s.set('k', '   ')
  assert.equal(s.get('k'), undefined)
})

test('delete removes only the given key', () => {
  const s = createDraftStore(fakeStorage())
  s.set('a', '1')
  s.set('b', '2')
  s.delete('a')
  assert.equal(s.get('a'), undefined)
  assert.equal(s.get('b'), '2')
})

test('sweep drops keys nobody knows about and keeps the rest', () => {
  const storage = fakeStorage()
  const s = createDraftStore(storage)
  s.set('alive', 'x')
  s.set('dead-temp', 'y')
  s.set('new', 'z')
  s.sweep(new Set(['alive', 'new']))
  assert.equal(s.get('alive'), 'x')
  assert.equal(s.get('new'), 'z')
  assert.equal(s.get('dead-temp'), undefined)
})

test('corrupt storage data degrades to an empty store instead of throwing', () => {
  const storage = fakeStorage({ drafts: '{not json', quotes: '[]' })
  const drafts = createDraftStore(storage, 'drafts')
  const quotes = createDraftStore(storage, 'quotes')
  assert.equal(drafts.get('anything'), undefined)
  assert.equal(quotes.get('anything'), undefined)
  // and the stores still work afterwards
  drafts.set('k', 'v')
  assert.equal(drafts.get('k'), 'v')
})

test('two stores with different keys are independent', () => {
  const storage = fakeStorage()
  const drafts = createDraftStore(storage, 'drafts')
  const quotes = createDraftStore(storage, 'quotes')
  drafts.set('k', 'draft text')
  quotes.set('k', 'quoted text')
  assert.equal(drafts.get('k'), 'draft text')
  assert.equal(quotes.get('k'), 'quoted text')
  assert.equal(createDraftStore(storage, 'quotes').get('k'), 'quoted text')
})

test('storage that always throws (private mode) keeps the store usable in memory', () => {
  const hostile = {
    getItem: () => {
      throw new Error('denied')
    },
    setItem: () => {
      throw new Error('denied')
    },
    removeItem: () => {
      throw new Error('denied')
    },
  }
  const s = createDraftStore(hostile)
  s.set('k', 'v')
  assert.equal(s.get('k'), 'v')
  s.sweep(new Set(['k']))
  assert.equal(s.get('k'), 'v')
})