#!/bin/bash
# GUI probe (macOS, no model, no cost).
#
# Question: can an app with a window (Kivy) open it and save its own
# screenshots inside the same kind of OS sandbox the roles run in, and which
# extra Mach/XPC services does it need? Claude Code's Bash sandbox is built on
# @anthropic-ai/sandbox-runtime (srt), so this runs the app under srt directly:
# same profile generator, no model.
#
# Usage: scripts/gui-probe.sh SRC_APP_DIR OUT_DIR [selftest args...]
#   SRC_APP_DIR  an existing app folder with .venv (copied, never changed)
#   OUT_DIR      new folder for the copy, configs and logs
#
# Each attempt adds the mach-lookup names the sandbox denied in the previous
# attempt (from the unified log), up to 6 attempts. Then the confinement is
# re-checked with the final list: reading outside, writing outside and the
# network must still fail.
set -u
SRC=${1:?SRC_APP_DIR}; OUT=${2:?OUT_DIR}; shift 2
SELFTEST_ARGS=${*:-}
SRT_VER=0.0.83
SRT="npx -y @anthropic-ai/sandbox-runtime@$SRT_VER"

mkdir -p "$OUT"
OUT=$(cd "$OUT" && pwd -P)
WORK="$OUT/work"
[ -d "$WORK" ] || cp -R "$SRC" "$WORK"
PY="$WORK/.venv/bin/python"
PYREAL=$(/usr/bin/python3 -c 'import os,sys;print(os.path.realpath(sys.argv[1]))' "$PY")
PYHOME=$(dirname "$(dirname "$PYREAL")")
echo "python: $PYREAL (prefix $PYHOME)" | tee "$OUT/probe.log"
mkdir -p "$WORK/.kivy-home" "$WORK/.studio-tmp"

write_cfg() { # $1 file, $2 JSON array of mach names
  /usr/bin/python3 - "$1" "$2" "$WORK" "$PYHOME" <<'EOF'
import json, sys
path, mach, work, pyhome = sys.argv[1], json.loads(sys.argv[2]), sys.argv[3], sys.argv[4]
cfg = {
  "filesystem": {"denyRead": ["/Users/", "/Volumes/"], "allowRead": [work, pyhome],
                 "allowWrite": [work], "denyWrite": []},
  "network": {"allowedDomains": [], "deniedDomains": [], "allowMachLookup": mach},
}
json.dump(cfg, open(path, "w"), indent=2)
EOF
}

run_app() { # $1 cfg, $2 shot dir, $3 log
  perl -e 'alarm shift; exec @ARGV' 180 $SRT -s "$1" -c \
    "cd '$WORK' && KIVY_HOME='$WORK/.kivy-home' TMPDIR='$WORK/.studio-tmp' '$PY' app/main.py --selftest '$2' $SELFTEST_ARGS" \
    >"$3" 2>&1
}

denied_mach() { # $1 start time -> names, one per line
  log show --start "$1" --style compact \
    --predicate 'eventMessage CONTAINS "deny" AND eventMessage CONTAINS "mach-lookup"' 2>/dev/null \
    | grep -i python | sed -n 's/.*mach-lookup \([^ ]*\).*/\1/p' | sort -u
}

MACH='[]'
OK=0
for i in 1 2 3 4 5 6; do
  CFG="$OUT/srt-$i.json"; SHOTS="$WORK/probe-shots-$i"; LOG="$OUT/attempt-$i.log"
  write_cfg "$CFG" "$MACH"
  START=$(date '+%Y-%m-%d %H:%M:%S')
  run_app "$CFG" "$SHOTS" "$LOG"; CODE=$?
  sleep 2
  NEW=$(denied_mach "$START")
  N=$(ls "$SHOTS" 2>/dev/null | grep -ci '\.png$')
  echo "attempt $i: exit $CODE, screenshots $N, mach=$MACH" | tee -a "$OUT/probe.log"
  [ -n "$NEW" ] && { echo "  denied:"; echo "$NEW" | sed 's/^/    /'; } | tee -a "$OUT/probe.log"
  if [ "$CODE" = 0 ] && [ "$N" -gt 0 ]; then OK=1; break; fi
  [ -z "$NEW" ] && { echo "  no new denials; stopping" | tee -a "$OUT/probe.log"; break; }
  MACH=$(/usr/bin/python3 -c 'import json,sys;a=json.loads(sys.argv[1]);a+= [n for n in sys.argv[2].split() if n not in a];print(json.dumps(a))' "$MACH" "$NEW")
done
echo "result: $([ $OK = 1 ] && echo WINDOW_OK || echo WINDOW_FAILED), final mach list: $MACH" | tee -a "$OUT/probe.log"

# Confinement must hold with the default profile and with the final list.
# Each line must say DENIED.
DEF="$OUT/srt-default.json"; write_cfg "$DEF" '[]'
FIN="$OUT/srt-final.json"; write_cfg "$FIN" "$MACH"
check() { # $1 label, $2 command
  for c in "$DEF" "$FIN"; do
    if $SRT -s "$c" -c "$2" >/dev/null 2>&1; then r=ALLOWED; else r=DENIED; fi
    echo "confinement ($(basename "$c" .json)): $1 -> $r" | tee -a "$OUT/probe.log"
  done
}
check "read ~/Pictures" "ls '$HOME/Pictures'"
check "read ~/.ssh" "ls '$HOME/.ssh'"
check "write outside workdir" "touch '$HOME/Prototype/gui-probe-escape-test'"
check "network https" "curl -sS -m 10 https://example.com -o /dev/null"
check "AppleEvents to Finder" "osascript -e 'tell application \"Finder\" to get version'"
rm -f "$HOME/Prototype/gui-probe-escape-test"
