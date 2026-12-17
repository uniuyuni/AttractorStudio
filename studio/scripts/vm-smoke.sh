#!/bin/bash
# No-model, no-cost check of the whole VM path, the way a role would use it:
# copy an existing app folder, start the broker, and drive the app in a throwaway
# VM through the same helper (.studio-vm/vm) the roles get.
#
# Usage: scripts/vm-smoke.sh VM_NAME APP_DIR OUT_DIR
#   e.g. scripts/vm-smoke.sh studio-gui-color ~/Prototype/color-enhancer-claude-baseline ~/Prototype/vm-smoke
# APP_DIR is copied (without .venv and .git), never changed.
set -uo pipefail
VM_NAME=${1:?VM_NAME}; APP=${2:?APP_DIR}; OUT=${3:?OUT_DIR}
HERE=$(cd "$(dirname "$0")/.." && pwd)
mkdir -p "$OUT"; OUT=$(cd "$OUT" && pwd -P)
WORK="$OUT/work"
rm -rf "$WORK/.studio-vm"
# A broker left over from an earlier try would answer with its own, deleted VM.
pkill -f 'src/cli.ts vm-broker' 2>/dev/null && sleep 2
rsync -a --exclude .venv --exclude .git "$APP/" "$WORK/"
LOG="$OUT/smoke.log"; : >"$LOG"

# Start node itself (not through pixi) so that stopping it at the end really stops the broker and its VM.
NODE=$(cd "$HERE" && pixi run --manifest-path ../pixi.toml bash -c 'command -v node')
(cd "$HERE" && exec "$NODE" src/cli.ts vm-broker --workdir "$WORK" --golden "$VM_NAME") >"$OUT/broker.log" 2>&1 &
BROKER=$!
TART="$HOME/.studio-vm/tart-2.43.0/tart.app/Contents/MacOS/tart"
cleanup() {
  kill -INT $BROKER 2>/dev/null; for _ in $(seq 30); do kill -0 $BROKER 2>/dev/null || break; sleep 1; done; kill -9 $BROKER 2>/dev/null
  # Fallback: throwaway copies the broker may have left behind (never the prepared VMs).
  for v in $("$TART" list --quiet 2>/dev/null | grep '^tmp-studio-'); do "$TART" stop "$v" >/dev/null 2>&1; "$TART" delete "$v" >/dev/null 2>&1; done
}
trap cleanup EXIT
for _ in $(seq 60); do [ -x "$WORK/.studio-vm/vm" ] && break; sleep 1; done

step() { echo "\$ vm $*" | tee -a "$LOG"; "$WORK/.studio-vm/vm" "$@" 2>&1 | tail -n 40 | tee -a "$LOG"; echo "[exit ${PIPESTATUS[0]}]" | tee -a "$LOG"; }
step ping
step sync
step run 'ls; ls samples | head'
step run --timeout 300 '~/venv/bin/python -m pytest -q tests 2>&1 | tail -n 15'
step run --bg app 'f=$(ls samples/*.png samples/*.jpg samples/*.tif* 2>/dev/null | head -1); ~/venv/bin/python app/main.py "$f"'
sleep 15
step log app 30
step shot app-1
step ui Python
step click 512 384
step key tab
step shot app-2
step kill app
step run --timeout 300 '~/venv/bin/python app/main.py --selftest selftest-out >/dev/null 2>&1; echo exit $?; ls selftest-out | head -20'
echo "screenshots: $(ls "$WORK/.studio-vm/shots" 2>/dev/null | tr '\n' ' ')" | tee -a "$LOG"
