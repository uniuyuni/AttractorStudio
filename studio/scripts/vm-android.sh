#!/bin/bash
# Android builds inside a studio VM: a Java, and the Android SDK copied from the person's own Mac (its licences were
# accepted there; nothing is accepted here). Run by scripts/vm-prepare.sh with the SDK shared read-only meanwhile:
#   SHARE_ANDROID=~/Library/Android/sdk REUSE=1 scripts/vm-prepare.sh studio-dev scripts/vm-android.sh
# The libraries of a project come separately (scripts/vm-gradle-libs.sh).
# Holds: Android SDK and Java 17 for Gradle (`./gradlew`), always offline: only the libraries put in beforehand are there
set -euo pipefail
export PATH=/opt/homebrew/bin:$PATH HOMEBREW_NO_AUTO_UPDATE=1
SRC="/Volumes/My Shared Files/android"; SDK=$HOME/Library/Android/sdk
[ -d "$SRC/platforms" ] && [ -d "$SRC/build-tools" ] || { echo "the Mac's Android SDK is not shared, or has no platforms and build-tools (SHARE_ANDROID=<path to the sdk>)"; exit 1; }

NEED_GB=3; for d in platforms build-tools platform-tools; do NEED_GB=$((NEED_GB + $(du -sg "$SRC/$d" | awk '{print $1}'))); done
FREE_GB=$(df -g / | awk 'NR==2 {print $4}')
echo "== free ${FREE_GB} GB in the VM, needed about ${NEED_GB} GB"
[ "$FREE_GB" -ge "$NEED_GB" ] || { echo "NOT ENOUGH SPACE in the VM's disk; nothing was copied"; exit 1; }
brew list openjdk@17 >/dev/null 2>&1 || brew install openjdk@17
mkdir -p "$SDK"
for d in platforms build-tools platform-tools licenses; do [ ! -d "$SRC/$d" ] || rsync -a "$SRC/$d" "$SDK/"; done

# Programs in the VM are started from a bash login shell, which reads this file (and then not ~/.profile).
[ -f ~/.bash_profile ] || echo '[ ! -f ~/.profile ] || . ~/.profile' >~/.bash_profile
grep -q '# studio android' ~/.bash_profile || cat >>~/.bash_profile <<'EOF'
# studio android
export JAVA_HOME=/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home
export ANDROID_HOME=$HOME/Library/Android/sdk
export PATH=$JAVA_HOME/bin:$ANDROID_HOME/platform-tools:/opt/homebrew/bin:$PATH
EOF
# There is no network when a role builds: say so to Gradle, instead of letting it wait for one.
mkdir -p ~/.gradle/init.d
echo 'if (System.getenv("STUDIO_ONLINE") == null) gradle.startParameter.offline = true' >~/.gradle/init.d/studio-offline.gradle

echo "== self-check"
bash -lc 'java -version && ls "$ANDROID_HOME/platforms"'
AAPT=$(ls "$SDK"/build-tools/*/aapt2 | tail -1)
"$AAPT" version || { echo "SELF-CHECK FAILED: the SDK's build tools do not run here"; exit 1; }
echo "SELF-CHECK OK: Java and the Android build tools run"
