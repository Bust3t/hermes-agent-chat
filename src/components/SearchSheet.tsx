// Full-text search over every chat: asks the server's FTS index, then jumps to the hit.
// Tapping a result closes the sheet, opens the chat and highlights the message — the reveal bus
// event scrolls back through lazily loaded pages until the message renders.
import { Search } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { api } from '../api.ts'
import { dateTimeFmt, t } from '../i18n/index.ts'
import type { SearchHit } from '../shared.ts'
import { Sheet } from './ui/Sheet.tsx'

const when = (at: number) => dateTimeFmt({ day: 'numeric', month: 'short', year: 'numeric' }).format(at)

/** The server wraps matched terms in « »: turn them into <mark> so the match stands out. */
export function Snippet({ text }: { text: string }) {
  const chunks = text.split('«')
  return (
    <span className="search-snip">
      {chunks.map((chunk, i) => {
        if (i === 0) return <span key={i}>{chunk}</span>
        const close = chunk.indexOf('»')
        return (
          <span key={i}>
            <mark>{chunk.slice(0, close)}</mark>
            {chunk.slice(close + 1)}
          </span>
        )
      })}
    </span>
  )
}

export function SearchSheet({ onClose, onPick }: { onClose: () => void; onPick: (chatId: string, messageId: string) => void }) {
  const [q, setQ] = useState('')
  const [hits, setHits] = useState<SearchHit[] | null>(null)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => input.current?.focus(), [])
  useEffect(() => {
    const query = q.trim()
    if (!query) {
      setHits(null)
      return
    }
    let alive = true
    const timer = setTimeout(() => {
      api
        .search(query)
        .then((r) => alive && setHits(r.results))
        .catch(() => alive && setHits([]))
    }, 250)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [q])
  return (
    <Sheet title={t('Search messages')} onClose={onClose}>
      <div className="search-box">
        <Search size={18} />
        <input
          ref={input}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={t('Search every message…')}
          aria-label={t('Search every message…')}
        />
      </div>
      <div className="search-results">
        {hits === null && <p className="search-hint">{t('Type a word to search every message in every chat.')}</p>}
        {hits !== null && !hits.length && <p className="search-hint">{t('Nothing found.')}</p>}
        {hits?.map((h) => (
          <button key={h.messageId} type="button" className="search-row" onClick={() => onPick(h.chatId, h.messageId)}>
            <span className="search-row-top">
              <span className="search-row-title">{h.chatTitle || t('Untitled chat')}</span>
              <span className="search-row-when">{when(h.createdAt)}</span>
            </span>
            <span className="search-row-who">{h.role === 'assistant' ? 'Hermes' : t('You')}</span>
            <Snippet text={h.snippet} />
          </button>
        ))}
      </div>
    </Sheet>
  )
}