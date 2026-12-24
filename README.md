# uConsole Survival OS

An autonomous field computer on a ClockworkPi uConsole: not a set of programs but one operating environment for emergencies, autonomous travel and field research.

> Your computer should remain useful when the network disappears.

The uConsole keeps most of its functions without internet, mobile coverage or cloud services. The base stays a full Raspberry Pi OS (Linux); the project is a software layer on top with its own interface and services (the hub, the desktop widget, systemd units).

## Directions

| Direction | What it covers | Today | Missing |
|---|---|---|---|
| **SURVIVE** | information, safety, resources, instructions | local AI chat | offline library (Kiwix: Wikipedia, WikiMed, iFixit), field guides, checklists, encrypted vault |
| **NAVIGATE** | maps, GPS, routes, orientation | vector and raster maps stored for offline use (topo, satellite, added sources), relief (hillshade, contours, heights), live GPS and a GPS page (sky, signals), tracks, points / routes / areas, distance, azimuth and area, GPX / KML / GeoJSON import and export | navigation to a point, editing saved shapes, magnetic declination, route profile |
| **COMMUNICATE** | radio, LoRa, local network, messages | Meshtastic client and mesh monitor, hotspot, SDR receiver in the browser | file drop over the hotspot |
| **MONITOR** | weather, environment, batteries, sensors | NOAA weather radio alerts, weather alerts / earthquakes / wildfires from the internet, ADS-B, 433 MHz sensors (rtl_433), battery and system charts, event journal | Radiacode dose rate, weather offline (barometer, forecasts over radio) |
| **OPERATE** | the system itself, hardware, power | services, power saver, screen, console, settings, health check, Meshtastic settings backup | profiles (field / home), GPS time sync, full backup |

## Goals

1. **Field / emergency computer.** Works fully offline: comms (Meshtastic LoRa), receivers (SDR, ADS-B), GPS, radiation meter, offline knowledge and maps, local LLM.
2. **Networked helper at home or work.** The uConsole stays on the LAN; every tool is used from a browser on the MacBook or a phone.
3. **Fast and lean.** Services are switched on from a web control panel when needed. What runs keeps running: after a reboot the hub starts again what was running before.
4. **Never miss a message.** Meshtastic runs all the time and every message is stored on the device, whether or not a browser is open.

## Hardware

| Part | Details |
|---|---|
| Compute | Raspberry Pi CM4 Rev 1.1, 4 cores, 8 GB RAM, 128 GB SD |
| OS | Debian 12 (bookworm), Raspberry Pi desktop on labwc (Wayland) |
| Kernel | ak-rex build `6.12.94-v8-16k+`, **on hold** (7.3.1 skipped on purpose) |
| Extension board | HackerGadgets RTL-SDR/LoRa: RTL2838 SDR (USB), SX1262 LoRa (`spidev1.0`), GPS (`/dev/ttyS0`), RTC |
| Bluetooth | Built-in |
| External | Radiacode 102 (BLE + USB) |

## Architecture

```
Browser (Mac / phone)
        │  http://clockworkpi.local
        ▼
┌───────────────────── uConsole ─────────────────────┐
│  Hub (always on, small)                            │
│   • overview: battery, CPU, temp, disk, network,   │
│     charts of the last 15 min to 24 h              │
│   • start / stop services, links to their UIs      │
│   • Meshtastic history and chat                    │
│   • NOAA alerts, offline map, tracks, AI chat      │
│   • power, hotspot, screen                         │
│   • web console (shell in the browser)             │
│                                                    │
│  Restored at boot: what ran before (Meshtastic...) │
│  On demand:        NOAA watcher, SDR receiver,     │
│                    Sensors, readsb + ADS-B logger, │
│                    Ollama, web console             │
└────────────────────────────────────────────────────┘
```

Key rules:

- The hub controls only a whitelist of systemd units (polkit rule, no blanket sudo).
- The RTL-SDR dongle has one owner at a time. Once NOAA is started, ADS-B, Sensors, the SDR receiver and desktop SDR apps (SDR++, SDRangel via `uconsole-sdr-run`) pause it, and it resumes after.
- Services the hub manages are `disabled` in systemd: the hub remembers every Start and Stop and, once per boot, starts what was running (Meshtastic on a new card). The web console and the SDR receiver never start at boot.
- The hub needs a login: it can switch radios on and off.
- The hub is always running and listens on every interface: it answers as soon as the device joins a Wi-Fi network or its hotspot is turned on. Nothing has to be started for web access.
- The web console is a shell as the desktop user: on demand, off after a reboot, and it always asks for the hub password (also on the device itself).

## Roadmap

1. ✅ **Foundation**: hub (dashboard, service control, login), deploy script, lean boot (9.5 s), GPS handed to gpsd.
2. ✅ **ADS-B**: own section in the hub (`#/adsb`), replaced tar1090 (2026-12-14). readsb decodes on demand; the hub logs every aircraft, its passes and tracks, every Mode S message (decoded by the hub), range per direction and altitude. Live map with trails, airports and frequencies, history, message log, stats, receiver settings. Offline aircraft and airport databases; photo and route lookups while online.
3. ✅ **Meshtastic**: the hub is a full client and monitor of the node (`#/mesh`). Chats (channels and direct messages, replies, emoji reactions, creating / sharing / deleting channels), a table of nodes with what each one reports, a map and a graph of who hears whom (worked out of every packet while the uConsole listens, kept 90 days), activity (range records, kinds of packets, the packet log) and the settings of the node. The :443 web client and MUI are retired (2026-12-14). Live position: the node can share the hub's position as it changes (a switch, off by default).
   ✅ **Desktop widget**: conky-like card with hub address, services and Meshtastic messages.
