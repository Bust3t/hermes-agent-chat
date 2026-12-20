// Knowledge base on the client: requests and conversion of Obsidian markup into plain Markdown.
import { useEffect, useSyncExternalStore } from 'react'
import type { KbNote, KbNoteFull } from './shared.ts'
import { t } from './i18n/index.ts'

async function get<T>(path: string): Promise<T> {
  const res = await fetch(path, { credentials: 'same-origin' })
  const data = (await res.json().catch(() => ({}))) as T & { error?: string }
  if (!res.ok) throw new Error(data.error ?? t('Error {status}', { status: res.status }))
  return data
}

export const kb = {
  index: () => get<{ available: boolean; name: string; notes: number; list: KbNote[] }>('/api/kb'),
  note: (path: string) => get<KbNoteFull>(`/api/kb/note?path=${encodeURIComponent(path)}`),
  search: (q: string) => get<(KbNote & { snippet: string })[]>(`/api/kb/search?q=${encodeURIComponent(q)}`),
  graph: () => get<{ nodes: { id: string; title: string; folder: string }[]; edges: [string, string][] }>('/api/kb/graph'),
  resolve: (target: string) => get<{ path: string | null }>(`/api/kb/resolve?target=${encodeURIComponent(target)}`),
}

export const kbFileUrl = (path: string) => `/api/kb/file?path=${encodeURIComponent(path)}`
export const notePath = (path: string) => `/kb/n/${path.split('/').map(encodeURIComponent).join('/')}`

const IMAGE = /\.(png|jpe?g|gif|webp|svg)$/i
const CALLOUT: Record<string, string> = {
  note: 'Note', info: 'Info', tip: 'Tip', hint: 'Tip', important: 'Important', warning: 'Warning', caution: 'Caution',
  danger: 'Danger', error: 'Error', bug: 'Error', example: 'Example', quote: 'Quote', abstract: 'Summary',
  summary: 'Summary', todo: 'To do', success: 'Done', question: 'Question', faq: 'Question', failure: 'Failed',
}

/**
 * Obsidian → Markdown: [[target|text]] becomes a `kb:` link, ![[image]] becomes an image,
 * > [!note] Title becomes a quote with a bold title. We do not touch code in ```.
 */
export function obsidianToMarkdown(body: string, links: Record<string, string | null>): string {
  const parts = body.split(/(```[\s\S]*?```)/g)
  return parts
    .map((chunk, i) => {
      if (i % 2 === 1) return chunk
      return chunk
        .replace(/!\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]*))?\]\]/g, (_all, target: string, alias?: string) => {
          const path = links[target.trim()]
          if (path && IMAGE.test(path)) return `![${alias ?? target}](${kbFileUrl(path)})`
          return `[↪ ${alias ?? target.trim()}](kb:${encodeURIComponent(target.trim())})`
        })
        .replace(/\[\[([^\]|#]+)(#[^\]|]*)?(?:\|([^\]]*))?\]\]/g, (_all, target: string, heading?: string, alias?: string) => {
          const text = (alias ?? `${target.trim()}${heading ? ` › ${heading.slice(1)}` : ''}`).replace(/[[\]]/g, '')
          return `[${text}](kb:${encodeURIComponent(target.trim())})`
        })
        .replace(/^(>\s*)\[!(\w+)\][+-]?\s*(.*)$/gm, (_all, q: string, type: string, title: string) => {
          const label = title.trim() || t(CALLOUT[type.toLowerCase()] || type)
          return `${q}**${label}**`
        })
        .replace(/==([^=\n]+)==/g, '**$1**')
    })
    .join('')
}

