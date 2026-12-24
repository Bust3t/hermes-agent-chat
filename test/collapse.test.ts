import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { COLLAPSE_CHARS, COLLAPSE_LINES, isLongText } from '../src/components/message/collapse.ts'

describe('long-text collapse threshold', () => {
  test('short text stays expanded', () => {
    assert.equal(isLongText('Hello'), false)
    assert.equal(isLongText('a'.repeat(COLLAPSE_CHARS)), false)
    assert.equal(isLongText('line\n'.repeat(COLLAPSE_LINES - 1)), false)
  })
  test('over the char limit collapses', () => {
    assert.equal(isLongText('a'.repeat(COLLAPSE_CHARS + 1)), true)
  })
  test('over the line limit collapses even when short in chars', () => {
    assert.equal(isLongText('x\n'.repeat(COLLAPSE_LINES)), true)
  })
})