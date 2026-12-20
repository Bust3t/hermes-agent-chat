# Hermes plugin «webchat»

Makes the web chat a Hermes delivery address, like Telegram. Send-only: results of scheduled jobs
and the `send_message` tool arrive in the chat as messages with a push. Conversations go separately, over the native protocol.

The plugin also adds a short section to the system prompt of `cli` sessions (the chat creates its sessions exactly that way):
when a choice between several options is needed, Hermes asks with the `clarify` tool, and the chat shows the options as buttons
with a field for your own answer. The section takes effect from the next new session.

## Installation

From the chat directory (the chat must have run at least once — it creates the hook token):

```sh
npm run setup:hermes
hermes gateway restart      # so the gateway picks up the adapter; without it a separate sender works
hermes send -t webchat:Test "hello"
```

The script `scripts/install-hermes-plugin.sh` copies this directory into `$HERMES_HOME/plugins/webchat`, writes
`config.json` next to it and enables the plugin (`hermes plugins enable webchat`). Re-running updates the plugin.

## How it works

- Hermes calls the adapter (or `standalone_sender_fn` when the job runs outside the gateway).
- The adapter sends `POST <url>` with the token from `token_file`. By default `url` is `http://127.0.0.1:<PORT>/api/hooks/hermes`;
  if the chat sits behind a router (`ROUTER_URL` in the chat `.env`), the request goes through the router with the chat's `Host` header.
- Channel: `webchat` — the "Schedule" chat, `webchat:<name>` — a chat with that name (created on demand),
  `webchat:<chat id>` — a specific conversation (that is how jobs created from a conversation get linked).
- The job header (`Cronjob Response: …`) is turned by the chat into a "Job name ›" header.
- Files (`MEDIA:` in the text or separate calls) become attachments; large ones are not copied.

## Settings

`config.json` next to `adapter.py` (written by the install script):

```json
{ "url": "http://127.0.0.1:5190/api/hooks/hermes", "host": "", "token_file": "/path/to/chat/data/.hermes-hook-token", "home": "schedule" }
```

The variables `WEBCHAT_URL`, `WEBCHAT_HOST`, `WEBCHAT_TOKEN_FILE`, `WEBCHAT_HOME_CHANNEL` in `~/.hermes/.env`,
if set, take precedence over `config.json`.
