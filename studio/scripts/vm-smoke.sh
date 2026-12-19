#!/bin/bash
# No-model, no-cost check of the whole VM path, the way a role would use it:
# copy an existing app folder, start the broker, and drive the app in a throwaway
# VM through the same helper (.studio-vm/vm) the roles get.
#
# Usage: scripts/vm-smoke.sh VM_NAME APP_DIR OUT_DIR
#   e.g. scripts/vm-smoke.sh studio-gui-color ~/Prototype/AttractorStudio/deliverables/color-enhancer/color-enhancer-claude-baseline ~/Prototype/AttractorStudio/vm-logs/smoke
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
# In a macOS VM, OpenGL is Apple's software renderer, which can refuse the pixel format Kivy
# asks for ("Failed creating OpenGL pixel format"); Metal is paravirtualised. Try: as is,
# without multisampling, and on ANGLE (OpenGL ES over Metal).
step run 'system_profiler SPDisplaysDataType 2>/dev/null | head -20'
APP='f=$(ls samples/*.png samples/*.jpg samples/*.tif* 2>/dev/null | head -1); ~/venv/bin/python app/main.py "$f"'
n=0
for envs in "" "KCFG_GRAPHICS_MULTISAMPLES=0" "KIVY_GL_BACKEND=angle_sdl2" "KIVY_GL_BACKEND=angle_sdl2 KCFG_GRAPHICS_MULTISAMPLES=0"; do
  n=$((n + 1))
  echo "== variant $n: ${envs:-defaults}" | tee -a "$LOG"
  step run --bg "app$n" "${envs:+export $envs; }$APP"
  sleep 12
  step log "app$n" 12
  step shot "app$n-a"
  step ui Python
  step click 512 384
  step key tab
  step shot "app$n-b"
  step kill "app$n"
done
for envs in "KCFG_GRAPHICS_MULTISAMPLES=0" "KIVY_GL_BACKEND=angle_sdl2"; do
  echo "== selftest: $envs" | tee -a "$LOG"
  step run --timeout 300 "export $envs; ~/venv/bin/python app/main.py --selftest selftest-out >selftest.log 2>&1; echo exit \$?; tail -n 8 selftest.log; ls selftest-out | head -20"
done
echo "screenshots: $(ls "$WORK/.studio-vm/shots" 2>/dev/null | tr '\n' ' ')" | tee -a "$LOG"
