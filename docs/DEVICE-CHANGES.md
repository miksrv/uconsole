# Manual changes on the device

Everything changed on the uConsole by hand, by day. Add new changes here. What `deploy/install.sh` does is not listed.

## 2026-12-13

Backups of the edited files: `/root/hub-backup-20261213/`.

- Boot: disabled `NetworkManager-wait-online`, `ollama`, `lighttpd`, `tar1090`, `dump1090-mutability`; `ModemManager` disabled and masked (no modem). Boot went from 17.7 s to 9.5 s.
- `dump1090-mutability` (legacy ADS-B decoder) retired: `START_DUMP1090="no"`, its lighttpd config disabled (the package was purged on 2026-12-14).
- `/etc/default/gpsd`: `DEVICES="/dev/ttyS0"`.
- OpenWebRX+ installed (apt repos `openwebrx-plus.list`, `openwebrx.list`), `systemctl disable openwebrx`, `settings.json` written by hand (rtl_sdr device + NOAA/airband/marine/2 m/70 cm/FRS/FM profiles), user `mik` added. Removed again on 2026-12-14 (see the note at the end of this file).
- `python3-qrcode` installed (widget QR code for the hotspot).
- Boot cleanup (2026-12-13, undo with `sudo systemctl enable --now <unit>`): disabled `cups.service`, `cups-browsed.service`, `cups.socket`, `cups.path` (no printers), `e2scrub_reap.service` and `e2scrub_all.timer` (LVM only, there is none; it took 5 s of boot), `man-db.timer`.
- `fonts-jetbrains-mono` installed (widget font; now also in `install.sh`).
- 2026-12-14: node setting `display.screen_on_secs` set to 0 while testing the settings page (its earlier value was not recorded; the node has no display).

## 2026-12-14

