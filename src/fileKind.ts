// File type by extension and MIME: icon, colour and label for the file card.
import {
  BookOpen,
  Disc3,
  File as FileIcon,
  FileArchive,
  FileAudio,
  FileCode2,
  FileImage,
  FileSpreadsheet,
  FileText,
  FileVideo,
  Package,
  Presentation,
  Type,
  Database,
  type LucideIcon,
} from 'lucide-react'
import { t } from './i18n/index.ts'

export type FileKind = { label: string; color: string; Icon: LucideIcon }

const BY_EXT: [RegExp, FileKind][] = [
  [/^(zip|tar|gz|tgz|bz2|xz|7z|rar)$/, { label: 'Archive', color: '#8b5e34', Icon: FileArchive }],
  [/^(dmg|iso|img)$/, { label: 'Disk image', color: '#64748b', Icon: Disc3 }],
  [/^(pkg|apk|ipa|app|exe|msi|deb)$/, { label: 'App', color: '#0f766e', Icon: Package }],
  [/^(mp4|m4v|mov|mkv|avi|webm|wmv|flv)$/, { label: 'Video', color: '#e54666', Icon: FileVideo }],
  [/^(mp3|m4a|aac|wav|ogg|oga|opus|flac|aiff)$/, { label: 'Audio', color: '#8e4ec6', Icon: FileAudio }],
  [/^(png|jpe?g|gif|webp|svg|heic|tiff?|bmp)$/, { label: 'Image', color: '#0ea5e9', Icon: FileImage }],
  [/^pdf$/, { label: 'PDF', color: '#e5484d', Icon: FileText }],
  [/^(xlsx?|csv|tsv|numbers|ods)$/, { label: 'Spreadsheet', color: '#10a37f', Icon: FileSpreadsheet }],
  [/^(pptx?|key|odp)$/, { label: 'Presentation', color: '#f97316', Icon: Presentation }],
  [/^(docx?|pages|odt|rtf|txt|md)$/, { label: 'Document', color: '#0285ff', Icon: FileText }],
  [/^(epub|mobi|fb2)$/, { label: 'Book', color: '#b45309', Icon: BookOpen }],
  [/^(ttf|otf|woff2?)$/, { label: 'Font', color: '#475569', Icon: Type }],
  [/^(sqlite|db|gguf|safetensors|bin)$/, { label: 'Data', color: '#6366f1', Icon: Database }],
  [/^(js|ts|tsx|jsx|py|sh|rb|go|rs|java|c|cpp|h|swift|kt|json|ya?ml|toml|html|css|xml|srt|vtt|log)$/, { label: 'Code', color: '#334155', Icon: FileCode2 }],
]

export function fileKind(name: string, mime = ''): FileKind & { ext: string } {
  const ext = (name.includes('.') ? name.split('.').pop()! : '').toLowerCase()
  for (const [re, k] of BY_EXT) if (re.test(ext)) return { ...k, label: t(k.label), ext }
  if (mime.startsWith('video/')) return { label: t('Video'), color: '#e54666', Icon: FileVideo, ext }
  if (mime.startsWith('audio/')) return { label: t('Audio'), color: '#8e4ec6', Icon: FileAudio, ext }
  if (mime.startsWith('image/')) return { label: t('Image'), color: '#0ea5e9', Icon: FileImage, ext }
  return { label: t('File'), color: '#6f6f6f', Icon: FileIcon, ext }
}

export function formatSize(n: number) {
  if (n < 1024) return t('{n} B', { n })
  if (n < 1024 * 1024) return t('{n} KB', { n: Math.max(1, Math.round(n / 1024)) })
  if (n < 1024 * 1024 * 1024) return t('{n} MB', { n: (n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0) })
  return t('{n} GB', { n: (n / 1024 / 1024 / 1024).toFixed(n < 10 * 1024 ** 3 ? 2 : 1) })
}
