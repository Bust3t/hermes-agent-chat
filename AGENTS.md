# Notes for coding agents

Read `CONTRIBUTING.md` (setup, checks) and `docs/ARCHITECTURE.md` (how the pieces fit) first.

## Workflow

- `npm run check` must pass before every commit: typecheck (app, server, tests), oxlint, `node:test`, build.
- Commit locally; never `git push` to any remote without the user's explicit confirmation (standing rule).
- Cross-session work state for multi-session tasks: vault `Handoffs/` (Hermes skill `session-handoff`).
- Node 22.18+ runs the server's TypeScript directly: erasable syntax only (no enums, no parameter properties),
  `.ts` extensions in imports.
- Add dependencies with `npm install <pkg>` so `package-lock.json` stays in sync (deployments run `npm ci`).
- No force pushes to `main`, no history rewrites.

## Must keep working

- `npm start` serves production and MUST listen on `process.env.PORT`.
- `npm run build` builds the client into `dist/`.
- A restart must not lose Hermes runs: the server picks up unfinished ones on start.

## Never commit

`config.yaml`, `.env`, `data/` (database, uploads, session secret), `dist/`, `node_modules/`. They are in
`.gitignore`; keep it that way.

## Security

- Routes that change state use POST/PATCH/DELETE and `readJson`, which enforces the same-origin check and
  `application/json`. GET never changes anything.
- Do not weaken the CSP in `PAGE_HEADERS` (`server/http.ts`) or the `DENY` list in `server/media.ts`.
- See `SECURITY.md` for the threat model.

## Local fork specifics (Windows) — added 2026-12-20, local working-tree change

This clone is `Bust3t/hermes-agent-chat` (origin), forked from `taral14/hermes-agent-chat` (upstream),
with Windows patches committed on top. Full runbook: Hermes skill `hermes-agent-chat-windows`.

### Commands

| Task | Command |
| --- | --- |
| Run server (dev) | `npm run dev` (node type-stripping; server files need no build) |
| Frontend build | `npm run build` → `dist/` |
| Full gate before commit | `npm run check` (typecheck + oxlint + node:test + build) |
| Health | `curl -i http://127.0.0.1:5190/api/ping` → 204 |
| Restart server | PID: `netstat -ano \| findstr :5190 \| findstr LISTENING`; kill: `MSYS_NO_PATHCONV=1 taskkill /F /PID <pid>`; relaunch: `wscript "%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\hermes-chat.vbs"` |

### Rules that bite

- **Restart the server after every `npm run build`** — it caches `dist/index.html` at startup and serves a broken page otherwise.
- Verify UI changes at `http://127.0.0.1:5190` (origin), not the tunnel — Cloudflare edge caches immutable assets for a year.
- After `git merge upstream/main`: verify the four local patches survived (`.env` `HERMES_PYTHON` → hermes tools python; `server/gateway.ts` win32 `PYTHONPATH`+`cwd`; `server/bridge.py` `pump_stdin` daemon-thread queue; `.env` `NODE_ENV=production`), then `npm ci && npm run build` and restart.
- After a Hermes app update: the versioned `HERMES_AGENT_DIR` and tools-python paths in `.env` change — refresh them.
- `src/i18n`: English is the source language; the Ukrainian overlay (`dict-*.ts`, keyed by the English strings) is applied inside `t()` at render time — module-level constants hold English keys and wrap with `t()`; `prefs.ts` must not import i18n (circular TDZ crash); the `confirm` token shared by `src/api.ts` and `server/routes/chats.ts` is a server-protocol token — change both sides together or not at all.
- Never print or copy the login password — it lives only in `config.yaml`.
