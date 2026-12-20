import { Check, Copy, ExternalLink, Link2, Loader2, RefreshCw, Share, Trash2, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { api } from '../api.ts'
import { t } from '../i18n/index.ts'
import { plural, relative } from '../schedule.ts'
import type { Chat, ShareInfo } from '../shared.ts'
import { Sheet } from './ui/Sheet.tsx'

/** Share a chat: a view-only link, a snapshot as of creation or refresh. */
export function ShareSheet({ chat, onClose }: { chat: Chat; onClose: () => void }) {
  const [info, setInfo] = useState<ShareInfo | null | undefined>(undefined)
  const [busy, setBusy] = useState('')
  const [msg, setMsg] = useState('')
  const [copied, setCopied] = useState(false)
  const [confirm, setConfirm] = useState(false)

  /** The person has already changed something: a late response to the initial request must not bring the old state back. */
  const touched = useRef(false)
  useEffect(() => {
    touched.current = false
    let alive = true
    api
      .share(chat.id)
      .then((r) => alive && !touched.current && setInfo(r.share))
      .catch((e: Error) => alive && setMsg(e.message))
    return () => {
      alive = false
    }
  }, [chat.id])

  const run = async (kind: string, fn: () => Promise<void>) => {
    touched.current = true
    setBusy(kind)
    setMsg('')
    try {
      await fn()
    } catch (e) {
      setMsg((e as Error).message)
    } finally {
      setBusy('')
    }
  }
  const create = () =>
    run('create', async () => {
      const r = await api.createShare(chat.id)
      setInfo(r.share)
    })
  const copy = async () => {
    if (!info) return
    await navigator.clipboard.writeText(info.url)
    setCopied(true)
    setTimeout(() => setCopied(false), 1800)
  }
  const nativeShare = typeof navigator.share === 'function'

  return (
    <Sheet title={t('Share chat')} className="share-sheet" onClose={onClose}>
        <p className="sheet-lead">
          {t('Anyone with the link sees this conversation read-only: messages, Hermes replies and attached files. Hermes activity and large files that live only on the server are not visible.')}
        </p>

        {info === undefined ? (
          <div className="jobs-loading">
            <Loader2 size={22} className="spin" />
          </div>
        ) : !info ? (
          <button type="button" className="share-create" disabled={!!busy} onClick={() => void create()}>
            {busy === 'create' ? <Loader2 size={18} className="spin" /> : <Link2 size={18} />}
            {t('Create link')}
          </button>
        ) : (
          <>
            <div className="share-link">
              <span className="share-link-url">{info.url.replace(/^https:\/\//, '')}</span>
              <button type="button" className="btn btn-primary share-copy" onClick={() => void copy()}>
                {copied ? <Check size={16} /> : <Copy size={16} />}
                {copied ? t('Copied') : t('Copy')}
              </button>
            </div>
            <div className="share-actions">
              {nativeShare && (
                <button type="button" className="btn" onClick={() => void navigator.share({ title: chat.title || t('Chat with Hermes'), url: info.url }).catch(() => {})}>
                  <Share size={16} />
                  {t('Send')}
                </button>
              )}
              <a className="btn" href={info.url} target="_blank" rel="noreferrer">
                <ExternalLink size={16} />
                {t('Open')}
              </a>
            </div>
            <div className="share-status">
              {info.count} {plural(info.count, t('message'), t('message'), t('messages'))} · {t('updated')} {relative(info.updatedAt)}
            </div>
            {info.newer > 0 ? (
              <div className="share-newer">
                <span>
                  {t("Since then {n} more {form} appeared in the chat. They are not visible via the link.", { n: info.newer, form: plural(info.newer, t('message'), t('message'), t('messages')) })}
                </span>
                <button type="button" className="btn" disabled={!!busy} onClick={() => void create()}>
                  {busy === 'create' ? <Loader2 size={16} className="spin" /> : <RefreshCw size={16} />}
                  {t('Update')}
                </button>
              </div>
            ) : (
              <p className="notif-foot">{t("New messages won't show up via the link until you refresh it.")}</p>
            )}
            {confirm ? (
              <div className="share-confirm">
                <span>{t('The link will stop working for everyone.')}</span>
                <button
                  type="button"
                  className="btn btn-danger-solid"
                  disabled={!!busy}
                  onClick={() =>
                    void run('delete', async () => {
                      await api.deleteShare(chat.id)
                      setInfo(null)
                      setConfirm(false)
                    })
                  }
                >
                  {t('Delete')}
                </button>
                <button type="button" className="icon-btn round" aria-label={t('Cancel')} onClick={() => setConfirm(false)}>
                  <X size={16} />
                </button>
              </div>
            ) : (
              <button type="button" className="sec-revoke" onClick={() => setConfirm(true)}>
                <Trash2 size={16} />
                {t('Delete link')}
              </button>
            )}
          </>
        )}
        {msg && <div className="notif-msg">{msg}</div>}
    </Sheet>
  )
}
