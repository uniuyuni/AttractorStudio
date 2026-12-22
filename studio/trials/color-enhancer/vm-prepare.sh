#!/bin/bash
# Runtime for the color-enhancer prototype inside the project's VM (run by scripts/vm-prepare.sh).
# Result: Python 3.11 at ~/venv/bin/python with Kivy, NumPy, SciPy, Numba, Pillow and pytest.
#
# Kivy is rebuilt from its own source with one line removed. Its SDL2 window always asks
# for a hardware-accelerated OpenGL pixel format (SDL_GL_ACCELERATED_VISUAL=1), and a macOS
# VM only has Apple's software renderer (OpenGL 2.1), so the stock wheel can't open a
# window there. Without that line SDL takes what the machine offers. This build lives
# only in this VM; the app's own code and the person's Mac are untouched.
# Holds: Python 3.11 at `~/venv/bin/python` with Kivy, NumPy, SciPy, Numba, Pillow and pytest
set -euo pipefail
export PATH=/opt/homebrew/bin:$PATH HOMEBREW_NO_AUTO_UPDATE=1

# A compiler is needed for the Kivy build: install the Command Line Tools headlessly if missing.
if ! xcode-select -p >/dev/null 2>&1; then
  echo "== installing the Command Line Tools"
  touch /tmp/.com.apple.dt.CommandLineTools.installondemand.in-progress
  label=$(softwareupdate -l 2>/dev/null | sed -n 's/^\* Label: \(Command Line Tools.*\)$/\1/p' | sort -V | tail -1)
  [ -n "$label" ] || { echo "no Command Line Tools in softwareupdate"; exit 1; }
  echo admin | sudo -S -p '' softwareupdate -i "$label" --verbose
  rm -f /tmp/.com.apple.dt.CommandLineTools.installondemand.in-progress
fi

brew install python@3.11 pkg-config sdl2 sdl2_image sdl2_ttf sdl2_mixer
/opt/homebrew/bin/python3.11 -m venv ~/venv
~/venv/bin/pip install --upgrade pip
~/venv/bin/pip install "kivy[base]" numpy scipy numba pillow pytest

KV=$(~/venv/bin/pip show kivy | awk '/^Version:/{print $2}')
echo "== rebuilding Kivy $KV without the accelerated-only request"
rm -rf ~/kivy-src && mkdir ~/kivy-src && cd ~/kivy-src
~/venv/bin/pip download --no-binary :all: --no-deps "kivy==$KV" -d .
# The archive's top folder may be "Kivy-…" or "kivy-…": unpack into a folder of our own.
mkdir src && tar xzf kivy-*.tar.gz -C src --strip-components=1
SRC=src
~/venv/bin/python - "$SRC/kivy/core/window/_window_sdl2.pyx" <<'EOF'
import sys
p = sys.argv[1]
s = open(p).read()
line = "SDL_GL_SetAttribute(SDL_GL_ACCELERATED_VISUAL, 1)"
assert s.count(line) == 1, f"expected the line once in {p}"
open(p, "w").write(s.replace(line, "pass  # studio VM: let SDL take the software renderer"))
print("patched", p)
EOF
# Kivy finds Homebrew's SDL2 through pkg-config and silently builds without SDL2 if that
# fails, so check first and force SDL2 on (a missing piece then stops the build loudly).
# Keg-only formulas (e.g. readline, needed by SDL2_mixer -> fluidsynth) keep their .pc files
# under /opt/homebrew/opt/*/lib/pkgconfig, outside pkg-config's default search path.
PKG_CONFIG_PATH=/opt/homebrew/lib/pkgconfig:/opt/homebrew/share/pkgconfig
for d in /opt/homebrew/opt/*/lib/pkgconfig; do [ -d "$d" ] && PKG_CONFIG_PATH="$PKG_CONFIG_PATH:$d"; done
export PKG_CONFIG_PATH
echo "== pkg-config: $(command -v pkg-config)"
for m in sdl2 SDL2_ttf SDL2_image SDL2_mixer; do echo "$m $(pkg-config --modversion "$m" 2>&1)"; done
pkg-config --libs --cflags sdl2 SDL2_ttf SDL2_image SDL2_mixer || { echo "pkg-config can't find SDL2"; ls /opt/homebrew/lib/pkgconfig | grep -i sdl; exit 1; }
if ! USE_OSX_FRAMEWORKS=0 USE_SDL2=1 ~/venv/bin/pip install -v --no-deps --force-reinstall "./$SRC/" >~/kivy-build.log 2>&1; then
  grep -n -i -E "sdl2|pkg-config|error" ~/kivy-build.log | tail -n 40; echo "Kivy build failed (log ~/kivy-build.log in the VM)"; exit 1
fi
grep -i -E "SDL2 found|Activate SDL2|sdl2 frameworks|fallback on pkg-config|Environ change" ~/kivy-build.log | head
~/venv/bin/python -c "import kivy.core.window._window_sdl2" || { echo "the rebuilt Kivy has no SDL2 window"; exit 1; }
cd ~ && rm -rf ~/kivy-src

~/venv/bin/python -c "import kivy, numpy, scipy, numba, PIL, pytest; print('runtime ok: kivy', kivy.__version__, 'numpy', numpy.__version__)"

# Can Kivy open a window now? Run a tiny app in the logged-in GUI session.
cat >~/kivy-hello.py <<'EOF'
from kivy.app import App
from kivy.clock import Clock
from kivy.uix.label import Label
class Hello(App):
    def build(self):
        Clock.schedule_once(lambda dt: self.stop(), 3)
        return Label(text="hello from the VM")
Hello().run()
print("KIVY WINDOW OK")
EOF
out=$(echo admin | sudo -S -p '' launchctl asuser "$(id -u)" sudo -u "$(whoami)" ~/venv/bin/python ~/kivy-hello.py 2>&1 || true)
rm -f ~/kivy-hello.py
echo "$out" | grep -E "GL\] (Backend|OpenGL version|OpenGL renderer)|CRITICAL|KIVY WINDOW OK" || true
echo "$out" | grep -q "KIVY WINDOW OK" || { echo "Kivy still can't open a window"; echo "$out" | tail -n 20; exit 1; }
