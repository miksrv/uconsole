# CHANGELOG

## 1.0.2

### Patch Changes

- The sidebar shows the version of the hub next to the connection dot, a click opens the project on GitHub
- The battery line at the bottom of the menu is no longer cut off on small phones

## 1.0.1

### Patch Changes

- Dependabot no longer offers numpy 2.5 and newer: they need Python 3.12, the uConsole has 3.11

## 1.0.0

The first release: the uConsole as an offline field computer with one web interface.

### Major Changes

- Hub: overview, services, health check, event journal, charts, web console; password login, light and dark themes, phone layout
- Map: vector maps stored per region, topographic and satellite maps, relief, points, routes and areas, GPX / KML / GeoJSON import and export
- Search on the map: saved points, mesh nodes, sensors, tracks, streets, places and addresses, without internet too; saved points show their address
- Routes on foot, by bike and by car, computed on the device and followed by GPS; where no road leads, a dashed line shows the rest of the way
- Tracks: GPS recording with Bluetooth, Wi-Fi, sensors and a radio survey along the way
- Mesh: a full Meshtastic client with chats, nodes, a map and a graph of links, activity, a packet log and the node's settings
- ADS-B: live aircraft map, history, message log, statistics and offline aircraft and airport databases
- SDR: a receiver in the browser with a waterfall, FM / AM / SSB, bookmarks, a scanner, decoders and recordings
- Sensors: 433 MHz weather stations, alarms and tire sensors, each with its readings and the places it was heard
- Sondes: weather balloons found by their signal, with the flight, charts and a landing forecast
- NOAA: weather radio alerts decoded on the device, with a siren
- Hazards: weather alerts, earthquakes and wildfires of the state from the internet, on the map
- Local AI: a chat with a small model that runs on the device
- Power: battery gauge and time left, power saver, clean shutdown at low battery
- Hotspot for a phone or a laptop, switched on by hand, with a QR code
- Desktop: a widget, section icons and notifications with sounds
- One script installs and updates everything, from a blank card too
