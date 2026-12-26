#!/bin/bash
# The firewall of a studio VM: inside itself and with the host's VM network only; no DNS through the host.
# Runs in the VM, sent by vm-setup.sh and, so that VMs made earlier get the current rules, by vm-prepare.sh.
# Usage: ssh admin@VM bash -s SUBNET <scripts/vm-firewall.sh
SUBNET=$1
S() { echo admin | sudo -S -p '' "$@"; }
# Loopback comes first and in both directions: Gradle and other build tools talk to their own processes over it.
cat >/tmp/studio.pf <<PF
pass quick on lo0 all
block drop out all
block drop out quick proto { tcp udp } from any to any port 53
pass out quick inet from any to $SUBNET flags any keep state
pass in quick inet from $SUBNET to any flags any keep state
PF
# pfctl -e (not -E): -E only holds a reference while its process lives.
cat >/tmp/local.studio.pf.plist <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>local.studio.pf</string>
<key>ProgramArguments</key><array><string>/bin/sh</string><string>-c</string><string>/sbin/pfctl -f /etc/pf.conf; /sbin/pfctl -e</string></array>
<key>RunAtLoad</key><true/>
</dict></plist>
PL
S cp /tmp/studio.pf /etc/pf.anchors/studio
S cp /tmp/local.studio.pf.plist /Library/LaunchDaemons/local.studio.pf.plist
S chown root:wheel /Library/LaunchDaemons/local.studio.pf.plist
if ! grep -q 'anchor "studio"' /etc/pf.conf; then
  cp /etc/pf.conf /tmp/pf.conf
  printf '\nanchor "studio"\nload anchor "studio" from "/etc/pf.anchors/studio"\n' >>/tmp/pf.conf
  S cp /tmp/pf.conf /etc/pf.conf
fi
S pfctl -f /etc/pf.conf 2>&1 | grep -v -e ALTQ -e 'flushing of rules' || true
S pfctl -e 2>&1 || true
