// Composer drafts and quotes that survive a reload.
// The Composer used to keep them in module-level Maps: fine while the tab lived, gone on refresh.
// This store mirrors the same key/value shape into Web Storage so a reload (or a crash) does not
// eat a half-written message. Every storage call is guarded: private mode or a corrupt entry
// degrades to the in-memory map, never to a broken composer.

export type DraftStore = {
  get(key: string): string | undefined
  /** Empty or whitespace-only text deletes the entry — an empty draft is no draft. */
  set(key: string, text: string): void
  delete(key: string): void
  /** Drop entries whose keys are not in `keep` (deleted chats, including temporary ones). */
  sweep(keep: Set<string>): void
}

type KVStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

export function createDraftStore(storage: KVStorage | undefined, storageKey = 'hac:drafts'): DraftStore {
  const map = new Map<string, string>()
  const read = (): void => {
    try {
      const raw = storage?.getItem(storageKey)
      if (!raw) return
      const obj: unknown = JSON.parse(raw)
      if (obj && typeof obj === 'object') for (const [k, v] of Object.entries(obj)) if (typeof v === 'string') map.set(k, v)
    } catch {
      // corrupt or denied: start empty
    }
  }
  const write = (): void => {
    try {
      if (map.size === 0) storage?.removeItem(storageKey)
      else storage?.setItem(storageKey, JSON.stringify(Object.fromEntries(map)))
    } catch {
      // quota or denied: the in-memory map stays authoritative for this session
    }
  }
  read()
  return {
    get: (key) => map.get(key),
    set: (key, text) => {
      if (!text.trim()) map.delete(key)
      else map.set(key, text)
      write()
    },
    delete: (key) => {
      map.delete(key)
      write()
    },
    sweep: (keep) => {
      let changed = false
      // Deleting from a Map while iterating it is safe per spec.
      for (const k of map.keys()) {
        if (!keep.has(k)) {
          map.delete(k)
          changed = true
        }
      }
      if (changed) write()
    },
  }
}

/** The live stores the Composer uses; they hydrate from localStorage on first access. */
export const draftStore: DraftStore = createDraftStore(globalThis.localStorage)
export const quoteStore: DraftStore = createDraftStore(globalThis.localStorage, 'hac:quotes')