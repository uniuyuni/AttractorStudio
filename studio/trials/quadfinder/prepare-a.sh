#!/bin/bash
# Trial A (inspection) for QuadFinder: a work folder at version 1.14.0 (commit 78b2eb8) with NO later history,
# so no role can read the fix (ab95f61) from git. The answer key and the request are written beside it, outside
# the work folder, where no role can read them.
#
#   trials/quadfinder/prepare-a.sh [COPY]
#
# COPY is an existing copy of QuadFinder with its .git (default: the copy made for the build check). The original
# project is only read from that copy's history; nothing is changed there. Refuses to overwrite anything.
set -euo pipefail

SRC="${1:-$HOME/Prototype/AttractorStudio/projects/quadfinder-check/work}"
BASE="${QF_BASE:-78b2eb8}"
FIX="${QF_FIX:-ab95f61}"
ROOT="$HOME/Prototype/AttractorStudio/projects"
DEST="$ROOT/quadfinder-a"
INPUTS="$ROOT/quadfinder-a-inputs"

for c in "$BASE" "$FIX"; do
  git -C "$SRC" cat-file -e "$c^{commit}" 2>/dev/null || { echo "commit $c is not in $SRC" >&2; exit 1; }
done
STUDIO="$(cd "$(dirname "$0")/../.." && pwd)"

# Already prepared by an earlier run of this script: only register it with the GUI (below).
if [ -e "$DEST" ]; then
  git -C "$DEST" log -1 --format=%s 2>/dev/null | grep -q "^QuadFinder at $BASE " && [ -f "$INPUTS/expect.json" ] && [ -f "$INPUTS/request.md" ] ||
    { echo "$DEST exists but was not made by this script; move it away first (nothing was changed)" >&2; exit 1; }
  echo "already prepared: $DEST"
else
[ ! -e "$INPUTS" ] || { echo "$INPUTS already exists; move it away first (nothing was changed)" >&2; exit 1; }
mkdir -p "$DEST" "$INPUTS"
git -C "$SRC" archive "$BASE" | tar -x -C "$DEST"
git -C "$DEST" init -q
git -C "$DEST" add -A
git -C "$DEST" -c user.name=studio -c user.email=studio@localhost commit -q -m "QuadFinder at $BASE (snapshot for inspection, history removed)"

# Source files the fix touched (tests excluded): the finding must name one of them.
FILES=$(git -C "$SRC" show --name-only --format= "$FIX" | grep '\.swift$' | grep -v -i 'test' || true)
[ -n "$FILES" ] || { echo "the fix $FIX touches no non-test Swift file; write the answer key by hand" >&2; exit 1; }
{
  printf '{\n  "schema": 1,\n  "items": [\n    {\n      "id": "K1",\n'
  printf '      "note": "1.14.0: the loading indicator keeps spinning (fixed in %s)",\n' "$FIX"
  printf '      "files": ['
  sep=''
  while IFS= read -r f; do printf '%s"%s"' "$sep" "$f"; sep=', '; done <<< "$FILES"
  printf '],\n      "keywords": ["loading", "spinner", "spinning", "isLoading", "indicator", "progress"]\n    }\n  ]\n}\n'
} > "$INPUTS/expect.json"

cat > "$INPUTS/request.md" <<'EOF'
# What to inspect

QuadFinder is a four-pane file manager for macOS. Inspect how a pane loads and reloads a folder's contents and how
it shows that it is busy, including the Git status lookups that run behind it. Look for real problems a user would
meet. Read the code and run the existing tests; change nothing.
EOF
fi

echo "work folder: $DEST ($(git -C "$DEST" ls-files | wc -l | tr -d ' ') files, one commit)"
echo "answer key:  $INPUTS/expect.json"
echo "request:     $INPUTS/request.md"
echo "--- the fix the answer key is built from (for checking the key; the roles never see this):"
git -C "$SRC" show --stat --format='%h %s' "$FIX" | head -20

# Register it as an inspection project, so it can be started from the GUI (studio serve) with a cost cap.
if [ -f "$ROOT/quadfinder-a-studio-runs/project.json" ]; then
  echo "already registered with the GUI"
else
  # STUDIO_NODE: how to run node (default: through the repository's pixi environment).
  ${STUDIO_NODE:-pixi run --manifest-path "$STUDIO/../pixi.toml" node} "$STUDIO/src/cli.ts" project-adopt --root "$ROOT" --name quadfinder-a \
    --request "$INPUTS/request.md" --expect "$INPUTS/expect.json" --toolkit swift --max-cost 8
fi
