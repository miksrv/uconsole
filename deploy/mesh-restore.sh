#!/usr/bin/env bash
# Write saved Meshtastic node settings (from deploy/mesh-backup.sh) back to the node.
# Usage: deploy/mesh-restore.sh backups/meshtastic-YYYYMMDD-HHMM.yaml
# The hub's mesh daemon is stopped meanwhile: meshtasticd gives packets to one client only.
# The node restarts a few times while settings are written; the whole run takes about a minute.
set -euo pipefail

HOST=${HOST:-uconsole}
# work network: SSH_OPTS='-o HostName=clockworkpi -o HostKeyAlias=10.10.0.180'
SSH_OPTS=${SSH_OPTS:-}
# shellcheck disable=SC2086  # SSH_OPTS holds several words on purpose
ssh() { command ssh $SSH_OPTS "$@"; }
file=${1:?usage: deploy/mesh-restore.sh <backup.yaml>}
grep -q '^owner:' "$file" || { echo "$file is not a Meshtastic settings export" >&2; exit 1; }

remote=/tmp/meshtastic-restore.yaml
# shellcheck disable=SC2086
scp -q $SSH_OPTS "$file" "$HOST:$remote"
ssh "$HOST" "chmod 600 $remote; set -e
trap 'rm -f $remote; sudo systemctl start uconsole-mesh.service' EXIT
sudo systemctl stop uconsole-mesh.service
/opt/uconsole-hub/venv/bin/meshtastic --host 127.0.0.1 --configure $remote"
echo 'Restored. Check Mesh > Settings in the hub.'
