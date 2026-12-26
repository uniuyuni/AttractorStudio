# Sourced by the vm-*.sh scripts: where the studio keeps Tart, the key into the VMs and the VM logs (see src/places.ts).
STUDIO_HOME="${STUDIO_HOME:-$HOME/.attractorstudio}"
DIR="$STUDIO_HOME/tools"
KEY="$STUDIO_HOME/secrets/vm/id_ed25519"
VM_LOGS="$STUDIO_HOME/cache/vm-logs"
# Not moved yet (that happens when the GUI is started): the old place.
if [ ! -d "$DIR/tart-2.43.0" ] && [ -d "$HOME/.studio-vm/tart-2.43.0" ]; then DIR="$HOME/.studio-vm"; KEY="$DIR/id_ed25519"; fi
TART="$DIR/tart-2.43.0/tart.app/Contents/MacOS/tart"
