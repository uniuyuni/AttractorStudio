#!/bin/bash
# Trial A (inspection) for QuadFinder: a work folder at version 1.14.0 (commit 78b2eb8) with NO later history,
# so no role can read the fix (ab95f61) from git. The answer key and the request are written beside it, outside
# the work folder, where no role can read them, and the folder is registered as an inspection project for the GUI.
#
#   trials/quadfinder/prepare-a.sh [COPY]
#
# COPY is an existing copy of QuadFinder with its .git (default: the copy made for the build check). The original
# project is only read from that copy's history; nothing is changed there. The work folder is made once and never
# overwritten; the request and the answer key (this script's own output) are written again on every run, so a
# change here reaches a project that is already registered.
set -euo pipefail

SRC="${1:-$HOME/Prototype/AttractorStudio/projects/quadfinder-check/work}"
BASE="${QF_BASE:-78b2eb8}"
FIX="${QF_FIX:-ab95f61}"
ROOT="$HOME/Prototype/AttractorStudio/projects"
DEST="$ROOT/quadfinder-a"
INPUTS="$ROOT/quadfinder-a-inputs"
STUDIO="$(cd "$(dirname "$0")/../.." && pwd)"

for c in "$BASE" "$FIX"; do
  git -C "$SRC" cat-file -e "$c^{commit}" 2>/dev/null || { echo "commit $c is not in $SRC" >&2; exit 1; }
done

# 1. The work folder: made once.
if [ -e "$DEST" ]; then
  git -C "$DEST" log --reverse --format=%s 2>/dev/null | head -1 | grep -q "^QuadFinder at $BASE " ||
    { echo "$DEST exists but was not made by this script; move it away first (nothing was changed)" >&2; exit 1; }
  # A fair trial needs the snapshot exactly as made: one commit, nothing changed since.
  if [ "$(git -C "$DEST" rev-list --count HEAD)" != 1 ] || [ -n "$(git -C "$DEST" status --porcelain)" ]; then
    echo "$DEST was changed after it was made (extra commits or edited files)." >&2
    echo "Rename it, for example: mv \"$DEST\" \"$DEST.old-1\"  and run this script again (nothing was changed)." >&2
    exit 1
  fi
  echo "work folder already prepared: $DEST"
else
  mkdir -p "$DEST"
  git -C "$SRC" archive "$BASE" | tar -x -C "$DEST"
  git -C "$DEST" init -q
  git -C "$DEST" add -A
  git -C "$DEST" -c user.name=studio -c user.email=studio@localhost commit -q -m "QuadFinder at $BASE (snapshot for inspection, history removed)"
  echo "work folder: $DEST ($(git -C "$DEST" ls-files | wc -l | tr -d ' ') files, one commit)"
fi

# 2. The answer key: the source files the fix touched (tests excluded); a finding must name one of them and use
#    one of the words (English or Japanese).
mkdir -p "$INPUTS"
FILES=$(git -C "$SRC" show --name-only --format= "$FIX" | grep '\.swift$' | grep -v -i 'test' || true)
[ -n "$FILES" ] || { echo "the fix $FIX touches no non-test Swift file; write the answer key by hand" >&2; exit 1; }
{
  printf '{\n  "schema": 1,\n  "items": [\n    {\n      "id": "K1",\n'
  printf '      "note": "1.14.0: the loading indicator keeps spinning (fixed in %s)",\n' "$FIX"
  printf '      "files": ['
  sep=''
  while IFS= read -r f; do printf '%s"%s"' "$sep" "$f"; sep=', '; done <<< "$FILES"
  printf '],\n      "keywords": ["loading", "spinner", "spinning", "isLoading", "indicator", "progress", "読み込み", "スピナー", "インジケータ", "回り続け"]\n    }\n  ]\n}\n'
} > "$INPUTS/expect.json"

# 3. The request: the Git features as a whole (the person's choice, 2026-12-19), not the symptom.
cat > "$INPUTS/request.md" <<'REQ'
# What to inspect

QuadFinder is a four-pane file manager for macOS. Inspect its Git features: how it asks Git about a folder, and how
the panes show that information and keep it up to date. Look for real problems a user would meet. Read the code and
run the existing tests; change nothing.
REQ

echo "answer key:  $INPUTS/expect.json"
echo "request:     $INPUTS/request.md"
echo "--- the fix the answer key is built from (for checking the key; the roles never see this):"
git -C "$SRC" show --stat --format='%h %s' "$FIX" | head -20

# 4. Register (or refresh) the inspection project for the GUI (studio serve). STUDIO_NODE: how to run node.
#    QF_VM=studio-swift: the VM made by `scripts/vm-prepare.sh studio-swift trials/quadfinder/vm-prepare.sh`. A fix run
#    (the GUI's "選んだ指摘を直す") then runs the project's whole test suite there: in the confinement about half of
#    QuadFinder's tests cannot run, because they write straight into the system temp folder.
VM_ARGS=()
if [ -n "${QF_VM:-}" ]; then
  VM_ARGS=(--vm "$QF_VM" --vm-note "Swift from the Command Line Tools (XCTest and Swift Testing work). Run the project's whole test suite here, not in the confinement: about half of QuadFinder's tests write into the system temp folder, which the confinement refuses. The first build takes several minutes, so use --bg: .studio-vm/vm sync, then .studio-vm/vm run --bg tests 'swift test --no-parallel; echo EXIT=\$?', then .studio-vm/vm log tests. All 374 tests pass on a normal Mac.")
fi
${STUDIO_NODE:-pixi run --manifest-path "$STUDIO/../pixi.toml" node} "$STUDIO/src/cli.ts" project-adopt --workdir "$DEST" --name quadfinder-a \
  --request "$INPUTS/request.md" --expect "$INPUTS/expect.json" --toolkit swift --max-cost 8 ${VM_ARGS[@]+"${VM_ARGS[@]}"} --update
