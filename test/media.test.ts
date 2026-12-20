import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test } from 'node:test'

// db.ts opens the database in DATA_DIR at import time: only a temp folder, never the real data.
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'chat-test-'))
const media = await import('../server/media.ts')
const { importFile } = media
const { getUpload, UPLOAD_DIR } = await import('../server/db.ts')

describe('files from Hermes', () => {
  test('the copy to the vault goes in the background; until then the file is served from the original', async () => {
    const src = join(mkdtempSync(join(tmpdir(), 'hermes-out-')), 'report.md')
    writeFileSync(src, '# Звіт\n')
    const a = importFile(src)
    assert.equal(a.name, 'report.md')
    assert.equal(a.ref, undefined)
    assert.equal(getUpload(a.id)!.path, src)
    for (let i = 0; i < 50 && getUpload(a.id)!.path === src; i++) await new Promise((r) => setTimeout(r, 10))
    const copied = getUpload(a.id)!.path
    assert.ok(copied.startsWith(UPLOAD_DIR), copied)
    assert.equal(readFileSync(copied, 'utf8'), '# Звіт\n')
  })
})

describe('paths in the Hermes reply', () => {
  const { extractMedia } = media
  // The chat returns the real path (on macOS /var — a link to /private/var).
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'hermes-files-')))
  const zip = join(dir, 'cards.zip')
  const note = join(dir, 'SKILL.md')
  writeFileSync(zip, 'PK')
  writeFileSync(note, '# skill')

  test('a path at the end of a sentence becomes an attachment', () => {
    const r = extractMedia(`Архів готовий: ${zip}`)
    assert.deepEqual(r.paths, [zip])
    assert.equal(r.text, 'Архів готовий:')
  })
  test('in code quotes and with a trailing dot too', () => {
    assert.deepEqual(extractMedia(`Зберіг у \`${zip}\`.`).paths, [zip])
  })
  test('a text file at the end of a sentence — a work report, not an attachment', () => {
    const r = extractMedia(`Оновив ${note}`)
    assert.deepEqual(r.paths, [])
    assert.equal(r.text, `Оновив ${note}`)
  })
  test('a nonexistent file stays text', () => {
    assert.deepEqual(extractMedia(`Готово: ${join(dir, 'nope.zip')}`).paths, [])
  })
})