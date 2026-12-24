import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test } from 'node:test'

// db.ts opens the database in DATA_DIR at import time: only a temp folder, never the real data.
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'chat-artifacts-test-'))
const { createChat, insertMessage } = await import('../server/db.ts')
const { chatRoutes } = await import('../server/routes/chats.ts')
const { HttpError } = await import('../server/http.ts')
const { extractArtifacts } = await import('../src/artifacts.ts')
import type { MessageRow } from '../server/db.ts'

describe('extractArtifacts (pure)', () => {
  test('html fence: exact code without the trailing newline, title from <title>', () => {
    const text = 'Here you go:\n\n```html\n<!doctype html>\n<html>\n<title>My page</title>\n<body>hi</body>\n</html>\n```\n\nDone.'
    const arts = extractArtifacts(text)
    assert.equal(arts.length, 1)
    assert.equal(arts[0]!.lang, 'html')
    assert.equal(arts[0]!.code, '<!doctype html>\n<html>\n<title>My page</title>\n<body>hi</body>\n</html>')
    assert.equal(arts[0]!.title, 'My page')
  })

  test('svg fence keeps its <title>', () => {
    const arts = extractArtifacts('```svg\n<svg xmlns="http://www.w3.org/2000/svg"><title>Logo</title><rect width="4" height="4"/></svg>\n```')
    assert.equal(arts.length, 1)
    assert.equal(arts[0]!.lang, 'svg')
    assert.equal(arts[0]!.title, 'Logo')
  })

  test('title falls back to the first <h1>, then a comment, then a generic name', () => {
    const h1 = extractArtifacts('```html\n<html><h1>Hello <b>World</b></h1></html>\n```')
    assert.equal(h1[0]!.title, 'Hello World')
    const comment = extractArtifacts('```html\n<!-- a note -->\n<html></html>\n```')
    assert.equal(comment[0]!.title, 'a note')
    const generic = extractArtifacts('```html\n<html></html>\n```')
    assert.equal(generic[0]!.title, 'HTML artifact')
    const genericSvg = extractArtifacts('```svg\n<svg></svg>\n```')
    assert.equal(genericSvg[0]!.title, 'SVG artifact')
  })

  test('long titles are capped at 80 characters', () => {
    const arts = extractArtifacts(`\`\`\`html\n<title>${'x'.repeat(120)}</title>\n\`\`\``)
    assert.equal(arts[0]!.title.length, 80)
    assert.ok(arts[0]!.title.endsWith('…'))
  })

  test('an unclosed fence is ignored (streaming-safe)', () => {
    assert.deepEqual(extractArtifacts('```html\n<title>half a page\nstill streaming…'), [])
  })

  test('several fences: only html/svg, in order, other languages skipped', () => {
    const text = [
      '```js',
      'const x = 1',
      '```',
      'mid text',
      '```html',
      '<title>one</title>',
      '```',
      '```svg',
      '<svg></svg>',
      '```',
      '```css',
      'a{}',
      '```',
    ].join('\n')
    const arts = extractArtifacts(text)
    assert.deepEqual(arts.map((a) => a.lang), ['html', 'svg'])
    assert.deepEqual(arts.map((a) => a.title), ['one', 'SVG artifact'])
  })

  test('a 4-backtick fence protects nested 3-backtick blocks (nothing extracted)', () => {
    const text = ['````markdown', '```html', '<title>inner</title>', '```', '````'].join('\n')
    assert.deepEqual(extractArtifacts(text), [])
  })

  test('a 4-backtick fence with an html info string extracts normally', () => {
    const arts = extractArtifacts(['````html', '<title>outer</title>', '````'].join('\n'))
    assert.equal(arts.length, 1)
    assert.equal(arts[0]!.title, 'outer')
    assert.equal(arts[0]!.code, '<title>outer</title>')
  })

  test('language is case-insensitive and reads only the first info token', () => {
    const arts = extractArtifacts('```HTML title="x"\n<html></html>\n```')
    assert.equal(arts.length, 1)
    assert.equal(arts[0]!.lang, 'html')
  })

  test('inline code and indented-far fences are not artifacts', () => {
    assert.deepEqual(extractArtifacts('use `html` carefully'), [])
    // 4+ leading spaces make it an indented code block, not a fence.
    assert.deepEqual(extractArtifacts('    ```html\n<title>x</title>\n    ```'), [])
  })

  test('empty fences are skipped', () => {
    assert.deepEqual(extractArtifacts('```html\n```'), [])
  })
})

