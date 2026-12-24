// Types shared by the server and the client. Without imports: the file is read by both Node (type stripping) and Vite.

export type MessageStatus = 'queued' | 'running' | 'stopping' | 'done' | 'error' | 'cancelled' | 'interrupted'

export type Attachment = {
  id: string
  name: string
  mime: string
  size: number
  /** A large file stayed on the server (not copied); it is served by path through a temporary link. */
  ref?: boolean
}

/** One event from a turn of a Hermes task, in order of appearance. */
export type Part =
  | { type: 'text'; text: string }
  | { type: 'reasoning'; text: string }
  | {
      type: 'tool'
      id: string
      tool: string
      preview: string
      status: 'running' | 'done' | 'error'
      duration?: number
      result?: string
    }
  | {
      type: 'approval'
      promptId: string
      generation: number
      command: string
      description: string
      choices: string[]
      state: 'pending' | 'answered' | 'settled'
      choice?: string
      /** Allowed automatically (the "Allow everything" setting). */
      auto?: boolean
    }
  | {
      type: 'clarify'
      promptId: string
      generation: number
      question: string
      choices: string[]
      multi: boolean
      state: 'pending' | 'answered' | 'settled'
      answer?: string
    }
  | { type: 'subagent'; id: string; goal: string; status: 'running' | 'done' | 'error'; summary?: string; duration?: number }
  | { type: 'steer'; text: string }
  /** A question "by the way" (/btw) during work: Hermes answers separately, without interrupting the task or writing to the history. */
  | { type: 'btw'; taskId: string; question: string; state: 'pending' | 'done' | 'error'; answer?: string }
  /** The result of a slash command (/status, /usage and so on) or a service note from Hermes. */
  | { type: 'notice'; text: string }
  /** Hermes sent this message itself: the result of a scheduled task or send_message. */
  | { type: 'delivered'; source: 'cron' | 'hermes'; job?: string; jobId?: string }

export type Usage = { input_tokens?: number; output_tokens?: number; total_tokens?: number }

export type Message = {
  id: string
  chatId: string
  role: 'user' | 'assistant'
  /** The user's text or Hermes's final reply. */
  text: string
  attachments: Attachment[]
  parts: Part[]
  status: MessageStatus
  error: string | null
  usage: Usage | null
  model: string | null
  createdAt: number
  finishedAt: number | null
  /** The message has its own turn in Hermes: it can be retried or branched from. */
  turn?: boolean
}

/** One page of a conversation for lazy loading: the messages newest-last, whether older ones exist, and
 *  the cursor (oldest message id on the page) to send back as `before` for the next older page. */
export type MessagesPage = {
  messages: Message[]
  hasMore: boolean
  nextBefore: string | null
}

/** Where a resource was found: enough message context to label it and jump to it in the thread. */
export type ResourceRef = { messageId: string; role: Message['role']; createdAt: number }

/** An html/svg code fence inside a message — previewable in a sandboxed frame (GET /api/artifacts/:messageId/:n). */
export type ArtifactRef = ResourceRef & { n: number; lang: 'html' | 'svg'; title: string; size: number }

/** The media, files, links and artifacts collected from a whole conversation — what the resources sheet shows,
 *  extracted server-side so the sheet never needs the full history loaded. Newest first in each list. */
export type ChatResources = {
  media: (ResourceRef & { attachment: Attachment })[]
  files: (ResourceRef & { attachment: Attachment })[]
  links: (ResourceRef & { url: string })[]
  artifacts: ArtifactRef[]
}

export type ModelChoice = { provider: string; model: string; effort?: string } | null

/** State of the Hermes session automations: goal (/goal), loop (/loop), heartbeat (/heartbeat). */
export type ChatControl = {
  goal?: { title: string; status: string; turns_used?: number; max_turns?: number } | null
  loop?: Record<string, unknown> | null
  heartbeat?: Record<string, unknown> | null
} | null

/** Chat mode, as in Claude Code: ask for permission, allow everything, or only draw up a plan. */
export type ChatMode = 'ask' | 'auto' | 'plan'

export type Chat = {
  id: string
  title: string
  pinned: boolean
  archived: boolean
  /** Temporary chat: hidden from the sidebar and search; removed when the person leaves or the server restarts. */
  temporary: boolean
  model: ModelChoice
  createdAt: number
  updatedAt: number
  running: boolean
  /** Hermes replies the person has not seen yet (the chat was not open when they arrived). */
  unread: number
  /** The chat works through Hermes's native protocol (commands, retry, editing, branching). */
  native?: boolean
  control?: ChatControl
  mode: ChatMode
  /** The list the user added the chat to. */
  listId?: string | null
  /** Scheduled tasks that deliver results to this chat (deliver=webchat:<chat>). */
  jobs?: ChatJob[]
  /** Pushes about Hermes writing to this chat on its own (task results) are turned off. */
  muted?: boolean
}

