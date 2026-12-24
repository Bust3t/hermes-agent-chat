// Prompt library: save, edit and delete reusable prompt snippets. Saved snippets show up in
// the composer's "/" menu under "My prompts" and expand into the input field when picked.
import { BookMarked, Loader2, Pencil, Plus, Trash2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { api } from '../api.ts'
import { t } from '../i18n/index.ts'
import type { Prompt } from '../shared.ts'
import { Sheet } from './ui/Sheet.tsx'

export function PromptsSheet({ onClose, onChanged }: { onClose: () => void; onChanged: () => void }) {
  const [prompts, setPrompts] = useState<Prompt[] | null>(null)
  // null: form closed · '': creating · any other string: editing that id.
  const [editing, setEditing] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const reload = async () => {
    try {
      setPrompts((await api.prompts()).prompts)
    } catch {
      setPrompts([])
    }
  }
  useEffect(() => {
    void reload()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const startNew = () => {
    setEditing('')
    setName('')
    setText('')
    setError('')
  }
  const startEdit = (p: Prompt) => {
    setEditing(p.id)
    setName(p.name)
    setText(p.text)
    setError('')
  }

  const save = async () => {
    if (busy || editing === null) return
    setBusy(true)
    setError('')
    try {
      if (editing === '') await api.createPrompt(name.trim(), text.trim())
      else await api.updatePrompt(editing, { name: name.trim(), text: text.trim() })
      await reload()
      onChanged()
      setEditing(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : t('Could not save the prompt'))
    } finally {
      setBusy(false)
    }
  }

  const remove = async (p: Prompt) => {
    try {
      await api.deletePrompt(p.id)
      if (editing === p.id) setEditing(null)
      await reload()
      onChanged()
    } catch {
      setError(t('Could not delete the prompt'))
    }
  }

  return (
    <Sheet title={t('Prompts')} onClose={onClose}>
      {prompts === null ? (
        <div className="jobs-loading">
          <Loader2 size={22} className="spin" />
        </div>
      ) : (
        <>
          {prompts.length === 0 && editing === null && (
            <p className="prompt-empty">{t('No saved prompts yet. Save one and it appears in the composer under "/".')}</p>
          )}
          <div className="prompt-list">
            {prompts.map((p) => (
              <div key={p.id} className={`prompt-row ${editing === p.id ? 'is-editing' : ''}`}>
                <BookMarked size={15} className="prompt-row-icon" />
                <div className="prompt-row-main">
                  <div className="prompt-row-name">/{p.name}</div>
                  <div className="prompt-row-preview">{p.text}</div>
                </div>
                <button type="button" className="icon-btn" title={t('Edit')} aria-label={t('Edit')} onClick={() => startEdit(p)}>
                  <Pencil size={14} />
                </button>
                <button type="button" className="icon-btn" title={t('Delete')} aria-label={t('Delete')} onClick={() => void remove(p)}>
                  <Trash2 size={14} />
                </button>
              </div>
            ))}
          </div>
          {editing !== null ? (
            <div className="prompt-form field">
              <label className="field-label" htmlFor="prompt-name-input">{t('Prompt name')}</label>
              <input
                id="prompt-name-input"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="deploy-check"
                maxLength={40}
              />
              <label className="field-label" htmlFor="prompt-text-input">{t('Prompt text')}</label>
              <textarea id="prompt-text-input" rows={5} value={text} onChange={(e) => setText(e.target.value)} />
              {error && <div className="prompt-error">{error}</div>}
              <div className="prompt-form-actions">
                <button type="button" className="btn btn-primary" disabled={busy || !name.trim() || !text.trim()} onClick={() => void save()}>
                  {t('Save')}
                </button>
                <button type="button" className="btn" onClick={() => setEditing(null)}>
                  {t('Cancel')}
                </button>
              </div>
            </div>
          ) : (
            <button type="button" className="btn btn-wide" onClick={startNew}>
              <Plus size={15} /> {t('New prompt')}
            </button>
          )}
        </>
      )}
    </Sheet>
  )
}