// Files Hermes sends into the chat: the MEDIA:<path> tag (as in Telegram) or a standalone line holding a file path.
import { randomBytes } from 'node:crypto'
import { constants, existsSync, realpathSync, rmSync, statSync } from 'node:fs'
import { copyFile, mkdir, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, extname, join, resolve } from 'node:path'
import type { Attachment } from '../src/shared.ts'
import { DATA_DIR, UPLOAD_DIR, deleteUploadRow, insertUpload, orphanUploads, setUploadPath } from './db.ts'
import { HERMES_HOME } from './config.ts'

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Larger files are not copied: we store the path and serve the original through a temporary link. */
const REF_FROM = 25 * 1024 * 1024
const MAX_FILE = 200 * 1024 * 1024 * 1024

export const MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.heic': 'image/heic',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.flac': 'audio/flac',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.csv': 'text/csv',
  '.json': 'application/json',
  '.html': 'text/html',
  '.zip': 'application/zip',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.epub': 'application/epub+zip',
  '.mobi': 'application/x-mobipocket-ebook',
  '.fb2': 'application/x-fictionbook+xml',
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo',
  '.wmv': 'video/x-ms-wmv',
  '.flv': 'video/x-flv',
  '.aiff': 'audio/aiff',
  '.tar': 'application/x-tar',
  '.gz': 'application/gzip',
  '.tgz': 'application/gzip',
  '.bz2': 'application/x-bzip2',
  '.xz': 'application/x-xz',
  '.7z': 'application/x-7z-compressed',
  '.rar': 'application/vnd.rar',
  '.dmg': 'application/x-apple-diskimage',
  '.iso': 'application/x-iso9660-image',
  '.img': 'application/octet-stream',
  '.pkg': 'application/octet-stream',
  '.apk': 'application/vnd.android.package-archive',
  '.ipa': 'application/octet-stream',
  '.doc': 'application/msword',
  '.xls': 'application/vnd.ms-excel',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.key': 'application/x-iwork-keynote-sffkey',
  '.pages': 'application/x-iwork-pages-sffpages',
  '.numbers': 'application/x-iwork-numbers-sffnumbers',
  '.odt': 'application/vnd.oasis.opendocument.text',
  '.ods': 'application/vnd.oasis.opendocument.spreadsheet',
  '.rtf': 'application/rtf',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.woff2': 'font/woff2',
  '.srt': 'text/plain',
  '.vtt': 'text/vtt',
  '.log': 'text/plain',
  '.sqlite': 'application/vnd.sqlite3',
  '.db': 'application/vnd.sqlite3',
  '.gguf': 'application/octet-stream',
  '.safetensors': 'application/octet-stream',
}

export const mimeOf = (name: string) => MIME[extname(name).toLowerCase()] ?? 'application/octet-stream'


const HOME = homedir()
/** Secrets are never served, even if the model mentioned them. */
// Files with secrets that Hermes will never attach, even if a foreign page asks it to.
// The i flag: the macOS filesystem is case-insensitive, so /.SSH/ is the same as /.ssh/.
// DENY patterns use forward slashes; Windows real paths use backslashes. Normalize so both match.
const normPath = (f: string) => f.replace(/\\/g, '/')
const DENY = [
  /\/\.ssh\//i,
  /\/\.gnupg\//i,
  /\/\.aws\//i,
  /\/\.config\/gh\//i,
  /\/\.cloudflared\//i,
  /\/\.docker\/config\.json$/i,
  /\/\.kube\//i,
  /\/\.(netrc|npmrc|pypirc|git-credentials)$/i,
  /\/\.env(\.|$)/i,
  /\/\.hermes\/(\.env|\.api_server_key|auth\.json|google_(client_secret|token)\.json|config\.yaml|pairing\/|platforms\/)/i,
  /\/\.codex\/(auth\.json|config\.toml)/i,
  /\/\.claude(\.json|\/\.credentials)/i,
  new RegExp(`^${escapeRe(normPath(resolve(DATA_DIR)))}/(\\.session-secret|\\.vapid\\.json|\\.hermes-hook-token|chat\\.db)`, 'i'),
  new RegExp(`^${escapeRe(normPath(HERMES_HOME))}/(\\.env|\\.api_server_key|auth\\.json|google_(client_secret|token)\\.json|config\\.yaml|pairing/|platforms/)`, 'i'),
  /\/Library\/Keychains\//i,
  /\/Library\/Cookies\//i,
  /\/Library\/Containers\/com\.apple\.Safari\//i,
  /\/Library\/Application Support\/[^/]+(\/[^/]+)*\/(Cookies|Login Data|Web Data|key4\.db|logins\.json|cookies\.sqlite)(-journal)?$/i,
  /id_[a-z0-9]+(\.pub)?$/i,
  /\.(pem|key|p12|pfx|keychain-db)$/i,
  /\/config\.yaml/i,
]

function usable(p: string): string | null {
  const asked = resolve(p.startsWith('~/') ? join(HOME, p.slice(2)) : p)
  let full: string
  try {
    // The real path: a /tmp/x.txt symlink → ~/.ssh/id_ed25519 will not get around the ban.
    full = realpathSync(asked)
  } catch {
    return null
  }
  const denied = (f: string) => DENY.some((re) => re.test(normPath(f))) || normPath(f).toLowerCase().startsWith(normPath(resolve(UPLOAD_DIR)).toLowerCase())
  if (denied(asked) || denied(full)) return null
  try {
    const st = statSync(full)
    return st.isFile() && st.size > 0 && st.size <= MAX_FILE ? full : null
  } catch {
    return null
  }
}

