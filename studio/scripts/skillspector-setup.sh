#!/bin/bash
# Installs NVIDIA SkillSpector (Apache-2.0) into a folder of its own, DIR, for the check of skills (src/skillScan.ts).
# The version and every library it needs are pinned by hash in config/skillspector.lock.txt, and only ready-made
# packages are taken, so nothing of them runs while they are installed. Delete DIR to take it out again.
# To update: change the version, then
#   uv pip compile - --universal --python-version 3.12 --generate-hashes --no-header -o config/skillspector.lock.txt <<< skillspector==X
set -euo pipefail
DIR="$1"
LOCK="$(cd "$(dirname "$0")/.." && pwd)/config/skillspector.lock.txt"
mkdir -p "$DIR"
NEW="$DIR/venv.new"
rm -rf "$NEW"
fits() { "$1" -c 'import sys, venv, ensurepip; sys.exit(sys.version_info[:2] not in ((3, 12), (3, 13)))' >/dev/null 2>&1; }
PY=""
for p in python3.13 python3.12 python3; do
  if command -v "$p" >/dev/null && fits "$p"; then PY="$(command -v "$p")"; break; fi
done
if [ -z "$PY" ] && command -v uv >/dev/null; then
  echo "Python 3.13 を、専用のフォルダに用意します（uv）"
  UV_PYTHON_INSTALL_DIR="$DIR/python" uv python install --no-bin 3.13
  PY="$(UV_PYTHON_INSTALL_DIR="$DIR/python" uv python find --managed-python 3.13)"
elif [ -z "$PY" ] && command -v pixi >/dev/null; then
  echo "Python 3.13 を、専用のフォルダに用意します（pixi）"
  [ -f "$DIR/py/pixi.toml" ] || pixi init "$DIR/py"
  pixi add --manifest-path "$DIR/py/pixi.toml" "python=3.13" pip
  PY="$DIR/py/.pixi/envs/default/bin/python3"
fi
[ -n "$PY" ] || { echo "SETUP FAILED: Python 3.12 か 3.13（または uv か pixi）が必要です"; exit 1; }
echo "SkillSpector と必要な部品を入れます（約 260MB）"
"$PY" -m venv "$NEW"
"$NEW/bin/python" -m pip install --quiet --disable-pip-version-check --no-cache-dir --only-binary :all: --require-hashes -r "$LOCK"
rm -rf "$DIR/venv"
mv "$NEW" "$DIR/venv"
"$DIR/venv/bin/python" -I -c 'from skillspector.cli_entry import app; app()' --version
echo "SETUP OK"
