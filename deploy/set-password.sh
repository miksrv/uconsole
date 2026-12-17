#!/usr/bin/env bash
# Change the hub password. Run on the uConsole: sudo /opt/uconsole-hub/deploy/set-password.sh
set -euo pipefail

APP=/opt/uconsole-hub
ENV=/etc/uconsole-hub/hub.env

read -rsp 'New hub password: ' password; echo
hash=$(printf '%s\n' "$password" | (cd "$APP/backend" && "$APP/venv/bin/python" -m hub.cli hash-password))
if grep -q '^HUB_PASSWORD_HASH=' "$ENV"; then
    sed -i "s|^HUB_PASSWORD_HASH=.*|HUB_PASSWORD_HASH=$hash|" "$ENV"
else
    printf 'HUB_PASSWORD_HASH=%s\n' "$hash" >> "$ENV"
fi
systemctl restart uconsole-hub.service
echo 'Password changed.'