/** The chat scheduled tasks write to, for the "Schedule" page. */
export type JobChatInfo = { id: string; title: string; updatedAt: number; last: { text: string; at: number; job?: string } | null }

/** A scheduled task tied to a chat. */
export type ChatJob = { id: string; name: string; enabled: boolean; schedule: string; spec?: JobSchedule; nextRunAt: string | null }

/** A list of chats (like projects in ChatGPT). */
export type ChatList = { id: string; name: string; color: string; position: number }

/** A saved prompt snippet, invokable from the composer's "/" menu. */
export type Prompt = { id: string; name: string; text: string; createdAt: number; updatedAt: number }

export type ModelOptions = {
  current: { provider: string; model: string }
  /** The default effort in the Hermes settings (agent.reasoning_effort). */
  defaultEffort: string
  providers: { slug: string; name: string; models: string[]; reasoning: Record<string, boolean> }[]
}

export type JobSchedule =
  | { kind: 'cron'; expr: string; display?: string }
  | { kind: 'interval'; minutes: number; display?: string }
  | { kind: 'once'; run_at: string; display?: string }

/** A Hermes scheduled task (cron). Fields as in Hermes's /api/jobs. */
export type Job = {
  id: string
  name: string
  prompt: string
  schedule: JobSchedule
  schedule_display?: string
  enabled: boolean
  state: string
  paused_at: string | null
  next_run_at: string | null
  last_run_at: string | null
  last_status: string | null
  last_error: string | null
  last_delivery_error: string | null
  deliver: string
  origin: { platform?: string; chat_name?: string } | null
  repeat: { times: number | null; completed: number }
  no_agent?: boolean
  script?: string | null
  skills?: string[]
  created_at?: string
  /** The chat the task delivers results to (deliver=webchat…); the chat server counts it. */
  chatId?: string | null
}

export type JobRun = {
  sessionId: string
  title: string
  startedAt: number
  endedAt: number | null
  endReason: string | null
  messages: number
  tools: number
}

/** Which notifications the device receives. */
export type PushSettings = { replies: boolean; prompts: boolean; jobs: boolean }

/** A message of the server SSE bus /api/events. */
export type ServerEvent =
  | { type: 'message'; message: Message }
  | { type: 'chat'; chat: Chat }
  | { type: 'chat-deleted'; chatId: string }
  /** The whole chat history was replaced on the server (a transfer from a gateway session): clear the local copy. */
  | { type: 'chat-reset'; chatId: string }
  | { type: 'lists'; lists: ChatList[] }
  /** Hermes changed notes in the knowledge base. */
  | { type: 'kb'; paths: string[] }
  /** Hermes reconnected the MCP servers: the state of the plugins has changed. */
  | { type: 'plugins' }

// ---------- Settings ----------

/** Chat settings shared by all devices (they live on the server). */
export type ChatPrefs = {
  /** The mode of new chats. */
  defaultMode: ChatMode
  /** The model and effort of new chats; null — as in the Hermes settings. */
  defaultModel: ModelChoice
  /** Personal instructions: added to every request from the chat. */
  instructions: string
  /** Hermes names chats itself; otherwise the name is the beginning of the first message. */
  autoTitles: boolean
}

export type SettingsInfo = {
  prefs: ChatPrefs
  about: { version: string; hermes: boolean; /** null — the knowledge base is not configured (no VAULT_PATH). */ vault: boolean | null }
}

export type StorageInfo = { files: number; bytes: number; macFiles: number; linkCache: number; dbBytes: number }

export type ShareListItem = { chatId: string; title: string; url: string; updatedAt: number }

// ---------- Links and sharing ----------

/** A link card: title, description and image from the page (Open Graph), for YouTube — from oEmbed. */
export type LinkPreview = {
  url: string
  kind: 'link' | 'youtube'
  title?: string
  description?: string
  image?: string
  /**
   * A large image on top — only a photo of this very page; a thumbnail on the side — covers, products, small images;
   * none — the site's splash image (in the server cache only, the client gets no image).
   */
  imageLayout?: 'large' | 'thumb' | 'none'
  siteName?: string
  icon?: string
  videoId?: string
  channel?: string
  /** The page could not be read: we show a simple card with the domain. */
  failed?: boolean
}

export type SharedMessage = Pick<Message, 'id' | 'role' | 'text' | 'attachments' | 'createdAt' | 'model'>