- Removed the package `meshtastic-mui` (ak-rex repo: `/usr/bin/meshtastic-ui` and the two menu entries "Meshtastic MUI" and "Meshtastic Web") and its two desktop links. Copies of the four `.desktop` files are in `~/.local/share/uconsole-hub/desktop-backup`. Undo: `sudo apt install meshtastic-mui`.
- Removing `meshtastic-mui` also ran its postrm, which deleted from `/boot/firmware/config.txt` the four lines its postinst had added: `dtoverlay=spi1-1cs` and `dtparam=i2c_arm=on` (`[all]`), `dtparam=spi=on` (`[pi4]`), `dtoverlay=spi0-0cs` (`[pi5]`). Seen at the next reboot: no `/dev/spidev1.0`, meshtasticd "No sx1262 radio", start-limit-hit. The four lines were put back by hand the same day (broken copy: `/root/hub-backup-20261214/config.txt.broken`); `install.sh` now keeps `dtoverlay=spi1-1cs`, the one the radio needs.
- Before that: `apt-mark manual meshtasticd clockworkpi-backlight` (both were kept only as dependencies of `meshtastic-mui`).
- `/etc/meshtasticd/config.yaml`: the `Webserver` section is commented out, nothing listens on :443. Backup: `/root/hub-backup-20261214/meshtasticd-config.yaml`.
- The two Chromium web apps named "Meshtastic" (one desktop icon, two menu entries): their `.desktop` files and icons were moved to `~/.local/share/uconsole-hub/desktop-backup/chromium-meshtastic`. They are still registered inside the Chromium profile (`chrome://apps`); nothing was changed there.
- tar1090 removed (replaced by the ADS-B section): packages `tar1090` (only a launcher, desktop entry and icon), `lighttpd`, `lighttpd-mod-deflate`, `lighttpd-mod-openssl`, `spawn-fcgi`, and the legacy decoders `dump1090-fa-minimal`, `dump1090-mutability` purged; the git install `/usr/local/share/tar1090`, `/lib/systemd/system/tar1090.service`, `/etc/default/tar1090`, `/etc/lighttpd` and the desktop link deleted. No backup kept (user's choice). readsb is the only ADS-B decoder left.
- Package review: Chromium upgraded 156.0.8078.129 → .149, `apt-get clean`, the leftovers of Firefox purged (the browser itself was already removed: its config files and `rpi-firefox-mods`). Everything else was left as it is by the user's choice (apt timers, packagekit, triggerhappy, `/opt/build`, VLC, RealVNC, rpi-connect).

## 2026-12-15

- `/etc/default/gpsd`: `GPSD_OPTIONS="-b"` (backup: `/root/hub-backup-20261215/gpsd.default`); the receiver was reset to its defaults with `ubxtool -f /dev/ttyS0 -s 9600 -p RESET`. Both tracks recorded before that (5 and 7) hold one frozen point.

## 2026-12-16

- `~/.config/libfm/libfm.conf`: `quick_exec=1` (desktop icons open without the "Execute File" question; now set by `install.sh`).
- PyGPSClient removed (user's decision: the hub's GPS page replaced it): `apt-get purge pygpsclient` (ak-rex package 1.5; only it went, nothing else), its venv `~/.pygpsclient` (70 MB), `/usr/local/bin/pygpsclient`, the desktop link and the two PATH lines in `~/.profile` (they take effect at the next login). Copies: `/root/hub-backup-20261216/` (`profile`, both `.desktop` files). No `apt autoremove` was run: 18 packages only it had pulled in are autoremovable now (jq, tk-dev, tcl-dev, python3-rasterio, libncurses-dev...; the hub uses none), next to the 6 that were before (redsea and libliquid1 among them, kept on purpose). `ubxtool` is gpsd's and stays.
- INTERCEPT removed (user's decision): `~/Documents/intercept`, its menu entry and desktop link, the rtl-sdr-blog git build in `/usr/local` (`bin/rtl_*`, `lib/librtlsdr.*`, `lib/cmake/rtlsdr`, `lib/pkgconfig/librtlsdr.pc`, `include/rtl-sdr*.h`), `/etc/ld.so.conf.d/00-local-first.conf`, udev rules `20-rtlsdr-blog.rules`, `20-rtlsdr.rules`, `rtl-sdr.rules`, `/etc/modprobe.d/blacklist-rtlsdr.conf`; then a reboot. Kept by the user's choice: `acarsdec`, `dumpvdl2`, `libacars-2` and its tools in `/usr/local`. Copies of the small files: `/root/hub-backup-20261216/intercept/` (not the library itself).
- The dongle was wedged during that removal and stayed deaf through the reboot (solved the same day by a full shutdown and power on; the library was not the cause). How a wedged dongle looks: it opens and reports its tuner, but `rtl_sdr -f 162425000` gives RMS about 1.25 (bytes 124..135) at any gain, where a live one clips on the NOAA station (RMS 55-60, bytes 0..255); 1090 MHz is no test (a live dongle reads RMS 1.2 to 3.9 there). It fools the checks: NOAA reads "clear" (silence looks like a quieted carrier), the survey probe prints the same figures on every band (noise -74.6, snr 23.1), readsb runs with 0 messages. A reboot, another librtlsdr (Debian 0.6.0-4 was tried and put back) and `rtl_biast` do not help. What wedged it is not known; the one unusual thing run before it was `rtl_test -t` with the package library (it printed "Enabled direct sampling mode, input 2" and aborted with "No E4000 tuner found"): do not run `rtl_test -t` on this dongle. After the cold start: 885 messages and 5 aircraft in 90 s indoors.

## 2026-12-17

- Mesh node renamed through the hub (`/api/mesh/owner`).

## 2026-12-18

- Sondes: a first manual build of `rs41mod` (`~/src/RS`, `/usr/local/bin/rs41mod`) was replaced the same day by the build in `install.sh` (`/usr/local/lib/uconsole-hub/sonde`, ten decoders and the type detector); both leftovers were deleted. Nothing manual remains from it.
- `/var/lib/uconsole-hub/sondes.json`: `{"frequencies": [404000000], "scan": false, "keepSamples": true}` for the first nights (one frequency without the band search; raw samples of the moments with a signal are kept in `/var/lib/uconsole-hub/sondes-iq/`). Back to the defaults on the Sondes page, Settings.
- Service `sondes` was started and is remembered as wanted: it comes back after a reboot and NOAA stays paused while it runs. Stop it on the Sondes page or the Overview.
- `sensors.db`: by hand, on the user's request, the 9 transmissions of the last 25 minutes before the GPS hold was deployed (18:08-18:32, heard on the balcony with the GPS asleep) were put at the current GPS fix (±13 m) as places with source `saved`.

## 2026-12-19

- `/var/lib/uconsole-hub/sondes.json`: `keepSamples` switched off (through `/api/sondes/settings`) after the first real flight was looked into; the frequency and the search stay as set on 2026-12-18. The night's file (`sondes-iq/20261219-112221-404000000-48000-s16.raw`, 654 MB) is kept: download or delete it on the flight's page or in the Sondes settings.

## 2026-12-23

- AXP221 coulomb counter (registers 0xE2/0xE3) set by hand from 0x98D4 (9254 mAh, above the 6699 mAh capacity: the reason `capacity` stuck at 100 %) to 0x8C8F (4681 mAh, the hub's 70 %). `capacity` then came down to the hub's figure in 15 minutes. One write; since 2026-12-24 a timer keeps it within the capacity. The old value is in `~/axp-gauge-before.txt`; `i2c-dev` was loaded with `modprobe` until the next reboot. Details in `docs/notes/hub.md`.

## 2026-12-24

- `uconsole-gauge-clamp` (script, service, timer) put on the device without a full deploy: the three files copied to `/opt/uconsole-hub/deploy/`, installed as `install.sh` does it. The next deploy does the same, nothing manual remains. It set the AXP221 counter from 6838 to 6699 mAh; checked over a reboot.

## 2026-12-25

- `uconsole-mesh-guard.service` (installed by `install.sh`, nothing manual): port 4403 of meshtasticd answers this device only. Before, anyone on the same network could read and change the node. A phone app or a CLI on another computer cannot connect over TCP any more; `systemctl stop uconsole-mesh-guard` opens the port until the next boot.
- Python packages of the hub are pinned to exact versions in `backend/requirements.txt`; fastapi went from 0.168.1 to 0.168.5.

## 2026-12-27

- Bluetooth: paired with a Core Innovations CTP500 thermal printer (`bluetoothctl pair`, not trusted). Later the same day it was added in the hub (Settings, Printer), which keeps it in `/var/lib/uconsole-hub/printer.json`. Undo: Remove in Settings (it also removes the pairing).

## 2026-12-29

- Desktop icons put on an even grid: the saved places of icons (the `[name]` sections) removed from `~/.config/pcmanfm/LXDE-pi/desktop-items-DSI-1.conf`, the desktop's pcmanfm killed once so it forgot them (`lwrespawn` starts it again; `--reconfigure` rereads the font but keeps the places). The copy from before: `desktop-items-DSI-1.conf.bak-20261229` next to it. The font of the names went from 12 to 10 pt (`desktop_font=PibotoLt 10` in that file): pcmanfm sizes a cell by it, 121x110 px became 91x102 px, 7 rows. Later the same day the user arranged the icons by hand; their places were moved onto pcmanfm's own grid once (x = 2 + n x 91, y = 2 + n x 102).
- Panel (`~/.config/wf-panel-pi.ini`, copy from before: `wf-panel-pi.ini.bak-20261229`): `cputemp`, `cpu`, `gpu` and `updater` taken out of `widgets_right` (the user: the hub shows the same, updates are made by hand). The panel reads the file again by itself. Measured over 20 s, before and after: 0.8 % of a core and 7 runs of `vcgencmd` in 10 s, then 0.2 % and none.
- Login at the boot: autologin turned off with `sudo raspi-config nonint do_boot_behaviour B3` (it comments out `autologin-user` in `/etc/lightdm/lightdm.conf`; the copy from before is `/etc/lightdm/lightdm.conf.bak-20261229`). The login window shows from the next boot. Back: `sudo raspi-config nonint do_boot_behaviour B4`.
- Look of the desktop: packages `elementary-xfce-icon-theme` and `arc-theme` installed for a trial and not used (apt also brought `gnome-themes-extra`, `gtk2-engines-murrine`, `gnome-accessibility-themes`); `fonts-inter` is used and now comes with `install.sh`. The look itself (set by the user in Appearance Settings and by hand) is saved in `deploy/desktop-look/saved` and no longer listed here. Copies from before the day's changes: `~/.config/labwc/rc.xml.bak-20261229`, `~/.config/wf-panel-pi.ini.bak-20261229`, `~/.config/pcmanfm/LXDE-pi/desktop-items-DSI-1.conf.bak-20261229`.

## OpenWebRX+ removal (2026-12-14)

- OpenWebRX+ removed (the Receiver replaced it; user's decision): 81 packages purged, the 33 from its two apt repos except `redsea` (kept for RDS, with `libliquid1`) and the 50 that only it had pulled in (js8call, direwolf, codec2, wsjtx-data, perl libraries...). The list is `/root/hub-backup-20261214/openwebrx/removed-packages.txt`; its `settings.json`, `/etc/openwebrx` and the two `.list` files are next to it. Also removed: both apt sources and their keys, `/var/lib/openwebrx`, the users `openwebrx` and `codecserver`. The packaged `acarsdec` / `dumpvdl2` went with it; the builds in `/usr/local/bin` (own libacars in `/usr/local/lib`) stay. No blanket `apt autoremove` was run: 5 packages that were autoremovable before (chromium-sandbox among them) were left alone. Undo: put the two `.list` files and keys back, `apt install openwebrx`.
