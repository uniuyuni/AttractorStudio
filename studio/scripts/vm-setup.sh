#!/bin/bash
# One-time setup of the macOS VM used for GUI checks (run by the person in Terminal).
#
# - installs Tart 2.43.0 into ~/.studio-vm (Apple Virtualization framework;
#   Apple Silicon only), from the release archive, hash-checked
# - downloads a macOS 15 base image once (about 25 GB) and makes a golden copy
#   "studio-gui-base": 4 CPUs, 6 GB memory, an SSH key of its own, cliclick,
#   and a firewall inside the VM that drops all traffic except to the host's
#   private VM network. The VM never mounts any host folder.
# - asks once for the VM's default password ("admin") to install the key.
#
# Usage: scripts/vm-setup.sh
set -euo pipefail
BASE_IMAGE=${BASE_IMAGE:-ghcr.io/cirruslabs/macos-sequoia-base:latest}
GOLD=${GOLD:-studio-gui-base}
DIR="$HOME/.studio-vm"
TART_VERSION=2.43.0
TART_SHA256=5816bc7d7c292bea1255a0f6a394d3765b07fe776ed899cf8e8de4459a2c1411
TART="$DIR/tart-$TART_VERSION/tart.app/Contents/MacOS/tart"
KEY="$DIR/id_ed25519"
SSH_OPTS=(-i "$KEY" -o UserKnownHostsFile="$DIR/known_hosts" -o StrictHostKeyChecking=accept-new -o ConnectTimeout=5)

mkdir -p "$DIR"; chmod 700 "$DIR"
# Tart itself runs on macOS 13+. The Homebrew formula also pulls softnet, which
# needs macOS 26; we do not use softnet (the VM's own firewall closes the
# network), so install the release archive directly and check its hash.
if [ ! -x "$TART" ]; then
  curl -fL -o "$DIR/tart.tar.gz" "https://github.com/openai/tart/releases/download/$TART_VERSION/tart.tar.gz"
  echo "$TART_SHA256  $DIR/tart.tar.gz" | shasum -a 256 -c -
  mkdir -p "$DIR/tart-$TART_VERSION" && tar -xzf "$DIR/tart.tar.gz" -C "$DIR/tart-$TART_VERSION"
  rm -f "$DIR/tart.tar.gz"
fi
"$TART" --version
[ -f "$KEY" ] || ssh-keygen -q -t ed25519 -N '' -f "$KEY" -C studio-vm

if ! "$TART" list --quiet 2>/dev/null | grep -qx "$GOLD"; then
  echo "Downloading $BASE_IMAGE (about 25 GB, once)..."
  "$TART" clone "$BASE_IMAGE" "$GOLD"
fi
"$TART" set "$GOLD" --cpu 4 --memory 6144

"$TART" run --no-graphics "$GOLD" >"$DIR/setup-run.log" 2>&1 &
trap '"$TART" stop "$GOLD" >/dev/null 2>&1 || true' EXIT
IP=""
for _ in $(seq 90); do IP=$("$TART" ip "$GOLD" 2>/dev/null || true); [ -n "$IP" ] && break; sleep 2; done
[ -n "$IP" ] || { echo "VM did not get an address"; exit 1; }
for _ in $(seq 60); do nc -z -G 2 "$IP" 22 2>/dev/null && break; sleep 2; done
echo "VM is up at $IP"

echo 'Installing the SSH key. When asked for a password, type: admin'
ssh-copy-id -i "$KEY.pub" -o UserKnownHostsFile="$DIR/known_hosts" -o StrictHostKeyChecking=accept-new "admin@$IP"

SUBNET="${IP%.*}.0/24"
ssh "${SSH_OPTS[@]}" "admin@$IP" bash -s "$SUBNET" <<'REMOTE'
set -e
SUBNET=$1
export PATH=/opt/homebrew/bin:$PATH
S() { echo admin | sudo -S -p '' "$@"; }
command -v cliclick >/dev/null || brew install cliclick
# Firewall: loopback and the host's VM network only; no DNS through the host.
cat >/tmp/studio.pf <<PF
block drop out all
block drop out quick proto { tcp udp } from any to any port 53
pass out quick on lo0 all
pass out quick inet from any to $SUBNET flags any keep state
pass in quick inet from $SUBNET to any flags any keep state
PF
cat >/tmp/local.studio.pf.plist <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>local.studio.pf</string>
<key>ProgramArguments</key><array><string>/sbin/pfctl</string><string>-E</string><string>-f</string><string>/etc/pf.conf</string></array>
<key>RunAtLoad</key><true/>
</dict></plist>
PL
S cp /tmp/studio.pf /etc/pf.anchors/studio
S cp /tmp/local.studio.pf.plist /Library/LaunchDaemons/local.studio.pf.plist
if ! grep -q 'anchor "studio"' /etc/pf.conf; then
  cp /etc/pf.conf /tmp/pf.conf
  printf '\nanchor "studio"\nload anchor "studio" from "/etc/pf.anchors/studio"\n' >>/tmp/pf.conf
  S cp /tmp/pf.conf /etc/pf.conf
fi
mkdir -p ~/Apps ~/shots
# Last: turning the firewall on. 'flags any' keeps this SSH session alive.
S pfctl -E -f /etc/pf.conf 2>/dev/null || true
echo "cliclick: $(command -v cliclick)"
REMOTE

echo "Golden VM $GOLD is ready. Next: scripts/vm-probe.sh"