/** Fragment text without link markup (for backlinks and search). */
export const plainSnippet = (s: string) =>
  s.replace(/!?\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]*))?\]\]/g, (_a, t: string, al?: string) => al ?? t).replace(/[*_`#>]+/g, '')

/** obsidian://open?vault=…&file=Hermes%20Vault%2F… → the path of the note in the vault (or null). */
export function obsidianUriToPath(href: string, vaultName: string): string | null {
  if (!href.startsWith('obsidian://')) return null
  try {
    const u = new URL(href)
    const file = u.searchParams.get('file') ?? u.searchParams.get('path')
    if (!file) return null
    let rel = file.replace(/^\/+/, '')
    if (rel.startsWith(`${vaultName}/`)) rel = rel.slice(vaultName.length + 1)
    return rel.endsWith('.md') ? rel : `${rel}.md`
  } catch {
    return null
  }
}

// ---------- Mentions of notes in Hermes replies ----------
// Hermes writes "Created: Gaming/Name.md" or [[Name]]. If such a note exists in the knowledge base, the mention becomes
// a note card that opens it in the chat. We load the note index only when the text contains something that looks like one.

let index: KbNote[] | null = null
/** Vault name (the folder OBSIDIAN_VAULT_PATH points to in Hermes) — from the server, not from the code. */
let vaultName = ''
let loadedAt = 0
let loading: Promise<void> | null = null
const listeners = new Set<() => void>()

export function loadNoteIndex(maxAgeMs = 60_000) {
  if (loading || (index && Date.now() - loadedAt < maxAgeMs)) return
  loading = kb
    .index()
    .then((r) => {
      index = r.available ? r.list : []
      vaultName = r.name || ''
    })
    .catch(() => {
      index = index ?? [] // no access (shared chat page) — simply no cards
    })
    .finally(() => {
      loadedAt = Date.now()
      loading = null
      for (const l of listeners) l()
    })
}

/** Hermes changed the notes (kb event): the next access rereads the index. */
export function invalidateNoteIndex() {
  loadedAt = 0
  if (index) loadNoteIndex()
}

const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}

export function useNoteIndex(wanted: boolean): KbNote[] | null {
  const notes = useSyncExternalStore(subscribe, () => index)
  useEffect(() => {
    if (wanted) loadNoteIndex()
  }, [wanted])
  return notes
}

/** A note by a mention: a path from the vault root (with or without .md), with or without the vault name in front, or a name. */
export function findNote(notes: KbNote[], raw: string, vault = vaultName): KbNote | null {
  let t = raw.trim().replace(/^\/+/, '')
  const at = vault ? t.indexOf(`${vault}/`) : -1
  if (at >= 0) t = t.slice(at + vault.length + 1)
  const lower = t.toLowerCase()
  const withMd = lower.endsWith('.md') ? lower : `${lower}.md`
  const exact = notes.find((n) => n.path.toLowerCase() === withMd)
  if (exact) return exact
  if (lower.includes('/')) return notes.find((n) => n.path.toLowerCase().endsWith(`/${withMd}`)) ?? null
  // Name only (as in a [[wiki link]]): we take it if it is unambiguous.
  const byName = notes.filter((n) => n.path.toLowerCase().split('/').pop() === withMd || n.title.toLowerCase() === lower)
  return byName.length === 1 ? byName[0]! : null
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const noteLink = (n: KbNote, text?: string) => `[${(text || n.title).replace(/[[\]]/g, '')}](kbnote:${encodeURIComponent(n.path)})`

type Matcher = { pathRe: RegExp | null; byPath: Map<string, KbNote> }
/** The regex of all note paths is large: we build it once per index, not for every token of a reply. */
const matchers = new WeakMap<KbNote[], Map<string, Matcher>>()

function matcher(notes: KbNote[], vault: string): Matcher {
  let byVault = matchers.get(notes)
  if (!byVault) matchers.set(notes, (byVault = new Map()))
  let m = byVault.get(vault)
  if (m) return m
  // Full note paths, longer ones first, so that "A/B.md" does not swallow part of "A/B.md.bak".
  const paths = notes.map((n) => n.path).filter((p) => p.includes('/') || p.length > 6).sort((a, b) => b.length - a.length)
  // The full path to the vault (with spaces, as in iCloud's "Mobile Documents") may stand before the path.
  const v = vault ? escapeRe(vault) : ''
  const prefix = v ? `(?:(?:~|/Users/|/home/)[^\\n\`"'()]*?${v}/|${v}/)?` : ''
  m = { pathRe: paths.length ? new RegExp(`${prefix}(${paths.map(escapeRe).join('|')})`, 'g') : null, byPath: new Map(notes.map((n) => [n.path, n])) }
  byVault.set(vault, m)
  return m
}

/** Mentions of notes in the reply text → kbnote: links. We do not touch code in ``` or existing links. */
export function linkifyNotes(text: string, notes: KbNote[] | null, vault = vaultName): string {
  if (!notes?.length || !/\.md\b|\[\[/.test(text)) return text
  const { pathRe, byPath } = matcher(notes, vault)
  return text
    .split(/(```[\s\S]*?```|`[^`\n]+`|\[[^\]\n]*\]\([^)\n]*\))/g)
    .map((chunk, i) => {
      if (i % 2 === 1) {
        // A path inside `code` as a whole is a link; other code and existing links are left alone.
        if (chunk.startsWith('`') && !chunk.startsWith('```')) {
          const n = findNote(notes, chunk.slice(1, -1), vault)
          if (n && /\.md$|\//.test(chunk)) return noteLink(n)
        }
        return chunk
      }
      let out = chunk.replace(/\[\[([^\]|#\n]+)(?:#[^\]|\n]*)?(?:\|([^\]\n]*))?\]\]/g, (all, target: string, alias?: string) => {
        const n = findNote(notes, target, vault)
        return n ? noteLink(n, alias) : all
      })
      if (pathRe) out = out.replace(pathRe, (all, p: string) => (byPath.has(p) ? noteLink(byPath.get(p)!) : all))
      return out
    })
    .join('')
}
