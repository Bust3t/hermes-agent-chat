// The "Plugins" page: three tabs over what Hermes itself can do.
import { Search } from 'lucide-react'
import { useRef, useState } from 'react'
import { t } from '../../i18n/index.ts'
import { type PluginTab, navigateTo, pluginsUrl } from '../../router.ts'
import { TopBar } from '../ui/TopBar.tsx'
import { ExtensionsTab } from './Extensions.tsx'
import { ServicesTab } from './Services.tsx'
import { SkillsTab } from './Skills.tsx'

const TABS: { tab: PluginTab; label: string; lead: string; search: string }[] = [
  { tab: 'services', label: 'Services', lead: 'Services that Hermes uses in chats and tasks.', search: 'Search services' },
  { tab: 'extensions', label: 'Extensions', lead: 'Hermes plugins: new tools, voices, memory and platforms.', search: 'Search extensions' },
  { tab: 'skills', label: 'Skills', lead: 'Instructions Hermes follows to get specific things done.', search: 'Search skills' },
]

type Props = {
  tab: PluginTab
  id: string | null
  sidebarOpen: boolean
  openSidebar: () => void
  version: number
}

export function PluginsView({ tab, id, sidebarOpen, openSidebar, version }: Props) {
  const [query, setQuery] = useState<Record<PluginTab, string>>({ services: '', extensions: '', skills: '' })
  /** The card was opened from the list: "Close" = a step back in history, not a new entry. */
  const fromList = useRef(false)
  const meta = TABS.find((t) => t.tab === tab)!

  const props = {
    q: query[tab],
    id,
    version,
    open: (next: string) => {
      fromList.current = true
      navigateTo(pluginsUrl(tab, next))
    },
    close: () => {
      if (fromList.current) history.back()
      else navigateTo(pluginsUrl(tab), true)
      fromList.current = false
    },
  }

  return (
    <>
      <TopBar title={t('Plugins')} sidebarOpen={sidebarOpen} openSidebar={openSidebar} />
      <div className="jobs-scroll">
        <div className="jobs-inner">
          <div className="jobs-hero">
            <h1>{t('Plugins')}</h1>
            <p>{t(meta.lead)}</p>
          </div>

          <div className="seg seg-wide plugin-tabs" role="tablist">
            {TABS.map((item) => (
              <button
                key={item.tab}
                type="button"
                role="tab"
                aria-selected={item.tab === tab}
                className={item.tab === tab ? 'is-on' : ''}
                onClick={() => item.tab !== tab && navigateTo(pluginsUrl(item.tab), true)}
              >
                {t(item.label)}
              </button>
            ))}
          </div>

          <label className="plugin-search">
            <Search size={18} />
            <input type="search" placeholder={t(meta.search)} value={query[tab]} onChange={(e) => setQuery({ ...query, [tab]: e.target.value })} />
          </label>

          {tab === 'services' ? <ServicesTab {...props} /> : tab === 'extensions' ? <ExtensionsTab {...props} /> : <SkillsTab {...props} />}
        </div>
      </div>
    </>
  )
}
