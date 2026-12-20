// Синхронізація чатів із сесій Hermes gateway: розмови, що почались у desktop-клієнті, самі з'являються у веб-чаті.
// Best-effort: будь-яка проблема (gateway лежить, сесія не резюмується) не ламає список чатів — лише пропуск.
import { createChat, getChatBySession, insertMessage, listChats, updateChat, type MessageRow } from './db.ts'
import { emitChat } from './events.ts'
import { gateway } from './gateway.ts'
import { newId } from './util.ts'

/** Рядок session.list: людині потрібні id, назва, джерело й час початку. */
type ListRow = { id?: string; title?: string; source?: string; started_at?: number; message_count?: number }
/** Повідомлення зі знімка session.resume: текст, час і стабільний uid. */
type SnapMsg = { role?: string; content?: unknown; message_uid?: string; timestamp?: number }

/** Не синхронізувати частіше, ніж раз на 15 секунд (список чатів запитується часто). */
const COOLDOWN = 15_000

let inFlight: Promise<void> | null = null
let lastSync = 0

/** Запустити синхронізацію у фоні (дедуплікація + cooldown). Ніколи не кидає — результат прийде SSE-подіями. */
export function syncGatewayChats(): Promise<void> {
  if (inFlight) return inFlight
  if (Date.now() - lastSync < COOLDOWN) return Promise.resolve()
  inFlight = run().finally(() => {
    inFlight = null
  })
  return inFlight
}

async function run() {
  try {
    // Міст піднімається за потреби; якщо gateway недоступний — просто пропускаємо цикл.
    const ready = await gateway.check(5_000)
    if (!ready) return
    const r = await gateway.rpc<{ sessions?: ListRow[] }>('session.list', { limit: 200 }, 15_000)
    lastSync = Date.now()
    // Тільки розмови людини (desktop/TUI/web); cron-задачі та під агентів у список не входять.
    const rows = (r.sessions ?? []).filter((s) => s.id && s.source === 'local')
    const known = new Set(listChats().map((c) => c.sessionId).filter(Boolean))
    for (const s of rows) {
      try {
        if (known.has(s.id!)) await syncTitle(s)
        else await importSession(s)
      } catch (err) {
        console.warn(`[sync] сесія ${s.id!.slice(0, 16)}…: ${(err as Error).message}`)
      }
    }
  } catch (err) {
    console.warn(`[sync] session.list: ${(err as Error).message}`)
  }
}

/** Назву з gateway підтягуємо до вже існуючого чату — перейменовані людиною не чіпаємо. */
async function syncTitle(s: ListRow) {
  if (!s.title) return
  const chat = getChatBySession(s.id!)
  if (!chat || chat.titleSource === 'user' || chat.title === s.title) return
  updateChat(chat.id, { title: s.title, titleSource: 'hermes' })
  emitChat(chat.id)
}

/** Нова сесія → чат: створюємо рядок і переносимо історію зі знімка session.resume (тільки текст user/assistant). */
async function importSession(s: ListRow) {
  const snap = await gateway.rpc<{ messages?: SnapMsg[] }>('session.resume', { session_id: s.id }, 60_000)
  const id = newId()
  createChat(id, s.id!, null, 'native')
  // Час повідомлень: беремо timestamp gateway, інакше тримаємо послідовність від попереднього.
  let ts = s.started_at ? Math.round(s.started_at * 1000) : Date.now()
  let lastTs = ts
  let turn: string | null = null
  for (const m of snap.messages ?? []) {
    const text = typeof m.content === 'string' ? m.content : ''
    if ((m.role !== 'user' && m.role !== 'assistant') || !text.trim()) continue
    if (typeof m.timestamp === 'number') lastTs = Math.max(lastTs, Math.round(m.timestamp * 1000))
    // User і відповіді під ним ділять один runId — так сам чат групує їх у хід.
    if (m.role === 'user') turn = m.message_uid ?? null
    const msg: MessageRow = {
      id: newId(),
      chatId: id,
      role: m.role,
      text,
      attachments: [],
      parts: [],
      status: 'done',
      error: null,
      usage: null,
      model: null,
      runId: turn,
      lastSeq: -1,
      createdAt: lastTs,
      finishedAt: lastTs,
    }
    insertMessage(msg)
  }
  // updated_at = остання активність: імпортовані чати стають у список на своєму місці.
  updateChat(id, { ...(s.title ? { title: s.title, titleSource: 'hermes' } : {}), updatedAt: lastTs })
  emitChat(id)
}