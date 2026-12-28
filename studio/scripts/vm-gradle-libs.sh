#!/bin/bash
# The libraries of one Android project, into the studio VM (which has no network when a role builds in it).
# Run by scripts/vm-prepare.sh, network open only meanwhile, with the project shared read-only:
#   SHARE_PROJECT=<project folder> REUSE=1 scripts/vm-prepare.sh studio-dev scripts/vm-gradle-libs.sh
# Run it again after the project's libraries, Gradle or Android plugin change. Other projects' libraries stay.
# This runs the project's own build scripts with a network, but in the VM, on a copy without its .git folder.
# Holds: the libraries of the Android project it was prepared for, under `~/.gradle`
set -euo pipefail
SRC="/Volumes/My Shared Files/project"; D=$HOME/gradle-libs
[ -f "$SRC/gradlew" ] || { echo "no gradlew in the shared project (SHARE_PROJECT=<project folder>)"; exit 1; }
[ -f ~/.gradle/init.d/studio-offline.gradle ] || { echo "this VM has no Android tools yet; run scripts/vm-android.sh in it first"; exit 1; }
rm -rf "$D"; mkdir -p "$D"; trap 'rm -rf "$D"' EXIT
rsync -a --exclude .git --exclude .gradle --exclude '.studio-*' --exclude local.properties "$SRC/" "$D/"
cd "$D"; chmod +x gradlew
g() { bash -lc 'cd ~/gradle-libs && ./gradlew --no-daemon --console=plain "$@"' gradlew "$@"; }

echo "== fetching what the build, the tests and lint use"
STUDIO_ONLINE=1 g assembleDebug
# Each on its own: a project may lack one of these, and failing tests still fetch their libraries.
for t in assembleDebugAndroidTest testDebugUnitTest lintDebug; do STUDIO_ONLINE=1 g --continue "$t" || echo "($t did not pass; going on)"; done

echo "== self-check: the same build with the firewall up, as a role has it"
S() { echo admin | sudo -S -p '' "$@"; }
S pfctl -f /etc/pf.conf 2>/dev/null; S pfctl -e 2>/dev/null || true
if curl -sS -m 6 https://example.com -o /dev/null 2>/dev/null; then echo "SELF-CHECK FAILED: the firewall did not close the network"; exit 1; fi
g clean assembleDebug || { echo "SELF-CHECK FAILED: the project does not build offline"; exit 1; }
S pfctl -d 2>/dev/null || true # a script after this one may need the network; vm-prepare.sh closes it at the end
echo "SELF-CHECK OK: the project builds offline"
