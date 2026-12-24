import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { Attachment, Chat, ChatList, ChatMode, Message, ModelChoice, Part, PushSettings, Usage } from '../src/shared.ts'

export type { PushSettings }

export const DATA_DIR = process.env.DATA_DIR ?? join(import.meta.dirname, '..', 'data')
export const UPLOAD_DIR = join(DATA_DIR, 'uploads')
mkdirSync(UPLOAD_DIR, { recursive: true })

const db = new DatabaseSync(join(DATA_DIR, 'chat.db'))
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS chats (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    title_source TEXT NOT NULL DEFAULT 'none',
    pinned INTEGER NOT NULL DEFAULT 0,
    model TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    role TEXT NOT NULL,
    text TEXT NOT NULL DEFAULT '',
    attachments TEXT NOT NULL DEFAULT '[]',
    parts TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL,
    error TEXT,
    usage TEXT,
    model TEXT,
    run_id TEXT,
    last_seq INTEGER NOT NULL DEFAULT -1,
    created_at INTEGER NOT NULL,
    finished_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS messages_chat ON messages(chat_id, created_at);
  CREATE TABLE IF NOT EXISTS push_subs (
    endpoint TEXT PRIMARY KEY,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    settings TEXT NOT NULL DEFAULT '{}',
    ua TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS passkeys (
    id TEXT PRIMARY KEY,
    public_key TEXT NOT NULL,
    counter INTEGER NOT NULL DEFAULT 0,
    transports TEXT NOT NULL DEFAULT '[]',
    name TEXT NOT NULL,
    kind TEXT NOT NULL,
    backed_up INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    last_used_at INTEGER
  );
  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS uploads (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    mime TEXT NOT NULL,
    size INTEGER NOT NULL,
    path TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sync_marks (
    chat_id TEXT PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE,
    session_id TEXT NOT NULL,
    last_row_id INTEGER NOT NULL DEFAULT 0,
    msg_count INTEGER NOT NULL DEFAULT -1,
    rebuild INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL
  );
`)

// ---------- Migrations ----------
// Schema version lives in PRAGMA user_version. Each migration runs once, in a transaction; new ones are appended at the end.
// Version 1 — everything databases got before versioning, by "try and see" (hence we ignore "column already exists" there).

const LEGACY = [
  `ALTER TABLE chats ADD COLUMN engine TEXT NOT NULL DEFAULT 'api'`,
  `ALTER TABLE chats ADD COLUMN control TEXT`,
  `ALTER TABLE chats ADD COLUMN mode TEXT NOT NULL DEFAULT 'auto'`,
  `ALTER TABLE chats ADD COLUMN list_id TEXT`,
  `ALTER TABLE uploads ADD COLUMN ref INTEGER NOT NULL DEFAULT 0`,
  `CREATE TABLE IF NOT EXISTS download_links (token TEXT PRIMARY KEY, upload_id TEXT NOT NULL, expires_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS lists (id TEXT PRIMARY KEY, name TEXT NOT NULL, color TEXT NOT NULL, position INTEGER NOT NULL, created_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS link_previews (url TEXT PRIMARY KEY, data TEXT NOT NULL, fetched_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS shares (token TEXT PRIMARY KEY, chat_id TEXT NOT NULL UNIQUE, upto INTEGER NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, last_seen INTEGER NOT NULL, expires_at INTEGER NOT NULL, ua TEXT NOT NULL DEFAULT '', ip TEXT NOT NULL DEFAULT '')`,
]

const MIGRATIONS: (() => void)[] = [
  () => {
    for (const sql of LEGACY) {
      try {
        db.exec(sql)
      } catch (err) {
        if (!/duplicate column/i.test((err as Error).message)) throw err
      }
    }
  },
  // 2: description translations (key = hash of language and text) so each text is translated only once.
  () => db.exec(`CREATE TABLE translations (key TEXT PRIMARY KEY, text TEXT NOT NULL, created_at INTEGER NOT NULL)`),
  // 3: up to when the person has read the chat. Existing chats count as read.
  () => {
    db.exec(`ALTER TABLE chats ADD COLUMN read_at INTEGER NOT NULL DEFAULT 0`)
    db.prepare('UPDATE chats SET read_at = ?').run(Date.now())
  },
  // 4: sync watermark with gateway sessions. Existing native chats get a one-time
  // rebuild (rebuild=1): the old import kept text only, the new one also restores steps (tools).
  () =>
    db
      .prepare(
        `INSERT INTO sync_marks (chat_id, session_id, last_row_id, msg_count, rebuild, updated_at)
         SELECT id, session_id, 0, -1, 1, ? FROM chats WHERE engine = 'native'`,
      )
      .run(Date.now()),
  // 5: history source — the full session transcript (DISPLAY + lineage down to compaction). Imports
  // made from session.history (current window only) may be truncated — a one-time
  // rebuild of all marks. Chats with their own web-chat turns are not rebuilt (hasOwnTurns) — only topped up.
  () => db.prepare('UPDATE sync_marks SET rebuild = 1, updated_at = ?').run(Date.now()),
  // 6: full-text search over message text. A standalone FTS5 table kept in step by triggers on
  // messages (insert / text-update / delete — cascade included), so no write site can forget it.
  () => {
    db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
      message_id UNINDEXED, chat_id UNINDEXED, role UNINDEXED, text,
      tokenize = 'porter unicode61')`)
    db.exec(`INSERT INTO messages_fts (message_id, chat_id, role, text) SELECT id, chat_id, role, text FROM messages`)
    db.exec(`CREATE TRIGGER IF NOT EXISTS messages_fts_ai AFTER INSERT ON messages WHEN trim(new.text) <> '' BEGIN
      INSERT INTO messages_fts (message_id, chat_id, role, text) VALUES (new.id, new.chat_id, new.role, new.text);
    END`)
    db.exec(`CREATE TRIGGER IF NOT EXISTS messages_fts_au AFTER UPDATE OF text ON messages BEGIN
      DELETE FROM messages_fts WHERE message_id = old.id;
      INSERT INTO messages_fts (message_id, chat_id, role, text) VALUES (new.id, new.chat_id, new.role, new.text);
    END`)
    db.exec(`CREATE TRIGGER IF NOT EXISTS messages_fts_ad AFTER DELETE ON messages BEGIN
      DELETE FROM messages_fts WHERE message_id = old.id;
    END`)
  },
  // 7: prompt library — reusable text snippets the person saves and invokes from the
  // composer's "/" menu. Names are unique so the slash menu stays unambiguous.
  () => {
    db.exec(`CREATE TABLE IF NOT EXISTS prompts (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, text TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`)
  },
  // 8: archived chats — hidden from the sidebar's date groups, listed in the collapsible Archive section.
  () => db.exec(`ALTER TABLE chats ADD COLUMN archived INTEGER NOT NULL DEFAULT 0`),
  // 9: temporary chats — hidden from the sidebar and search; removed when the person leaves them
  // (client deletes on navigation) and any leftovers on server start.
  () => db.exec(`ALTER TABLE chats ADD COLUMN temporary INTEGER NOT NULL DEFAULT 0`),
]

function migrate() {
  const current = Number((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version)
  if (current > MIGRATIONS.length) {
    throw new Error(`The database is newer than this version of the chat (schema ${current}, supported up to ${MIGRATIONS.length}). Update the chat.`)
  }
  for (let v = current; v < MIGRATIONS.length; v++) {
    db.exec('BEGIN')
    try {
      MIGRATIONS[v]!()
      db.exec(`PRAGMA user_version = ${v + 1}`)
      db.exec('COMMIT')
    } catch (err) {
      db.exec('ROLLBACK')
      throw err
    }
  }
}
migrate()

type Row = Record<string, unknown>
const str = (v: unknown) => (v == null ? '' : String(v))
const json = <T>(v: unknown, fallback: T): T => {
  try {
    return v == null ? fallback : (JSON.parse(String(v)) as T)
  } catch {
    return fallback
  }
}

export type ChatRow = Chat & { sessionId: string; titleSource: string; engine: 'api' | 'native' }
export type MessageRow = Message & { runId: string | null; lastSeq: number }

function toChat(r: Row): ChatRow {
  return {
    id: str(r.id),
    sessionId: str(r.session_id),
    title: str(r.title),
    titleSource: str(r.title_source),
    pinned: Boolean(r.pinned),
    archived: Boolean(r.archived),
    temporary: Boolean(r.temporary),
    model: json<ModelChoice>(r.model, null),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
    running: Boolean(r.running),
    unread: Number(r.unread ?? 0),
    engine: str(r.engine) === 'native' ? 'native' : 'api',
    mode: (['ask', 'auto', 'plan'].includes(str(r.mode)) ? str(r.mode) : 'auto') as ChatMode,
    listId: r.list_id == null ? null : str(r.list_id),
    control: json<Chat['control']>(r.control, null),
  }
}

function toMessage(r: Row): MessageRow {
  return {
    id: str(r.id),
    chatId: str(r.chat_id),
    role: str(r.role) as Message['role'],
    text: str(r.text),
    attachments: json<Attachment[]>(r.attachments, []),
    parts: json<Part[]>(r.parts, []),
    status: str(r.status) as Message['status'],
    error: r.error == null ? null : str(r.error),
    usage: json<Usage | null>(r.usage, null),
    model: r.model == null ? null : str(r.model),
    createdAt: Number(r.created_at),
    finishedAt: r.finished_at == null ? null : Number(r.finished_at),
    runId: r.run_id == null ? null : str(r.run_id),
    lastSeq: Number(r.last_seq),
  }
}

/** Public shape without internal fields. */
export function publicChat({ sessionId: _s, titleSource: _t, engine, ...chat }: ChatRow): Chat {
  return { ...chat, native: engine === 'native' }
}
export function publicMessage({ runId, lastSeq: _l, ...msg }: MessageRow): Message {
  return { ...msg, turn: Boolean(runId) }
}

const RUNNING = `EXISTS (SELECT 1 FROM messages m WHERE m.chat_id = c.id AND m.status IN ('queued','running','stopping'))`
/** Hermes replies that finished after the person last looked at the chat. */
const UNREAD = `(SELECT COUNT(*) FROM messages m WHERE m.chat_id = c.id AND m.role = 'assistant' AND m.status IN ('done','error') AND COALESCE(m.finished_at, m.created_at) > c.read_at)`
const CHAT = `c.*, ${RUNNING} AS running, ${UNREAD} AS unread`

export function listChats(includeTemporary = false): ChatRow[] {
  return db
    .prepare(`SELECT ${CHAT} FROM chats c ${includeTemporary ? '' : 'WHERE c.temporary = 0'} ORDER BY c.pinned DESC, c.updated_at DESC`)
    .all()
    .map(toChat)
}

export function getChat(id: string): ChatRow | null {
  const r = db.prepare(`SELECT ${CHAT} FROM chats c WHERE c.id = ?`).get(id)
  return r ? toChat(r) : null
}

export function createChat(id: string, sessionId: string, model: ModelChoice, engine: 'api' | 'native' = 'native'): ChatRow {
  const now = Date.now()
  // read_at a moment earlier: the first Hermes message in a freshly created chat (inbox) counts as unread.
  db.prepare('INSERT INTO chats (id, session_id, model, engine, created_at, updated_at, read_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
    id,
    sessionId,
    model ? JSON.stringify(model) : null,
    engine,
    now,
    now,
    now - 1,
  )
  return getChat(id)!
}

export function getChatBySession(sessionId: string): ChatRow | null {
  const r = db.prepare(`SELECT ${CHAT} FROM chats c WHERE c.session_id = ?`).get(sessionId)
  return r ? toChat(r) : null
}

export function deleteMessagesFrom(chatId: string, createdAt: number) {
  db.prepare('DELETE FROM messages WHERE chat_id = ? AND created_at >= ?').run(chatId, createdAt)
}

export type SearchHit = {
  chatId: string
  chatTitle: string
  messageId: string
  role: string
  /** Match window with « » markers around the matched terms. */
  snippet: string
  createdAt: number
}

/**
 * Full-text search over message text (FTS5, indexed by db triggers). The query is split into
 * terms and each term quoted, so nothing in user input can break FTS syntax; porter stemming
 * makes "run" match "running".
 */
export function searchMessages(query: string, limit = 50): SearchHit[] {
  const terms = query
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 8)
    .map((t) => `"${t.replaceAll('"', ' ')}"`)
    .join(' ')
  if (!terms) return []
  const rows = db
    .prepare(
      `SELECT f.chat_id, c.title, f.message_id, f.role,
              snippet(messages_fts, 3, '«', '»', '…', 14) AS snippet, m.created_at
       FROM messages_fts f
       JOIN messages m ON m.id = f.message_id
       JOIN chats c ON c.id = f.chat_id
       WHERE messages_fts MATCH ? AND c.temporary = 0
       ORDER BY rank
       LIMIT ?`,
    )
    .all(terms, Math.min(200, Math.max(1, limit)))
  return rows.map((r) => ({
    chatId: str(r.chat_id),
    chatTitle: str(r.title),
    messageId: str(r.message_id),
    role: str(r.role),
    snippet: str(r.snippet),
    createdAt: Number(r.created_at),
  }))
}

export type Prompt = { id: string; name: string; text: string; createdAt: number; updatedAt: number }

/** Prompt library rows, alphabetical by name (case-insensitive) for a stable slash menu. */
export function listPrompts(): Prompt[] {
  const rows = db.prepare('SELECT id, name, text, created_at, updated_at FROM prompts ORDER BY name COLLATE NOCASE').all() as Row[]
  return rows.map((r) => ({ id: str(r.id), name: str(r.name), text: str(r.text), createdAt: Number(r.created_at), updatedAt: Number(r.updated_at) }))
}

export function createPrompt(name: string, text: string): Prompt {
  const id = randomUUID()
  const now = Date.now()
  db.prepare('INSERT INTO prompts (id, name, text, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run(id, name, text, now, now)
  return { id, name, text, createdAt: now, updatedAt: now }
}

export function updatePrompt(id: string, name: string | undefined, text: string | undefined): Prompt | null {
  const row = db.prepare('SELECT id, name, text, created_at, updated_at FROM prompts WHERE id = ?').get(id) as Row | undefined
  if (!row) return null
  const nextName = name ?? str(row.name)
  const nextText = text ?? str(row.text)
  db.prepare('UPDATE prompts SET name = ?, text = ?, updated_at = ? WHERE id = ?').run(nextName, nextText, Date.now(), id)
  return { id: str(row.id), name: nextName, text: nextText, createdAt: Number(row.created_at), updatedAt: Date.now() }
}

export function deletePrompt(id: string): boolean {
  return db.prepare('DELETE FROM prompts WHERE id = ?').run(id).changes > 0
}

export type SyncMark = { chatId: string; sessionId: string; lastRowId: number; msgCount: number; rebuild: boolean }

/** Marker of a chat's sync with a gateway session (watermark for topping up new turns). */
export function getSyncMark(chatId: string): SyncMark | null {
  const r = db
    .prepare('SELECT chat_id, session_id, last_row_id, msg_count, rebuild FROM sync_marks WHERE chat_id = ?')
    .get(chatId) as Row | undefined
  if (!r) return null
  return {
    chatId: str(r.chat_id),
    sessionId: str(r.session_id),
    lastRowId: Number(r.last_row_id),
    msgCount: Number(r.msg_count),
    rebuild: r.rebuild === 1,
  }
}

export function setSyncMark(chatId: string, sessionId: string, lastRowId: number, msgCount: number) {
  db
    .prepare(
      `INSERT INTO sync_marks (chat_id, session_id, last_row_id, msg_count, rebuild, updated_at)
       VALUES (?, ?, ?, ?, 0, ?)
       ON CONFLICT(chat_id) DO UPDATE SET
         session_id = excluded.session_id,
         last_row_id = excluded.last_row_id,
         msg_count = excluded.msg_count,
         rebuild = 0,
         updated_at = excluded.updated_at`,
    )
    .run(chatId, sessionId, lastRowId, msgCount, Date.now())
}

export function updateChat(
  id: string,
  patch: { title?: string; titleSource?: string; pinned?: boolean; archived?: boolean; temporary?: boolean; model?: ModelChoice; touch?: boolean; sessionId?: string; control?: Chat['control']; mode?: ChatMode; listId?: string | null; updatedAt?: number },
) {
  const sets: string[] = []
  const args: (string | number | null)[] = []
  if (patch.title !== undefined) {
    sets.push('title = ?')
    args.push(patch.title)
  }
  if (patch.titleSource !== undefined) {
    sets.push('title_source = ?')
    args.push(patch.titleSource)
  }
  if (patch.pinned !== undefined) {
    sets.push('pinned = ?')
    args.push(patch.pinned ? 1 : 0)
  }
  if (patch.archived !== undefined) {
    sets.push('archived = ?')
    args.push(patch.archived ? 1 : 0)
  }
  if (patch.temporary !== undefined) {
    sets.push('temporary = ?')
    args.push(patch.temporary ? 1 : 0)
  }
  if (patch.model !== undefined) {
    sets.push('model = ?')
    args.push(patch.model ? JSON.stringify(patch.model) : null)
  }
  if (patch.sessionId !== undefined) {
    sets.push('session_id = ?')
    args.push(patch.sessionId)
  }
  if (patch.listId !== undefined) {
    sets.push('list_id = ?')
    args.push(patch.listId)
  }
  if (patch.mode !== undefined) {
    sets.push('mode = ?')
    args.push(patch.mode)
  }
  if (patch.control !== undefined) {
    sets.push('control = ?')
    args.push(patch.control ? JSON.stringify(patch.control) : null)
  }
  if (patch.touch) {
    sets.push('updated_at = ?')
    args.push(Date.now())
  }
  if (patch.updatedAt !== undefined) {
    sets.push('updated_at = ?')
    args.push(patch.updatedAt)
  }
  if (!sets.length) return
  db.prepare(`UPDATE chats SET ${sets.join(', ')} WHERE id = ?`).run(...args, id)
}

/** The person looked at the chat: everything Hermes has written so far is read. Returns whether anything changed. */
export function markRead(id: string): boolean {
  const had = getChat(id)?.unread ?? 0
  db.prepare('UPDATE chats SET read_at = ? WHERE id = ?').run(Date.now(), id)
  return had > 0
}

/** Total unread replies across chats except the listed ones (notifications off): for the app icon badge. */
export function unreadTotal(skip: string[] = []): number {
  const rows = db.prepare(`SELECT c.id, ${UNREAD} AS unread FROM chats c`).all() as { id: string; unread: number }[]
  return rows.reduce((n, r) => n + (skip.includes(r.id) ? 0 : Number(r.unread)), 0)
}

export function deleteChat(id: string) {
  db.prepare('DELETE FROM chats WHERE id = ?').run(id)
  db.prepare('DELETE FROM shares WHERE chat_id = ?').run(id)
}

export function listMessages(chatId: string): MessageRow[] {
  return db.prepare('SELECT * FROM messages WHERE chat_id = ? ORDER BY created_at, rowid').all(chatId).map(toMessage)
}

/** One page of a conversation for lazy loading, newest last. Without `beforeId` this is the newest
 *  `limit` messages; with it, the `limit` messages older than that cursor. Fetches one extra row to
 *  report `hasMore`. Keyset on (created_at, rowid) — the order `listMessages` uses — so paging stays
 *  stable while new messages append at the end. */
export function listMessagesPage(chatId: string, opts: { beforeId?: string | null; limit: number }): { rows: MessageRow[]; hasMore: boolean } {
  const limit = Math.max(1, Math.floor(opts.limit))
  const cut = (fetched: Row[]) => ({ rows: fetched.slice(0, limit).map(toMessage).reverse(), hasMore: fetched.length > limit })
  if (opts.beforeId) {
    const anchor = db.prepare('SELECT created_at, rowid FROM messages WHERE id = ? AND chat_id = ?').get(opts.beforeId, chatId)
    if (!anchor) return { rows: [], hasMore: false }
    const at = Number(anchor.created_at)
    return cut(
      db
        .prepare(`SELECT * FROM messages WHERE chat_id = ? AND (created_at < ? OR (created_at = ? AND rowid < ?)) ORDER BY created_at DESC, rowid DESC LIMIT ?`)
        .all(chatId, at, at, Number(anchor.rowid), limit + 1),
    )
  }
  return cut(db.prepare(`SELECT * FROM messages WHERE chat_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?`).all(chatId, limit + 1))
}

export function getMessage(id: string): MessageRow | null {
  const r = db.prepare('SELECT * FROM messages WHERE id = ?').get(id)
  return r ? toMessage(r) : null
}

export function activeMessages(): MessageRow[] {
  return db.prepare(`SELECT * FROM messages WHERE status IN ('queued','running','stopping')`).all().map(toMessage)
}

/** Finished replies without attachments, where a file path may be hiding. */
export function answersWithoutFiles(): MessageRow[] {
  return db
    .prepare(`SELECT * FROM messages WHERE role = 'assistant' AND attachments = '[]' AND status = 'done' AND text LIKE '%/%'`)
    .all()
    .map(toMessage)
}

export function insertMessage(m: MessageRow) {
  db.prepare(
    `INSERT INTO messages (id, chat_id, role, text, attachments, parts, status, error, usage, model, run_id, last_seq, created_at, finished_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    m.id,
    m.chatId,
    m.role,
    m.text,
    JSON.stringify(m.attachments),
    JSON.stringify(m.parts),
    m.status,
    m.error,
    m.usage ? JSON.stringify(m.usage) : null,
    m.model,
    m.runId,
    m.lastSeq,
    m.createdAt,
    m.finishedAt,
  )
}

export function saveMessage(m: MessageRow) {
  db.prepare(
    `UPDATE messages SET text = ?, attachments = ?, parts = ?, status = ?, error = ?, usage = ?, model = ?, run_id = ?, last_seq = ?, finished_at = ?
     WHERE id = ?`,
  ).run(
    m.text,
    JSON.stringify(m.attachments),
    JSON.stringify(m.parts),
    m.status,
    m.error,
    m.usage ? JSON.stringify(m.usage) : null,
    m.model,
    m.runId,
    m.lastSeq,
    m.finishedAt,
    m.id,
  )
}

export type UploadRow = Attachment & { path: string }

export function insertUpload(u: UploadRow) {
  db.prepare('INSERT INTO uploads (id, name, mime, size, path, ref, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
    u.id,
    u.name,
    u.mime,
    u.size,
    u.path,
    u.ref ? 1 : 0,
    Date.now(),
  )
}

/** Temporary download link (no login, valid until expires). */
export function createDownloadLink(token: string, uploadId: string, expiresAt: number) {
  db.prepare('DELETE FROM download_links WHERE expires_at < ?').run(Date.now())
  db.prepare('INSERT INTO download_links (token, upload_id, expires_at) VALUES (?, ?, ?)').run(token, uploadId, expiresAt)
}

export function resolveDownloadLink(token: string): UploadRow | null {
  const r = db.prepare('SELECT upload_id, expires_at FROM download_links WHERE token = ?').get(token) as
    | { upload_id: string; expires_at: number }
    | undefined
  if (!r || r.expires_at < Date.now()) return null
  return getUpload(r.upload_id)
}

export function getUpload(id: string): UploadRow | null {
  const r = db.prepare('SELECT * FROM uploads WHERE id = ?').get(id)
  return r ? { id: str(r.id), name: str(r.name), mime: str(r.mime), size: Number(r.size), path: str(r.path), ...(r.ref ? { ref: true } : {}) } : null
}

/** Size and type of all of a chat's files (for "Settings → Data"). */
export function listUploads(): { size: number; ref: boolean }[] {
  return db.prepare('SELECT size, ref FROM uploads').all().map((r) => ({ size: Number(r.size), ref: Boolean(r.ref) }))
}

export type PushSub = { endpoint: string; keys: { p256dh: string; auth: string }; settings: PushSettings; ua: string }
export const DEFAULT_PUSH: PushSettings = { replies: true, prompts: true, jobs: false }

function toSub(r: Row): PushSub {
  return {
    endpoint: str(r.endpoint),
    keys: { p256dh: str(r.p256dh), auth: str(r.auth) },
    settings: { ...DEFAULT_PUSH, ...json<Partial<PushSettings>>(r.settings, {}) },
    ua: str(r.ua),
  }
}

export function listPushSubs(): PushSub[] {
  return db.prepare('SELECT * FROM push_subs').all().map(toSub)
}

export function getPushSub(endpoint: string): PushSub | null {
  const r = db.prepare('SELECT * FROM push_subs WHERE endpoint = ?').get(endpoint)
  return r ? toSub(r) : null
}

export function savePushSub(s: PushSub) {
  db.prepare(
    `INSERT INTO push_subs (endpoint, p256dh, auth, settings, ua, created_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth, settings = excluded.settings, ua = excluded.ua`,
  ).run(s.endpoint, s.keys.p256dh, s.keys.auth, JSON.stringify(s.settings), s.ua, Date.now())
}

export function deletePushSub(endpoint: string) {
  db.prepare('DELETE FROM push_subs WHERE endpoint = ?').run(endpoint)
}

export type PasskeyRow = {
  id: string
  publicKey: string
  counter: number
  transports: string[]
  name: string
  kind: 'device' | 'security-key'
  backedUp: boolean
  createdAt: number
  lastUsedAt: number | null
}

function toPasskey(r: Row): PasskeyRow {
  return {
    id: str(r.id),
    publicKey: str(r.public_key),
    counter: Number(r.counter),
    transports: json<string[]>(r.transports, []),
    name: str(r.name),
    kind: str(r.kind) === 'security-key' ? 'security-key' : 'device',
    backedUp: Boolean(r.backed_up),
    createdAt: Number(r.created_at),
    lastUsedAt: r.last_used_at == null ? null : Number(r.last_used_at),
  }
}

export function listPasskeys(): PasskeyRow[] {
  return db.prepare('SELECT * FROM passkeys ORDER BY created_at').all().map(toPasskey)
}

export function getPasskey(id: string): PasskeyRow | null {
  const r = db.prepare('SELECT * FROM passkeys WHERE id = ?').get(id)
  return r ? toPasskey(r) : null
}

export function insertPasskey(p: PasskeyRow) {
  db.prepare(
    'INSERT INTO passkeys (id, public_key, counter, transports, name, kind, backed_up, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(p.id, p.publicKey, p.counter, JSON.stringify(p.transports), p.name, p.kind, p.backedUp ? 1 : 0, p.createdAt)
}

export function touchPasskey(id: string, counter: number) {
  db.prepare('UPDATE passkeys SET counter = ?, last_used_at = ? WHERE id = ?').run(counter, Date.now(), id)
}

export function renamePasskey(id: string, name: string) {
  db.prepare('UPDATE passkeys SET name = ? WHERE id = ?').run(name, id)
}

export function deletePasskey(id: string) {
  db.prepare('DELETE FROM passkeys WHERE id = ?').run(id)
}

export function getSetting(key: string): string | null {
  const r = db.prepare('SELECT value FROM settings WHERE key = ?').get(key)
  return r ? str(r.value) : null
}

export function setSetting(key: string, value: string) {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value)
}

// ---------- Link previews ----------

export function getTranslations(keys: string[]): Map<string, string> {
  const out = new Map<string, string>()
  const q = db.prepare('SELECT text FROM translations WHERE key = ?')
  for (const k of keys) {
    const r = q.get(k) as { text: string } | undefined
    if (r) out.set(k, r.text)
  }
  return out
}

export function saveTranslation(key: string, text: string) {
  db.prepare('INSERT INTO translations (key, text, created_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET text = excluded.text').run(key, text, Date.now())
}

export function getLinkPreview(url: string): { data: string; fetchedAt: number } | null {
  const r = db.prepare('SELECT data, fetched_at FROM link_previews WHERE url = ?').get(url)
  return r ? { data: str(r.data), fetchedAt: Number(r.fetched_at) } : null
}

export function saveLinkPreview(url: string, data: string) {
  db.prepare('INSERT INTO link_previews (url, data, fetched_at) VALUES (?, ?, ?) ON CONFLICT(url) DO UPDATE SET data = excluded.data, fetched_at = excluded.fetched_at').run(url, data, Date.now())
}

/** Whether the same image appears in a card of another page of the same site. */
export function imageUsedElsewhere(url: string, image: string): boolean {
  let host: string
  try {
    host = new URL(url).hostname
  } catch {
    return false
  }
  const rows = db.prepare("SELECT url FROM link_previews WHERE url != ? AND json_extract(data, '$.image') = ? LIMIT 20").all(url, image)
  return rows.some((r) => {
    try {
      return new URL(str(r.url)).hostname === host
    } catch {
      return false
    }
  })
}

export function countLinkPreviews(): number {
  return Number((db.prepare('SELECT COUNT(*) AS n FROM link_previews').get() as { n: number }).n)
}

export function clearLinkPreviews() {
  db.prepare('DELETE FROM link_previews').run()
}

// ---------- Chat sharing ----------
// View-only link: a snapshot of the chat up to `upto`. Newer messages stay hidden until the owner refreshes the link.

export type ShareRow = { token: string; chatId: string; upto: number; createdAt: number; updatedAt: number }

const shareRow = (r: Record<string, unknown>): ShareRow => ({
  token: str(r.token),
  chatId: str(r.chat_id),
  upto: Number(r.upto),
  createdAt: Number(r.created_at),
  updatedAt: Number(r.updated_at),
})

export function getShareByChat(chatId: string): ShareRow | null {
  const r = db.prepare('SELECT * FROM shares WHERE chat_id = ?').get(chatId)
  return r ? shareRow(r) : null
}

export function getShare(token: string): ShareRow | null {
  const r = db.prepare('SELECT * FROM shares WHERE token = ?').get(token)
  return r ? shareRow(r) : null
}

/** Create a link or refresh an existing one to the chat's current state (the token stays the same). */
export function upsertShare(chatId: string, token: string, upto: number): ShareRow {
  const now = Date.now()
  db.prepare(
    'INSERT INTO shares (token, chat_id, upto, created_at, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(chat_id) DO UPDATE SET upto = excluded.upto, updated_at = excluded.updated_at',
  ).run(token, chatId, upto, now, now)
  return getShareByChat(chatId)!
}

export function listShares(): ShareRow[] {
  return db.prepare('SELECT * FROM shares ORDER BY updated_at DESC').all().map(shareRow)
}

export function deleteShare(chatId: string) {
  db.prepare('DELETE FROM shares WHERE chat_id = ?').run(chatId)
}

// ---------- Login sessions ----------
// Every login is a row in the database: logging out deletes it, so a stolen cookie stops working after logout.

export type SessionRow = { id: string; createdAt: number; lastSeen: number; expiresAt: number; ua: string; ip: string }

const sessionRow = (r: Record<string, unknown>): SessionRow => ({
  id: str(r.id),
  createdAt: Number(r.created_at),
  lastSeen: Number(r.last_seen),
  expiresAt: Number(r.expires_at),
  ua: str(r.ua),
  ip: str(r.ip),
})

export function createLoginSession(id: string, expiresAt: number, ua: string, ip: string) {
  const now = Date.now()
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now)
  db.prepare('INSERT INTO sessions (id, created_at, last_seen, expires_at, ua, ip) VALUES (?, ?, ?, ?, ?, ?)').run(id, now, now, expiresAt, ua, ip)
}

export function getLoginSession(id: string): SessionRow | null {
  const r = db.prepare('SELECT * FROM sessions WHERE id = ?').get(id)
  return r ? sessionRow(r) : null
}

export function touchLoginSession(id: string, ip: string) {
  db.prepare('UPDATE sessions SET last_seen = ?, ip = ? WHERE id = ?').run(Date.now(), ip, id)
}

export function listLoginSessions(): SessionRow[] {
  return db.prepare('SELECT * FROM sessions WHERE expires_at > ? ORDER BY last_seen DESC').all(Date.now()).map(sessionRow)
}

export function deleteLoginSession(id: string) {
  db.prepare('DELETE FROM sessions WHERE id = ?').run(id)
}

export function deleteOtherLoginSessions(keep: string) {
  db.prepare('DELETE FROM sessions WHERE id != ?').run(keep)
}

/** Files still referenced by messages. */
function referencedUploads(): Set<string> {
  const ids = new Set<string>()
  for (const r of db.prepare(`SELECT attachments FROM messages WHERE attachments != '[]'`).all())
    for (const a of json<{ id: string }[]>(r.attachments, [])) ids.add(a.id)
  return ids
}

/** Uploads nobody needs anymore: their chat was deleted, or the file was never sent within a day. */
export function orphanUploads(minAgeMs: number): UploadRow[] {
  const used = referencedUploads()
  return db
    .prepare('SELECT * FROM uploads WHERE created_at < ?')
    .all(Date.now() - minAgeMs)
    .filter((r) => !used.has(str(r.id)))
    .map((r) => ({ id: str(r.id), name: str(r.name), mime: str(r.mime), size: Number(r.size), path: str(r.path), ...(r.ref ? { ref: true } : {}) }))
}

/** The file moved (background copy into storage is ready). Returns whether the record still exists. */
export function setUploadPath(id: string, path: string): boolean {
  return Number(db.prepare('UPDATE uploads SET path = ? WHERE id = ?').run(path, id).changes) > 0
}

export function deleteUploadRow(id: string) {
  db.prepare('DELETE FROM uploads WHERE id = ?').run(id)
}

// ---------- Chat lists ----------

const LIST_COLORS = ['#7c3aed', '#0ea5e9', '#10b981', '#f59e0b', '#ef4444', '#ec4899', '#14b8a6', '#6366f1']

function toList(r: Row): ChatList {
  return { id: str(r.id), name: str(r.name), color: str(r.color), position: Number(r.position) }
}

export function listLists(): ChatList[] {
  return db.prepare('SELECT * FROM lists ORDER BY position, created_at').all().map(toList)
}

export function createList(id: string, name: string): ChatList {
  const n = (db.prepare('SELECT COUNT(*) AS n FROM lists').get() as { n: number }).n
  db.prepare('INSERT INTO lists (id, name, color, position, created_at) VALUES (?, ?, ?, ?, ?)').run(id, name, LIST_COLORS[n % LIST_COLORS.length]!, n, Date.now())
  return toList(db.prepare('SELECT * FROM lists WHERE id = ?').get(id)!)
}

export function updateList(id: string, patch: { name?: string; color?: string }) {
  if (patch.name !== undefined) db.prepare('UPDATE lists SET name = ? WHERE id = ?').run(patch.name, id)
  if (patch.color !== undefined) db.prepare('UPDATE lists SET color = ? WHERE id = ?').run(patch.color, id)
}

/** Deleting a list does not delete the chats: they go back to "Recent". */
export function deleteList(id: string) {
  db.prepare('UPDATE chats SET list_id = NULL WHERE list_id = ?').run(id)
  db.prepare('DELETE FROM lists WHERE id = ?').run(id)
}

export function closeDb() {
  db.close()
}
