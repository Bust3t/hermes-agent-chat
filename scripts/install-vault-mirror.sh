#!/bin/sh
# macOS only. Installs a launchd agent that mirrors Hermes' Obsidian vault (iCloud Drive) into data/vault.
# Needed because macOS does not let the chat process, when run as a service, into iCloud Drive. The agent starts through
# osascript, like the Hermes gateway: that is how macOS lets it in.
# The vault is VAULT_PATH from the chat .env (DATA_DIR is where the copy goes). Re-running updates the agent.
# To remove:
#   launchctl bootout gui/$(id -u)/com.hermes-chat.vault-mirror
#   rm ~/Library/LaunchAgents/com.hermes-chat.vault-mirror.plist
set -eu
DIR=$(cd "$(dirname "$0")/.." && pwd)
if [ -f "$DIR/.env" ]; then set -a; . "$DIR/.env"; set +a; fi
[ -n "${VAULT_PATH:-}" ] || { echo "Set VAULT_PATH in the chat .env: the path to the Obsidian vault."; exit 1; }
LABEL=com.hermes-chat.vault-mirror
NODE=${NODE:-$(command -v node)}
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG="$HOME/Library/Logs/chat-vault-mirror.log"
CMD="exec '$NODE' --env-file-if-exists='$DIR/.env' '$DIR/scripts/vault-mirror.mjs' >> '$LOG' 2>&1"
JS="ObjC.import(\"stdlib\"); const status=\$.system(\"$CMD\"); \$.exit(status === -1 ? 1 : (status >> 8) & 255);"

cat > "$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>/usr/bin/osascript</string>
    <string>-l</string>
    <string>JavaScript</string>
    <string>-e</string>
    <string>$(printf '%s' "$JS" | sed 's/&/\&amp;/g; s/</\&lt;/g; s/>/\&gt;/g')</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>15</integer>
  <key>StandardOutPath</key><string>$LOG</string>
  <key>StandardErrorPath</key><string>$LOG</string>
</dict>
</plist>
PLIST

launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
echo "Installed $LABEL. Log: $LOG"
