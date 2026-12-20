import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { describeDraft, draftValid, fromDraft, plural, toDraft } from '../src/schedule.ts'

describe('plural', () => {
  test('Ukrainian forms', () => {
    assert.equal(plural(1, 'дія', 'дії', 'дій'), 'дія')
    assert.equal(plural(3, 'дія', 'дії', 'дій'), 'дії')
    assert.equal(plural(5, 'дія', 'дії', 'дій'), 'дій')
    assert.equal(plural(11, 'дія', 'дії', 'дій'), 'дій')
    assert.equal(plural(21, 'дія', 'дії', 'дій'), 'дія')
    assert.equal(plural(22, 'дія', 'дії', 'дій'), 'дії')
    assert.equal(plural(112, 'дія', 'дії', 'дій'), 'дій')
  })
})

describe('schedule ↔ draft', () => {
  const cron = (expr: string) => toDraft({ kind: 'cron', expr, display: expr })

  test('daily, weekdays, days of week', () => {
    assert.deepEqual(cron('0 9 * * *'), { mode: 'daily', time: '09:00' })
    assert.deepEqual(cron('30 7 * * 1-5'), { mode: 'weekdays', time: '07:30' })
    // cron: 0 and 7 — Sunday; in the draft 0 — Monday, 6 — Sunday
    assert.deepEqual(cron('0 20 * * 0'), { mode: 'days', time: '20:00', days: [6] })
    assert.deepEqual(cron('0 20 * * 7'), { mode: 'days', time: '20:00', days: [6] })
  })

  test('round trip unchanged', () => {
    for (const expr of ['0 9 * * *', '30 7 * * 1-5', '0 20 * * 1,3,5', '5 0 * * 0']) {
      const back = fromDraft(cron(expr))
      assert.deepEqual(cron(back), cron(expr), expr)
    }
  })

  test('complex cron stays an expression', () => {
    assert.deepEqual(cron('15 8,12 * * *'), { mode: 'cron', expr: '15 8,12 * * *' })
  })

  test('intervals', () => {
    assert.deepEqual(toDraft({ kind: 'interval', minutes: 120, display: '' }), { mode: 'interval', every: 2, unit: 'h' })
    assert.deepEqual(toDraft({ kind: 'interval', minutes: 2880, display: '' }), { mode: 'interval', every: 2, unit: 'd' })
    assert.equal(fromDraft({ mode: 'interval', every: 90, unit: 'm' }), 'every 90m')
  })

  test('one-off job carries a timezone offset', () => {
    assert.match(fromDraft({ mode: 'once', at: '2030-03-01T09:00' }), /^2030-03-01T09:00:00[+-]\d{2}:\d{2}$/)
  })

  test('draft validation', () => {
    assert.equal(draftValid({ mode: 'days', time: '09:00', days: [] }), 'Pick at least one day')
    assert.equal(draftValid({ mode: 'once', at: '2000-01-01T09:00' }), 'Pick a time in the future')
    assert.equal(draftValid({ mode: 'cron', expr: '* *' }), 'A cron expression has 5 fields')
    assert.equal(draftValid({ mode: 'daily', time: '09:00' }), null)
  })

  test('human-readable description', () => {
    assert.equal(describeDraft({ mode: 'daily', time: '09:00' }), 'Daily at 09:00')
    assert.equal(describeDraft({ mode: 'days', time: '08:00', days: [5, 6] }), 'On weekends at 08:00')
  })
})
