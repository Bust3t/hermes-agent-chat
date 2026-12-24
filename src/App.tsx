import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { type CommandInfo, api } from './api.ts'
import { emit, on } from './bus.ts'
import { draftStore } from './drafts.ts'
import { SearchSheet } from './components/SearchSheet.tsx'
import { CommandPalette } from './components/CommandPalette.tsx'
import { PromptsSheet } from './components/PromptsSheet.tsx'
import { ChatPane } from './components/ChatPane.tsx'
import { Composer, type ComposerHandle, setDraft } from './components/Composer.tsx'
import { FileViewerHost } from './components/FileViewer.tsx'
import { JobsView, type JobsRoute } from './components/Jobs.tsx'
import { JobSheet } from './components/JobSheet.tsx'
import { type KbRoute, KbView } from './components/Kb.tsx'
import { Login } from './components/Login.tsx'
import { answerClarify } from './components/message/Prompts.tsx'
import type { MessageActions } from './components/MessageView.tsx'
import { ModelPicker } from './components/ModelPicker.tsx'
import { Notifications } from './components/Notifications.tsx'
import { Security } from './components/Security.tsx'
import { Settings } from './components/Settings.tsx'
import { ShareSheet } from './components/ShareSheet.tsx'
import { Sidebar } from './components/Sidebar.tsx'
import { useChats } from './hooks/useChats.ts'
import { useVisible } from './hooks/useVisible.ts'
import { t, useLang } from './i18n/index.ts'
import { holdKeyboard } from './keyboard.ts'
import { kb, obsidianUriToPath } from './kb.ts'
import { reportPresence } from './push.ts'
import { chatUrl, jobsUrl, kbUrl, navigateTo, pluginsUrl, useRoute } from './router.ts'
import type { Attachment, ChatMode, ChatPrefs, ModelChoice, ModelOptions, Part, Prompt } from './shared.ts'

const ACTIVE = new Set(['queued', 'running', 'stopping'])
const NARROW = '(max-width: 768px)'
const isNarrow = () => matchMedia(NARROW).matches

const navigate = (id: string | null, replace = false) => navigateTo(chatUrl(id), replace)
/** Plugins pull in brand icons (~60 KB): we load that page separately when it is opened. */
const PluginsView = lazy(() => import('./components/plugins/PluginsView.tsx').then((m) => ({ default: m.PluginsView })))

const goJobs = (r: JobsRoute | null) => (r ? navigateTo(jobsUrl(r)) : navigate(null))
const goKb = (r: KbRoute) => navigateTo(kbUrl(r))

