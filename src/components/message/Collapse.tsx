// Long answers and pasted logs start collapsed: a fade plus a "Show more" button keeps the
// conversation scannable; one click expands (and again collapses) the full text.
import { useState, type ReactNode } from 'react'
import { t } from '../../i18n/index.ts'
import { isLongText } from './collapse.ts'

export function LongText({ text, render, disabled = false }: { text: string; render: (text: string) => ReactNode; disabled?: boolean }) {
  const [open, setOpen] = useState(false)
  if (disabled || !isLongText(text)) return <>{render(text)}</>
  return (
    <div className={`collapse-wrap ${open ? 'is-open' : 'is-collapsed'}`}>
      <div className="collapse-body">{render(text)}</div>
      <button type="button" className="collapse-toggle" onClick={() => setOpen((v) => !v)}>
        {open ? t('Show less') : t('Show more')}
      </button>
    </div>
  )
}