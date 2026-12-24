// Artifacts: html/svg code fences inside message text, previewable in a sandboxed frame.
// Pure and shared: the server uses it for the resources list and the artifact route,
// the client for nothing yet — the preview fetches the code from the server route.
// The scanner follows CommonMark fence rules closely enough: 0–3 spaces of indent,
// a fence opens with 3+ backticks and an info token (no backticks in it), and closes
// with a line of at least as many backticks and nothing else. Nested shorter fences
// inside a longer fence are literal content, not artifacts.

export type ArtifactLang = 'html' | 'svg'
export type Artifact = { lang: ArtifactLang; code: string; title: string }

const LANGS = new Set(['html', 'svg'])
const TITLE_CAP = 80

/** Strip tags and collapse whitespace inside a title/h1 match. */
function plain(s: string): string {
  return s
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function cap(s: string): string {
  return s.length > TITLE_CAP ? `${s.slice(0, TITLE_CAP - 1)}…` : s
}

/** A name for the artifact: <title>, then the first <h1>, then a leading comment, then a generic label. */
export function artifactTitle(code: string, lang: ArtifactLang): string {
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(code)
  if (title) {
    const t = plain(title[1]!)
    if (t) return cap(t)
  }
  const h1 = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(code)
  if (h1) {
    const t = plain(h1[1]!)
    if (t) return cap(t)
  }
  const comment = /<!--([\s\S]*?)-->/.exec(code)
  if (comment) {
    const t = plain(comment[1]!)
    if (t) return cap(t)
  }
  return lang === 'html' ? 'HTML artifact' : 'SVG artifact'
}

/** All html/svg fences in the text, in order. Unclosed fences are ignored (safe while a reply streams). */
export function extractArtifacts(text: string): Artifact[] {
  const out: Artifact[] = []
  const lines = text.split('\n')
  let open: { ticks: number } | null = null
  let lang: ArtifactLang | null = null
  let buf: string[] = []
  for (const line of lines) {
    if (open) {
      const close = /^ {0,3}(`{3,})\s*$/.exec(line)
      if (close && close[1]!.length >= open.ticks) {
        const code = buf.join('\n').replace(/\n$/, '')
        if (code.trim() && lang && LANGS.has(lang)) out.push({ lang, code, title: artifactTitle(code, lang) })
        open = null
        lang = null
        buf = []
        continue
      }
      buf.push(line)
      continue
    }
    const fence = /^ {0,3}(`{3,})(.*)$/.exec(line)
    if (!fence) continue
    const rest = fence[2]!
    // A backtick fence's info string may not contain backticks; then it is not a fence.
    if (rest.includes('`')) continue
    open = { ticks: fence[1]!.length }
    const info = rest.trim().split(/\s+/)[0]?.toLowerCase() ?? ''
    lang = LANGS.has(info) ? (info as ArtifactLang) : null
    buf = []
  }
  return out
}