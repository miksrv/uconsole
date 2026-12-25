#!/usr/bin/env bash
# Build the frontend on this machine and install the hub on the uConsole.
# Usage: deploy/deploy.sh            (host alias "uconsole" from ~/.ssh/config)
#        HOST=10.10.0.180 deploy/deploy.sh
#        SSH_OPTS='-o HostName=clockworkpi -o HostKeyAlias=10.10.0.180' deploy/deploy.sh   (work network)
set -euo pipefail

HOST=${HOST:-uconsole}
SSH_OPTS=${SSH_OPTS:-}
# shellcheck disable=SC2086  # SSH_OPTS holds several words on purpose
ssh() { command ssh $SSH_OPTS "$@"; }
export RSYNC_RSH="ssh $SSH_OPTS"
ROOT=$(cd "$(dirname "$0")/.." && pwd)
APP=/opt/uconsole-hub

# the archive of a release holds the built interface and not its sources: nothing to build there
if [ -f "$ROOT/frontend/package.json" ]; then
echo '>>> Building frontend'
(
    cd "$ROOT/frontend"
    # packages are installed again only when the lock file changed
    if [ ! -f node_modules/.package-lock.json ] || [ package-lock.json -nt node_modules/.package-lock.json ]; then
        npm ci --silent
    fi
    npm run build --silent
)
fi

echo ">>> Uploading to $HOST:$APP"
ssh "$HOST" "command -v rsync >/dev/null || sudo apt-get install -y -qq rsync >/dev/null; sudo mkdir -p $APP/frontend && sudo chown \$(id -u):\$(id -g) $APP $APP/frontend"
rsync -a --delete --exclude __pycache__ --exclude .DS_Store "$ROOT/backend" "$ROOT/deploy" "$ROOT/widget" "$HOST:$APP/"
rsync -a --delete "$ROOT/frontend/dist/" "$HOST:$APP/frontend/dist/"

echo '>>> Installing'
ssh "$HOST" "sudo bash $APP/deploy/install.sh"
echo '>>> Desktop: panel launcher and widget'
ssh "$HOST" 'bash -s' <<'REMOTE'
ini=~/.config/wf-panel-pi.ini
if [ -f "$ini" ] && ! grep -q 'uconsole-hub.desktop' "$ini"; then
    sed -i '/^launcher_000003=/a launcher_000004=uconsole-hub.desktop' "$ini"
fi
# desktop SDR apps through uconsole-sdr-run: user menu entries override the package ones,
# desktop icons point to them (originals backed up once)
apps=~/.local/share/applications
backup=~/.local/share/uconsole-hub/desktop-backup
mkdir -p "$apps" "$backup"
for f in sdrpp.desktop SDRangel.desktop; do
    # only for the apps this device has
    case $f in
        sdrpp.desktop) command -v sdrpp >/dev/null || continue ;;
        SDRangel.desktop) [ -d /opt/install/sdrangel ] || command -v sdrangel >/dev/null || continue ;;
    esac
    install -m 0644 "/opt/uconsole-hub/deploy/desktop/$f" "$apps/$f"
    icon=~/Desktop/$f
    if [ -f "$icon" ] && ! grep -q uconsole-sdr-run "$icon" && ! grep -q "URL=$apps/$f" "$icon"; then
        [ -f "$backup/$f" ] || cp "$icon" "$backup/$f"
        if grep -q '^Type=Link' "$icon"; then
            sed -i "s|^URL=.*|URL=$apps/$f|" "$icon"
        else
            install -m 0644 "$apps/$f" "$icon"
        fi
    fi
done
update-desktop-database "$apps" 2>/dev/null || true
# (the hub's section icons are put on the desktop by install.sh)
[ -f ~/Desktop/SDRangel.desktop ] && grep -q uconsole-sdr-run ~/Desktop/SDRangel.desktop && chmod 0644 ~/Desktop/SDRangel.desktop
# (re)start the widget in the running desktop session
export XDG_RUNTIME_DIR=/run/user/$(id -u) WAYLAND_DISPLAY=wayland-0
if [ -S "$XDG_RUNTIME_DIR/$WAYLAND_DISPLAY" ]; then
    pkill -f 'lwrespawn /usr/local/bin/uconsole-widget' || true
    pkill -f '/usr/local/bin/uconsole-widget' || true
    setsid -f /usr/bin/lwrespawn /usr/local/bin/uconsole-widget >/dev/null 2>&1 < /dev/null
    # background Chromium for hub windows, if the session has none yet (it keeps open windows)
    if ! pgrep -f -- '--user-data-dir=.*/uconsole-hub-app' >/dev/null; then
        setsid -f /usr/local/bin/uconsole-hub-app --warm >/dev/null 2>&1 < /dev/null
    fi
fi
REMOTE

echo ">>> Done: http://$(ssh "$HOST" hostname).local/"
