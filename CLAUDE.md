# uConsole Hub: notes for Claude

See `docs/PROJECT.md` for goals, architecture and roadmap, TODO.md for what is planned. README.md is the project's landing page: short, for people who see it for the first time. This file holds what every session needs: access, the rules, the layout of the code.

The details of each section (the user's choices, measurements, traps) are in `docs/notes/`. **Read the section's file before changing that section**, and keep it true when the code changes:

| File | About |
|---|---|
| `docs/notes/hub.md` | power and battery gauge, power saver, screen, hotspot, services after a reboot, health, journal, metrics, idle load, long lists, web console, Local AI, mesh settings backup |
| `docs/notes/mesh.md` | meshtasticd, the mesh daemon and mesh.db, links, chats, delivery, settings forms, the Mesh page |
| `docs/notes/dongle.md` | who holds the RTL-SDR dongle, desktop SDR apps, the hardware and its traps, rtl tools, radio survey |
| `docs/notes/sdr.md` | the SDR receiver: daemon, page, controls, Identify, IQ recording, sensor decoder, scanner |
| `docs/notes/sensors.md` | Sensors: rtl_433, sensors.db, places, page, frequency links |
| `docs/notes/sondes.md` | Sondes (weather balloons): the daemon, the band search, the decoders, sondes.db, launch sites, the forecast, the page and its maps |
| `docs/notes/adsb.md` | ADS-B: readsb, logger, reference data, the aircraft window |
| `docs/notes/noaa-hazards.md` | the NOAA watcher and page, Hazards from the internet |
| `docs/notes/map.md` | vector and raster maps, relief, places, popups, heat map, the reusable map code |
| `docs/notes/routes.md` | routes to a point (BRouter), road files, the stitched offline map: the user's decisions, API, acceptance |
| `docs/notes/search.md` | search on the map, offline addresses from the stored maps, the online geocoders, addresses of saved points |
| `docs/notes/gps-tracks.md` | the GPS receiver and gpsd, the position bus, the GPS follower, tracks and what they record, the GPS page |
| `docs/notes/printing.md` | the thermal printer: the print service, the printer in Settings, Bluetooth sharing, strips, the Labels page (what is asked of it: `docs/PRINTING.md`) |
| `docs/notes/desktop.md` | widget, hub windows, desktop icons, screen and speaker icons, desktop notifications and sounds |
| `docs/print/lid-card.html` | the printed card inside the screen lid (frequencies, keys); size, sources and how to render are in its header |
| `tools/screenshots/` | the README's screenshots: `node tools/screenshots/shoot.mjs` draws the real frontend with invented data around San Francisco (`demo.mjs`). Never put a screenshot of the real device into the repo: it shows places, chats and other people's nodes |
| `docs/DEVICE-CHANGES.md` | every manual change made on the device, by day. Add new ones there |

`DESIGN.md`: the design rules of the hub and the widget. Read it before adding or restyling UI.

## Device access

- `ssh uconsole` (alias in `~/.ssh/config`, host 10.10.0.180, user `mik`, key `~/.ssh/personal`). Passwordless sudo.
- The device is on Wi-Fi; its IP may change on other networks. `clockworkpi.local` via avahi is the fallback. On the work network it answers as `clockworkpi`: `ssh -o HostName=clockworkpi -o HostKeyAlias=10.10.0.180 uconsole` (the saved host key is under the home IP).
- Deploy: `deploy/deploy.sh` (work network: `SSH_OPTS='-o HostName=clockworkpi -o HostKeyAlias=10.10.0.180' deploy/deploy.sh`; `mesh-backup.sh` / `mesh-restore.sh` take the same `SSH_OPTS`). It builds the frontend, rsyncs, runs `deploy/install.sh` (venv, compiled bytecode, polkit rule, systemd units). Idempotent. It restarts the hub always and the daemons (`try-restart`) only if they run.
- Run long jobs on the device with `nohup` and a log file, not over a live SSH session (Wi-Fi drops kill them).
- Screenshot of the device screen: `ssh uconsole 'XDG_RUNTIME_DIR=/run/user/1000 WAYLAND_DISPLAY=wayland-0 grim /tmp/shot.png'`.
- Screenshots of hub pages without the device screen: `ssh -L 8765:127.0.0.1:80 uconsole`, then headless Chrome on the Mac at `http://localhost:8765/#/...` (requests arrive as local, no password; headless Chromium on the device cannot draw WebGL).

## Rules (the user's decisions: do not undo them)

System:

- Kernel packages `akrex-kernel` and `clockworkpi-kernel` are on `apt-mark hold`. Do not upgrade the kernel without asking: a bad kernel means pulling the SD card. If asked, use the Raspberry Pi `tryboot` mechanism with the device in hand.
- Prefer systemd units checked into this repo over ad-hoc changes on the device. Note every manual change in `docs/DEVICE-CHANGES.md`.
- Gone and not to be brought back: OpenWebRX+ (the SDR receiver replaced it), tar1090 + lighttpd, INTERCEPT, PyGPSClient, the Meshtastic web client (:443) and Meshtastic MUI, the Services page (`#/services`).
- `meshtasticd` is `apt-mark manual`: keep it, or `apt autoremove` takes the node away. `/boot/firmware/config.txt` must keep `dtoverlay=spi1-1cs` (the LoRa radio; `install.sh` keeps it).
- Never write the device's coordinates into the repo, docs or memory.

Security and privacy:

- Requests from the device itself (127.0.0.1 / ::1) skip the password (the widget and the hub windows use this). Never put a reverse proxy in front of the hub without removing that rule. The hub refuses any non-GET request whose `Origin` is not its own host (`refuse_cross_site` in `main.py`); clients without an `Origin` (widget, curl) pass.
- The web console ALWAYS needs the password cookie, local requests included, and a matching `Origin`: it is a shell with sudo. It never starts at boot.
- No hub endpoint may run the Meshtastic `export_config`; `security.private_key` is never sent to the hub.
- The hub must not send the user's address, position or e-mail to outside services: hazards are asked by state, planespotters photos are fetched by the browser, `USER_AGENT` in `tiles.py` stays neutral. The one exception (the user's, 2026-12-24): the text typed in the map search and the coordinates of a saved point go to a geocoder (`hub/search.py`); never the GPS position or the station. Likewise (2026-12-28) a map in a label of a place no stored map holds asks OpenStreetMap for the tiles of that place.
- OpenStreetMap and OpenTopoMap tiles are cached while browsing only (`bulk = False`): their rules forbid mass downloads.