4. ✅ **Field kit**: Wi-Fi hotspot (manual, hub + widget, QR code), battery estimate, power saver, clean shutdown at low battery, shutdown/reboot.
5. ✅ **Maps**: online map while there is internet, offline vector maps (region download in the hub), live GPS, station, Meshtastic nodes and aircraft on the map, track recording with GPX export (hub + widget).
6. ✅ **Radio**: NOAA Weather Radio SAME alerts (hub banner, widget, desktop notification with a siren), the hub's own SDR receiver (waterfall, NFM / AM / SSB / WFM audio in the browser, bookmarks, scanner, recordings; it replaced OpenWebRX+). What it still lacks is in `TODO.md`.
7. ✅ **Local AI chat**: Ollama behind the hub, streaming, history in the browser.
   ✅ **UI**: sidebar layout, light and dark themes, phone layout, resource charts, web console; desktop widget in the same look.
   ✅ **Journal**: one feed of what happened (messages, alerts, aircraft emergencies, power, GPS, services, power loss), with "since you last looked".
   ✅ **Sensors**: 433 MHz sensors through `rtl_433` (weather stations, tire pressure, remotes), each with its readings, log and the places it was heard.
   ✅ **Hazards**: weather alerts, earthquakes and wildfires of the state from the internet, on the map; what is near is told.
   ✅ **Health and GPS**: a checklist of the hardware on the Overview (power supply, SD card, clock, LoRa, dongle, GPS), a GPS page with the sky plot.
8. **Radiacode 102**: BLE reader, dose-rate log and chart, alerts.
9. **Offline kit**: Kiwix (Wikipedia, WikiMed, iFixit), docs, GPS time sync, encrypted vault.
10. **Other Bluetooth devices**.

## Maps

- Offline base map as [Protomaps](https://protomaps.com/) vector tiles: one `.pmtiles` file per region, cut from the planet build with `pmtiles extract --bbox`, plus local fonts and sprites. Rendered in the browser with MapLibre GL, so the device only serves files.
- With internet and no stored region the map shows the whole world from the same planet build: the hub fetches the needed pieces (the build has no CORS headers for browsers). A stored region works anywhere.
- "Download region" in the hub: current view, a radius around your position, or a world overview; pick the detail, check the size, download in the background. 50 km around a point at zoom 14 is about 60 MB.
- Raster maps (USGS Topo and Satellite, OpenTopoMap, OpenStreetMap, any added XYZ source) go through the hub's tile cache: what was looked at once works offline. Areas of USGS maps and added sources can be stored ahead of time: draw the area on the map, pick the detail, see the size.
- Do not bulk-download raster tiles from tile.openstreetmap.org or OpenTopoMap: their usage policies forbid it. The hub caches them while browsing only.

## ADS-B

- readsb decodes 1090 MHz and writes `aircraft.json`; its Beast output (127.0.0.1:30005) goes to the hub's logger (`uconsole-adsb`), which decodes every message itself (`hub/modes.py`) for the message log.
- Kept on the SD card: aircraft, passes, tracks (thinned: a point every 30 s or on a turn / climb), range per 5° sector and altitude band, hourly counts. Messages stay in RAM for 3 hours.
- Offline data, downloaded from the Settings tab: aircraft database ([tar1090-db](https://github.com/wiedehopf/tar1090-db), from the Mictronics database: registration, type, owner, military flag), airports, runways and frequencies ([OurAirports](https://ourairports.com/data/), public domain). Countries of ICAO address blocks come from ICAO Annex 10 (in the repo).
- Online, if allowed in Settings: route of a callsign and airframe facts from [adsbdb](https://www.adsbdb.com/) (asked by the hub, cached), photos from [planespotters.net](https://www.planespotters.net/) or, when it has none, [airport-data.com](https://airport-data.com/) (loaded by the browser, shown with the source and a link).

## Data credits

Map data: [Protomaps](https://protomaps.com/) basemap builds of [OpenStreetMap](https://www.openstreetmap.org/copyright) data, USGS (Topo, Imagery), [OpenTopoMap](https://opentopomap.org/), Terrain Tiles on AWS (heights). Hazards: National Weather Service, USGS earthquakes, NIFC wildfires; county shapes from the US Census. Aircraft: tar1090-db / Mictronics, OurAirports, adsbdb, planespotters.net, airport-data.com.

## Stack

- Backend: Python (FastAPI). The Meshtastic, Radiacode and BLE (`bleak`) libraries are Python.
- Frontend: React + TypeScript (Vite), built on the Mac, served as static files by the backend.
- UI: own components and tokens in `frontend/src/components` and `styles.css` (same look as pocket-factory: JetBrains Mono, hairline cards, light and dark themes). Charts: ECharts. Terminal: xterm.js. Fonts are bundled: the device works offline.
- Deploy: `rsync` over SSH (`ssh uconsole`), systemd units in this repo.

## Development

```sh
deploy/deploy.sh                 # build and install on the device (ssh alias "uconsole")
deploy/mesh-backup.sh            # save the Meshtastic node settings to backups/ (not in git)
deploy/mesh-restore.sh <file>    # write them back to the node
cd frontend && npm run dev       # local UI, API proxied to http://clockworkpi.local
                                 # (HUB_TARGET=http://10.10.0.180 npm run dev)
```

New SD card: [docs/SETUP.md](docs/SETUP.md).
