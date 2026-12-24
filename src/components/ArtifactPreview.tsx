// An artifact preview: the html/svg code of a message fence, rendered in a sandboxed iframe.
// The frame's src is the server's artifact route, which carries its own restrictive CSP — the
// app page's CSP stays untouched. Code view, copy and download for everything else.
import { Check, Copy, Download, Eye } from 'lucide-react'
import { useEffect, useState } from 'react'
import { artifactUrl } from '../api.ts'
import { t } from '../i18n/index.ts'
import type { ArtifactRef } from '../shared.ts'
import { Sheet } from './ui/Sheet.tsx'

/** A file-name-ish slug of the artifact title, keeping the language extension. */
function fileName(a: ArtifactRef): string {
  const base = a.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  return `${base || 'artifact'}.${a.lang}`
}

export function ArtifactPreview({ artifact, onClose }: { artifact: ArtifactRef; onClose: () => void }) {
  const [view, setView] = useState<'preview' | 'code'>('preview')
  const [code, setCode] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    let alive = true
    void fetch(artifactUrl(artifact.messageId, artifact.n))
      .then((r) => r.text())
      .then((c) => alive && setCode(c))
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [artifact])
  const copy = async () => {
    if (code == null) return
    await navigator.clipboard.writeText(code).catch(() => {})
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }
  const download = () => {
    if (code == null) return
    const url = URL.createObjectURL(new Blob([code], { type: artifact.lang === 'svg' ? 'image/svg+xml' : 'text/html' }))
    const a = document.createElement('a')
    a.href = url
    a.download = fileName(artifact)
    a.click()
    URL.revokeObjectURL(url)
  }
  return (
    <Sheet title={artifact.title} className="artifact-sheet" onClose={onClose}>
      <div className="artifact-bar">
        <span className={`artifact-lang is-${artifact.lang}`}>{artifact.lang.toUpperCase()}</span>
        <div className="seg seg-wide" role="tablist" aria-label={t('Preview')}>
          <button
            type="button"
            role="tab"
            aria-selected={view === 'preview'}
            className={view === 'preview' ? 'is-on' : ''}
            onClick={() => setView('preview')}
          >
            <Eye size={14} /> {t('Preview')}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={view === 'code'}
            className={view === 'code' ? 'is-on' : ''}
            onClick={() => setView('code')}
          >
            {t('Code')}
          </button>
        </div>
        <button type="button" className="icon-btn" title={t('Copy')} aria-label={t('Copy')} onClick={copy}>
          {copied ? <Check size={18} /> : <Copy size={18} />}
        </button>
        <button type="button" className="icon-btn" title={t('Download')} aria-label={t('Download')} onClick={download}>
          <Download size={18} />
        </button>
      </div>
      {view === 'preview' ? (
        <iframe
          className="artifact-frame"
          title={artifact.title}
          sandbox="allow-scripts"
          src={artifactUrl(artifact.messageId, artifact.n)}
        />
      ) : (
        <pre className="artifact-code">
          <code>{code ?? t('Loading…')}</code>
        </pre>
      )}
    </Sheet>
  )
}