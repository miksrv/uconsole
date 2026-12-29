#!/usr/bin/env bash
# Save the look of the device's desktop into the repo (deploy/desktop-look/saved): theme, icons, fonts, titlebars,
# the panel's widgets, the wallpaper, the icon grid and the places of the icons. install.sh applies it to a
# device that does not have it yet (what is kept and how: deploy/desktop-look/look).
# Usage: deploy/look-save.sh      (HOST and SSH_OPTS as for deploy.sh)
set -euo pipefail

HOST=${HOST:-uconsole}
SSH_OPTS=${SSH_OPTS:-}
# shellcheck disable=SC2086  # SSH_OPTS holds several words on purpose
ssh() { command ssh $SSH_OPTS "$@"; }
export RSYNC_RSH="ssh $SSH_OPTS"
HERE=$(cd "$(dirname "$0")" && pwd)

TMP=$(ssh "$HOST" 'mktemp -d')
ssh "$HOST" "python3 - save $TMP" < "$HERE/desktop-look/look"
rm -rf "$HERE/desktop-look/saved"
rsync -a "$HOST:$TMP/" "$HERE/desktop-look/saved/"
ssh "$HOST" "rm -rf $TMP"
echo 'Saved to deploy/desktop-look/saved:'
ls "$HERE/desktop-look/saved"
