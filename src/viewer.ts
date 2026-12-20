// Which files can be opened right in the chat (the rest can be downloaded).
import { emit } from './bus.ts'

export type ViewKind = 'pdf' | 'image' | 'text'
export type ViewFile = { url: string; name: string; mime: string; size: number }

/** Showing text larger than this in the browser makes no sense: better to download it. */
const TEXT_LIMIT = 5 * 1024 * 1024
const TEXT_EXT = /\.(md|markdown|txt|csv|tsv|json|ya?ml|toml|log|srt|vtt|xml|html?|css|js|ts|tsx|jsx|py|sh|rb|go|rs|swift|kt|sql|ini|conf)$/i

export function viewKind(name: string, mime: string, size: number): ViewKind | null {
  if (mime === 'application/pdf' || /\.pdf$/i.test(name)) return 'pdf'
  if (mime.startsWith('image/')) return 'image'
  if ((mime.startsWith('text/') || TEXT_EXT.test(name)) && size <= TEXT_LIMIT) return 'text'
  return null
}

/**
 * Open a file in the app's viewer. If there is no viewer (the handler is not subscribed) or Cmd/Ctrl/middle
 * button was pressed — let the link work as an ordinary one.
 */
export function openInViewer(e: React.MouseEvent, f: ViewFile): void {
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0 || !viewKind(f.name, f.mime, f.size)) return
  if (emit('file', f)) e.preventDefault()
}
