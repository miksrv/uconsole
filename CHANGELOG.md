# CHANGELOG

## 1.3.0

### Minor Changes

- Labels: a place code has the same choice of a place as the map block: on a map, from the saved points, or typed; its map can also take the position of the uConsole from the GPS
- Labels: a new beginning, Stone: where and when it was found, with a code of the place
- Mesh: the Share window of a channel prints its name and QR code

### Patch Changes

- Labels: the lists of beginnings and of saved labels scroll, and no window is taller than the screen
- Labels: the saved points are a list from the start, as wide as the fields under it
- Labels: the coordinates and the name of the point written beside a place code change with the point
- Labels: a place code with nothing in it yet prints an empty square instead of a code that reads as nothing
- Labels: the buttons of the question about unsaved changes fit a phone

## 1.2.0

### Minor Changes

- Screen off when idle and Lock when idle on the Power page: after a chosen time without input the screen goes off, or asks for the password; not while the receiver, an SDR program or a game is on it
- Mesh: "@" in a channel offers the nodes that wrote there, a click on a quote shows the message it is of
- The desktop has one look: icons of the panel, the menu and the programs in the hub's style, the widget in the colours and the font of the system
- The look of the desktop is kept in the repo and applied to a new system; what it replaces is backed up first

### Patch Changes

- A deploy no longer moves the icons on the desktop
- The power saver brings back a screen that had gone off by itself
- The brightness keys work on the locked screen too

## 1.1.0

### Minor Changes

- Printing on a Bluetooth thermal printer (CTP500): the printer is added in Settings, and nothing of printing shows or runs until it is added and turned on
- Print buttons across the hub: statistics of the uConsole, Mesh, ADS-B and Sensors, a summary of a period, and cards of a mesh node, an aircraft, a sensor, a sonde, a saved point, a track with its map, a weather alert and an earthquake, each with a preview before printing
- Labels: an editor of your own strips with text typed on the paper, lists with marks or boxes to tick, pictures and photos, QR codes (link, contact, Wi-Fi, place and more), a map of a place, lines, frames and two columns side by side; labels are saved on the uConsole and start from ready beginnings
- Teletype: chosen events (weather radio alerts, weather alerts, earthquakes nearby, Mesh messages) print the moment they come; off until turned on, and the Health card says whether it is on

### Patch Changes

- Mesh messages are dated by the uConsole's clock, not the radio's, which had run a day ahead; stored messages and nodes are repaired
- The picker of a point's icon is one shared window
- A track that ends while a strip prints no longer cuts it: the track and the printer take Bluetooth in turn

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