/** The bits of ServerResponse the routes touch; captures status, headers and body. */
function mockRes() {
  const out = { status: 0, headers: {} as Record<string, string>, body: '' }
  const res = {
    writeHead(status: number, headers?: Record<string, string>) {
      out.status = status
      out.headers = headers ?? {}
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
  return { status: out.status, headers: out.headers, body: out.body }
}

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

describe('artifacts in the API', () => {
  const HTML = '<!doctype html>\n<title>Chart page</title>\n<body>b</body>'
  const SVG = '<svg xmlns="http://www.w3.org/2000/svg"><title>Icon</title><circle r="2"/></svg>'

  test('resources list artifacts newest first, pointing back at their message', async () => {
    seed('at-res', [
      { role: 'assistant', text: `sure:\n\n\`\`\`html\n${HTML}\n\`\`\`` },
      { role: 'user', text: `and an icon:\n\n\`\`\`svg\n${SVG}\n\`\`\`` },
    ])
    const { status, body } = await get('/api/chats/at-res/resources')
    assert.equal(status, 200)
    const res = JSON.parse(body) as { artifacts: Array<{ messageId: string; n: number; lang: string; title: string; size: number; role: string; createdAt: number }> }
    assert.equal(res.artifacts.length, 2)
    // Newest first: the svg message (m2) is on top.
    assert.equal(res.artifacts[0]!.messageId, 'at-res-m2')
    assert.equal(res.artifacts[0]!.lang, 'svg')
    assert.equal(res.artifacts[0]!.title, 'Icon')
    assert.equal(res.artifacts[0]!.n, 0)
    assert.equal(res.artifacts[1]!.messageId, 'at-res-m1')
    assert.equal(res.artifacts[1]!.lang, 'html')
    assert.equal(res.artifacts[1]!.title, 'Chart page')
    assert.equal(res.artifacts[1]!.size, HTML.length)
    assert.ok(res.artifacts.every((a) => typeof a.createdAt === 'number' && typeof a.role === 'string'))
  })

  test('GET /api/artifacts/:messageId/:n serves the code with an iframe-safe CSP', async () => {
    seed('at-serve', [{ role: 'assistant', text: `\`\`\`html\n${HTML}\n\`\`\`` }])
    const { status, headers, body } = await get('/api/artifacts/at-serve-m1/0')
    assert.equal(status, 200)
    assert.equal(body, HTML)
    assert.equal(headers['Content-Type'], 'text/html; charset=utf-8')
    // Inline scripts must run inside the sandboxed frame, but the frame gets no origin back.
    assert.ok(headers['Content-Security-Policy']?.includes("script-src 'unsafe-inline' 'unsafe-eval'"))
    assert.ok(headers['Content-Security-Policy']?.includes("connect-src 'none'"))
    assert.equal(headers['Cache-Control'], 'no-store')
  })

  test('svg artifacts are served as image/svg+xml', async () => {
    seed('at-svg', [{ role: 'assistant', text: `\`\`\`svg\n${SVG}\n\`\`\`` }])
    const { status, headers } = await get('/api/artifacts/at-svg-m1/0')
    assert.equal(status, 200)
    assert.equal(headers['Content-Type'], 'image/svg+xml; charset=utf-8')
  })

  test('bad indices and messages without artifacts are 404', async () => {
    seed('at-404', [{ text: 'plain text, no fences' }])
    await assert.rejects(() => get('/api/artifacts/at-404-m1/0'), (e: unknown) => e instanceof HttpError && e.status === 404)
    seed('at-404b', [{ role: 'assistant', text: `\`\`\`html\n<html></html>\n\`\`\`` }])
    await assert.rejects(() => get('/api/artifacts/at-404b-m1/9'), (e: unknown) => e instanceof HttpError && e.status === 404)
    await assert.rejects(() => get('/api/artifacts/no-such-msg/0'), (e: unknown) => e instanceof HttpError && e.status === 404)
  })
})