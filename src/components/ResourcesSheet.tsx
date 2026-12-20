// Chat resources, like "Media and files" in messengers: images and videos, files and links from the whole conversation.
// Tapping an item closes the sheet and scrolls the conversation to the message; the button on the right opens the resource itself.
import { ArrowUpRight, Eye, Globe, Play } from 'lucide-react'
import { useContext, useEffect, useMemo, useState } from 'react'
import { uploadUrl } from '../api.ts'
import { emit } from '../bus.ts'
import { fileKind, formatSize } from '../fileKind.ts'
import { dateTimeFmt, t } from '../i18n/index.ts'
import { answerUrls, findUrls, youtubeId } from '../links.ts'
import type { Attachment, LinkPreview, Message } from '../shared.ts'
import { openInViewer, viewKind } from '../viewer.ts'
import { PreviewContext } from './Links.tsx'
import { Sheet } from './ui/Sheet.tsx'

type Tab = 'media' | 'files' | 'links'
type Item = { m: Message; a: Attachment } | { m: Message; url: string }

const isMedia = (a: Attachment) => Boolean(a.id) && /^(image|video)\//.test(a.mime)

/** Conversation resources, newest on top. */
export function chatResources(list: Message[]): Record<Tab, Item[]> {
  const out: Record<Tab, Item[]> = { media: [], files: [], links: [] }
  for (const m of [...list].reverse()) {
    for (const a of m.attachments) (isMedia(a) ? out.media : out.files).push({ m, a })
    if (!m.text || m.text.startsWith('/')) continue
    const urls = m.role === 'assistant' ? (({ videos, links }) => [...videos, ...links])(answerUrls(m.text, 100)) : findUrls(m.text, 50)
    for (const url of urls) out.links.push({ m, url })
  }
  return out
}

const when = (m: Message) => dateTimeFmt({ day: 'numeric', month: 'short' }).format(m.createdAt)
const who = (m: Message) => (m.role === 'assistant' ? 'Hermes' : t('You'))

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}

function LinkRow({ m, url, onReveal }: { m: Message; url: string; onReveal: () => void }) {
  const resolve = useContext(PreviewContext)
  const [p, setP] = useState<LinkPreview | null>(null)
  const [iconOk, setIconOk] = useState(true)
  useEffect(() => {
    let alive = true
    void resolve(url).then((x) => alive && setP(x))
    return () => {
      alive = false
    }
  }, [url, resolve])
  const host = hostOf(url)
  const yt = youtubeId(url)
  return (
    <li className="res-row">
      <button type="button" className="res-main" onClick={onReveal}>
        <span className={`res-icon res-link-icon ${yt ? 'is-video' : ''}`}>
          {yt ? (
            <img src={`https://i.ytimg.com/vi/${yt.id}/mqdefault.jpg`} alt="" loading="lazy" referrerPolicy="no-referrer" />
          ) : p?.icon && iconOk ? (
            <img src={p.icon} alt="" referrerPolicy="no-referrer" onError={() => setIconOk(false)} />
          ) : (
            <Globe size={18} />
          )}
        </span>
        <span className="res-text">
          <span className="res-name">{p?.title || host}</span>
          <span className="res-meta">
            {p?.title ? `${host} · ` : ''}
            {who(m)} · {when(m)}
          </span>
        </span>
      </button>
      <a className="icon-btn" href={url} target="_blank" rel="noreferrer noopener" title={t('Open link')} aria-label={t('Open link')}>
        <ArrowUpRight size={18} />
      </a>
    </li>
  )
}

function FileRow({ m, a, onReveal }: { m: Message; a: Attachment; onReveal: () => void }) {
  const kind = fileKind(a.name, a.mime)
  const canView = Boolean(a.id && viewKind(a.name, a.mime, a.size))
  return (
    <li className="res-row">
      <button type="button" className="res-main" onClick={onReveal}>
        <span className="res-icon att-file-icon" style={{ background: kind.color }}>
          <kind.Icon size={18} />
        </span>
        <span className="res-text">
          <span className="res-name">{a.name}</span>
          <span className="res-meta">
            {formatSize(a.size)} · {who(m)} · {when(m)}
          </span>
        </span>
      </button>
      {canView && (
        <a className="icon-btn" href={uploadUrl(a.id)} target="_blank" rel="noreferrer" title={t('View')} aria-label={t('View')} onClick={(e) => openInViewer(e, { url: uploadUrl(a.id), ...a })}>
          <Eye size={18} />
        </a>
      )}
    </li>
  )
}

const LABELS: Record<Tab, string> = { media: 'Media', files: 'Files', links: 'Links' }
const EMPTY: Record<Tab, string> = {
  media: 'No images or videos in this chat yet',
  files: 'No files in this chat yet',
  links: 'No links in this chat yet',
}

export function ResourcesSheet({ list, onClose }: { list: Message[]; onClose: () => void }) {
  const res = useMemo(() => chatResources(list), [list])
  const [tab, setTab] = useState<Tab>(() => (['media', 'files', 'links'] as const).find((k) => res[k].length) ?? 'media')
  const reveal = (m: Message, att?: string) => {
    onClose()
    // After the sheet closes: otherwise focus returning to the button jerks the scroll.
    setTimeout(() => emit('reveal', { id: m.id, att }), 60)
  }
  const items = res[tab]
  return (
    <Sheet title={t('Chat resources')} className="res-sheet" onClose={onClose}>
      <div className="seg seg-wide res-tabs" role="tablist">
        {(['media', 'files', 'links'] as const).map((k) => (
          <button key={k} type="button" role="tab" aria-selected={k === tab} className={k === tab ? 'is-on' : ''} onClick={() => setTab(k)}>
            {t(LABELS[k])}
            {res[k].length > 0 && <span className="res-count">{res[k].length}</span>}
          </button>
        ))}
      </div>
      {!items.length ? (
        <p className="res-empty">{t(EMPTY[tab])}</p>
      ) : tab === 'media' ? (
        <div className="res-grid">
          {items.map((it) =>
            'a' in it ? (
              <button key={it.a.id} type="button" className="res-tile" onClick={() => reveal(it.m, it.a.id)} title={`${it.a.name} · ${who(it.m)} · ${when(it.m)}`}>
                {it.a.mime.startsWith('image/') ? (
                  <img src={uploadUrl(it.a.id)} alt={it.a.name} loading="lazy" />
                ) : (
                  <>
                    <video src={`${uploadUrl(it.a.id)}#t=0.1`} preload="metadata" muted playsInline />
                    <span className="res-play">
                      <Play size={16} fill="currentColor" />
                    </span>
                  </>
                )}
              </button>
            ) : null,
          )}
        </div>
      ) : (
        <ul className="res-list">
          {items.map((it, i) =>
            'a' in it ? (
              <FileRow key={`${it.m.id}:${i}`} m={it.m} a={it.a} onReveal={() => reveal(it.m, it.a.id || undefined)} />
            ) : (
              <LinkRow key={`${it.m.id}:${it.url}`} m={it.m} url={it.url} onReveal={() => reveal(it.m)} />
            ),
          )}
        </ul>
      )}
    </Sheet>
  )
}
