#!/bin/bash
# Start the GUI (studio serve) when you log in, and restart it if it stops. Run once in Terminal; no model, no cost.
#   scripts/install-login-item.sh            install (or update) and start it now
#   scripts/install-login-item.sh remove     stop it and remove the login item
# It runs with the same node you use now (`command -v node`), on 127.0.0.1:8787 only. Log: ~/Library/Logs/attractorstudio-serve.log
set -euo pipefail
LABEL=com.attractorstudio.serve
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
if [ "${1:-}" = remove ]; then
  launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
  rm -f "$PLIST"; echo "removed $LABEL"; exit 0
fi
STUDIO="$(cd "$(dirname "$0")/.." && pwd)"
NODE="$(command -v node)" || { echo "node is not on PATH"; exit 1; }
mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
cat >"$PLIST" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>$NODE</string><string>$STUDIO/src/cli.ts</string><string>serve</string></array>
  <key>WorkingDirectory</key><string>$STUDIO</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$HOME/Library/Logs/attractorstudio-serve.log</string>
  <key>StandardErrorPath</key><string>$HOME/Library/Logs/attractorstudio-serve.log</string>
</dict></plist>
PL
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
echo "installed $LABEL: http://127.0.0.1:8787/  (after a git pull: launchctl kickstart -k gui/$(id -u)/$LABEL)"