export default function App() {
  useLang()
  const [auth, setAuth] = useState<'unknown' | 'out' | 'in'>('unknown')
  const [username, setUsername] = useState('')
  /** The knowledge base is enabled on the server (VAULT_PATH); null — we do not know yet. */
  const [kbEnabled, setKbEnabled] = useState<boolean | null>(null)
  const route = useRoute()
  const currentId = route.kind === 'chat' ? route.id : null
  const routeRef = useRef(route)
  routeRef.current = route

  const [error, setError] = useState('')
  const toast = useRef<ReturnType<typeof setTimeout>>(undefined)
  const flash = useCallback((e: unknown) => {
    setError((e as Error).message)
    clearTimeout(toast.current)
    toast.current = setTimeout(() => setError(''), 6000)
  }, [])

  const store = useChats(auth === 'in', {
    // The chat was deleted (here or in another tab) or does not exist: if it is open — go to a new chat.
    onGone: (id) => {
      if (routeRef.current.kind === 'chat' && routeRef.current.id === id) navigate(null, true)
    },
    onError: flash,
  })
  const { chats, lists, messages, pages, applyChat, loadChat, loadOlder } = store

  // Composer drafts are keyed by chat id: sweep entries whose chat no longer exists
  // (deleted, temporary ones included). 'new' stays — that is the not-yet-created chat's draft.
  // Wait for the list: on a cold start chats is [] for a moment, and sweeping then would
  // delete the draft of the chat that is about to open.
  useEffect(() => {
    if (chats.length === 0) return
    draftStore.sweep(new Set([...chats.map((c) => c.id), 'new']))
  }, [chats])

  /** The list in which the next new chat will be created. */
  const [newListId, setNewListId] = useState<string | null>(null)
  const [models, setModels] = useState<ModelOptions | null>(null)
  const [commands, setCommands] = useState<CommandInfo[] | null>(null)
  const [newModel, setNewModel] = useState<ModelChoice>(null)
  const [newMode, setNewMode] = useState<ChatMode>('auto')
  /** Shared settings: the mode and model that new chats start with. */
  const defaults = useRef<ChatPrefs | null>(null)

  const [sidebar, setSidebar] = useState(() => !isNarrow())
  const [narrow, setNarrow] = useState(isNarrow)
  useEffect(() => {
    const mq = matchMedia(NARROW)
    const change = () => {
      setNarrow(mq.matches)
      setSidebar(!mq.matches)
    }
    mq.addEventListener('change', change)
    return () => mq.removeEventListener('change', change)
  }, [])
  // On a phone the sidebar hides after moving to another page.
  useEffect(() => {
    if (isNarrow()) setSidebar(false)
  }, [route])

  // A swipe from the left edge opens the menu, a swipe to the left closes it (as in ChatGPT).
  const swipe = useRef<{ x: number; y: number } | null>(null)
  const [dragging, setDragging] = useState(false)
  const [notif, setNotif] = useState(false)
  const [security, setSecurity] = useState(false)
  const [sharing, setSharing] = useState(false)
  const [jobSheet, setJobSheet] = useState<string | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [prompts, setPrompts] = useState<Prompt[]>([])
  const [promptsOpen, setPromptsOpen] = useState(false)
  // Saved prompts join the gateway commands in the composer's "/" menu; picking one expands to its text.
  const allCommands =
    commands == null
      ? null
      : [
          ...commands,
          ...prompts.map((p) => ({
            name: p.name,
            description: (p.text.split('\n')[0] ?? '').slice(0, 90),
            prompt: true,
            expand: p.text,
          })),
        ]
  // Ctrl/Cmd+K toggles the command palette from anywhere.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setPaletteOpen((v) => !v)
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])
  const closeNotif = useCallback(() => setNotif(false), [])
  const closeSecurity = useCallback(() => setSecurity(false), [])
  const closeSharing = useCallback(() => setSharing(false), [])
  const closeJobSheet = useCallback(() => setJobSheet(null), [])
  const composer = useRef<ComposerHandle>(null)

  const current = chats.find((c) => c.id === currentId) ?? null

  /** Temporary chat: the next new chat is not kept in history. Session-only, never persisted. */
  const [tempMode, setTempMode] = useState(false)
  /** The temporary chat currently open, so leaving it (or closing the tab) removes it. */
  const tempChatId = useRef<string | null>(null)
  useEffect(() => {
    // Opening an existing chat ends temporary mode; inside a temporary chat the chip is hidden anyway.
    if (currentId) setTempMode(false)
    const id = tempChatId.current
    // Leaving the temporary chat deletes it: it must not linger in history or on the server.
    if (id && id !== currentId) {
      tempChatId.current = null
      void api.deleteChat(id).catch(() => {})
    }
  }, [currentId])
  // Best-effort removal when the tab is closed or navigated away (the server also sweeps leftovers on startup).
  useEffect(() => {
    const bye = () => {
      const id = tempChatId.current
      if (id) void fetch(`/api/chats/${id}`, { method: 'DELETE', keepalive: true }).catch(() => {})
    }
    window.addEventListener('pagehide', bye)
    return () => window.removeEventListener('pagehide', bye)
  }, [])
  /** Unread in chats with notifications: the number on the app icon and on the menu button. */
  const unreadTotal = chats.reduce((n, c) => n + (c.muted || c.temporary ? 0 : c.unread), 0)
  const list = currentId ? messages[currentId] : undefined
  const chatPage = currentId ? pages[currentId] : undefined
  const runningMsg = list?.findLast((m) => m.role === 'assistant' && ACTIVE.has(m.status)) ?? null
  const asking = runningMsg?.parts.find((p): p is Extract<Part, { type: 'clarify' }> => p.type === 'clarify' && p.state === 'pending') ?? null

  // ---------- Sign-in and initial data ----------

  const onLoggedIn = useCallback(() => {
    api.me().then((r) => {
      setUsername(r.username)
      setKbEnabled(r.kb)
      setAuth('in')
    })
  }, [])

  useEffect(() => {
    api
      .me()
      .then((r) => (setUsername(r.username), setKbEnabled(r.kb), setAuth('in')))
      .catch(() => setAuth('out'))
    return on('unauthorized', () => setAuth('out'))
  }, [])

  useEffect(() => {
    if (auth !== 'in') return
    api.models().then(setModels).catch(() => {})
    api.commands().then(setCommands).catch(() => {})
    api.prompts().then((r) => setPrompts(r.prompts)).catch(() => {})
    api
      .settings()
      .then((i) => {
        defaults.current = i.prefs
        setNewMode(i.prefs.defaultMode)
        setNewModel(i.prefs.defaultModel)
      })
      .catch(() => {})
  }, [auth])

  useEffect(() => {
    if (auth === 'in' && currentId) void loadChat(currentId)
  }, [auth, currentId, loadChat])

  // The knowledge base is disabled on the server, but the address leads to it (an old bookmark): go to the main page.
  useEffect(() => {
    if (kbEnabled === false && route.kind === 'kb') navigateTo('/', true)
  }, [kbEnabled, route.kind])

  // ---------- Events from replies and notifications ----------

  useEffect(() => {
    let vaultName: string | null = null
    const offs = [
      // obsidian:// links in Hermes replies lead to the knowledge base.
      on('obsidian', (href) => {
        void (async () => {
          try {
            vaultName ??= (await kb.index()).name
            const path = obsidianUriToPath(href, vaultName)
            if (path) goKb({ kind: 'note', path })
          } catch {
            window.open(href, '_blank')
          }
        })()
      }),
      // A mention of a note in a Hermes reply (a path or [[name]]), already found in the knowledge base.
      on('kbnote', (path) => goKb({ kind: 'note', path })),
      // A scheduled task (the strip in the chat, the badge above the result, chips) — settings over the chat.
      on('job', setJobSheet),
      on('navigate', (url) => navigateTo(url)),
    ]
    return () => offs.forEach((off) => off())
  }, [])

  // A click on a notification in an already open window: the service worker asks to go to the needed page.
  useEffect(() => {
    const sw = navigator.serviceWorker
    if (!sw) return
    const onMsg = (e: MessageEvent<{ type?: string; url?: string }>) => {
      if (e.data?.type === 'navigate' && e.data.url) navigateTo(e.data.url)
    }
    sw.addEventListener('message', onMsg)
    return () => sw.removeEventListener('message', onMsg)
  }, [])

  // The server does not push a chat that is open right now in a visible tab.
  useEffect(() => {
    if (auth !== 'in') return
    const report = () => reportPresence(currentId)
    report()
    const t = setInterval(() => document.visibilityState === 'visible' && report(), 60_000)
    document.addEventListener('visibilitychange', report)
    window.addEventListener('focus', report)
    window.addEventListener('blur', report)
    return () => {
      clearInterval(t)
      document.removeEventListener('visibilitychange', report)
      window.removeEventListener('focus', report)
      window.removeEventListener('blur', report)
    }
  }, [auth, currentId])

  // A chat on screen is read: both the one that was opened and a reply that arrived while it is being looked at.
  // On a phone an open sidebar covers the chat, so then it is not read yet.
  const visible = useVisible()
  const currentUnread = current?.unread ?? 0
  const { markRead } = store
  const covered = narrow && sidebar
  useEffect(() => {
    if (currentId && currentUnread && visible && !covered) markRead(currentId)
  }, [currentId, currentUnread, visible, covered, markRead])

  // The badge on the icon is also set by a push while the app is folded: the number here might not have changed (the reply
  // was read elsewhere or already after the push), so we compare it also every time the app is opened.
  useEffect(() => {
    if (auth !== 'in' || !('setAppBadge' in navigator)) return
    void (unreadTotal ? navigator.setAppBadge(unreadTotal) : navigator.clearAppBadge()).catch(() => {})
  }, [auth, unreadTotal, visible])

  useEffect(() => {
    const page =
      route.kind === 'kb'
        ? t('Knowledge Base · Hermes')
        : route.kind === 'jobs'
          ? t('Schedule · Hermes')
          : route.kind === 'plugins'
            ? t('Plugins · Hermes')
            : current?.title
              ? `${current.title} · Hermes`
              : 'Hermes'
    document.title = unreadTotal ? `(${unreadTotal}) ${page}` : page
  }, [current?.title, route.kind, unreadTotal])

  // ---------- Actions ----------

  const send = async (text: string, attachments: Attachment[]) => {
    try {
      const r = await api.send({
        chatId: currentId ?? undefined,
        text,
        attachments: attachments.map((a) => a.id),
        ...(currentId ? {} : { model: newModel, mode: newMode, ...(newListId ? { listId: newListId } : {}), ...(tempMode ? { temporary: true } : {}) }),
      })
      applyChat(r)
      if (r.chat.temporary) tempChatId.current = r.chat.id
      if (!currentId) {
        setNewModel(defaults.current?.defaultModel ?? null)
        setNewMode(defaults.current?.defaultMode ?? 'auto')
        setNewListId(null)
        // We go to the new chat only if the person is still on the new chat page.
        const now = routeRef.current
        if (now.kind === 'chat' && !now.id) navigate(r.chat.id)
      }
      return true
    } catch (e) {
      flash(e)
      return false
    }
  }

  const steer = async (text: string) => {
    if (!runningMsg) return false
    try {
      // Hermes is waiting for an answer to a question: text from the field is a "custom answer", not an addition to the task.
      if (asking) await answerClarify(runningMsg, asking, text)
      else if (/^\/btw\s+\S/.test(text)) await api.btw(runningMsg.id, text.replace(/^\/btw\s+/, ''))
      else await api.steer(runningMsg.id, text)
      return true
    } catch (e) {
      flash(e)
      return false
    }
  }

  /** A question "by the way": Hermes answers separately, the task is not interrupted. */
  const btw = async (text: string) => {
    if (!runningMsg) return false
    try {
      await api.btw(runningMsg.id, text)
      return true
    } catch (e) {
      flash(e)
      return false
    }
  }

  const stop = () => {
    if (runningMsg) api.stop(runningMsg.id).catch(flash)
  }

  const setModel = (v: ModelChoice) => (current ? store.patchChat(current.id, { model: v }) : setNewModel(v))
  const setMode = (m: ChatMode) => (current ? store.patchChat(current.id, { mode: m }) : setNewMode(m))

  /** The temporary-chat toggle: starts a throwaway conversation; turning it on leaves the current chat. */
  const toggleTemp = () => {
    const next = !tempMode
    setTempMode(next)
    if (next && currentId) navigate(null)
  }

  /** A new chat right away with the cursor in the input field (and the keyboard open on a phone, see keyboard.ts). */
  const newChat = (listId: string | null = null) => {
    const release = holdKeyboard()
    // If the new chat is already open, the address will not change, and the sidebar will not hide by itself.
    if (isNarrow()) setSidebar(false)
    setNewListId(listId)
    navigate(null)
    setTimeout(() => {
      composer.current?.focus()
      release()
    }, 50)
  }

  // Chats of the old version (before Hermes's native protocol) remain read-only.
  const native = !current || Boolean(current.native)
  const enabled = native && !runningMsg
  const actions = useMemo<MessageActions>(
    () => ({
      enabled,
      retry: async (m) => {
        try {
          applyChat(await api.retry(m.id), true)
        } catch (e) {
          flash(e)
        }
      },
      edit: async (m, text) => {
        try {
          applyChat(await api.edit(m.id, text), true)
        } catch (e) {
          flash(e)
          throw e
        }
      },
      branch: async (m) => {
        try {
          navigate((await api.branch(m.id)).chatId)
        } catch (e) {
          flash(e)
        }
      },
    }),
    [enabled, applyChat, flash],
  )

  const composerEl = native ? (
    <Composer
      ref={composer}
      draftKey={currentId ?? 'new'}
      running={Boolean(runningMsg)}
      answering={Boolean(asking)}
      onSend={send}
      onStop={stop}
      onSteer={steer}
      onBtw={btw}
      onError={flash}
      commands={allCommands}
      onManagePrompts={() => setPromptsOpen(true)}
      modelSlot={<ModelPicker value={current ? current.model : newModel} options={models} onChange={setModel} narrow={narrow} />}
      mode={current?.mode ?? newMode}
      onMode={setMode}
      tempActive={tempMode}
      onTemp={current?.temporary ? undefined : toggleTemp}
    />
  ) : (
    <div className="composer-legacy">{t('This chat was created with an older version: you can read it, but continue the conversation in a new chat.')}</div>
  )

  const newList = !currentId && newListId ? lists.find((l) => l.id === newListId) : undefined

  if (auth === 'unknown') return <div className="boot" />
  if (auth === 'out') return <Login onDone={onLoggedIn} />

  return (
    <div
      className={`app ${sidebar ? 'sidebar-open' : ''} ${narrow ? 'is-narrow' : ''}`}
      onTouchStart={(e) => {
        const t = e.touches[0]!
        swipe.current = narrow && (sidebar || t.clientX < 32) ? { x: t.clientX, y: t.clientY } : null
      }}
      onTouchEnd={(e) => {
        const s0 = swipe.current
        swipe.current = null
        if (!s0) return
        const t = e.changedTouches[0]!
        const dx = t.clientX - s0.x
        if (Math.abs(t.clientY - s0.y) > 60) return
        if (!sidebar && dx > 50) setSidebar(true)
        if (sidebar && dx < -60) setSidebar(false)
      }}
    >
      {(sidebar || narrow) && (
        <>
          {sidebar && <div className="scrim" onClick={() => setSidebar(false)} />}
          <Sidebar
            narrow={narrow}
            chats={chats.filter((c) => !c.temporary)}
            currentId={currentId}
            username={username}
            onSelect={(id) => {
              // The same chat: the address will not change, so we hide the sidebar ourselves.
              if (isNarrow()) setSidebar(false)
              navigate(id)
            }}
            onNew={() => newChat()}
            onSearchMessages={() => setSearchOpen(true)}
            onKb={kbEnabled ? () => goKb({ kind: 'home' }) : undefined}
            kbActive={route.kind === 'kb'}
            onPlugins={() => navigateTo(pluginsUrl())}
            pluginsActive={route.kind === 'plugins'}
            onSettings={() => {
              if (isNarrow()) setSidebar(false)
              setSettingsOpen(true)
            }}
            onClose={() => setSidebar(false)}
            lists={lists}
            onMoveToList={(id, listId) => store.patchChat(id, { listId })}
            onCreateList={store.createList}
            onRenameList={store.renameList}
            onDeleteList={store.deleteList}
            onNewInList={(listId) => newChat(listId)}
            onRename={(id, title) => store.patchChat(id, { title })}
            onPin={(id, pinned) => store.patchChat(id, { pinned })}
            onArchive={(id, archived) => store.patchChat(id, { archived })}
            onRead={markRead}
            onDelete={store.removeChat}
          />
        </>
      )}
      <main
        className="main"
        onDragOver={(e) => {
          if (route.kind !== 'chat' || !native || !e.dataTransfer.types.includes('Files')) return
          e.preventDefault()
          setDragging(true)
        }}
        onDragLeave={(e) => {
          if (e.currentTarget === e.target) setDragging(false)
        }}
        onDrop={(e) => {
          e.preventDefault()
          setDragging(false)
          if (e.dataTransfer.files.length) composer.current?.addFiles(e.dataTransfer.files)
        }}
      >
        {route.kind === 'kb' ? (
          <KbView
            route={route.kb}
            go={goKb}
            back={() => (history.length > 1 ? history.back() : goKb({ kind: 'home' }))}
            sidebarOpen={sidebar && !narrow}
            openSidebar={() => setSidebar(true)}
            version={store.kbVersion}
            discuss={(note) => {
              setDraft('new', t('Note "{title}" from the knowledge base ({path}). ', { title: note.title, path: note.path }))
              navigate(null)
            }}
          />
        ) : route.kind === 'plugins' ? (
          <Suspense fallback={null}>
            <PluginsView tab={route.tab} id={route.id} sidebarOpen={sidebar && !narrow} openSidebar={() => setSidebar(true)} version={store.pluginsVersion} />
          </Suspense>
        ) : route.kind === 'jobs' ? (
          <JobsView route={route.jobs} go={goJobs} sidebarOpen={sidebar && !narrow} openSidebar={() => setSidebar(true)} flash={flash} />
        ) : (
          <ChatPane
            chat={current}
            list={list}
            loading={Boolean(currentId) && !list}
            hasMore={chatPage?.hasMore ?? false}
            loadingOlder={chatPage?.loading ?? false}
            onLoadOlder={() => {
              if (currentId) void loadOlder(currentId)
            }}
            actions={actions}
            composer={composerEl}
            welcomeNote={
              newList && (
                <div className="welcome-list">
                  <span className="welcome-list-dot" style={{ background: newList.color }} />
                  {t('New chat in the "{name}" list', { name: newList.name })}
                </div>
              )
            }
            showNav={!sidebar || narrow}
            unread={unreadTotal - (current && !current.muted ? current.unread : 0)}
            onOpenSidebar={() => setSidebar(true)}
            onNewChat={() => newChat()}
            onShare={() => setSharing(true)}
            onQuote={(t) => composer.current?.insertQuote(t)}
            flash={flash}
          />
        )}
        {dragging && <div className="drop-overlay">{t('Drag files here to add them to a message')}</div>}
        {error && <div className="toast">{error}</div>}
        {promptsOpen && (
          <PromptsSheet
            onClose={() => setPromptsOpen(false)}
            onChanged={() => api.prompts().then((r) => setPrompts(r.prompts)).catch(() => {})}
          />
        )}
        {paletteOpen && (
          <CommandPalette
            chats={chats}
            onClose={() => setPaletteOpen(false)}
            onManagePrompts={() => setPromptsOpen(true)}
            onNewChat={() => {
              setPaletteOpen(false)
              newChat()
            }}
            onOpenSettings={() => {
              setPaletteOpen(false)
              setSettingsOpen(true)
            }}
            onOpenSearch={() => {
              setPaletteOpen(false)
              setSearchOpen(true)
            }}
            onChat={(id) => {
              setPaletteOpen(false)
              navigate(id)
            }}
            onMessage={(chatId, messageId) => {
              setPaletteOpen(false)
              if (isNarrow()) setSidebar(false)
              navigate(chatId)
              // ChatPane subscribes to reveal on mount; give it a beat before pointing at the message.
              setTimeout(() => emit('reveal', { id: messageId }), 250)
            }}
          />
        )}
        {searchOpen && (
          <SearchSheet
            onClose={() => setSearchOpen(false)}
            onPick={(chatId, messageId) => {
              setSearchOpen(false)
              if (isNarrow()) setSidebar(false)
              navigate(chatId)
              // ChatPane subscribes to reveal on mount; give it a beat before pointing at the message.
              setTimeout(() => emit('reveal', { id: messageId }), 250)
            }}
          />
        )}
        {settingsOpen && (
          <Settings
            narrow={narrow}
            username={username}
            models={models}
            onClose={() => setSettingsOpen(false)}
            onNotifications={() => setNotif(true)}
            onJobs={() => {
              setSettingsOpen(false)
              goJobs({ kind: 'list' })
            }}
            onSecurity={() => setSecurity(true)}
            onLogout={() => {
              setSettingsOpen(false)
              void api.logout().finally(() => setAuth('out'))
            }}
            onPrefs={(p) => {
              const prev = defaults.current
              defaults.current = p
              // The new chat has not been started yet: we show the new default values at once.
              if (prev?.defaultMode !== p.defaultMode) setNewMode(p.defaultMode)
              if (JSON.stringify(prev?.defaultModel) !== JSON.stringify(p.defaultModel)) setNewModel(p.defaultModel)
            }}
            onDeletedAll={() => {
              store.clearAll()
              navigate(null, true)
            }}
          />
        )}
        {notif && <Notifications onClose={closeNotif} />}
        {security && <Security onClose={closeSecurity} />}
        {sharing && current && <ShareSheet chat={current} onClose={closeSharing} />}
        {jobSheet && (
          <JobSheet id={jobSheet} chat={chats.find((c) => c.jobs?.some((j) => j.id === jobSheet)) ?? null} onClose={closeJobSheet} flash={flash} />
        )}
        <FileViewerHost />
      </main>
    </div>
  )
}