Radio:

- The RTL-SDR dongle has one user at a time. Opening a page must never take the dongle from NOAA or ADS-B: Start and Stop are explicit.
- Never SIGKILL a process that is streaming from the dongle (SIGINT / SIGTERM only). Never run `rtl_test -t` on this dongle. A wedged dongle needs a full shutdown and power on; nothing in software helps.
- One `rtl_tcp` process per stream, one connection, SIGTERM repeated: do not "simplify" it to a kept process with reconnects.
- The SDR receiver: one listener on one frequency, RTL-SDR only.
- Mesh: do not send test messages on the public channel without asking (make a private channel with a random key, use it, delete it). The mesh daemon is the ONLY client of meshtasticd: any other TCP client steals packets. Sharing the position on the mesh is a button, never automatic.
- The hotspot is manual only, never automatic.
- Printing: nothing prints by itself, except what the user turned on in the teletype (Settings, off by default; the user's, 2026-12-27), and nothing of printing shows or runs until a printer is added and turned on in Settings. The printer is connected for one job, never kept. The teletype never turns Bluetooth on and keeps no queue.

Data and UI:

- Alerts are never deleted. The sensors database accumulates: nothing is deleted automatically except readings past `keepDays`.
- One banner a page: while the dongle check fails, `DongleProblemBar` is the only strip under the head of a dongle service's page.
- The widget's height is fixed: nothing may make the card taller. A notification never turns the screen on; a muted output plays nothing at all, alerts included.
- The browser and the widget play the same sounds sample for sample: change `lib/sound.ts` and the widget's `SOUNDS` together and bump `SOUND_VERSION`.
- No warning about small models on the AI page. No Restart button for services. Section names: Mesh, NOAA, SDR, Sensors, Sondes, ADS-B, Local AI (the service names in `services.toml` are the sidebar names).

## Device facts

- CM4, Debian bookworm, labwc desktop 1280×720. apt sources: Debian, Raspberry Pi, Meshtastic beta (OBS), ak-rex ClockworkPi repo.
- `meshtasticd` 2.7.x: LoRa SX1262 on `spidev1.0`, TCP API on :4403, config `/etc/meshtasticd/config.yaml` (`Webserver` and the GPS `SerialPath` are commented out on purpose). The name and number of the user's node never go into the repo. US region, MediumFast, Bay Area mesh, default primary channel.
- GPS: `/dev/ttyS0`, NMEA 9600, owned by `gpsd` (socket-activated, read-only `-b`).
- SDR dongle: the AIO v1 board's own RTL2832U + R820T on its internal USB hub; the plain Debian / ak-rex `rtl-sdr` package drives it.
- `readsb` 3.16 is built from source (`/usr/bin/readsb`, not a package). `ollama` with one model, `gemma3:1b`.
- Desktop apps: SDR++ Brown, SDRangel, RetroArch.

## Hub

- Code in `/opt/uconsole-hub` (owned by `mik`, venv owned by root), runs as system user `uconsole-hub`. Port 80 (IPv4 + IPv6) is opened by `uconsole-hub.socket` and passed to uvicorn (`--fd 3`). The hub is always on and listens on every interface; nothing starts on demand for web access.
- Password: `/etc/uconsole-hub/hub.env` (hash + cookie secret, generated once). Change with `sudo /opt/uconsole-hub/deploy/set-password.sh`.
- State in `/var/lib/uconsole-hub` (SQLite files have one writer each: the daemon of their section), run files in `/run/uconsole-hub` (RAM, cleared at boot).
- New SD card: `docs/SETUP.md`. `install.sh` starts with a base-system block that brings a fresh image to what the hub needs; on a set-up device it changes nothing. Keep the doc and that block in step. ADS-B (readsb), Ollama and desktop SDR apps are out of its scope.
- `deploy/dropins/` holds systemd drop-ins for units the hub manages; `install.sh` copies them.
- Adding a service: add it to `backend/hub/services.toml`, `systemctl disable` its units on the device, redeploy (the polkit whitelist is regenerated from that file). Every unit there is `disabled` in systemd and has no `[Install]`: the hub starts what ran before the reboot.
- `.backup/` (git-ignored) holds `pre-redesign-20261213.tgz`: sources before the UI redesign.

## Backend conventions (`backend/hub`)

- Layout: `main.py` keeps the app, login, system, services, SDR and alerts routes; `mesh_api.py`, `maps_api.py` (maps, tiles, places, tracks, GPS debug), `console_api.py`, `adsb_api.py`, `sensors_api.py`, `sondes_api.py`, `hazards_api.py`, `routes_api.py`, `search_api.py`, `print_api.py` are routers.
- Shared helpers, to be used instead of doing it by hand: `config.py` (`STATE_DIR`, `RUN_DIR`: no literal state paths elsewhere), `state.py` (`read_json`, atomic `write_json` / `write_text`, `fresh(path)` = parsed once per file version; every state file is written through it), `geo.py` (distance, bearing, bbox), `proc.py` (a command with a timeout, killed and reaped; `has_route`), `sqlutil.py` (`like`), `web.snapshot` (large polled answers: C JSON encoder + `ETag` / `304`; frontend side `snapshot()` in `lib/api.ts`), `journal.add(...)` (an event; a level above info is also a desktop notification).
- Idle load: a status read that starts a process goes through `hub/cache.py` (`hotspot` 8 s, `network` 10 s, `bluetooth` and `throttled` 30 s, `audio` 4 s); whatever changes the state calls `cache.drop()`. Unit states come from `services.states()`: `systemctl show` once a minute, at once when a unit got or lost its control group (a look at `/sys/fs/cgroup`) or the hub started / stopped something. New status code must use these, not run a command per request.
- The hub's background jobs are started through `_kept` in `main.py` (logged and started again if one raises). A daemon's per-event code is wrapped so one bad event cannot end its loop or thread.
- Blocking work (SD card, parsing megabytes of JSON) goes to `asyncio.to_thread`: the event loop also carries the receiver's sound.
- `services.restart_if_active` / `pause` / `resume` mark the action as the hub's own for the journal.
- numpy is in the venv for the SDR receiver only, Pillow for the print service only; the hub process itself imports neither.
- Self-tests: `python -m hub.modes`, `hub.gauge`, `hub.display`, `hub.sdr_dsp`, `hub.same_selftest`, `hub.dongle`, `hub.heard`, `hub.areas`, `hub.btinfo`, `hub.companions`, `hub.sondesdb`, `hub.sondes_daemon --selftest`, `hub.sdr_sondes`, `hub.sdr_scope`, `hub.ctp500`, `hub.print_render`, `hub.print_map`, `hub.print_strips`, `hub.print_label`, `hub.labels`, `hub.teletype`.

## Frontend conventions (`frontend/src`)

- `components/` (Layout, ui, Icon, Chart, Qr, Login...), `pages/` (one per sidebar item, its parts in `pages/<section>/`), `lib/` (api, hub context, route, theme, charts, format), `map/` (the reusable map code). Hash routes (`#/mesh`...) are used by the widget and `services.toml`. No UI kit: tokens and components are in `styles.css` / `components/ui.tsx`; tokens only.
- Use the shared pieces: `usePoll(load, interval, hiddenInterval, deps)`, `useService(id)` and `useSystem()` (`lib/hub.tsx`), `lib/prefs.ts` (localStorage JSON), `lib/usePaged.ts` (long lists, a page at a time) and `lib/useLiveLog.ts` (packet logs): both keep the old rows while a new filter loads, `lib/useDebounced.ts`, formatters only in `lib/format.ts`, `components/sections.tsx` (icon and colour of every section), `components/ServiceBar.tsx` (`useDongleCost`, `ServiceOffBar`, `DongleProblemBar`), `components/MetricCharts.tsx`, `SettingRow` / `SettingGroup` / `WithUnit` (a setting is a line: text left, control right), `Empty pane`, `Loading`, `Skeleton`, `components/Popover.tsx`, `components/HelpButton.tsx` (a "?" next to a thing that opens a card saying what it means).
- `useConfirm` instead of `window.confirm`; `useNotify()` / `useToast()` for messages (background events are raised in `components/HubNotifications.tsx`); `lib/clipboard.ts` (`navigator.clipboard` is missing over plain HTTP).
- New lazy code goes through `lazyPage` (`components/PageGuard.tsx`), never `React.lazy`: after a deploy an open window asks for chunks that are gone, and `PageGuard` reloads the page once. The hub sends `index.html` with `no-cache` and `/assets/*` as immutable; scripts and stylesheets are sent as the `.gz` the build puts next to them (`gzipAssets` in `vite.config.ts`, `AppFiles` in `main.py`).
- Keep MapLibre, echarts and xterm out of the first script: pages outside the maps import map colours from `map/colors.ts`, never from `map/layers.tsx`.
- One window per thing for the whole app: `useAircraftWindow().open(hex)`, `useNodeWindow().open(id)`; a sonde's flight is a page, not a window (`#/sondes/flight/<id>`, `openFlight(id)` in `pages/sondes/util.ts`); one node popup (`pages/mesh/NodePopup.tsx`); a frequency one can listen to is a `FreqLink`; a point's popup is `InfoPopup` + `PointPlace` with `CoordsInline`; one row for a track (`pages/map/TrackRow.tsx`).
- The sidebar fits 720 px without scrolling through a `max-height: 760px` rule: keep it fitting when a section is added.
- No prettier config in the repo; the style is `--single-quote --jsx-single-quote --tab-width 4 --no-semi --print-width 150 --trailing-comma none --single-attribute-per-line`.
- Desktop scripts use `#!/usr/bin/python3`, not `/usr/bin/env python3`.

## Git and releases

Repo: https://github.com/miksrv/uconsole (public: nothing private goes in, see the privacy rules above).

Now (first import): commits go straight to `main`, only when the user asks, in the batches of the local plan `docs/COMMIT-PLAN.md` (not in git). Whole files per commit. Short English titles in the imperative, no attribution trailers.

From release 1.0.0 on (as in `arduino-weather-station`):

- `main` is protected: changes come only through a PR. Branches are named after the release they ship in: `release/X.Y.Z`; another PR for that release is merged into that branch, not into `main`.
- Before opening a PR: bump `"version"` in `frontend/package.json` (almost always **patch**; **minor** for noticeable new features or UX changes; **major** practically never) and add a section to the top of `CHANGELOG.md`: `## X.Y.Z`, then `### Patch Changes` / `### Minor Changes` / `### Major Changes`, then short one-line bullets. English only.
- CI (`.github/workflows`): UI Checks (build, the changelog has the version), API Checks (compile, self-tests, shellcheck), Release (attaches the built archive to a published release). A new self-test that needs no hardware goes into the list in `api-checks.yml`.
- Release: only after the PR is merged into `main` and the user asks for it. Tag the merge commit `v<version>` and create the GitHub release (title = tag, body = that version's `CHANGELOG.md` section without the `## X.Y.Z` heading, marked latest) in one command: `gh release create vX.Y.Z --target main --title vX.Y.Z --notes-file <section.md> --latest`.
