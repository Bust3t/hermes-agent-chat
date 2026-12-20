// Mirror of Hermes' Obsidian vault (iCloud Drive) into chat/data/vault/<vault name>.
//
// Why: the router runs the chat server, and macOS does not let this process into iCloud Drive. This service
// starts via osascript (like the Hermes gateway), so it has access, and copies the notes to where the chat reads them.
// The copy is one-way only: from iCloud into the chat. Files deleted in the vault disappear from the copy too.
//
// Run: a launchd agent from scripts/install-vault-mirror.sh (macOS only). The vault is VAULT_PATH from the chat .env.
import { existsSync, watch } from 'node:fs'
import { copyFile, mkdir, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path'

const HERE = dirname(new URL(import.meta.url).pathname)
const DATA = process.env.DATA_DIR ?? join(HERE, '..', 'data')

if (!process.env.VAULT_PATH?.trim()) {
  console.error('VAULT_PATH is not set in the chat .env: nothing to mirror')
  process.exit(1)
}
const SRC = resolve(process.env.VAULT_PATH.trim().replace(/^~(?=$|\/)/, homedir()))
const DEST = join(DATA, 'vault', basename(SRC))
const SKIP = new Set(['.obsidian', '.trash', '.git', 'node_modules'])
const EXT = new Set(['.md', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.pdf', '.mp3', '.m4a', '.wav', '.mp4', '.txt', '.json', '.csv', '.tsv', '.xml'])

const log = (msg) => console.log(`${new Date().toISOString()} ${msg}`)

async function list(root) {
  const out = new Map()
  const walk = async (dir) => {
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      if (SKIP.has(e.name)) continue
      const full = join(dir, e.name)
      if (e.isDirectory()) await walk(full)
      else if (e.isFile() && EXT.has(extname(e.name).toLowerCase())) {
        try {
          const st = await stat(full)
          out.set(relative(root, full).split(sep).join('/'), { mtime: st.mtimeMs, size: st.size })
        } catch {
          /* the file vanished between readdir and stat */
        }
      }
    }
  }
  await walk(root)
  return out
}

let running = null
let again = false

/** Reconcile the copy with the source: copy new and changed files, remove deleted ones. */
async function sync(reason) {
  if (running) {
    again = true
    return running
  }
  running = (async () => {
    const [src, dst] = await Promise.all([list(SRC), list(DEST)])
    if (src.size === 0 && dst.size > 0) {
      // An empty source most likely means iCloud hasn't synced yet. We leave the copy alone.
      log(`source is empty, skipping (${reason})`)
      return
    }
    let copied = 0
    let removed = 0
    for (const [rel, s] of src) {
      const d = dst.get(rel)
      if (d && d.size === s.size && Math.abs(d.mtime - s.mtime) < 1000) continue
      const from = join(SRC, rel)
      const to = join(DEST, rel)
      try {
        await mkdir(dirname(to), { recursive: true })
        await copyFile(from, to)
        const t = new Date(s.mtime)
        await utimes(to, t, t)
        copied++
      } catch (err) {
        log(`failed to copy ${rel}: ${err.message}`)
      }
    }
    for (const rel of dst.keys()) {
      if (src.has(rel)) continue
      await rm(join(DEST, rel), { force: true })
      removed++
    }
    await writeFile(join(DATA, 'vault', '.mirror.json'), JSON.stringify({ source: SRC, at: Date.now(), files: src.size }))
    if (copied || removed) log(`${reason}: copied ${copied}, removed ${removed}, total ${src.size}`)
  })()
    .catch((err) => log(`sync error: ${err.message}`))
    .finally(() => {
      running = null
      if (again) {
        again = false
        void sync('retry')
      }
    })
  return running
}

if (!existsSync(SRC)) log(`vault not found: ${SRC}`)
log(`mirror: ${SRC} → ${DEST}`)
await mkdir(DEST, { recursive: true })
await sync('start')

let timer = null
try {
  watch(SRC, { recursive: true }, (_e, file) => {
    if (!file || String(file).split(sep).some((s) => SKIP.has(s))) return
    clearTimeout(timer)
    timer = setTimeout(() => void sync('change'), 500)
  })
} catch (err) {
  log(`watching is unavailable (${err.message}), falling back to a full reconcile every minute`)
}
setInterval(() => void sync('every minute'), 60_000)
