#!/usr/bin/env bash
# Runs on the uConsole as root (called by deploy.sh). Idempotent.
set -euo pipefail

APP=/opt/uconsole-hub
ETC=/etc/uconsole-hub
USER_NAME=uconsole-hub

# --- Base system: what the hub needs on a fresh Bookworm image for the uConsole --------------
# Everything here is skipped when already in place.

# never upgrade the kernel by accident (a bad kernel means pulling the SD card)
for pkg in akrex-kernel clockworkpi-kernel; do
    dpkg -s "$pkg" >/dev/null 2>&1 && apt-mark hold "$pkg" >/dev/null
done
# Meshtastic (OBS beta repo): meshtasticd drives the LoRa radio
if [ ! -f "/etc/apt/sources.list.d/network:Meshtastic:beta.list" ]; then
    install -m 644 "$APP/deploy/meshtastic/meshtastic.list" "/etc/apt/sources.list.d/network:Meshtastic:beta.list"
    install -m 644 "$APP/deploy/meshtastic/meshtastic.gpg" /etc/apt/trusted.gpg.d/network_Meshtastic_beta.gpg
fi
base=(python3-venv git curl rsync meshtasticd gpsd gpsd-clients rtl-sdr rtl-433 multimon-ng i2c-tools nftables)
missing=()
for pkg in "${base[@]}"; do dpkg -s "$pkg" >/dev/null 2>&1 || missing+=("$pkg"); done
if [ ${#missing[@]} -gt 0 ]; then
    echo ">>> Installing ${missing[*]}"
    # here and not after adding the repository: a first run cut off in between must not break the next ones
    apt-get update -qq
    apt-get install -y -qq "${missing[@]}" >/dev/null
fi
# keep meshtasticd even if whatever pulled it in is removed (apt autoremove)
apt-mark manual meshtasticd >/dev/null
# meshtasticd: SX1262 of the HackerGadgets board on spidev1.0, no web server, no GPS (gpsd owns it)
if ! grep -q '^  spidev: spidev1.0' /etc/meshtasticd/config.yaml 2>/dev/null; then
    [ -f /etc/meshtasticd/config.yaml ] && cp /etc/meshtasticd/config.yaml /etc/meshtasticd/config.yaml.orig
    install -m 644 -o meshtasticd -g meshtasticd "$APP/deploy/meshtastic/config.yaml" /etc/meshtasticd/config.yaml
    systemctl restart meshtasticd.service || true
fi
# not enabled: the hub starts Meshtastic at boot if it ran before (services-wanted.json), see services.toml
systemctl disable --quiet meshtasticd.service 2>/dev/null || true
# GPS on /dev/ttyS0 belongs to gpsd (socket-activated: the port is open only while a client is)
if ! grep -q '^DEVICES="/dev/ttyS0"' /etc/default/gpsd; then
    sed -i 's|^DEVICES=.*|DEVICES="/dev/ttyS0"|' /etc/default/gpsd
    systemctl restart gpsd.socket || true
fi
# gpsd must not write to the receiver (-b): gpsd 3.22 switches it to UBX and then repeats the first
# position for the whole session (Launchpad #2011721). Read-only keeps the receiver on its own NMEA.
# A receiver already switched stays so until `ubxtool -f /dev/ttyS0 -s 9600 -p RESET` (gpsd stopped).
if ! grep -q '^GPSD_OPTIONS=.*-b' /etc/default/gpsd; then
    sed -i 's|^GPSD_OPTIONS=.*|GPSD_OPTIONS="-b"|' /etc/default/gpsd
    grep -q '^GPSD_OPTIONS=' /etc/default/gpsd || echo 'GPSD_OPTIONS="-b"' >> /etc/default/gpsd
    systemctl stop gpsd.service 2>/dev/null || true
    systemctl restart gpsd.socket || true
fi
systemctl disable --quiet gpsd.service 2>/dev/null || true
systemctl enable --quiet gpsd.socket
# the serial console would take /dev/ttyS0 from the GPS (applies after a reboot)
if grep -q 'console=serial0,115200 ' /boot/firmware/cmdline.txt 2>/dev/null; then
    sed -i 's/console=serial0,115200 //' /boot/firmware/cmdline.txt
    echo '>>> Serial console removed from cmdline.txt: reboot for the GPS'
fi
# the LoRa radio is spidev1.0 only with SPI1 on (else meshtasticd finds no radio and gives up).
# meshtastic-mui used to add this line and its removal deleted it: keep it ours (applies after a reboot)
if [ -f /boot/firmware/config.txt ] && ! grep -q '^dtoverlay=spi1-1cs' /boot/firmware/config.txt; then
    grep -q '^\[all\]' /boot/firmware/config.txt || printf '\n[all]\n' >> /boot/firmware/config.txt
    sed -i '/^\[all\]/a dtoverlay=spi1-1cs' /boot/firmware/config.txt
    echo '>>> SPI1 enabled in config.txt: reboot for the LoRa radio'
fi
# RTL-SDR: the tools come from the rtl-sdr package (above); the DVB-T TV driver must not take the
# dongle. If it holds it now, unload it (nothing else uses a TV driver here).
install -m 644 "$APP/deploy/modprobe/uconsole-hub-rtlsdr.conf" /etc/modprobe.d/uconsole-hub-rtlsdr.conf
if lsmod | grep -q '^dvb_usb_rtl28xxu'; then
    modprobe -r dvb_usb_rtl28xxu 2>/dev/null || echo '>>> DVB driver holds the SDR dongle: reboot to free it'
fi
# Sondes: the decoders of project RS (github.com/rs1729/RS, GPL: built here from its sources, never copied
# into this repo). One commit is pinned: a new one is taken by changing it here.
SONDE_BIN=/usr/local/lib/uconsole-hub/sonde
SONDE_COMMIT=a69621005be4ffc174ca7ae172c9183661097f2a
if [ "$(cat "$SONDE_BIN/.commit" 2>/dev/null)" != "$SONDE_COMMIT" ]; then
    dpkg -s gcc >/dev/null 2>&1 || apt-get install -y -qq gcc libc6-dev >/dev/null
    echo '>>> Building the sonde decoders'
    src=$(mktemp -d)
    if git -C "$src" init -q && git -C "$src" fetch -q --depth 1 https://github.com/rs1729/RS.git "$SONDE_COMMIT" \
            && git -C "$src" checkout -q FETCH_HEAD; then
        (
            cd "$src/demod/mod"
            gcc -O2 -c demod_mod.c && gcc -O2 -c bch_ecc_mod.c
            for name in rs41mod lms6Xmod meisei100mod; do gcc -O2 "$name.c" demod_mod.o bch_ecc_mod.o -lm -o "$name"; done
            for name in dfm09mod m10m20mod imet54mod mp3h1mod mts01mod; do gcc -O2 "$name.c" demod_mod.o -lm -o "$name"; done
            gcc -O2 ../../scan/dft_detect.c -lm -o dft_detect
            gcc -O2 ../../imet/imet4iq.c -lm -o imet4iq
            install -d "$SONDE_BIN"
            install -m 755 rs41mod lms6Xmod meisei100mod dfm09mod m10m20mod imet54mod mp3h1mod mts01mod dft_detect imet4iq "$SONDE_BIN/"
        ) 2>/tmp/uconsole-sonde-build.log && echo "$SONDE_COMMIT" > "$SONDE_BIN/.commit" \
            || echo '>>> Sonde decoders not built: Sondes will not decode (the errors are in /tmp/uconsole-sonde-build.log)'
    else
        echo '>>> Sonde decoders not fetched (no internet?): Sondes will not decode until the next deploy'
    fi
    rm -rf "$src"
fi
# optional services the hub starts on demand never start at boot (those that are installed)
for unit in readsb.service ollama.service; do
    systemctl disable --quiet "$unit" 2>/dev/null || true
done

# System user: video = vcgencmd (throttling flags)
if ! id "$USER_NAME" >/dev/null 2>&1; then
    useradd --system --no-create-home --home-dir "$APP" --shell /usr/sbin/nologin "$USER_NAME"
fi
# video = vcgencmd + backlight, bluetooth = power saver (bluez D-Bus policy), plugdev = RTL-SDR scan
usermod -aG video,bluetooth,plugdev "$USER_NAME"

# Python venv
if [ ! -x "$APP/venv/bin/python" ]; then
    python3 -m venv "$APP/venv"
fi
"$APP/venv/bin/pip" install --quiet --disable-pip-version-check -r "$APP/backend/requirements.txt"
# The hub and its daemons cannot write next to their code (another user, ProtectSystem=strict):
# compiled here once, not at every start of each of them
"$APP/venv/bin/python" -m compileall -q "$APP/backend/hub"

# Secrets: generated once, never overwritten
mkdir -p "$ETC"
if [ ! -f "$ETC/hub.env" ]; then
    password=$(python3 -c 'import secrets; print(secrets.token_urlsafe(9))')
    hash=$(printf '%s\n' "$password" | (cd "$APP/backend" && "$APP/venv/bin/python" -m hub.cli hash-password))
    secret=$(python3 -c 'import secrets; print(secrets.token_hex(32))')
    printf 'HUB_PASSWORD_HASH=%s\nHUB_SECRET=%s\n' "$hash" "$secret" > "$ETC/hub.env"
    echo ">>> New hub password: $password  (change: sudo $APP/deploy/set-password.sh)"
fi
chown root:"$USER_NAME" "$ETC/hub.env"
chmod 640 "$ETC/hub.env"

# Wi-Fi hotspot profile: manual only (autoconnect no). Password generated once.
if [ ! -f "$ETC/hotspot.env" ]; then
    suffix=$(cat /sys/class/net/wlan0/address | tr -d ':' | tail -c 5 | tr 'a-f' 'A-F')
    printf 'HOTSPOT_SSID=uConsole-%s\nHOTSPOT_PASSWORD=%s\n' "$suffix" \
        "$(python3 -c 'import secrets, string; a = string.ascii_letters + string.digits; print("".join(secrets.choice(a) for _ in range(12)))')" \
        > "$ETC/hotspot.env"
fi
chown root:"$USER_NAME" "$ETC/hotspot.env"
chmod 640 "$ETC/hotspot.env"
. "$ETC/hotspot.env"
if ! nmcli -t -f NAME connection show | grep -qx uconsole-hotspot; then
    nmcli connection add type wifi ifname wlan0 con-name uconsole-hotspot autoconnect no \
        ssid "$HOTSPOT_SSID" 802-11-wireless.mode ap 802-11-wireless.band bg 802-11-wireless.channel 6 \
        ipv4.method shared ipv6.method disabled \
        wifi-sec.key-mgmt wpa-psk wifi-sec.proto rsn wifi-sec.pairwise ccmp wifi-sec.group ccmp \
        wifi-sec.psk "$HOTSPOT_PASSWORD" >/dev/null
fi

# offline maps: pmtiles CLI (region extracts) + basemap fonts/sprites served by the hub
PMTILES_VERSION=1.31.2
PMTILES_SHA256=f8bd47e7ea866863489cad588fbaf2f31f42e5821f7a03f009b3769f05801cb1  # go-pmtiles_1.31.2_Linux_arm64.tar.gz
if ! /usr/local/bin/pmtiles version 2>/dev/null | grep -q "$PMTILES_VERSION"; then
    echo ">>> pmtiles $PMTILES_VERSION"
    tmp=$(mktemp -d)
    release="https://github.com/protomaps/go-pmtiles/releases/download/v$PMTILES_VERSION"
    curl -fsSL -o "$tmp/pmtiles.tgz" "$release/go-pmtiles_${PMTILES_VERSION}_Linux_arm64.tar.gz"
    echo "$PMTILES_SHA256  $tmp/pmtiles.tgz" | sha256sum -c --quiet
    tar -xzf "$tmp/pmtiles.tgz" -C "$tmp" pmtiles
    install -m 0755 "$tmp/pmtiles" /usr/local/bin/pmtiles
    rm -rf "$tmp"
fi
ASSETS=/opt/uconsole-hub/map-assets
ASSETS_COMMIT=028c18f713baecad011301ff7a69acc39bcc2ae7
if [ ! -d "$ASSETS/fonts/Noto Sans Regular" ]; then
    echo ">>> basemap fonts and sprites"
    tmp=$(mktemp -d)
    git init -q "$tmp/assets"
    (
        cd "$tmp/assets"
        git remote add origin https://github.com/protomaps/basemaps-assets
        git sparse-checkout set "fonts/Noto Sans Regular" "fonts/Noto Sans Medium" "fonts/Noto Sans Italic" sprites/v4
        git fetch -q --depth 1 --filter=blob:none origin "$ASSETS_COMMIT"
        git checkout -q FETCH_HEAD
    )
    mkdir -p "$ASSETS"
    rm -rf "$ASSETS/fonts" "$ASSETS/sprites"
    mv "$tmp/assets/fonts" "$tmp/assets/sprites" "$ASSETS/"
    rm -rf "$tmp"
fi
install -d -o "$USER_NAME" -g "$USER_NAME" /var/lib/uconsole-hub/maps

# routes: BRouter, a Java program the hub runs for one route at a time (hub/routing.py). Its road files are
# downloaded by the hub. Not under backend/ or deploy/: deploy.sh clears what it does not know there
BROUTER_VERSION=1.7.11
BROUTER_SHA256=d90c0849020d93bec4e0c194f5904b65b768db7a1af72cac3390d9cde7b2693e  # brouter-1.7.11.zip
BROUTER="$APP/brouter"
if ! dpkg -s openjdk-17-jre-headless >/dev/null 2>&1; then
    echo '>>> Installing openjdk-17-jre-headless'
    apt-get install -y -qq openjdk-17-jre-headless >/dev/null \
        || echo '>>> Java not installed (no internet?): no routes until the next deploy'
fi
if [ "$(cat "$BROUTER/.version" 2>/dev/null)" != "$BROUTER_VERSION" ]; then
    echo ">>> BRouter $BROUTER_VERSION"
    tmp=$(mktemp -d)
    if curl -fsSL -o "$tmp/brouter.zip" "https://github.com/abrensch/brouter/releases/download/v$BROUTER_VERSION/brouter-$BROUTER_VERSION.zip" \
            && echo "$BROUTER_SHA256  $tmp/brouter.zip" | sha256sum -c --quiet \
            && python3 -m zipfile -e "$tmp/brouter.zip" "$tmp"; then
        src="$tmp/brouter-$BROUTER_VERSION"
        install -d -m 755 "$BROUTER" "$BROUTER/profiles"
        install -m 644 "$src/brouter-$BROUTER_VERSION-all.jar" "$BROUTER/brouter.jar"
        install -m 644 "$src"/profiles2/{lookups.dat,hiking-mountain.brf,trekking.brf} "$BROUTER/profiles/"
        echo "$BROUTER_VERSION" > "$BROUTER/.version"
    else
        echo '>>> BRouter not fetched (no internet?): no routes until the next deploy'
    fi
    rm -rf "$tmp"
fi
# the car profile is ours: taken again at every deploy
if [ -d "$BROUTER/profiles" ]; then
    install -m 644 "$APP/deploy/routing/car.brf" "$BROUTER/profiles/car.brf"
fi
install -d -o "$USER_NAME" -g "$USER_NAME" /var/lib/uconsole-hub/roads

# desktop SDR apps: wrapper that borrows the dongle from the hub (menu entries installed by deploy.sh)
install -m 0755 "$APP/deploy/uconsole-sdr-run" /usr/local/bin/uconsole-sdr-run

# the battery percent of the power chip: its charge counter is kept within the capacity (root, by a timer)
install -m 0755 "$APP/deploy/uconsole-gauge-clamp" /usr/local/bin/uconsole-gauge-clamp

# polkit rule for the whitelisted units
(cd "$APP/backend" && "$APP/venv/bin/python" -m hub.cli polkit) > /etc/polkit-1/rules.d/50-uconsole-hub.rules

# Desktop widget + hub app window (session of the desktop user)
# fonts-inter (the widget and the desktop) comes with the look below; fonts-noto-color-emoji: emoji in mesh chats
# fonts-dejavu-core, fonts-liberation2: the fonts of the printed strips (hub/print_render.py)
# swayidle, swaylock: the widget turns the screen off and locks it with them when nobody touches the device
for pkg in swayidle swaylock gir1.2-gtklayershell-0.1 python3-qrcode fonts-noto-color-emoji fonts-dejavu-core fonts-liberation2; do
    dpkg -s "$pkg" >/dev/null 2>&1 || apt-get install -y -qq "$pkg" >/dev/null
done
install -m 755 "$APP/widget/uconsole-widget.py" /usr/local/bin/uconsole-widget
install -m 755 "$APP/widget/uconsole-hub-app" /usr/local/bin/uconsole-hub-app
install -m 644 "$APP/widget/uconsole-hub.desktop" /usr/share/applications/uconsole-hub.desktop
install -m 644 "$APP/widget/uconsole-widget.desktop" /etc/xdg/autostart/uconsole-widget.desktop
# Chromium kept running without a window: hub windows and section icons open in under a second
install -m 644 "$APP/widget/uconsole-hub-warm.desktop" /etc/xdg/autostart/uconsole-hub-warm.desktop
# section launchers (menu and desktop) and their icons; the ones of sections that are gone are removed
install -d /usr/share/uconsole-hub/icons
install -m 644 "$APP"/widget/icons/*.svg /usr/share/uconsole-hub/icons/
install -m 644 "$APP"/widget/desktop/*.desktop /usr/share/applications/
# On the desktop of the desktop user (the one who runs the deploy, else uid 1000). Copies, not links:
# pcmanfm marks links with an arrow.
DESKTOP_USER=${SUDO_USER:-$(id -nu 1000 2>/dev/null || true)}
DESKTOP_HOME=$(getent passwd "$DESKTOP_USER" | cut -d: -f6 || true)
if [ -z "$DESKTOP_HOME" ] || [ ! -d "$DESKTOP_HOME" ]; then
    echo 'No desktop user found (run with sudo from that user, or have a user with uid 1000)' >&2
    exit 1
fi
install -d -o "$DESKTOP_USER" -g "$DESKTOP_USER" "$DESKTOP_HOME/Desktop"
# Only a file that differs is written: pcmanfm takes a replaced file for a new icon, forgets the place the user
# gave it and puts it into the first free cell (seen 2026-12-29: a deploy scattered the icons).
desktop_changed=
for f in "$APP"/widget/desktop/*.desktop; do
    icon="$DESKTOP_HOME/Desktop/$(basename "$f")"
    if ! cmp -s "$f" "$icon"; then
        install -o "$DESKTOP_USER" -g "$DESKTOP_USER" -m 644 "$f" "$icon"
        desktop_changed=1
    fi
done
# libfm asks "Execute File?" for every .desktop file on the desktop that is not a link into /usr/share,
# whatever its mode (fm_file_info_is_executable_type). Its own setting "Don't ask options on launch
# executable file" (quick_exec) turns the question off; a running desktop is told to read it again.
conf="$DESKTOP_HOME/.config/libfm/libfm.conf"
reconfigure=
if ! grep -qs '^quick_exec=1' "$conf"; then
    if [ ! -f "$conf" ]; then
        install -d -o "$DESKTOP_USER" -g "$DESKTOP_USER" "$DESKTOP_HOME/.config" "$DESKTOP_HOME/.config/libfm"
        printf '[config]\nquick_exec=1\n' > "$conf"
        chown "$DESKTOP_USER:$DESKTOP_USER" "$conf"
    elif grep -q '^quick_exec=' "$conf"; then
        sed -i 's/^quick_exec=.*/quick_exec=1/' "$conf"
    elif grep -q '^\[config\]$' "$conf"; then
        sed -i 's/^\[config\]$/[config]\nquick_exec=1/' "$conf"
    else
        printf '\n[config]\nquick_exec=1\n' >> "$conf"
    fi
    reconfigure=1
fi
for f in /usr/share/applications/uconsole-*.desktop "$DESKTOP_HOME"/Desktop/uconsole-*.desktop; do
    name=$(basename "$f")
    if [ -f "$f" ] && [ "$name" != uconsole-hub.desktop ] && [ ! -f "$APP/widget/desktop/$name" ]; then
        rm -f "$f"
        desktop_changed=1
    fi
done
# The running desktop reads its settings again, and the places of the icons with them: pcmanfm takes a launcher
# written again for a new icon and forgets the place the user gave it; its file still has it.
if [ -n "$reconfigure" ] || [ -n "$desktop_changed" ]; then
    run="/run/user/$(id -u "$DESKTOP_USER")"
    profile=$(pgrep -u "$DESKTOP_USER" -a -x pcmanfm | sed -n 's/.*--profile \([^ ]*\).*/\1/p' | head -1) || true
    if [ -S "$run/wayland-0" ] && [ -n "$profile" ]; then
        runuser -u "$DESKTOP_USER" -- env XDG_RUNTIME_DIR="$run" WAYLAND_DISPLAY=wayland-0 \
            pcmanfm --reconfigure --profile "$profile" >/dev/null 2>&1 || true
    fi
fi
# Icon theme "uConsole": the panel's status icons and menu button drawn like the hub's icons, the rest is PiXflat.
# Only installed here; the saved look below is what turns it on.
rm -rf /usr/share/icons/uConsole
cp -r "$APP/widget/icon-theme/uConsole" /usr/share/icons/uConsole
chmod -R a+rX /usr/share/icons/uConsole
# The look of the desktop (theme, icons, fonts, titlebars, the panel's widgets, wallpaper, icon grid and places):
# deploy/desktop-look/saved, taken from a device with deploy/look-save.sh. Applied once, and again only when the
# look in the repo has changed, so what the user changes on the device afterwards stays.
look="$APP/deploy/desktop-look"
if [ -d "$look/saved" ]; then
    while read -r pkg; do
        [ -z "$pkg" ] || dpkg -s "$pkg" >/dev/null 2>&1 || apt-get install -y -qq "$pkg" >/dev/null </dev/null
    done < "$look/packages"
    mark="$DESKTOP_HOME/.config/uconsole-hub/look-applied"
    sum=$(cat "$look"/saved/* | sha256sum | cut -d' ' -f1)
    if [ "$(cat "$mark" 2>/dev/null || true)" != "$sum" ]; then
        echo '>>> Applying the look of the desktop'
        if runuser -u "$DESKTOP_USER" -- "$look/look" apply "$look/saved"; then
            runuser -u "$DESKTOP_USER" -- mkdir -p "$(dirname "$mark")"
            echo "$sum" | runuser -u "$DESKTOP_USER" -- tee "$mark" >/dev/null
        fi
    fi
fi
# The brightness keys work behind the lock too: a screen turned off by hand or by the power saver is woken only by
# them, and labwc drops its key bindings while the session is locked unless they say otherwise (0.8 and newer).
rc="$DESKTOP_HOME/.config/labwc/rc.xml"
if grep -qs '<keybind key="XF86_\?MonBrightness[A-Za-z]*">' "$rc"; then
    runuser -u "$DESKTOP_USER" -- sed -i 's/<keybind key="\(XF86_\?MonBrightness[A-Za-z]*\)">/<keybind key="\1" allowWhenLocked="yes">/' "$rc"
    pkill -HUP -u "$DESKTOP_USER" -x labwc || true
fi
for f in /usr/share/uconsole-hub/icons/*.svg; do
    if [ ! -f "$APP/widget/icons/$(basename "$f")" ]; then
        rm -f "$f"
    fi
done

# Drop-ins for units the hub manages (readsb: station location, gain)
for dir in "$APP"/deploy/dropins/*.service.d; do
    mkdir -p "/etc/systemd/system/$(basename "$dir")"
    install -m 644 "$dir"/*.conf "/etc/systemd/system/$(basename "$dir")/"
done

# systemd unit
install -m 644 "$APP/deploy/uconsole-hub.socket" "$APP/deploy/uconsole-hub.service" \
    "$APP/deploy/uconsole-mesh.service" "$APP/deploy/uconsole-powersave.service" \
    "$APP/deploy/uconsole-noaa.service" "$APP/deploy/uconsole-console.socket" "$APP/deploy/uconsole-adsb.service" \
    "$APP/deploy/uconsole-sdr.service" "$APP/deploy/uconsole-sensors.service" \
    "$APP/deploy/uconsole-sondes.service" \
    "$APP/deploy/uconsole-survey.service" "$APP/deploy/uconsole-audio.socket" \
    "$APP/deploy/uconsole-gauge-clamp.service" "$APP/deploy/uconsole-gauge-clamp.timer" \
    "$APP/deploy/uconsole-mesh-guard.service" \
    "$APP/deploy/uconsole-print.socket" "$APP/deploy/uconsole-print.service" \
    /etc/systemd/system/
# Web console: its shells belong to the desktop user
sed "s/@USER@/$DESKTOP_USER/" "$APP/deploy/uconsole-console.service" > /etc/systemd/system/uconsole-console.service
chmod 644 /etc/systemd/system/uconsole-console.service
# Speaker volume: PipeWire belongs to the same desktop user
sed "s/@USER@/$DESKTOP_USER/" "$APP/deploy/uconsole-audio.service" > /etc/systemd/system/uconsole-audio.service
chmod 644 /etc/systemd/system/uconsole-audio.service
systemctl daemon-reload
systemctl enable --quiet uconsole-hub.socket uconsole-hub.service
systemctl enable --quiet --now uconsole-gauge-clamp.timer
systemctl enable --quiet uconsole-mesh-guard.service
systemctl restart uconsole-mesh-guard.service
# the volume helper is started by its socket on the first request and leaves when idle
systemctl enable --quiet --now uconsole-audio.socket
# a running helper would keep the old code until it leaves: stop it, the next request starts the new one
systemctl stop uconsole-audio.service 2>/dev/null || true
# every service in services.toml is started by the hub, never by systemd at boot: the hub brings back
# what ran before the reboot (Mesh on a new card); the web console and the SDR receiver never
systemctl disable --quiet uconsole-mesh.service uconsole-noaa.service uconsole-adsb.service uconsole-sdr.service uconsole-sensors.service uconsole-sondes.service uconsole-survey.service 2>/dev/null || true
# a running console keeps its sessions across a deploy; the new code is used after its next start
systemctl stop uconsole-hub.service
systemctl restart uconsole-hub.socket
systemctl start uconsole-hub.service
# the daemons take the new code only if they run now: stopped in the hub = stays stopped, and a dongle
# another service or a desktop app holds is not taken
systemctl try-restart uconsole-mesh.service uconsole-noaa.service uconsole-adsb.service uconsole-sdr.service \
    uconsole-sensors.service uconsole-sondes.service uconsole-survey.service
# the print service runs for the time of a job only: its next start has the new code (its socket stays as the hub left it)
systemctl stop uconsole-print.service 2>/dev/null || true
sleep 2
systemctl is-active uconsole-hub.service
