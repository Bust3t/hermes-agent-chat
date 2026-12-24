// Markdown assembly for chat exports. The server holds the whole history (the browser only holds
// pages), so the export is built here and handed to the client as a download.

import type { Attachment } from '../src/shared.ts'

export type ExportMessage = {
  role: string
  text: string
  model: string | null
  createdAt: number
  attachments: Attachment[]
}

const roleTitle = (role: string): string => (role === 'user' ? 'You' : role === 'assistant' ? 'Hermes' : role)

/** The whole conversation as one Markdown document: title header, then one section per message. */
export function chatMarkdown(chat: { title: string }, messages: ExportMessage[], now = Date.now()): string {
  const parts: string[] = [
    `# ${chat.title}`,
    '',
    `> Exported ${new Date(now).toISOString()} · ${messages.length} messages · Hermes web chat`,
    '',
  ]
  for (const m of messages) {
    // Tool cards and system rows are internal plumbing, not conversation: skip them.
    if (m.role !== 'user' && m.role !== 'assistant') continue
    parts.push(`## ${roleTitle(m.role)} · ${new Date(m.createdAt).toISOString()}${m.model ? ` · ${m.model}` : ''}`)
    parts.push('', m.text, '')
    const atts = m.attachments ?? []
    for (const a of atts) parts.push(`- [${a.name}](/api/uploads/${a.id})`)
    if (atts.length) parts.push('')
  }
  return parts.join('\n')
}

/** A filesystem-safe ASCII name for the download; the UTF-8 filename* header carries the real title. */
export function exportSlug(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return slug || 'chat'
}