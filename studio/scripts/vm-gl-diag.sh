#!/bin/bash
# Why can't Kivy open a window in the macOS VM? (no model, no cost)
# Clones a prepared VM, then in the logged-in GUI session: asks OpenGL for the pixel
# formats Kivy needs, checks Metal, lists Kivy's bundled GL libraries, and tries a
# tiny Kivy app on ANGLE with SDL pointed at those libraries. Deletes the clone.
#
# Usage: scripts/vm-gl-diag.sh OUT_DIR [VM_NAME (default studio-gui-color)]
set -uo pipefail
OUT=${1:?OUT_DIR}; GOLD=${2:-studio-gui-color}
HERE=$(cd "$(dirname "$0")" && pwd)
DIR="$HOME/.studio-vm"
TART="$DIR/tart-2.43.0/tart.app/Contents/MacOS/tart"
SSH_OPTS=(-i "$DIR/id_ed25519" -o UserKnownHostsFile=/dev/null -o StrictHostKeyChecking=no -o LogLevel=ERROR -o ConnectTimeout=5)
VM="tmp-studio-gldiag-$(date +%s)"
mkdir -p "$OUT"; LOG="$OUT/gl-diag.log"; : >"$LOG"
say() { echo "$*" | tee -a "$LOG"; }

"$TART" clone "$GOLD" "$VM" || { say "clone failed"; exit 1; }
"$TART" run --no-graphics "$VM" >"$OUT/gl-diag-run.log" 2>&1 &
trap '"$TART" stop "$VM" >/dev/null 2>&1; "$TART" delete "$VM" >/dev/null 2>&1' EXIT
IP=""
for _ in $(seq 90); do IP=$("$TART" ip "$VM" 2>/dev/null || true); [ -n "$IP" ] && break; sleep 2; done
for _ in $(seq 60); do nc -z -G 2 "$IP" 22 2>/dev/null && break; sleep 2; done
sleep 5
say "VM $GOLD up at $IP"
scp "${SSH_OPTS[@]}" "$HERE/vm-gl-check.py" "admin@$IP:gl-check.py" >>"$LOG" 2>&1
cat >"$OUT/kivy-hello.py" <<'EOF'
from kivy.app import App
from kivy.clock import Clock
from kivy.uix.label import Label
class Hello(App):
    def build(self):
        Clock.schedule_once(lambda dt: self.stop(), 4)
        return Label(text="hello from the VM")
Hello().run()
print("KIVY WINDOW OK")
EOF
scp "${SSH_OPTS[@]}" "$OUT/kivy-hello.py" "admin@$IP:kivy-hello.py" >>"$LOG" 2>&1
# Run in the GUI session (as the broker does), with a 60 s limit.
gui() { # $1 label, $2 command
  say "== $1"
  ssh "${SSH_OPTS[@]}" "admin@$IP" "echo admin | sudo -S -p '' launchctl asuser \$(id -u) sudo -u \$(whoami) bash -lc $(printf %q "perl -e 'alarm 60; exec @ARGV' bash -c $(printf %q "$2")")" 2>&1 | tail -n 40 | tee -a "$LOG"
}
gui "OpenGL pixel formats and Metal" '~/venv/bin/python ~/gl-check.py'
gui "GPU (system_profiler)" 'system_profiler SPDisplaysDataType 2>&1 | head -25'
gui "Kivy version and bundled GL libraries" '~/venv/bin/python -c "import kivy; print(kivy.__version__, kivy.__file__)"; find ~/venv/lib/python3.11/site-packages -maxdepth 4 \( -iname "*egl*" -o -iname "*gles*" -o -iname "*angle*" \) 2>/dev/null | head -20'
EGL=$(ssh "${SSH_OPTS[@]}" "admin@$IP" 'find ~/venv/lib/python3.11/site-packages -iname "libEGL*.dylib" 2>/dev/null | head -1')
GLES=$(ssh "${SSH_OPTS[@]}" "admin@$IP" 'find ~/venv/lib/python3.11/site-packages -iname "libGLESv2*.dylib" 2>/dev/null | head -1')
say "found EGL=${EGL:-none} GLES=${GLES:-none}"
gui "Kivy defaults" 'cd ~ && KIVY_LOG_LEVEL=debug ~/venv/bin/python kivy-hello.py 2>&1 | grep -v "^\[DEBUG  \] \[Factory" | tail -n 15'
gui "Kivy on ANGLE, SDL pointed at the bundled libraries" "cd ~ && KIVY_GL_BACKEND=angle_sdl2 SDL_VIDEO_EGL_DRIVER='$EGL' SDL_VIDEO_GL_DRIVER='$GLES' KIVY_LOG_LEVEL=debug ~/venv/bin/python kivy-hello.py 2>&1 | grep -v '^\[DEBUG  \] \[Factory' | tail -n 15"
gui "Kivy on ANGLE, also forcing SDL's EGL path" "cd ~ && KIVY_GL_BACKEND=angle_sdl2 SDL_OPENGL_ES_DRIVER=1 SDL_VIDEO_EGL_DRIVER='$EGL' SDL_VIDEO_GL_DRIVER='$GLES' KIVY_LOG_LEVEL=debug ~/venv/bin/python kivy-hello.py 2>&1 | grep -v '^\[DEBUG  \] \[Factory' | tail -n 15"
say "done; full log: $LOG"
