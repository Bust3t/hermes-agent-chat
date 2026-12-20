#!/bin/sh
# Installs the webchat plugin into Hermes so Hermes can write to the chat itself: scheduled job results
# (the "Web chat" delivery) and send_message. Next to the plugin it writes config.json with this chat's URL and token,
# so nothing has to be added to ~/.hermes/.env. Re-running updates the plugin.
#
# Settings come from the chat .env: HERMES_HOME, DATA_DIR, PORT, and if the chat sits behind a router — ROUTER_URL and PUBLIC_HOST.
set -eu
DIR=$(cd "$(dirname "$0")/.." && pwd)
if [ -f "$DIR/.env" ]; then set -a; . "$DIR/.env"; set +a; fi

HERMES_HOME=${HERMES_HOME:-$HOME/.hermes}
case "$HERMES_HOME" in "~"*) HERMES_HOME="$HOME${HERMES_HOME#\~}";; esac
DATA_DIR=${DATA_DIR:-$DIR/data}
PORT=${PORT:-5190}
TOKEN_FILE="$DATA_DIR/.hermes-hook-token"

# Behind a router the chat wakes up from a request to the router with the chat's Host; otherwise — directly on the chat's port.
if [ -n "${ROUTER_URL:-}" ]; then
  URL="${ROUTER_URL%/}/api/hooks/hermes"
  HOST_HEADER=${PUBLIC_HOST:-}
else
  URL="http://127.0.0.1:$PORT/api/hooks/hermes"
  HOST_HEADER=""
fi

[ -d "$HERMES_HOME" ] || { echo "Hermes not found at $HERMES_HOME. Install Hermes Agent or set HERMES_HOME in .env."; exit 1; }
[ -f "$TOKEN_FILE" ] || { echo "No $TOKEN_FILE. Run the chat at least once (npm start): it will create the token."; exit 1; }

DEST="$HERMES_HOME/plugins/webchat"
mkdir -p "$DEST"
cp "$DIR/hermes-plugin/webchat/plugin.yaml" "$DIR/hermes-plugin/webchat/__init__.py" "$DIR/hermes-plugin/webchat/adapter.py" "$DEST/"
URL="$URL" HOST_HEADER="$HOST_HEADER" TOKEN_FILE="$TOKEN_FILE" DEST="$DEST" node -e '
  const fs = require("fs")
  const cfg = { url: process.env.URL, host: process.env.HOST_HEADER, token_file: process.env.TOKEN_FILE, home: "schedule" }
  fs.writeFileSync(process.env.DEST + "/config.json", JSON.stringify(cfg, null, 2) + "\n", { mode: 0o600 })
'
echo "Plugin copied to $DEST"
echo "  hook: $URL${HOST_HEADER:+ (Host: $HOST_HEADER)}"

HERMES_BIN=${HERMES_BIN:-$(command -v hermes || echo "$HOME/.local/bin/hermes")}
if [ -x "$HERMES_BIN" ]; then
  "$HERMES_BIN" plugins enable webchat
  echo "Done. For the gateway to connect the web chat, restart it while Hermes is idle:"
  echo "  $HERMES_BIN gateway restart"
  echo "Check: $HERMES_BIN send -t webchat:Test \"hello\""
else
  echo "Could not find the hermes command. Enable the plugin manually: hermes plugins enable webchat, then hermes gateway restart."
fi
