#!/bin/bash
# Make a project's VM: a copy of the golden GUI VM with the project's runtime installed
# (run by the person in Terminal; no model, no cost).
#
# The network is opened only while PREP_SCRIPT runs inside the VM, then closed
# again and checked. The roles later get throwaway copies of NAME, which have no
# network, so everything the app needs must be installed here.
#
# Usage: [REPLACE=1|REUSE=1] [SHARE=HOST_DIR] scripts/vm-prepare.sh NAME PREP_SCRIPT [LOG_DIR]   (LOG_DIR default ~/Prototype/AttractorStudio/vm-logs;
#   REPLACE=1 deletes an existing VM of that name first; REUSE=1 reruns the script in it)
#   e.g. scripts/vm-prepare.sh studio-gui-color trials/color-enhancer/vm-prepare.sh
set -euo pipefail
NAME=${1:?NAME}; PREP=${2:?PREP_SCRIPT}
LOGDIR=${3:-$HOME/Prototype/AttractorStudio/vm-logs}
GOLD=${GOLD:-studio-gui-base}
DIR="$HOME/.studio-vm"
TART="$DIR/tart-2.43.0/tart.app/Contents/MacOS/tart"
KEY="$DIR/id_ed25519"
SSH_OPTS=(-i "$KEY" -o UserKnownHostsFile=/dev/null -o StrictHostKeyChecking=no -o LogLevel=ERROR -o ConnectTimeout=5 -o BatchMode=yes)
[ -x "$TART" ] || { echo "run scripts/vm-setup.sh first"; exit 1; }
[ -f "$PREP" ] || { echo "no such file: $PREP"; exit 1; }
mkdir -p "$LOGDIR"
exec > >(tee "$LOGDIR/prepare-$NAME.log") 2>&1

if "$TART" list --quiet 2>/dev/null | grep -qx "$NAME"; then
  if [ "${REPLACE:-0}" = 1 ]; then echo "replacing $NAME"; "$TART" delete "$NAME"; "$TART" clone "$GOLD" "$NAME"
  elif [ "${REUSE:-0}" = 1 ]; then echo "running the install script again in the existing $NAME"
  else echo "$NAME already exists. To make it again: REPLACE=1 $0 $*  (or REUSE=1 to rerun the script in it)"; exit 1; fi
else
  "$TART" clone "$GOLD" "$NAME"
fi
# SHARE=PATH: lend the VM one host folder, read-only, only for this install (seen in the VM at "/Volumes/My Shared Files/host").
# The roles later get copies of NAME, which are started without it.
"$TART" run --no-graphics ${SHARE:+--dir="host:$SHARE:ro"} "$NAME" >>"$DIR/prepare-run.log" 2>&1 &
trap '"$TART" stop "$NAME" >/dev/null 2>&1 || true' EXIT
IP=""
for _ in $(seq 90); do IP=$("$TART" ip "$NAME" 2>/dev/null || true); [ -n "$IP" ] && break; sleep 2; done
for _ in $(seq 60); do ssh "${SSH_OPTS[@]}" "admin@$IP" true 2>/dev/null && break; sleep 2; done
echo "VM $NAME is up at $IP"
vm() { ssh "${SSH_OPTS[@]}" "admin@$IP" "$@"; }

echo "== opening the network for the install"
# The firewall is switched on by a boot-time job that may run after SSH is already up:
# wait for it, so that it doesn't close the network again in the middle of the install.
for _ in $(seq 60); do
  vm "echo admin | sudo -S -p '' pfctl -s info 2>/dev/null | grep -q 'Status: Enabled'" && break; sleep 2
done
vm "echo admin | sudo -S -p '' pfctl -d" || true
vm 'curl -sS -m 10 https://pypi.org -o /dev/null' || { echo "the network did not open; stopping"; exit 1; }
echo "network: open"
scp "${SSH_OPTS[@]}" "$PREP" "admin@$IP:prepare.sh"
echo "== running $(basename "$PREP") in the VM"
set +e
vm 'bash -l ~/prepare.sh'; PREP_CODE=$?
set -e
echo "== closing the network"
vm "echo admin | sudo -S -p '' pfctl -f /etc/pf.conf 2>/dev/null; echo admin | sudo -S -p '' pfctl -e 2>/dev/null; rm -f ~/prepare.sh" || true
vm 'if curl -sS -m 6 https://example.com -o /dev/null 2>/dev/null; then echo "network: OPEN (bad)"; exit 1; else echo "network: blocked"; fi'
vm "echo admin | sudo -S -p '' shutdown -h now" >/dev/null 2>&1 || true
sleep 10
if [ "$PREP_CODE" != 0 ]; then echo "the install script failed (exit $PREP_CODE); $NAME is kept for a look. Remove: $TART delete $NAME"; exit 1; fi
echo "VM $NAME is ready. Log: $LOGDIR/prepare-$NAME.log"
