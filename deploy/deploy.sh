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
# One style for the icons of other programs on the desktop: a copy of the program's launcher with an icon drawn
# like the hub's sections (widget/icons). A copy, not a link: pcmanfm marks links with an arrow. Written in
# place: a file put in its stead is a new icon for pcmanfm and loses the place the user gave it.
restyle() {    # desktop file, the launcher it starts, icon
    icon=~/Desktop/$1
    svg=/usr/share/uconsole-hub/icons/$3.svg
    [ -f "$icon" ] && [ -f "$2" ] && [ -f "$svg" ] || return 0
    new=$(sed "s|^Icon=.*|Icon=$svg|" "$2")
    [ "$new" != "$(cat "$icon")" ] || return 0
    [ -f "$backup/$1" ] || cp "$icon" "$backup/$1"
    printf '%s\n' "$new" > "$icon"
    chmod 0644 "$icon"
}
restyle sdrpp.desktop "$apps/sdrpp.desktop" sdrpp
restyle SDRangel.desktop "$apps/SDRangel.desktop" sdrangel
restyle retroarch.desktop /usr/share/applications/retroarch.desktop retroarch
# The same style for the panel's launchers (and these programs in the menu): the user's own copy of a system
# launcher with our icon. A copy somebody else put there is left alone.
panel_changed=
restyle_app() {    # launcher in /usr/share/applications, icon
    src=/usr/share/applications/$1
    [ -f "$src" ] || src=/usr/local/share/applications/$1
    dst=$apps/$1
    svg=/usr/share/uconsole-hub/icons/$2.svg
    [ -f "$src" ] && [ -f "$svg" ] || return 0
    if [ -f "$dst" ] && ! grep -q '^Icon=/usr/share/uconsole-hub/icons/' "$dst"; then return 0; fi
    new=$(sed "s|^Icon=.*|Icon=$svg|" "$src")
    if [ -f "$dst" ] && [ "$new" = "$(cat "$dst")" ]; then return 0; fi
    printf '%s\n' "$new" > "$dst"
    panel_changed=1
}
restyle_app lxde-x-www-browser.desktop browser
restyle_app pcmanfm.desktop files
restyle_app lxterminal.desktop terminal
# programs of the menu whose icon no theme can reach: a name the file manager uses too, or a path
restyle_app raindrop.desktop app-screen
restyle_app rpinters.desktop app-printers
restyle_app xgps.desktop app-gps
restyle_app xgpsspeed.desktop app-gps
# the panel keeps the icons it started with (touching its settings file is not enough): lwrespawn starts it again
if [ -n "$panel_changed" ]; then pkill -u "$(id -u)" -x wf-panel-pi || true; fi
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
