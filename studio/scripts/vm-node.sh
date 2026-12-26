#!/bin/bash
# Node.js for web projects inside a studio VM (run by scripts/vm-prepare.sh, network open only meanwhile).
# Holds: Node.js with npm at `/opt/homebrew/bin` (no registry access here: copy `node_modules` in with `sync`)
set -euo pipefail
export PATH=/opt/homebrew/bin:$PATH HOMEBREW_NO_AUTO_UPDATE=1
brew list node >/dev/null 2>&1 || brew install node
node --version && npm --version
[ "$(node -e 'console.log(6*7)')" = 42 ] || { echo "SELF-CHECK FAILED: node did not run"; exit 1; }
echo "SELF-CHECK OK: node runs"
