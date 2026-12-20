// Knowledge base: the Obsidian vault Hermes writes into. We read notes, resolve [[wiki links]],
// count backlinks and watch for changes so new content shows up live.
import { readFileSync, statSync, watch } from 'node:fs'
import { readFile, readdir, stat } from 'node:fs/promises'
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path'
import { parse as parseYaml } from 'yaml'
import { DATA_DIR } from './db.ts'
import { VAULT_PATH } from './config.ts'

/**
 * The vault is VAULT_PATH from the chat .env; if unset — there is no knowledge base. On macOS, iCloud Drive does not let the chat service in,
 * so if the vault-mirror service mirrors this very vault, we read its copy (data/vault/<name>).
 */
function vaultPath(): string {
  if (!VAULT_PATH) return ''
  try {
    const mirror = JSON.parse(readFileSync(join(DATA_DIR, 'vault', '.mirror.json'), 'utf8')) as { source?: string }
    if (mirror.source && resolve(mirror.source) === VAULT_PATH) return join(DATA_DIR, 'vault', basename(VAULT_PATH))
  } catch {
    /* the mirror service is not installed */
  }
  return VAULT_PATH
}

const VAULT = vaultPath()
/** Whether the knowledge base is enabled (VAULT_PATH is set). */
export const VAULT_ENABLED = VAULT !== ''
const SKIP = new Set(['.obsidian', '.trash', '.git', 'node_modules'])
const ASSET_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.pdf', '.mp3', '.m4a', '.wav', '.mp4', '.txt', '.json', '.csv', '.tsv', '.xml'])

export type NoteMeta = {
  path: string // relative path with .md
  title: string
  folder: string
  mtime: number
  size: number
  tags: string[]
}

type Note = NoteMeta & {
  body: string
  frontmatter: Record<string, unknown> | null
  links: string[] // raw [[...]] targets without the alias and heading
}

const notes = new Map<string, Note>()
const assets = new Map<string, { path: string; mtime: number; size: number }>()
let lastScan = 0

// ---------- Parsing ----------

