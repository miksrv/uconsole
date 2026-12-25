<a id="top"></a>

<div align="center">

<img src="frontend/public/icon.svg" alt="" width="88">

# uConsole Hub

**Your computer should remain useful when the network disappears.**

Maps, routes, mesh messages, aircraft, weather radio and a software radio<br>
on a [ClockworkPi uConsole](https://www.clockworkpi.com/uconsole), in one web interface that works offline.

[What it does](#what-it-does) · [Hardware](#hardware) · [Install](#install) · [Docs](#documentation) · [Changelog](CHANGELOG.md) · [Report a bug](https://github.com/miksrv/uconsole/issues/new?template=1-bug.yml)

[![Release](https://img.shields.io/github/v/release/miksrv/uconsole)](https://github.com/miksrv/uconsole/releases)
[![UI Checks](https://github.com/miksrv/uconsole/actions/workflows/ui-checks.yml/badge.svg)](https://github.com/miksrv/uconsole/actions/workflows/ui-checks.yml)
[![API Checks](https://github.com/miksrv/uconsole/actions/workflows/api-checks.yml/badge.svg)](https://github.com/miksrv/uconsole/actions/workflows/api-checks.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

<img src="docs/images/map.webp" alt="The map with a bicycle route along the San Francisco waterfront" width="900">

</div>

The hub turns the uConsole into a field computer. It runs on the device itself, starts with it and answers on its own screen, on a laptop or on a phone over the built-in hotspot. No cloud, no account, no subscription.

- **Works offline.** Maps, search, routes, chats and history are stored on the device.
- **One place for every radio.** LoRa, GPS and the SDR dongle, switched on when you need them.
- **Yours only.** Nothing is sent anywhere to make it work. Each online lookup is [listed below](#what-goes-online).

## What it does

### Find the way without internet

Download a region once: vector maps, relief, roads and addresses. Then search for a street, build a route on foot, by bike or by car, and follow it by GPS. If no road leads to the place, the route goes to the nearest one and shows the rest as a dashed line. Record tracks, save points, import and export GPX, KML and GeoJSON.

### Talk when there is no signal

<img src="docs/images/mesh-chat.webp" alt="A chat in a private Meshtastic channel" width="900">

A full [Meshtastic](https://meshtastic.org) client. Channels and direct messages, replies, reactions and delivery states. Every message is kept on the device, whether a browser is open or not.

<img src="docs/images/mesh-map.webp" alt="The map of mesh nodes and the links between them" width="900">

See who hears whom, how far and how well: a live map and a graph of the mesh, worked out from every packet the node receives.

### See what flies above

<img src="docs/images/adsb.webp" alt="Aircraft around San Francisco Bay with their trails" width="900">

Aircraft straight from their transponders: position, height, speed and trail, with the type and the owner from an offline database. History, records and the range of your antenna.

<img src="docs/images/sondes.webp" alt="The flight of a weather balloon with its landing forecast" width="900">

Weather balloons too: the hub finds a radiosonde by its signal, draws the flight with temperature, humidity and wind, and works out where it will land.

### Listen to the radio

<img src="docs/images/sdr.webp" alt="The receiver with a spectrum and a waterfall" width="900">

A software receiver in the browser, 24 MHz to 1.7 GHz: waterfall, FM, AM and SSB, bookmarks, a scanner, and recordings of sound or raw signal.

### Know what is around

<img src="docs/images/sensors.webp" alt="The list of wireless sensors heard nearby" width="900">

Weather stations, thermometers, door alarms and tire sensors nearby, decoded and logged with the places they were heard.

NOAA Weather Radio is decoded on the device: an emergency alert sounds a siren even with no internet. When there is internet, weather alerts, earthquakes and wildfires appear on the map.

### Keep an eye on the device

<img src="docs/images/overview.webp" alt="The overview: battery, services, health, GPS" width="900">

Battery and time left, a health check of the hardware, services, power saver, hotspot, an event journal, a terminal and a small AI chat that runs locally. A widget on the uConsole's desktop shows the main things without opening anything.

### On a phone as well

<div align="center">
<img src="docs/images/phone-overview.webp" alt="The overview on a phone" width="270">
<img src="docs/images/phone-map.webp" alt="The map on a phone" width="270">
<img src="docs/images/phone-mesh.webp" alt="A mesh chat on a phone" width="270">
</div>

<sub>The pictures show the real interface with invented data: the people, nodes, sensors and flights do not exist.</sub>

## Hardware

| Part | Used |
|---|---|
| Computer | ClockworkPi uConsole with a Raspberry Pi CM4 (8 GB RAM, 128 GB card) |
| Radios | [HackerGadgets](https://hackergadgets.com) extension board: RTL-SDR, LoRa (SX1262), GPS, clock |
| System | Raspberry Pi OS Bookworm with its desktop |

This is the one set it is built and tested on. Other uConsole builds may need changes in `deploy/`. The dongle does one job at a time: aircraft, sensors, balloons, weather radio or the receiver.

## Install

On your computer you need Node.js 22.12 or newer, `rsync`, and SSH access to the uConsole with passwordless `sudo`.

```bash
git clone https://github.com/miksrv/uconsole.git
cd uconsole
HOST=<user>@<uconsole address> deploy/deploy.sh
```

The script builds the interface, copies everything to `/opt/uconsole-hub` and installs what is missing. It prints the hub password once: save it. After the first install reboot the uConsole and open `http://<its hostname>.local`.

The same command updates it later. The archive of a [release](https://github.com/miksrv/uconsole/releases) has the interface already built: unpack it and run the same script, Node.js is not needed. Starting from a blank card: [docs/SETUP.md](docs/SETUP.md). The aircraft decoder (readsb) and the local AI (Ollama) are installed separately.

> [!NOTE]
> The installer is made for a uConsole that is dedicated to the hub. Besides packages, systemd units and a hotspot profile it changes system settings:
>
> - boot files: turns on SPI1 for LoRa, takes the serial console off the GPS port, holds the kernel packages
> - `meshtasticd` and `gpsd` get the hub's configuration, the Meshtastic API is closed to the network
> - the TV driver of the SDR dongle is blocked, `readsb` and `ollama` no longer start at boot by themselves
> - the desktop stops asking "Execute File?" before it starts an icon
>
> Read [`deploy/install.sh`](deploy/install.sh) first if the device has other jobs.

## What goes online

Everything above works without internet, apart from the first download of maps and databases. When there is a connection, the hub also uses it for:

| What | Sent | How to avoid it |
|---|---|---|
| Address search the stored map could not answer | the text typed, the map's centre to a degree | stay offline |
| The address of a saved point | the point's coordinates | stay offline |
| Weather alerts, earthquakes, wildfires | the name of the state | Settings |
| Aircraft routes and photos | the callsign or the aircraft's number | ADS-B > Settings |
| Map tiles that are not stored yet | which tiles | download the region first |

Your GPS position is never sent. The hub asks for a password from every device but the uConsole itself, over plain HTTP: keep it on a network you trust.

## Documentation

- [Goals, architecture, roadmap](docs/PROJECT.md)
- [Setting up a new SD card](docs/SETUP.md)
- [Notes on each part](docs/notes): decisions, measurements, traps
- [Design principles](DESIGN.md)
- [What is planned](TODO.md)

## Development

```bash
cd frontend
npm ci
HUB_TARGET=http://<uconsole address> npm run dev    # the interface on this computer, data from the device
```

The backend is Python (FastAPI) in `backend/hub`, the interface is React and TypeScript in `frontend/src`, the desktop widget is in `widget/`. Many modules carry a self-test: `python -m hub.modes`, run from `backend/`. The pictures above are made by [`tools/screenshots`](tools/screenshots/shoot.mjs).

Ideas and fixes are welcome: open an [issue](https://github.com/miksrv/uconsole/issues) first, so we can agree on the way.

## Credits

Built on [Meshtastic](https://meshtastic.org), [readsb](https://github.com/wiedehopf/readsb), [rtl_433](https://github.com/merbanan/rtl_433), [multimon-ng](https://github.com/EliasOenal/multimon-ng), [RS](https://github.com/rs1729/RS) sonde decoders, [BRouter](https://github.com/abrensch/brouter), [MapLibre](https://maplibre.org), [Protomaps](https://protomaps.com), [ECharts](https://echarts.apache.org) and [xterm.js](https://xtermjs.org).

Map data: [Protomaps](https://protomaps.com/) basemap builds of [OpenStreetMap](https://www.openstreetmap.org/copyright) data, USGS (Topo, Imagery), [OpenTopoMap](https://opentopomap.org/), Terrain Tiles on AWS (heights). Addresses: [Photon](https://photon.komoot.io/) and [Nominatim](https://nominatim.org/) (OpenStreetMap data). Hazards: National Weather Service, USGS earthquakes, NIFC wildfires; county shapes from the US Census. Aircraft: tar1090-db / Mictronics, OurAirports, adsbdb, planespotters.net, airport-data.com. Radiosonde launch sites: [SondeHub](https://sondehub.org) and its contributors, [CC BY-SA 2.0](https://creativecommons.org/licenses/by-sa/2.0/) (`backend/hub/data/sonde_sites.json`, shortened; see the README next to it).

## License

[MIT](LICENSE) © Misha Topchilo. `backend/hub/data/sonde_sites.json` is shared under CC BY-SA 2.0. The programs and libraries it installs keep their own licenses; the Meshtastic Python library is GPL-3.0.

<p align="right"><a href="#top">Back to top</a></p>
