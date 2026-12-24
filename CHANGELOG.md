# Changelog

All notable changes to this project. The format follows [Keep a Changelog](https://keepachangelog.com/),
versions follow [Semantic Versioning](https://semver.org/).

## [0.2.0] — Unreleased

### Added
- Desktop conversations, synced: chats started in the Hermes desktop client appear here with their full steps,
  and new turns top up as they happen (full session transcript import).
- Full-text message search (FTS5) with jump-to-message, and a command palette (Ctrl/Cmd+K) for chats and actions.
- Prompt library: saved prompts expand from the slash menu and the palette.
- Chat archive: completed chats fold into a collapsible Archive section.
- Temporary chats: throwaway conversations, hidden from the lists and search, deleted when you leave.
- Artifacts: HTML and SVG code fences inside answers preview in a sandboxed frame, with code view and download.
- Export any chat to Markdown: the server assembles the full history, however long, with a UTF-8 filename.
- Long transcripts open fast: messages paginate, older pages load as you scroll.

### Changed
- The UI is English by default with a built-in Ukrainian overlay (Settings → Language: Automatic / English /
  Українська); code and docs are in English.
- Long answers and pasted logs collapse by default, with a Show more/less toggle.
- Composer drafts and quotes survive a reload (local storage).

### Fixed
- Windows: media extraction and upload cleanup handle Windows paths; the gateway bridge spawns under the sealed
  MSIX install.
- `npm test` ran zero tests on Node 26 (the glob matched nothing); the suite runs again.

## [0.1.0] — Unreleased

First public release. Tested with Hermes Agent 0.22.

### Added
- Chat over the native Hermes gateway protocol: live work steps, permission and clarification cards,
  steer/stop, retry, edit, branch, slash commands and skills, goal bar, per-chat modes.
- Scheduled tasks: list, editor, per-task chats with a schedule bar, in-chat settings sheet, pause and mute.
- Obsidian knowledge base: notes, wiki-links, backlinks, search, graph, live updates, note chips in answers.
- Files both ways, large files by temporary link, audio player, link previews, YouTube embeds.
- Read-only share links, export to Markdown, chat lists.
- Plugins page: the Hermes MCP catalog with brand icons, search, one-tap connect, OAuth sign-in that finishes
  on a phone, enable/disable, status and tool lists for catalog and custom servers.
- Extensions tab (Hermes code plugins: catalog, `~/.hermes/plugins` folder, settings, updates with capability
  consent) and skills tab (installed, official catalog, search across sources, install, enable/disable).
- "Translate" next to English descriptions, done by Hermes' auxiliary model and cached.
- In-app file viewer for PDFs (PDF.js, loaded in ranges so large files open fast), images and text, with a
  progress bar; closes with ×, Escape or the back gesture instead of replacing the app on phones.
- PWA with web push, passkeys, session management.
- `npm run setup` (first run), `npm run doctor` (Hermes version and time zone checks), Hermes `webchat` plugin,
  iCloud vault mirror for macOS.
- Versioned database migrations; tests and CI.
- Unread replies: chats Hermes wrote to while you were away get a count and move to a «New» group at the top;
  the count also shows on the app icon, the tab title and the menu button. Muted chats keep a grey count in place.
- Choice questions: Hermes's `clarify` questions show as numbered option rows (recommended one marked, multi-select
  with checkboxes); typing in the message box answers the question with your own text. The `webchat` plugin asks
  Hermes to offer options this way instead of listing them in prose.
- Chat resources: a header button opens the chat's media, files and links (page titles, YouTube thumbnails);
  tapping one scrolls the conversation to it and highlights it.
- Side questions: while Hermes works, «By the way» (or `/btw …`) asks a quick question that Hermes answers
  separately (`prompt.btw`) without interrupting the task or adding to its history.
- Voice: dictation from the message box (recorded in the browser, transcribed by Hermes' STT; the local
  Whisper model stays loaded between recordings) and «Read aloud» under answers (Hermes' TTS, with the
  macOS system voice as a fallback when Hermes' TTS provider fails).

### Security
- Server survives malformed URLs, a missing Hermes Python and unreadable files instead of crashing.
- Images from other sites in answers load only on click (prompt-injection exfiltration).
- Proxy headers trusted only from localhost; bounded rate-limit state.
