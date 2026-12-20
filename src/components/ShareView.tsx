import { Eye, Loader2 } from 'lucide-react'
import { Fragment, useEffect, useMemo, useState } from 'react'
import { api } from '../api.ts'
import { dateTimeFmt, t } from '../i18n/index.ts'
import type { LinkPreview, Message, SharedChat } from '../shared.ts'
import { FileViewerHost } from './FileViewer.tsx'
import { PreviewContext } from './Links.tsx'
import { MessageView, TimeSeparator, needsTimeSeparator } from './MessageView.tsx'

/** Shared chat page (/s/<token>): no login, view only. */
export function ShareView({ token }: { token: string }) {
  const [data, setData] = useState<SharedChat | null>(null)
  const [err, setErr] = useState('')

  useEffect(() => {
    api
      .publicShare(token)
      .then((d) => {
        setData(d)
        document.title = `${d.title} · Hermes`
      })
      .catch((e: Error) => setErr(e.message))
  }, [token])

  // Link cards come from the snapshot: the viewer doesn't make the server go to the network.
  const resolve = useMemo(
    () => (url: string) => Promise.resolve<LinkPreview>(data?.previews[url] ?? { url, kind: 'link', failed: true }),
    [data],
  )
  const messages: Message[] = useMemo(
    () =>
      (data?.messages ?? []).map((m) => ({
        ...m,
        chatId: '',
        parts: [],
        status: 'done',
        error: null,
        usage: null,
        finishedAt: m.createdAt,
      })),
    [data],
  )

  return (
    <div className="share-page">
      <FileViewerHost />
      <header className="share-top">
        <a className="share-brand" href="/">
          <img src="/favicon.svg" alt="" />
          Hermes
        </a>
        <span className="share-badge">
          <Eye size={14} />
          {t('View only')}
        </span>
      </header>
      {err ? (
        <div className="share-empty">
          <h1>{t('This link does not work')}</h1>
          <p>{err}</p>
        </div>
      ) : !data ? (
        <div className="share-empty">
          <Loader2 size={24} className="spin" />
        </div>
      ) : (
        <div className="thread share-thread">
          <div className="thread-inner">
            <div className="share-head">
              <h1>{data.title}</h1>
              <div className="share-meta">{t('Conversation snapshot from {when}', { when: dateTimeFmt({ day: 'numeric', month: 'long', year: 'numeric' }).format(data.sharedAt) })}</div>
            </div>
            <PreviewContext.Provider value={resolve}>
              {messages.map((m, i) => (
                <Fragment key={m.id}>
                  {needsTimeSeparator(messages[i - 1], m) && <TimeSeparator at={m.createdAt} />}
                  <MessageView m={m} />
                </Fragment>
              ))}
            </PreviewContext.Provider>
            <div className="share-foot">{t('This is a read-only copy of the conversation with Hermes. You cannot reply or continue it here.')}</div>
          </div>
        </div>
      )}
    </div>
  )
}