/** A shared chat: a snapshot for viewing only. */
export type SharedChat = { title: string; sharedAt: number; messages: SharedMessage[]; previews: Record<string, LinkPreview> }

/** The state of a chat link for its owner. */
export type ShareInfo = { token: string; url: string; upto: number; createdAt: number; updatedAt: number; count: number; newer: number }

// ---------- Knowledge base ----------

export type KbNote = { path: string; title: string; folder: string; mtime: number; size: number; tags: string[] }

export type KbNoteFull = KbNote & {
  body: string
  frontmatter: Record<string, unknown> | null
  /** [[target]] → the note path or null if it does not exist yet. */
  links: Record<string, string | null>
  backlinks: { path: string; title: string; folder: string; snippet: string }[]
}

// ---------- Plugins (Hermes MCP servers) ----------

export type PluginStatus = 'connected' | 'connecting' | 'failed' | 'needs_auth' | 'disabled' | 'idle'

/** A plugin — a Hermes MCP server: a catalog entry (optional-mcps), an already connected server, or both. */
export type Plugin = {
  name: string
  description: string
  /** Present in the Hermes catalog (it can be installed and deleted from here). */
  catalog: boolean
  installed: boolean
  enabled: boolean
  /** How to sign in: oauth — through the service page; none — without sign-in; key — your own key or header. */
  auth: 'oauth' | 'none' | 'key'
  transport: 'http' | 'stdio'
  /** The service domain for the icon and subtitle (without the path and tokens), for stdio — null. */
  host: string | null
  docs: string | null
  /** What has to be filled in before installing (asana, n8n). */
  env: { name: string; prompt: string; required: boolean }[]
  examples: string[]
  status: PluginStatus | null
  tools: number | null
  /** The server brought a Hermes plugin: it cannot be changed here. */
  fromPlugin: string | null
}

export type PluginTool = { name: string; description: string }

export type PluginTest = { ok: boolean; tools: PluginTool[]; error: string | null; needsAuth: boolean }

/** Sign-in through OAuth: the service page and whether the browser comes back by itself (otherwise the address is pasted by hand). */
export type PluginAuthFlow = {
  id: string
  name: string
  status: 'starting' | 'authorization_required' | 'approved' | 'error'
  url: string | null
  error: string | null
  /** The service returns the browser to 127.0.0.1: from another device the address after sign-in has to be pasted by hand. */
  loopback: boolean
}

// ---------- Extensions (Hermes code plugins) ----------

export type ExtensionSetting = {
  key: string
  type: 'string' | 'number' | 'boolean' | 'enum' | 'secret' | 'json'
  label: string
  description: string
  required: boolean
  value?: unknown
  default?: unknown
  choices?: string[]
  /** For secret: the variable in ~/.hermes/.env and whether it is already set (we do not give out the value). */
  env?: string
  hasValue?: boolean
}

/** A Hermes plugin catalog entry, an already installed plugin, or both. */
export type Extension = {
  /** The name in the catalog or from the manifest; the card address follows it too. */
  name: string
  title: string
  description: string
  category: string
  /** null — not from the catalog (your own folder, git). */
  tier: 'official' | 'verified' | 'community' | null
  maintainer: string
  image: string | null
  docs: string | null
  requiresEnv: string[]
  knownIssues: string[]
  installed: boolean
  /** State in Hermes: enabled, disabled, or lying in the folder waiting to be enabled. */
  status: 'enabled' | 'disabled' | 'available' | null
  /** The key in the Hermes registry (for toggling and settings). */
  key: string | null
  /** The folder in ~/.hermes/plugins (for deleting and updating). */
  dir: string | null
  updateAvailable: boolean
  settings: ExtensionSetting[]
  servers: { name: string; state: string; sentence: string }[]
}

export type ExtensionResult = {
  restartRequired: boolean
  warnings: string[]
  missingEnv: string[]
  /** The update extends the capabilities: show it and ask for consent. */
  consent?: string[]
}

// ---------- Skills (Hermes skills) ----------

export type Skill = {
  /** The identifier from the catalog or the name of an installed skill. */
  id: string
  name: string
  description: string
  category: string
  installed: boolean
  enabled: boolean
  /** Where it was installed from: bundled — together with Hermes, hub — from the catalog, agent — created by Hermes or by you. */
  provenance: 'bundled' | 'hub' | 'agent' | 'external' | null
  /** Catalog and trust: builtin (Hermes), trusted, community. */
  source: string | null
  trust: 'builtin' | 'trusted' | 'community' | null
  usage: number
}

/** One full-text search hit (GET /api/search). */
export type SearchHit = { chatId: string; chatTitle: string; messageId: string; role: string; snippet: string; createdAt: number }