// MEDIA:/path, MEDIA: `/path with spaces`, MEDIA:"/path"
const TAG_RE = /MEDIA:\s*(?:`([^`\n]+)`|"([^"\n]+)"|'([^'\n]+)'|(\S+))/g
// A line consisting only of an absolute path (possibly in quotes, in code or as a link).
const LINE_RE = /^[ \t>*_-]*[`"'(<]?((?:~|[A-Za-z]:[\\/]|\/)[^\n`"'<>()]*?\.[A-Za-z0-9]{1,5})[`"')>]?[ \t*_.]*$/gm
// A path without spaces at the end of a line: "Archive ready: /…/cards.zip". The boundary before it is a space, a colon or a dash.
const TAIL_RE = /(^|[\s:—–])[`"']?((?:~\/|[A-Za-z]:[\\/]|\/)[^\s`"'<>()]+\.[A-Za-z0-9]{1,5})[`"']?[.,;!?]*[ \t]*$/gm
// We attach only "results" this way (archives, documents, media). Text files at the end of a sentence are usually
// a work report ("updated …/SKILL.md"), not a file for the person; those are still attached by MEDIA: or a standalone line.
const TAIL_SKIP = new Set(['.md', '.txt', '.json', '.html'])

/** Finds files in a reply. Returns the paths and the text without the service lines. */
export function extractMedia(text: string): { paths: string[]; text: string } {
  const found: string[] = []
  const add = (p: string) => {
    const full = usable(p.trim().replace(/[.,;:]+$/, ''))
    if (full && !found.includes(full)) found.push(full)
    return Boolean(full)
  }
  let out = text.replace(TAG_RE, (all, a, b, c, d) => (add(a ?? b ?? c ?? d) ? '' : all))
  // A standalone path line is removed only when such a file really exists and we know how to show it.
  out = out.replace(LINE_RE, (all, p: string) => (MIME[extname(p).toLowerCase()] && add(p) ? '' : all))
  out = out.replace(TAIL_RE, (all, lead: string, p: string) => {
    const ext = extname(p).toLowerCase()
    return MIME[ext] && !TAIL_SKIP.has(ext) && add(p) ? lead.trimEnd() : all
  })
  out = out.replace(/\n{3,}/g, '\n\n').trim()
  return { paths: found, text: out }
}

/**
 * A file for the chat. Small ones are copied (on APFS that is an instant clone) so it survives even if Hermes removes it.
 * Large ones stay where they are and we remember the path: the original is downloaded through a temporary link.
 *
 * The copy is made in the background, and until it is ready the file is served from the original. A synchronous copy would block
 * the whole server: macOS, for example, holds open() in "Downloads" until access is allowed on screen.
 */
export function importFile(path: string): Attachment {
  const id = randomBytes(9).toString('base64url')
  const size = statSync(path).size
  const name = basename(path)
  const a: Attachment = { id, name, mime: mimeOf(name), size, ...(size >= REF_FROM ? { ref: true as const } : {}) }
  insertUpload({ ...a, path })
  if (!a.ref) void copyIn(id, path, name)
  return a
}

async function copyIn(id: string, path: string, name: string) {
  const dir = join(UPLOAD_DIR, id)
  try {
    await mkdir(dir, { recursive: true })
    const dest = join(dir, name)
    await copyFile(path, dest, constants.COPYFILE_FICLONE)
    // The chat may have been deleted while the copy was running: then nobody needs it.
    if (!setUploadPath(id, dest)) await rm(dir, { recursive: true, force: true })
  } catch (err) {
    console.warn(`[media] could not copy ${path}, keeping the original: ${(err as Error).message}`)
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}

export function collectMedia(text: string): { attachments: Attachment[]; text: string } {
  if (!text || (!text.includes('MEDIA:') && !text.includes('/') && !text.includes('\\'))) return { attachments: [], text }
  const { paths, text: cleaned } = extractMedia(text)
  const attachments: Attachment[] = []
  for (const p of paths) {
    try {
      if (existsSync(p)) attachments.push(importFile(p))
    } catch (err) {
      console.warn(`[media] could not copy ${p}: ${(err as Error).message}`)
    }
  }
  return { attachments, text: attachments.length ? cleaned : text }
}

/**
 * File storage cleanup. Files of a deleted chat are removed immediately (minAge 0),
 * while uploaded but unsent ones after a day. There are deliberately no backups.
 */
export function sweepUploads(minAgeMs = 24 * 3600_000, only?: Set<string>) {
  let freed = 0
  for (const u of orphanUploads(minAgeMs)) {
    if (only && !only.has(u.id)) continue
    const dir = dirname(u.path)
    // Only our data/uploads/<id>/ folders, nothing outside the storage.
    if (normPath(resolve(dir)).startsWith(normPath(resolve(UPLOAD_DIR)) + '/')) rmSync(dir, { recursive: true, force: true })
    deleteUploadRow(u.id)
    freed += u.size
  }
  if (freed) console.log(`[media] freed ${(freed / 1024 / 1024).toFixed(1)} MB of files without a chat`)
}
