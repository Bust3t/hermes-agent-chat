import { Check, ExternalLink, Loader2, Plus, RefreshCw, Trash2, Wrench } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { api, unfurl } from '../../api.ts'
import { t } from '../../i18n/index.ts'
import { BRAND_ICONS, POPULAR, STATUS_TEXT, isSecretField, matches, pluginSubtitle, pluginTitle } from '../../plugins.ts'
import { navigateTo, pluginsUrl } from '../../router.ts'
import { plural } from '../../schedule.ts'
import type { Plugin, PluginAuthFlow, PluginTest } from '../../shared.ts'
import { Translatable } from '../Translatable.tsx'
import { Sheet } from '../ui/Sheet.tsx'
import { Switch } from '../ui/Switch.tsx'
import { Empty, LoadState, Row, Section, type TabProps, message, useLoad } from './ui.tsx'

// ---------- Icon ----------

/** A dark glyph on a dark tile is invisible: we draw nearly black and nearly white brands in the text colour. */
function glyphColor(hex: string) {
  const n = Number.parseInt(hex, 16)
  const l = (0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255
  return l < 0.18 || l > 0.9 ? 'currentColor' : `#${hex}`
}

/** The brand glyph, otherwise the icon from the service's site, otherwise the first letter. */
export function PluginIcon({ plugin, size = 44 }: { plugin: Plugin; size?: number }) {
  const brand = BRAND_ICONS[plugin.name]
  const [src, setSrc] = useState<string | null>(null)
  const [broken, setBroken] = useState(false)
  useEffect(() => {
    if (brand || !plugin.host) return
    let alive = true
    void unfurl(`https://${plugin.host}/`).then((r) => alive && r.icon && setSrc(r.icon))
    return () => {
      alive = false
    }
  }, [brand, plugin.host])
  const style = { width: size, height: size, borderRadius: size * 0.27 }
  if (brand)
    return (
      <span className="plugin-icon" style={style} aria-hidden>
        <svg viewBox="0 0 24 24" width={size * 0.52} height={size * 0.52} fill={glyphColor(brand.hex)}>
          <path d={brand.path} />
        </svg>
      </span>
    )
  if (src && !broken)
    return (
      <span className="plugin-icon is-image" style={style} aria-hidden>
        <img src={src} alt="" referrerPolicy="no-referrer" onError={() => setBroken(true)} />
      </span>
    )
  return (
    <span className="plugin-icon is-letter" style={{ ...style, fontSize: size * 0.42 }} aria-hidden>
      {pluginTitle(plugin.name).charAt(0).toUpperCase()}
    </span>
  )
}

const dotClass = (p: Plugin) =>
  p.status === 'connected' ? 'is-ok' : p.status === 'failed' ? 'is-bad' : p.status === 'disabled' ? 'is-off' : 'is-wait'

const stateLabel = (p: Plugin) => <span className={`plugin-state ${dotClass(p)}`}>{p.status ? t(STATUS_TEXT[p.status]) : ''}</span>
const addMark = (
  <span className="plugin-add" aria-label={t('Connect')}>
    <Plus size={22} />
  </span>
)

function ServiceRow({ plugin, onOpen }: { plugin: Plugin; onOpen: () => void }) {
  return (
    <Row
      icon={<PluginIcon plugin={plugin} />}
      title={pluginTitle(plugin.name)}
      sub={pluginSubtitle(plugin)}
      right={plugin.installed ? stateLabel(plugin) : addMark}
      onOpen={onOpen}
    />
  )
}

/** The "Services" tab: Hermes MCP servers — connected ones, collections and the whole catalog. */
export function ServicesTab({ q, id, open, close, version }: TabProps) {
  const { data: list, error, reload } = useLoad(api.plugins, version)

  const groups = useMemo(() => {
    const all = list ?? []
    const byTitle = (a: Plugin, b: Plugin) => pluginTitle(a.name).localeCompare(pluginTitle(b.name))
    const installed = all.filter((p) => p.installed).sort(byTitle)
    const rest = all.filter((p) => !p.installed && p.catalog)
    const popular = POPULAR.map((n) => rest.find((p) => p.name === n)).filter((p): p is Plugin => Boolean(p))
    const free = rest.filter((p) => p.auth === 'none' && !POPULAR.includes(p.name)).sort(byTitle)
    const other = rest.filter((p) => !popular.includes(p) && !free.includes(p)).sort(byTitle)
    return { installed, popular, free, other }
  }, [list])

  const found = q.trim() ? (list ?? []).filter((p) => matches(p, q)) : null
  const current = id ? (list?.find((p) => p.name === id) ?? null) : null
  const working = groups.installed.filter((p) => p.status === 'connected').length

  const section = (title: string, items: Plugin[]) =>
    items.length > 0 && (
      <Section title={title}>
        {items.map((p) => (
          <ServiceRow key={p.name} plugin={p} onOpen={() => open(p.name)} />
        ))}
      </Section>
    )

  return (
    <>
      <LoadState loading={!list} error={error} retry={() => void reload()} />
      {found ? (
        found.length ? (
          section(t('Found {n}', { n: found.length }), found)
        ) : (
          <Empty>{t('Nothing found. You can add your own MCP server to Hermes config.yaml.')}</Empty>
        )
      ) : (
        list && (
          <>
            {groups.installed.length > 0 && (
              <section className="jobs-section">
                <h2>{t('Connected · {n} of {m} working', { n: working, m: groups.installed.length })}</h2>
                <div className="plugin-tiles">
                  {groups.installed.map((p) => (
                    <button key={p.name} type="button" className="plugin-tile" onClick={() => open(p.name)} title={pluginTitle(p.name)}>
                      <span className="plugin-tile-icon">
                        <PluginIcon plugin={p} size={56} />
                        <span className={`plugin-dot ${dotClass(p)}`} aria-label={p.status ? t(STATUS_TEXT[p.status]) : undefined} />
                      </span>
                      <span className="plugin-tile-name">{pluginTitle(p.name)}</span>
                    </button>
                  ))}
                </div>
              </section>
            )}
            {section(t('Popular'), groups.popular)}
            {section(t('No sign-in'), groups.free)}
            {section(t('All'), groups.other)}
          </>
        )
      )}
      {current && <PluginSheet key={current.name} plugin={current} onClose={close} reload={reload} />}
    </>
  )
}

// ---------- Plugin card ----------

const RELOAD_NOTE = {
  now: '',
  'after-run': 'Hermes will apply the change as soon as it finishes the current reply.',
} as const

function PluginSheet({ plugin: p, onClose, reload }: { plugin: Plugin; onClose: () => void; reload: () => Promise<void> }) {
  const title = pluginTitle(p.name)
  const [busy, setBusy] = useState('')
  const [err, setErr] = useState('')
  const [note, setNote] = useState('')
  const [env, setEnv] = useState<Record<string, string>>({})
  const [test, setTest] = useState<PluginTest | null>(null)
  const [flow, setFlow] = useState<PluginAuthFlow | null>(null)
  const [pasted, setPasted] = useState('')
  const [confirm, setConfirm] = useState(false)

  const run = async (kind: string, fn: () => Promise<void>) => {
    setBusy(kind)
    setErr('')
    try {
      await fn()
    } catch (e) {
      setErr(message(e))
    } finally {
      setBusy('')
    }
  }

  const startAuth = () =>
    run('auth', async () => {
      setTest(null)
      const f = await api.startPluginAuth(p.name)
      if (f.status === 'error') throw new Error(f.error || t('Hermes could not start the sign-in'))
      setFlow(f)
    })

  const install = () =>
    run('install', async () => {
      const r = await api.installPlugin(p.name, env)
      setNote(t(RELOAD_NOTE[r.reload]))
      await reload()
      if (p.auth === 'oauth') {
        const f = await api.startPluginAuth(p.name)
        if (f.status === 'error') throw new Error(f.error || t('Hermes could not start the sign-in'))
        setFlow(f)
      } else setNote(t('{name} connected. {note}', { name: title, note: RELOAD_NOTE[r.reload] }).trim())
    })

  const toggle = (on: boolean) =>
    run('toggle', async () => {
      const r = await api.setPluginEnabled(p.name, on)
      setNote(t(RELOAD_NOTE[r.reload]))
      await reload()
    })

  const remove = () =>
    run('remove', async () => {
      await api.removePlugin(p.name)
      await reload()
      onClose()
    })

  const check = () => run('test', async () => setTest(await api.testPlugin(p.name)))

  const finish = () =>
    run('paste', async () => {
      if (!flow) return
      setFlow(await api.finishPluginFlow(flow.id, pasted))
    })

  // Wait for the person to log in on the service page; closing the card cancels the unfinished login.
  const pending = flow && (flow.status === 'starting' || flow.status === 'authorization_required') ? flow.id : null
  useEffect(() => {
    if (!pending) return
    const timer = setInterval(() => {
      api
        .pluginFlow(pending)
        .then((f) => {
          setFlow(f)
          if (f.status === 'approved') {
            setNote(t('Done: {name} connected.', { name: title }))
            void reload()
          }
        })
        .catch((e: unknown) => {
          setFlow(null)
          setErr(message(e))
        })
    }, 2000)
    return () => clearInterval(timer)
  }, [pending, title, reload])
  const pendingRef = useRef(pending)
  pendingRef.current = pending
  useEffect(() => () => void (pendingRef.current && api.cancelPluginFlow(pendingRef.current).catch(() => {})), [])

  const missing = p.env.some((v) => v.required && !env[v.name]?.trim())
  const canEdit = !p.fromPlugin
  const needsLogin = p.installed && p.auth === 'oauth' && (p.status === 'needs_auth' || p.status === 'failed' || test?.needsAuth)

  return (
    <Sheet title={title} label={t('Plugin {name}', { name: title })} className="plugin-sheet" onClose={onClose}>
      <div className="plugin-head">
        <PluginIcon plugin={p} size={64} />
        <div>
          <Translatable text={pluginSubtitle(p)} className="plugin-head-sub" />
          {p.installed && p.status && (
            <span className={`plugin-state ${dotClass(p)}`}>
              {t(STATUS_TEXT[p.status])}
              {p.tools ? ` · ${p.tools} ${plural(p.tools, t('tool'), t('tools'), t('tools'))}` : ''}
            </span>
          )}
        </div>
      </div>

      {p.docs && (
        <a className="plugin-docs" href={p.docs} target="_blank" rel="noreferrer">
          <ExternalLink size={15} /> {t('About this server')}
        </a>
      )}

      {!p.installed && (
        <div className="form-card">
          <p className="sheet-lead">
            {p.auth === 'oauth'
              ? t('Hermes will open the {name} page, where you allow access. Hermes never sees your password for the service.', { name: title })
              : t('No sign-in needed: Hermes will be able to use it right away.')}
          </p>
          {p.env.map((v) => (
            <label key={v.name} className="field">
              <span className="field-label">{v.prompt}</span>
              <input
                type={isSecretField(v.name) ? 'password' : 'text'}
                autoComplete="off"
                value={env[v.name] ?? ''}
                onChange={(e) => setEnv({ ...env, [v.name]: e.target.value })}
              />
            </label>
          ))}
          <button type="button" className="btn btn-primary btn-wide" disabled={!!busy || missing} onClick={() => void install()}>
            {busy === 'install' ? <Loader2 size={16} className="spin" /> : <Plus size={16} />}
            {t('Connect')}
          </button>
        </div>
      )}

      {flow && flow.status !== 'approved' && (
        <div className="form-card plugin-auth">
          {flow.status === 'error' ? (
            <>
              <p className="sheet-lead">{t('Sign-in failed: {error}', { error: flow.error || t('unknown error') })}</p>
              <button type="button" className="btn" onClick={() => void startAuth()}>
                <RefreshCw size={16} /> {t('Try again')}
              </button>
            </>
          ) : (
            <>
              <p className="sheet-lead">{t('Sign in to {name} and allow access. This card will notice on its own when everything is ready.', { name: title })}</p>
              {flow.url ? (
                <a className="btn btn-primary btn-wide" href={flow.url} target="_blank" rel="noreferrer">
                  <ExternalLink size={16} /> {t('Open {name}', { name: title })}
                </a>
              ) : (
                <div className="jobs-loading">
                  <Loader2 size={20} className="spin" />
                </div>
              )}
              {flow.loopback && (
                <div className="plugin-paste">
                  <p className="field-hint">
                    {t('After signing in, {name} will redirect you to a 127.0.0.1 address that only opens on the computer running Hermes. If you see a "page unavailable" error, copy that page address and paste it here.',
                      { name: title },
                    )}
                  </p>
                  <div className="field-inline">
                    <input placeholder="http://127.0.0.1:…/callback?code=…" value={pasted} onChange={(e) => setPasted(e.target.value)} />
                    <button type="button" className="btn" disabled={!pasted.trim() || !!busy} onClick={() => void finish()}>
                      {busy === 'paste' ? <Loader2 size={16} className="spin" /> : t('Done')}
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {p.installed && (
        <>
          {needsLogin && !flow && (
            <button type="button" className="btn btn-primary btn-wide" disabled={!!busy || !canEdit} onClick={() => void startAuth()}>
              {busy === 'auth' ? <Loader2 size={16} className="spin" /> : <ExternalLink size={16} />}
              {t('Sign in to {name}', { name: title })}
            </button>
          )}
          <div className="job-sheet-row">
            <Wrench size={18} />
            <span>
              <b>{t('Hermes uses this')}</b>
              <small>{p.enabled ? t('Tools are available in chats and tasks') : t('Disabled: Hermes does not see it')}</small>
            </span>
            <Switch on={p.enabled} busy={busy === 'toggle'} disabled={!canEdit || (!!busy && busy !== 'toggle')} label={t('Enabled')} onChange={(v) => void toggle(v)} />
          </div>
          {p.fromPlugin && (
            <p className="field-hint">
              {t('This server comes from the "{name}" plugin in ~/.hermes/plugins: enable or remove it there.', { name: p.fromPlugin })}{' '}
              <a href={pluginsUrl('extensions', p.fromPlugin)} onClick={(e) => (e.preventDefault(), navigateTo(pluginsUrl('extensions', p.fromPlugin!)))}>
                {t('Open in extensions')}
              </a>
            </p>
          )}

          <div className="plugin-actions">
            <button type="button" className="btn" disabled={!!busy || !p.enabled} onClick={() => void check()}>
              {busy === 'test' ? <Loader2 size={16} className="spin" /> : <Check size={16} />}
              {t('Test')}
            </button>
          </div>
          {test && (
            <div className="form-card plugin-test">
              {test.ok ? (
                <>
                  <span className="field-label">
                    {t('What it can do · {n} {word}', { n: test.tools.length, word: plural(test.tools.length, t('tool'), t('tools'), t('tools')) })}
                  </span>
                  <ul>
                    {test.tools.map((t) => (
                      <li key={t.name}>
                        <code>{t.name}</code>
                        {t.description && <span>{t.description}</span>}
                      </li>
                    ))}
                  </ul>
                </>
              ) : (
                <p className="sheet-lead is-error">{test.error}</p>
              )}
            </div>
          )}

          {p.catalog &&
            canEdit &&
            (confirm ? (
              <div className="confirm">
                <span>{t('Disconnect {name}? Hermes will stop using it.', { name: title })}</span>
                <div>
                  <button type="button" className="btn" onClick={() => setConfirm(false)}>
                    {t('Cancel')}
                  </button>
                  <button type="button" className="btn btn-danger-solid" disabled={busy === 'remove'} onClick={() => void remove()}>
                    {busy === 'remove' ? <Loader2 size={16} className="spin" /> : t('Disconnect')}
                  </button>
                </div>
              </div>
            ) : (
              <button type="button" className="job-sheet-delete" onClick={() => setConfirm(true)}>
                <Trash2 size={16} /> {t('Disconnect')}
              </button>
            ))}
          {!p.catalog && <p className="field-hint">{t('Your own server from Hermes config.yaml: here you can only disable it; to remove it, edit the config.')}</p>}
        </>
      )}

      {note && <p className="plugin-note">{note}</p>}
      {err && <div className="notif-msg">{err}</div>}
    </Sheet>
  )
}
