// Typed events between distant parts of the interface: links in a Hermes reply open a note,
// a task or a page, and App handles that. emit says whether anyone handled the event: on the public
// shared chat page there are no handlers, and links behave like ordinary ones.

type Events = {
  /** Open the settings of a scheduled task. */
  job: string
  /** Open a knowledge base note by path. */
  kbnote: string
  /** An obsidian:// link from a reply. */
  obsidian: string
  /** Go to an app page (/c/…, /jobs/…, /kb/…). */
  navigate: string
  /** The session has ended: show the sign-in screen. */
  unauthorized: undefined
  /** An audio player with this id started playing: the others pause. */
  'audio-play': string
  /** Open a file (PDF, image, text) in the viewer over the chat. */
  file: import('./viewer.ts').ViewFile
  /** Scroll the conversation to a message (or its attachment) and highlight it (from the chat resources). */
  reveal: { id: string; att?: string }
}

type Handler<K extends keyof Events> = (detail: Events[K]) => void
const handlers = new Map<keyof Events, Set<(detail: never) => void>>()

export function on<K extends keyof Events>(kind: K, fn: Handler<K>): () => void {
  let set = handlers.get(kind)
  if (!set) handlers.set(kind, (set = new Set()))
  set.add(fn)
  return () => void set.delete(fn)
}

export function emit<K extends keyof Events>(kind: K, ...[detail]: Events[K] extends undefined ? [] : [Events[K]]): boolean {
  const set = handlers.get(kind) as Set<Handler<K>> | undefined
  if (!set?.size) return false
  for (const fn of set) fn(detail as Events[K])
  return true
}
