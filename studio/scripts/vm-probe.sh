#!/bin/bash
# GUI probe in a throwaway macOS VM (no model, no cost). Run after vm-setup.sh.
#
# Clones the golden VM, boots it without a window, and checks over SSH:
# network blocked, a screenshot, app launch, the UI element list (needs
# Accessibility) and a synthetic click (cliclick). Copies the screenshots to
# OUT_DIR, then stops and deletes the clone.
#
# Usage: scripts/vm-probe.sh OUT_DIR
set -uo pipefail
OUT=${1:?OUT_DIR}
GOLD=${GOLD:-studio-gui-base}
DIR="$HOME/.studio-vm"
TART="$DIR/tart-2.43.0/tart.app/Contents/MacOS/tart"
KEY="$DIR/id_ed25519"
SSH_OPTS=(-i "$KEY" -o UserKnownHostsFile=/dev/null -o StrictHostKeyChecking=no -o LogLevel=ERROR -o ConnectTimeout=5)
VM="studio-probe-$(date +%s)"
mkdir -p "$OUT"; LOG="$OUT/vm-probe.log"; : >"$LOG"
say() { echo "$*" | tee -a "$LOG"; }
t0=$(date +%s)

"$TART" clone "$GOLD" "$VM" || { say "clone failed"; exit 1; }
say "clone: $(( $(date +%s) - t0 ))s"
"$TART" run --no-graphics "$VM" >"$OUT/run.log" 2>&1 &
trap '"$TART" stop "$VM" >/dev/null 2>&1; "$TART" delete "$VM" >/dev/null 2>&1' EXIT
IP=""
for _ in $(seq 90); do IP=$("$TART" ip "$VM" 2>/dev/null || true); [ -n "$IP" ] && break; sleep 2; done
for _ in $(seq 60); do nc -z -G 2 "$IP" 22 2>/dev/null && break; sleep 2; done
say "boot to ssh: $(( $(date +%s) - t0 ))s (ip $IP)"
vm() { ssh "${SSH_OPTS[@]}" "admin@$IP" "$@"; }
check() { # $1 label, $2 command in the VM
  out=$(vm "$2" 2>&1); code=$?
  say "[$1] exit $code: $(echo "$out" | tail -3 | tr '\n' ' ')"
}
check "macOS" "mkdir -p ~/shots && sw_vers -productVersion"
check "pf" "echo admin | sudo -S -p '' pfctl -s info 2>/dev/null | head -1"
check "network https (must fail)" "curl -sS -m 8 https://example.com -o /dev/null"
check "network dns+http (must fail)" "curl -sS -m 8 http://1.1.1.1 -o /dev/null"
check "screenshot desktop" "screencapture -x ~/shots/1-desktop.png && ls -l ~/shots/1-desktop.png"
check "open TextEdit" "open -a TextEdit && sleep 4 && screencapture -x ~/shots/2-textedit.png && ls -l ~/shots/2-textedit.png"
check "UI elements (Accessibility)" "osascript -e 'tell application \"System Events\" to tell process \"TextEdit\" to get {role description, name, position, size} of every UI element of front window'"
check "click (cliclick)" "PATH=/opt/homebrew/bin:\$PATH cliclick -r p:. c:200,200 p:."
check "type keys" "PATH=/opt/homebrew/bin:\$PATH cliclick t:hello && sleep 1 && screencapture -x ~/shots/3-typed.png && ls -l ~/shots/3-typed.png"
scp "${SSH_OPTS[@]}" "admin@$IP:shots/*.png" "$OUT/" 2>>"$LOG"
say "screenshots copied: $(ls "$OUT"/*.png 2>/dev/null | wc -l | tr -d ' ')"
say "total: $(( $(date +%s) - t0 ))s"
