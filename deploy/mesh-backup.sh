#!/usr/bin/env bash
# Save the Meshtastic node settings to the Mac: owner, channels with their keys, all config and
# module config, fixed position, the node's key pair. Restore with deploy/mesh-restore.sh.
# Usage: deploy/mesh-backup.sh            -> backups/meshtastic-YYYYMMDD-HHMM.yaml
#        HOST=10.10.0.180 deploy/mesh-backup.sh
# The file holds the private key and channel keys: it stays out of git (backups/ is ignored).
set -euo pipefail

HOST=${HOST:-uconsole}
# work network: SSH_OPTS='-o HostName=clockworkpi -o HostKeyAlias=10.10.0.180'
SSH_OPTS=${SSH_OPTS:-}
# shellcheck disable=SC2086  # SSH_OPTS holds several words on purpose
ssh() { command ssh $SSH_OPTS "$@"; }
ROOT=$(cd "$(dirname "$0")/.." && pwd)
mkdir -p "$ROOT/backups"
out="$ROOT/backups/meshtastic-$(date +%Y%m%d-%H%M).yaml"

umask 077
ssh "$HOST" 'cd /opt/uconsole-hub/backend && sudo -u uconsole-hub /opt/uconsole-hub/venv/bin/python -m hub.cli mesh-export' > "$out.part"
grep -q '^owner:' "$out.part" || { echo "Export looks wrong, see $out.part" >&2; exit 1; }
mv "$out.part" "$out"
echo "Saved $out"
