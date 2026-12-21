// Chat resources, like "Media and files" in messengers: images and videos, files and links from the whole conversation.
// Tapping an item closes the sheet and scrolls the conversation to the message; the button on the right opens the resource itself.
// The lists come from the server (GET /api/chats/:id/resources), so the sheet works without the full history loaded.
import { ArrowUpRight, Eye, Globe, Play } from 'lucide-react'
import { useContext, useEffect, useState } from 'react'
import { api, uploadUrl } from '../api.ts'
import { emit } from '../bus.ts'
import { fileKind, formatSize } from '../fileKind.ts'
import { dateTimeFmt, t } from '../i18n/index.ts'
import { youtubeId } from '../links.ts'
import type { Attachment, ChatResources, LinkPreview, ResourceRef } from '../shared.ts'
import { openInViewer, viewKind } from '../viewer.ts'
import { PreviewContext } from './Links.tsx'
import { Sheet } from './ui/Sheet.tsx'

type Tab = 'media' | 'files' | 'links'

const when = (r: ResourceRef) => dateTimeFmt({ day: 'numeric', month: 'short' }).format(r.createdAt)
const who = (r: ResourceRef) => (r.role === 'assistant' ? 'Hermes' : t('You'))

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}

function LinkRow({ meta, url, onReveal }: { meta: ResourceRef; url: string; onReveal: () => void }) {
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
            {who(meta)} · {when(meta)}
          </span>
        </span>
      </button>
      <a className="icon-btn" href={url} target="_blank" rel="noreferrer noopener" title={t('Open link')} aria-label={t('Open link')}>
        <ArrowUpRight size={18} />
      </a>
    </li>
  )
}

function FileRow({ meta, a, onReveal }: { meta: ResourceRef; a: Attachment; onReveal: () => void }) {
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
            {formatSize(a.size)} · {who(meta)} · {when(meta)}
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

export function ResourcesSheet({ chatId, onClose }: { chatId: string; onClose: () => void }) {
  const [res, setRes] = useState<ChatResources | null>(null)
  const [failed, setFailed] = useState(false)
  const [tab, setTab] = useState<Tab>('media')
  useEffect(() => {
    let alive = true
    api
      .resources(chatId)
      .then((r) => {
        if (!alive) return
        setRes(r)
        // Open on the first tab that has something.
        const first = (['media', 'files', 'links'] as const).find((k) => r[k].length > 0)
        if (first) setTab(first)
      })
      .catch(() => alive && setFailed(true))
    return () => {
      alive = false
    }
  }, [chatId])
  const reveal = (r: ResourceRef, att?: string) => {
    onClose()
    // After the sheet closes: otherwise focus returning to the button jerks the scroll.
    setTimeout(() => emit('reveal', { id: r.messageId, att }), 60)
  }
  return (
    <Sheet title={t('Chat resources')} className="res-sheet" onClose={onClose}>
      {res == null ? (
        <p className="res-empty">{t(failed ? 'Could not load resources' : 'Loading…')}</p>
      ) : (
        <>
          <div className="seg seg-wide res-tabs" role="tablist">
            {(['media', 'files', 'links'] as const).map((k) => (
              <button key={k} type="button" role="tab" aria-selected={k === tab} className={k === tab ? 'is-on' : ''} onClick={() => setTab(k)}>
                {t(LABELS[k])}
                {res[k].length > 0 && <span className="res-count">{res[k].length}</span>}
              </button>
            ))}
          </div>
          {tab === 'media' &&
            (res.media.length ? (
              <div className="res-grid">
                {res.media.map((it) => (
                  <button key={it.attachment.id} type="button" className="res-tile" onClick={() => reveal(it, it.attachment.id)} title={`${it.attachment.name} · ${who(it)} · ${when(it)}`}>
                    {it.attachment.mime.startsWith('image/') ? (
                      <img src={uploadUrl(it.attachment.id)} alt={it.attachment.name} loading="lazy" />
                    ) : (
                      <>
                        <video src={`${uploadUrl(it.attachment.id)}#t=0.1`} preload="metadata" muted playsInline />
                        <span className="res-play">
                          <Play size={16} fill="currentColor" />
                        </span>
                      </>
                    )}
                  </button>
                ))}
              </div>
            ) : (
              <p className="res-empty">{t(EMPTY.media)}</p>
            ))}
          {tab === 'files' &&
            (res.files.length ? (
              <ul className="res-list">
                {res.files.map((it, i) => (
                  <FileRow key={`${it.messageId}:${i}`} meta={it} a={it.attachment} onReveal={() => reveal(it, it.attachment.id || undefined)} />
                ))}
              </ul>
            ) : (
              <p className="res-empty">{t(EMPTY.files)}</p>
            ))}
          {tab === 'links' &&
            (res.links.length ? (
              <ul className="res-list">
                {res.links.map((it, i) => (
                  <LinkRow key={`${it.messageId}:${i}:${it.url}`} meta={it} url={it.url} onReveal={() => reveal(it)} />
                ))}
              </ul>
            ) : (
              <p className="res-empty">{t(EMPTY.links)}</p>
            ))}
        </>
      )}
    </Sheet>
  )
}