const WIKILINK = /(!?)\[\[([^\]|#^]+)(#[^\]|]*)?(?:\|([^\]]*))?\]\]/g

function splitFrontmatter(text: string): { fm: Record<string, unknown> | null; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text)
  if (!m) return { fm: null, body: text }
  try {
    const fm = parseYaml(m[1]!) as unknown
    return { fm: fm && typeof fm === 'object' && !Array.isArray(fm) ? (fm as Record<string, unknown>) : null, body: text.slice(m[0].length) }
  } catch {
    return { fm: null, body: text }
  }
}

function tagsOf(fm: Record<string, unknown> | null, body: string): string[] {
  const out = new Set<string>()
  const raw = fm?.tags ?? fm?.tag
  for (const t of Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/[,\s]+/) : []) {
    const s = String(t).replace(/^#/, '').trim()
    if (s) out.add(s)
  }
  for (const m of body.matchAll(/(?:^|\s)#([\p{L}][\p{L}\p{N}_/-]*)/gu)) out.add(m[1]!)
  return [...out]
}

function parse(rel: string, text: string, st: { mtimeMs: number; size: number }): Note {
  const { fm, body } = splitFrontmatter(text)
  const links: string[] = []
  for (const m of body.matchAll(WIKILINK)) links.push(m[2]!.trim())
  const title = typeof fm?.title === 'string' && fm.title.trim() ? fm.title.trim() : basename(rel, '.md')
  return {
    path: rel,
    title,
    folder: dirname(rel) === '.' ? '' : dirname(rel),
    mtime: st.mtimeMs,
    size: st.size,
    tags: tagsOf(fm, body),
    body,
    frontmatter: fm,
    links,
  }
}

let scanning: Promise<void> | null = null
/** Whether the vault could be read at least once (macOS may keep the process out of iCloud Drive). */
let readable = false

/**
 * Rescan the vault. Everything is asynchronous: if macOS holds back iCloud Drive access, the server does not hang,
 * only the knowledge base stays empty. Only changed files are re-read.
 */
function scan(): Promise<void> {
  if (!VAULT_ENABLED) return Promise.resolve()
  if (scanning) return scanning
  scanning = (async () => {
    const seen = new Set<string>()
    const seenAssets = new Set<string>()
    const walk = async (dir: string) => {
      let entries
      try {
        entries = await readdir(dir, { withFileTypes: true })
      } catch {
        return
      }
      for (const e of entries) {
        if (SKIP.has(e.name)) continue
        const full = join(dir, e.name)
        if (e.isDirectory()) {
          await walk(full)
          continue
        }
        if (!e.isFile()) continue
        const rel = relative(VAULT, full).split(sep).join('/')
        const ext = extname(e.name).toLowerCase()
        let st
        try {
          st = await stat(full)
        } catch {
          continue
        }
        if (ext === '.md') {
          seen.add(rel)
          const prev = notes.get(rel)
          if (!prev || prev.mtime !== st.mtimeMs || prev.size !== st.size) {
            try {
              notes.set(rel, parse(rel, await readFile(full, 'utf8'), st))
            } catch {
              /* the file has not finished downloading from iCloud */
            }
          }
        } else if (ASSET_EXT.has(ext)) {
          seenAssets.add(rel)
          assets.set(rel, { path: rel, mtime: st.mtimeMs, size: st.size })
        }
      }
    }
    await walk(VAULT)
    for (const k of notes.keys()) if (!seen.has(k)) notes.delete(k)
    for (const k of assets.keys()) if (!seenAssets.has(k)) assets.delete(k)
    readable = readable || seen.size > 0
    lastScan = Date.now()
  })().finally(() => {
    scanning = null
  })
  return scanning
}

/** A fresh index: we wait for the scan no longer than 3 s so a request never hangs. */
async function fresh() {
  if (Date.now() - lastScan < 5000 && !scanning) return
  await Promise.race([scan(), new Promise((r) => setTimeout(r, 3000))])
}

// ---------- Links ----------

/** Like Obsidian: [[Name]] — the note with that file name (shortest path), [[folder/Name]] — the exact path. */
export function resolveLink(target: string): string | null {
  const t = target.trim().replace(/\.md$/i, '')
  if (!t) return null
  const lower = t.toLowerCase()
  if (notes.has(`${t}.md`)) return `${t}.md`
  let best: string | null = null
  for (const p of notes.keys()) {
    const noExt = p.slice(0, -3).toLowerCase()
    if (noExt === lower || noExt.endsWith(`/${lower}`) || basename(noExt) === lower) {
      if (!best || p.length < best.length) best = p
    }
  }
  if (best) return best
  // Attachments: ![[image.png]]
  for (const a of assets.keys()) if (a.toLowerCase() === lower || a.toLowerCase().endsWith(`/${lower}`)) return a
  return null
}

function backlinks(path: string) {
  const out: { path: string; title: string; folder: string; snippet: string }[] = []
  for (const n of notes.values()) {
    if (n.path === path) continue
    if (!n.links.some((l) => resolveLink(l) === path)) continue
    // A text snippet around the first link.
    let snippet = ''
    for (const m of n.body.matchAll(WIKILINK)) {
      if (resolveLink(m[2]!) !== path) continue
      const i = m.index ?? 0
      snippet = n.body
        .slice(Math.max(0, i - 90), i + m[0].length + 90)
        .replace(/\s+/g, ' ')
        .trim()
      break
    }
    out.push({ path: n.path, title: n.title, folder: n.folder, snippet })
  }
  return out.sort((a, b) => a.title.localeCompare(b.title, 'uk'))
}

// ---------- Public API ----------

const meta = ({ path, title, folder, mtime, size, tags }: Note): NoteMeta => ({ path, title, folder, mtime, size, tags })

export async function vaultInfo() {
  await fresh()
  return { available: readable, name: basename(VAULT), notes: notes.size }
}

export async function listNotes(): Promise<NoteMeta[]> {
  await fresh()
  return [...notes.values()].map(meta).sort((a, b) => a.path.localeCompare(b.path, 'uk'))
}

export async function getNote(path: string) {
  await fresh()
  const n = notes.get(path)
  if (!n) return null
  const resolved: Record<string, string | null> = {}
  for (const l of n.links) resolved[l] = resolveLink(l)
  return { ...meta(n), body: n.body, frontmatter: n.frontmatter, links: resolved, backlinks: backlinks(path) }
}

export async function searchNotes(q: string) {
  await fresh()
  const query = q.trim().toLowerCase()
  if (!query) return []
  const words = query.split(/\s+/).filter(Boolean)
  const results: (NoteMeta & { score: number; snippet: string })[] = []
  for (const n of notes.values()) {
    const title = n.title.toLowerCase()
    const body = n.body.toLowerCase()
    if (!words.every((w) => title.includes(w) || body.includes(w) || n.path.toLowerCase().includes(w))) continue
    let score = 0
    for (const w of words) {
      if (title.includes(w)) score += 10
      score += Math.min(5, body.split(w).length - 1)
    }
    const i = body.indexOf(words[0]!)
    const snippet = i >= 0 ? n.body.slice(Math.max(0, i - 70), i + 140).replace(/\s+/g, ' ').trim() : n.body.slice(0, 160).replace(/\s+/g, ' ')
    results.push({ ...meta(n), score, snippet })
  }
  return results.sort((a, b) => b.score - a.score || b.mtime - a.mtime).slice(0, 50)
}

export async function graph() {
  await fresh()
  const nodes = [...notes.values()].map((n) => ({ id: n.path, title: n.title, folder: n.folder.split('/')[0] ?? '' }))
  const edges: [string, string][] = []
  const seen = new Set<string>()
  for (const n of notes.values()) {
    for (const l of n.links) {
      const to = resolveLink(l)
      if (!to || to === n.path || !notes.has(to)) continue
      const key = n.path < to ? `${n.path}\u0000${to}` : `${to}\u0000${n.path}`
      if (seen.has(key)) continue
      seen.add(key)
      edges.push([n.path, to])
    }
  }
  return { nodes, edges }
}

/** A safe absolute path to a vault file (attachments for ![[...]]). */
export function vaultFile(rel: string): string | null {
  if (!VAULT_ENABLED) return null
  const full = resolve(VAULT, rel)
  if (!full.startsWith(VAULT + sep) || !statSync(full, { throwIfNoEntry: false })?.isFile()) return null
  if (rel.split('/').some((seg) => SKIP.has(seg))) return null
  return full
}

/** We watch the vault: Hermes wrote something — we refresh the index and tell the tabs. */
export async function watchVault(onChange: (paths: string[]) => void) {
  if (!VAULT_ENABLED) return
  await scan()
  if (!readable) {
    console.warn(`[vault] the vault is unavailable or empty: ${VAULT}. Retrying in a minute.`)
    setTimeout(() => void watchVault(onChange), 60_000).unref()
    return
  }
  let pending = new Set<string>()
  let timer: NodeJS.Timeout | null = null
  try {
    watch(VAULT, { recursive: true }, (_event, file) => {
      if (!file) return
      const rel = String(file).split(sep).join('/')
      if (rel.split('/').some((seg) => SKIP.has(seg))) return
      pending.add(rel)
      if (timer) return
      timer = setTimeout(() => {
        timer = null
        const changed = [...pending].filter((p) => p.endsWith('.md'))
        pending = new Set()
        lastScan = 0
        // A scan already in progress may have read the file before the change: we wait for it and scan once more.
        void (scanning ?? Promise.resolve()).then(scan).then(() => {
          if (changed.length) onChange(changed)
        })
      }, 700)
    })
  } catch (err) {
    console.warn(`[vault] could not watch the vault: ${(err as Error).message}`)
  }
}
