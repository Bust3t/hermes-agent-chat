import { ExternalLink, Loader2, RefreshCw, Trash2, Wrench } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { api } from '../../api.ts'
import { t } from '../../i18n/index.ts'
import { pluginTitle } from '../../plugins.ts'
import type { Extension, ExtensionSetting } from '../../shared.ts'
import { Translatable } from '../Translatable.tsx'
import { Sheet } from '../ui/Sheet.tsx'
import { Switch } from '../ui/Switch.tsx'
import { Chips, Empty, ImageIcon, Limited, LoadState, Row, Section, type TabProps, message, useLoad } from './ui.tsx'

const CATEGORY: Record<string, string> = {
  tools: 'Tools',
  voice: 'Voice',
  memory: 'Memory',
  web: 'Web',
  automation: 'Automation',
  models: 'Models',
  platform: 'Platforms',
  general: 'Other',
  desktop: 'Desktop',
}
const TIER = { official: 'From Hermes', verified: 'Verified', community: 'Community' } as const

const categoryLabel = (c: string) => t(CATEGORY[c] ?? c)
/** In the catalog the title often matches the technical name (claude-subscription-directsdk): we make it readable. */
const title = (e: Extension) => (e.title === e.name ? pluginTitle(e.name) : e.title)
const stateText = (e: Extension) => (e.status === 'enabled' ? t('Enabled') : e.status === 'available' ? t('In folder, disabled') : t('Disabled'))
const matches = (e: Extension, q: string) => {
  const s = q.trim().toLowerCase()
  return !s || [e.name, e.title, e.description, e.maintainer].some((x) => x.toLowerCase().includes(s))
}

function ExtensionRow({ ext, onOpen }: { ext: Extension; onOpen: () => void }) {
  return (
    <Row
      icon={<ImageIcon src={ext.image} name={ext.title} />}
      title={title(ext)}
      sub={ext.description}
      right={ext.installed ? <span className={`plugin-state ${ext.status === 'enabled' ? 'is-ok' : 'is-off'}`}>{stateText(ext)}</span> : null}
      onOpen={onOpen}
    />
  )
}

/** The "Extensions" tab: Hermes code plugins from its catalog and from the ~/.hermes/plugins folder. */
export function ExtensionsTab({ q, id, open, close, version }: TabProps) {
  const { data: list, error, reload } = useLoad(api.extensions, version)
  const [category, setCategory] = useState('all')

  const groups = useMemo(() => {
    const all = list ?? []
    const byTitle = (a: Extension, b: Extension) => a.title.localeCompare(b.title)
    const installed = all.filter((e) => e.installed).sort(byTitle)
    const rest = all.filter((e) => !e.installed)
    const trusted = rest.filter((e) => e.tier === 'official' || e.tier === 'verified').sort(byTitle)
    const counts = new Map<string, number>()
    for (const e of rest) counts.set(e.category, (counts.get(e.category) ?? 0) + 1)
    const categories = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([c]) => c)
    return { installed, rest: rest.sort(byTitle), trusted, categories }
  }, [list])

  const found = q.trim() ? (list ?? []).filter((e) => matches(e, q)) : null
  const shown = category === 'all' ? groups.rest : groups.rest.filter((e) => e.category === category)
  const row = (e: Extension) => <ExtensionRow key={e.name} ext={e} onOpen={() => open(e.name)} />

  return (
    <>
      <LoadState loading={!list} error={error} retry={() => void reload()} />
      {found ? (
        found.length ? (
          <Section title={t('Found {n}', { n: found.length })}>
            <Limited key={q} items={found} render={row} />
          </Section>
        ) : (
          <Empty>{t('Nothing found. You can put your own plugin in ~/.hermes/plugins — it will show up here.')}</Empty>
        )
      ) : (
        list && (
          <>
            {groups.installed.length > 0 && <Section title={t('Installed')}>{groups.installed.map(row)}</Section>}
            {groups.trusted.length > 0 && <Section title={t('From Hermes and verified')}>{groups.trusted.map(row)}</Section>}
            <section className="jobs-section">
              <h2>{t('Catalog · {n}', { n: groups.rest.length })}</h2>
              <Chips
                options={[{ value: 'all', label: t('All') }, ...groups.categories.map((c) => ({ value: c, label: categoryLabel(c) }))]}
                value={category}
                onChange={setCategory}
              />
              <div className="plugin-list">
                <Limited key={category} items={shown} render={row} />
              </div>
            </section>
          </>
        )
      )}
      {id && <ExtensionSheet key={id} name={id} onClose={close} />}
    </>
  )
}

// ---------- Extension card ----------

/** Settings field: a secret is a password (Hermes does not return the value), the rest — by type. */
function SettingField({ field, value, onChange }: { field: ExtensionSetting; value: unknown; onChange: (v: unknown) => void }) {
  const label = (
    <span className="field-label">
      {field.label || field.key}
      {field.required ? ' *' : ''}
    </span>
  )
  if (field.type === 'boolean')
    return (
      <div className="job-sheet-row">
        <span>
          <b>{field.label || field.key}</b>
          {field.description && <small>{field.description}</small>}
        </span>
        <Switch on={Boolean(value ?? field.value ?? field.default)} label={field.label || field.key} onChange={onChange} />
      </div>
    )
  return (
    <label className="field">
      {label}
      {field.type === 'enum' ? (
        <select value={String(value ?? field.value ?? field.default ?? '')} onChange={(e) => onChange(e.target.value)}>
          {(field.choices ?? []).map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
      ) : field.type === 'json' ? (
        <textarea rows={3} value={String(value ?? JSON.stringify(field.value ?? field.default ?? null))} onChange={(e) => onChange(e.target.value)} />
      ) : (
        <input
          type={field.type === 'secret' ? 'password' : field.type === 'number' ? 'number' : 'text'}
          autoComplete="off"
          placeholder={field.type === 'secret' && field.hasValue ? t('Saved — enter a new value to replace it') : String(field.default ?? '')}
          value={String(value ?? (field.type === 'secret' ? '' : (field.value ?? '')))}
          onChange={(e) => onChange(field.type === 'number' && e.target.value !== '' ? Number(e.target.value) : e.target.value)}
        />
      )}
      {field.description && <span className="field-hint">{field.description}</span>}
    </label>
  )
}

function ExtensionSheet({ name, onClose }: { name: string; onClose: () => void }) {
  const [ext, setExt] = useState<Extension | null>(null)
  const [busy, setBusy] = useState('')
  const [err, setErr] = useState('')
  const [notes, setNotes] = useState<string[]>([])
  const [consent, setConsent] = useState<string[] | null>(null)
  const [confirm, setConfirm] = useState<'install' | 'remove' | null>(null)
  const [values, setValues] = useState<Record<string, unknown>>({})

  const load = useCallback(
    () =>
      api
        .extension(name)
        .then(setExt)
        .catch((e: unknown) => setErr(message(e))),
    [name],
  )
  useEffect(() => {
    void load()
  }, [load])

  const run = async (kind: string, fn: () => Promise<void>) => {
    setBusy(kind)
    setErr('')
    try {
      await fn()
      await load()
    } catch (e) {
      setErr(message(e))
    } finally {
      setBusy('')
    }
  }
  const report = (r: { restartRequired: boolean; warnings: string[]; missingEnv: string[] }, done: string) =>
    setNotes([
      done,
      ...r.warnings,
      ...(r.missingEnv.length ? [t('Needs filling in: {list}', { list: r.missingEnv.join(', ') })] : []),
      ...(r.restartRequired ? [t('Some changes take effect after restarting Hermes.')] : []),
    ])

  if (!ext)
    return (
      <Sheet title={t('Extensions')} className="plugin-sheet" onClose={onClose}>
        {err ? <div className="notif-msg">{err}</div> : <LoadState loading error="" retry={() => {}} />}
      </Sheet>
    )

  const install = () =>
    run('install', async () => {
      setConfirm(null)
      report(await api.installExtension(name), t('{name} installed.', { name: title(ext) }))
    })
  const toggle = (on: boolean) =>
    run('toggle', async () => report(await api.setExtensionEnabled(name, on), on ? t('Enabled.') : t('Disabled.')))
  const update = (accept: boolean) =>
    run('update', async () => {
      const r = await api.updateExtension(name, accept)
      if (r.consent) setConsent(r.consent)
      else {
        setConsent(null)
        report(r, t('Updated.'))
      }
    })
  const remove = () =>
    run('remove', async () => {
      await api.removeExtension(name)
      onClose()
    })
  const save = () =>
    run('save', async () => {
      // Don't send empty secrets: that means "keep what is saved".
      const out = Object.fromEntries(Object.entries(values).filter(([, v]) => v !== ''))
      setExt(await api.configureExtension(name, out))
      setValues({})
      setNotes([t('Settings saved.')])
    })

  const envOnly = ext.requiresEnv.filter((v) => !ext.settings.some((f) => f.env === v))
  const fields: ExtensionSetting[] = [
    ...ext.settings,
    ...envOnly.map((v) => ({ key: v, type: 'secret' as const, label: v, description: t('Variable in ~/.hermes/.env'), required: true, env: v })),
  ]
  const dirty = Object.values(values).some((v) => v !== '')
  const community = ext.tier === 'community'

  return (
    <Sheet title={title(ext)} label={t('Extension {name}', { name: title(ext) })} className="plugin-sheet" onClose={onClose}>
      <div className="plugin-head">
        <ImageIcon src={ext.image} name={ext.title} size={64} />
        <div className="plugin-badges">
          {ext.tier && <span className={`plugin-badge ${community ? '' : 'is-trusted'}`}>{t(TIER[ext.tier])}</span>}
          {!ext.tier && <span className="plugin-badge">{t('Custom folder')}</span>}
          <span className="plugin-badge">{categoryLabel(ext.category)}</span>
          {ext.maintainer && <span className="plugin-badge">{ext.maintainer}</span>}
          {ext.installed && <span className={`plugin-state ${ext.status === 'enabled' ? 'is-ok' : 'is-off'}`}>{stateText(ext)}</span>}
        </div>
      </div>
      {ext.description && <Translatable text={ext.description} className="plugin-desc" />}
      {ext.knownIssues.map((k) => (
        <Translatable key={k} text={k} className="plugin-warn" />
      ))}
      {ext.docs && (
        <a className="plugin-docs" href={ext.docs} target="_blank" rel="noreferrer">
          <ExternalLink size={15} /> {t('Docs')}
        </a>
      )}

      {!ext.installed &&
        (confirm === 'install' ? (
          <div className="form-card">
            <p className="plugin-warn">
              {ext.maintainer
                ? t('This is community code ({maintainer}). Hermes will take the catalog-verified commit, scan the code and install dependencies, but the code will run on this computer.', {
                    maintainer: ext.maintainer,
                  })
                : t('This is community code. Hermes will take the catalog-verified commit, scan the code and install dependencies, but the code will run on this computer.')}
            </p>
            <div className="plugin-actions">
              <button type="button" className="btn" onClick={() => setConfirm(null)}>
                {t('Cancel')}
              </button>
              <button type="button" className="btn btn-primary" onClick={() => void install()}>
                {t('Install')}
              </button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            className="btn btn-primary btn-wide"
            disabled={!!busy}
            onClick={() => (community ? setConfirm('install') : void install())}
          >
            {busy === 'install' ? <Loader2 size={16} className="spin" /> : null}
            {busy === 'install' ? t('Installing… this may take a few minutes') : t('Install')}
          </button>
        ))}

      {ext.installed && (
        <>
          <div className="job-sheet-row">
            <Wrench size={18} />
            <span>
              <b>{t('Hermes uses this')}</b>
              <small>{ext.status === 'enabled' ? t('Works in chats and tasks') : t('Disabled: Hermes does not load it')}</small>
            </span>
            <Switch on={ext.status === 'enabled'} busy={busy === 'toggle'} disabled={!!busy && busy !== 'toggle'} label={t('Enabled')} onChange={(v) => void toggle(v)} />
          </div>
          {ext.category === 'memory' && (
            <p className="field-hint">{t('The memory extension will start working once you choose it as your memory provider in Hermes settings.')}</p>
          )}
          {ext.servers.map((s) => (
            <p key={s.name} className="field-hint">
              {s.name}: {s.sentence || s.state}
            </p>
          ))}

          {fields.length > 0 && (
            <div className="form-card">
              <span className="field-label">{t('Settings')}</span>
              {fields.map((f) => (
                <SettingField key={f.key} field={f} value={values[f.key]} onChange={(v) => setValues({ ...values, [f.key]: v })} />
              ))}
              <button type="button" className="btn btn-primary" disabled={!dirty || !!busy} onClick={() => void save()}>
                {busy === 'save' ? <Loader2 size={16} className="spin" /> : t('Save')}
              </button>
            </div>
          )}

          {consent ? (
            <div className="form-card">
              <p className="plugin-warn">{t('The new version will get more capabilities:')}{'\n' + consent.join('\n')}</p>
              <div className="plugin-actions">
                <button type="button" className="btn" onClick={() => setConsent(null)}>
                  {t('Do not update')}
                </button>
                <button type="button" className="btn btn-primary" disabled={!!busy} onClick={() => void update(true)}>
                  {t('I agree, update')}
                </button>
              </div>
            </div>
          ) : (
            ext.updateAvailable && (
              <button type="button" className="btn btn-wide" disabled={!!busy} onClick={() => void update(false)}>
                {busy === 'update' ? <Loader2 size={16} className="spin" /> : <RefreshCw size={16} />}
                {t('Update')}
              </button>
            )
          )}

          {ext.dir &&
            (confirm === 'remove' ? (
              <div className="confirm">
                <span>{t('Delete {name}? The folder in ~/.hermes/plugins will be removed.', { name: title(ext) })}</span>
                <div>
                  <button type="button" className="btn" onClick={() => setConfirm(null)}>
                    {t('Cancel')}
                  </button>
                  <button type="button" className="btn btn-danger-solid" disabled={busy === 'remove'} onClick={() => void remove()}>
                    {busy === 'remove' ? <Loader2 size={16} className="spin" /> : t('Delete')}
                  </button>
                </div>
              </div>
            ) : (
              <button type="button" className="job-sheet-delete" onClick={() => setConfirm('remove')}>
                <Trash2 size={16} /> {t('Delete')}
              </button>
            ))}
        </>
      )}

      {notes.map((n) => (
        <p key={n} className="plugin-note">
          {n}
        </p>
      ))}
      {err && <div className="notif-msg">{err}</div>}
    </Sheet>
  )
}
