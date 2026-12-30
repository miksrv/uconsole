# TODO

What is planned and not built yet. The roadmap by direction is in `docs/PROJECT.md`; this file is the working list.

## Receiver (`#/sdr`)

The hub's own SDR receiver replaced OpenWebRX+ (removed 2026-12-14). This is what OpenWebRX+ had and the
Receiver does not, sorted by what was decided.

Decided (2026-12-14):

- One listener, one frequency. Several listeners on different frequencies inside one span are not needed.
- RTL-SDR only. Other receivers (Airspy, SDRplay, HackRF through SoapySDR) are not needed.
- Of the decoders about half are wanted; which ones is still to be picked from the table below.

### Receiver and interface

- [ ] Profiles: ready sets of band + settings (span, mode, step, gain, squelch), picked in one click. Wanted. A first step is done: the Band list (built-in bands set the mode, step and span and remember the last frequency). Still to do: the user's own profiles, with gain and squelch.
- [ ] Audio compression (OpenWebRX+ uses ADPCM; the Receiver sends plain PCM, 64 kB/s). Matters on a weak link and for the battery.
- [ ] Dongle settings: frequency correction (ppm), bias tee, direct sampling for HF. Only the gain is there now.
- [ ] More modes: CW, DSB, synchronous AM.
- [ ] Audio processing: noise reduction, notch filter.
- [ ] RDS for FM broadcast (station name, text). Stereo WFM.
- [ ] Compressed recordings (WAV is about 3.8 MB a minute).
- [ ] The sound goes on when another section of the hub is opened (it stops with the page now).
- [ ] Scanner: a log of what was heard and when.

### Decoders

ISM sensors are built (the Sensors section). The rest, by use for a survival computer, most useful first:

| Decoder | What it gives | Effort here |
|---|---|---|
| APRS / packet (144.39 MHz) | positions and messages of radio amateurs, on the hub map | low: `multimon-ng` is installed |
| POCSAG | pager messages | low: `multimon-ng` |
| ACARS, VDL2 | aircraft messages, fit the ADS-B section | medium: `acarsdec` and `dumpvdl2` are in `/usr/local/bin` |
| AIS | ships on the map | medium: needs a decoder |
| FT8 / FT4 / WSPR | long distance on HF | medium; little use without an upconverter or direct sampling |
| SSTV, fax, RTTY, NAVTEX | pictures and text on HF | the same note about HF |
| Digital voice (DMR, D-Star, YSF, NXDN, M17) | repeaters | high: needs vocoders |
| DAB, HD Radio | digital broadcast | high; no DAB in the US |

### Background work

- [ ] A decoder or the scanner that runs with no page open and keeps a log. Today the dongle idles without a page (a recording is the exception).
- [ ] A schedule for the services that share the dongle, in the settings (user's idea 2026-12-18): by time of day one service gives the dongle to another and gets it back. The first case: at night NOAA gives it to Sondes for 2-3 hours around the 03:00 launch, then NOAA listens again. The same schedule serves "Sensors until morning", satellite passes and scheduled IQ recordings (see Ideas). A schedule the user wrote is an explicit Start: nothing switches by itself without one.

## Sondes (weather balloons)

Decided 2026-12-18. A new section like Sensors: its own service, database and page. The nearest launch
site is Oakland (station 72493): Vaisala RS41-SG on 404.0 MHz, twice a day, about 15:00 and 03:00 local
winter time, a flight of about two hours (looked up on SondeHub).

Decided:

- Nothing from the internet is stored or shown (user's choice): SondeHub is only a place to look up by
  hand whether a launch happened. The database holds what the own antenna heard, nothing else.
- The main map gets a small layer, like the aircraft. The full map (trajectory, landing forecast, old
  flights) is on the Sondes page.
- The service holds the dongle while it runs (`uses = ["rtlsdr"]`), Start and Stop by hand. That is fine.
- The decoders (project RS, `github.com/rs1729/RS`, GPL) are built on the device from their sources, not
  copied into the repo.
- One release with all of it, not a page that grows piece by piece.

Built 2026-12-18 (see `docs/notes/sondes.md`): the daemon with the band search and the model found from
the signal, the decoders built by `install.sh`, `sondes.db`, the launch site list, the landing forecast,
the page (flights, map, log, settings, a flight window) and the small layer on the main map.

First real flight 2026-12-19 (RS41-SG from Oakland, 2359 frames, 6.5 km up to 14 km down; the figures and
the comparison with SondeHub are in `docs/notes/sondes.md`, "The first flight"). After it: two RS41
decoders side by side, the decoder kept over a lost sonde, the burst height worked out when the top was
not heard, a weaker wind near the ground in the forecast, a flight as a page instead of a window, the raw
signal listed, downloaded and deleted on the pages.

- [x] Look at the first night: how many frames, from what height and distance, the signal level. Checked on
  the real flight: the decoder chain, the detector, the forecast.
- [ ] The antenna: indoors half of the frames were lost and nothing was heard under 6.5 km, with the sonde
  well over the horizon all the way. Try the next launch by a window or outside, and a higher gain
  (the samples reached 6 % of full scale at gain 40).
- [ ] Listen to a launch with the changes of 2026-12-19: how many frames the two decoders give together,
  the load, the flight's page and the main map's layer and popup while the sonde is in the air.
- [ ] The forecast while the sonde rises: 25 to 95 km off below 20 km (the winds above are not known).
  Needs a wind profile from somewhere (the last flight heard from the same site, hours old?) or stays rough.
  It lands at the launch site's height: the relief of the maps could give the ground there.
- [ ] From the review of 2026-12-18, left for after the first real sonde (they need a real signal to judge):
  - signal over noise is about 0 for a sonde that is already transmitting when the channel is first listened to
    (`Level` learns its noise from the first seconds): on a frequency found by the band search, and on the Receiver's
    Decode. Seed the noise from the sweep, or from the rest of the span. It also weakens `SAMPLES_OVER_DB` and
    `DETECTOR_SNR_DB` there.
  - a serial heard again with its frame counter started over (power-cycled, reused): the new frames are dropped by
    `UNIQUE (sonde, frame)`. Start a new flight when the known one is hours old.
  - a decoder process that dies is not started again within a stay, and the status does not say so.
  - the settle after a retune is counted in bytes, not time: old samples waiting in the socket may pass for new.
  - `/api/sondes/air` and `/flights/{id}` read every frame and compute the forecast at every poll, under one lock
    with Forget: cache by the flight's frame count.
  - `sdr_decode._stop_proc` waits up to 2 s for rtl_433 in the receiver thread (older than Sondes).
  - the state message of the Receiver grows with the bookmarks and is sent per decoded packet; the hub's relay
    takes 64 KiB at most (older than Sondes, not measured).
  - `formatHeight`, `formatClimb` and the like live in `pages/sondes/util.ts`, not in `lib/format.ts`.
- [ ] Decoder view of the Receiver: check on a real sonde (wave, bits, frame marks, steps); look at the sensors' side of the SDR page
  in a browser; a picture of the signal for the Sensors service (it would have to take the samples through the hub); bits for the other models (their baud and header from the decoders' sources).
- [ ] Receiver's Decode inside 400-406 MHz decodes the sonde on the tuned frequency (built 2026-12-18): check it
  on a real sonde or on the kept samples of the first night, and look at the detector's load (60 % of a core
  until the first frame).
- [ ] The profile by height (temperature, humidity, wind against the height): needs a chart with a value
  axis instead of time. The flight's page draws them over time today.
- [ ] After a flight thin its frames to one in 5 s (a flight is about 7000 frames; two a day are about
  300 MB a year when all are kept). Nothing else is deleted. The user's decision.
- [ ] The band around 1680 MHz (some sites use it): other decoders, a weak stock antenna there.
- [ ] The night launch by a schedule: see "Background work" above.

## Phone app and notifications

Discussed 2026-12-14. Use case: the uConsole receives mesh messages, the phone tells about them.

### PWA with push (will be done)

- [ ] HTTPS for the hub: own CA, its profile installed on the iPhone once, certificate for `clockworkpi.local` (Let's Encrypt gives nothing for `.local` and needs internet to renew). Port 80 stays for the widget and local requests. No reverse proxy (the no-password rule for local requests).
- [ ] One name for every network: a PWA and its push subscription belong to the address. `clockworkpi.local` works at home and on the hotspot; check that the work network passes mDNS.
- [ ] Web app manifest and a service worker, so the hub installs on the home screen (iOS 16.4+ gives push only to an installed PWA).
- [ ] Web Push for new mesh messages, then for the other background events (NOAA alert, low battery).

Known limit: push travels through Apple's servers, so the hub and the phone both need internet. On the hotspot without internet there is no push; the messages wait in the hub (the daemon stores them whether a page is open or not, and they are never removed by age).

### Own iPhone app: Meshtastic client and hub remote (idea)

Discussed 2026-12-21, not started. Why: the user dislikes the UI/UX of the official Meshtastic app, and the hub needs a link to the phone that works in the background with no internet, Wi-Fi or hotspot.

One native app (Swift), one interface, two kinds of connection. The app knows the device by its BLE service and shows only what it can do:

| | Meshtastic node (Heltec V4) | uConsole |
|---|---|---|
| Protocol | standard Meshtastic BLE | our own BLE service over the hub's API |
| Chat history | on the phone | in the hub, shared with the web pages |
| Services, state, power off / reboot | no | yes |

Proposed design:

- The uConsole does not pretend to be a Meshtastic node: that would lose the hub's history, unread marks and delivery states.
- The mesh daemon stays the only client of `meshtasticd`; the phone never connects to it over TCP.
- Chats are kept per node: a direct message goes to a node, not to a person or a phone.
- Node settings (region, radio, firmware) stay in the official app. No maps of the hub, SDR or sound over Bluetooth.

Steps:

- [ ] Decide first: which screens are really used and what is wrong with them in the official app; a node map in the first version or not; the iPhone model and iOS version.
- [ ] Decide how it is installed (see below): this decides whether the app is worth starting.
- [ ] 1. Heltec: chats, nodes, background notifications. Needs nothing on the uConsole.
- [ ] 2. BLE daemon on the uConsole, the same chats through the hub. Check first with nRF Connect that BlueZ on the CM4 holds a connection with an iPhone in the background (the adapter reports the `peripheral` role, BlueZ 5.66).
- [ ] 3. State, services, power, a Live Activity (battery, link, unread).

Traps:

- Local requests to the hub need no password, so the BLE daemon needs its own protection: encrypted pairing, a key of the app, a fixed list of commands.
- Scanning for Bluetooth devices (tracks) pauses while the phone is connected (the user agrees); tracks then miss the devices around.
- After a swipe out of the app switcher iOS 26 starts an app again for Bluetooth only if the accessory was set up through `AccessorySetupKit` (Apple TN3115): use it from the start and test it.
- A Live Activity is active for 8 hours at most, then it has to be started again.
- A node keeps only a limited queue of messages while the phone is away.

Installing:

- Free Apple ID: a build works 7 days, then it is installed again from the Mac. Too inconvenient for daily use (the user, 2026-12-21).
- Apple Developer Program, about $99 a year: not worth it for a personal app. It makes sense only if the app goes to the App Store, for others who dislike the official interface too.
- For the App Store check first: GPL-3.0 (the Meshtastic protobufs) against the store's terms, the rules for the Meshtastic name, and that the app is useful with a plain node and no uConsole. The repo has no `LICENSE` file yet.

Alternative without an app of our own: the hub offers the standard Meshtastic BLE service through BlueZ and the official app connects to it (check whether `meshtasticd` can do BLE on Linux itself). No control of the hub, and the official interface stays.

Not possible: Bluetooth from the PWA on an iPhone (Safari has no Web Bluetooth).

## Local AI as an assistant

Discussed 2026-12-14. Questions like "which mesh nodes are near" or "when was the last GPS fix".

Not a free agent: gemma3 in Ollama has no tool calling, a 1B model cannot plan a chain of calls and changes numbers when it retells data. The model only picks one of the ready read-only queries (its answer is held to a schema by Ollama), the hub runs the query and shows the real data in the chat as a card or a table.

- [ ] Measure first: 5-6 queries, about 20 questions in Russian and English. Worth building if gemma3:1b picks right 9 times of 10.
- [ ] Queries are wide, with parameters (one "nodes" with distance, time, sort), and listed in a file like `services.toml`: a new one is a description plus an existing API call.
- [ ] Expect 10-15 queries at most for this model (to be measured). If more are needed: pick the section first, then the query.
- [ ] Log the questions that matched no query: the list grows from real use.
- [ ] No actions (send a message, stop a service, share the position), or only behind a confirm button.

## CubeSat ground station on the uConsole (New Year holidays)

Decided 2026-12-17. The uConsole becomes the field ground station of `cubesat-sim` (case 4 of
`cubesat-groundstation`, without a Heltec or a laptop). The satellite's beacon (`CSAT ...` lines) and its
commands travel on its private Meshtastic channel `CubeSat`; the hub's mesh daemon already stores every
message of it in `mesh.db`, with `snr`, `rssi` and `hops`.

The split: `cubesat-groundstation` stays a separate repo and build that knows the satellite (beacon parsing
from `satellite-contract.json`, widgets, commands). The hub knows nothing about the satellite: it gives a
channel API and serves the build's files. Same port 80, same origin (no second server, no reverse proxy:
the no-password rule for local requests), so login, cookie and sending work as they are.

Hub:

- [ ] Channel API for outside apps, by channel **name** (indexes are renumbered when a channel is deleted):
  `GET /api/mesh/channel/<name>/messages?after=<id>` (`id`, `text`, `rx_time`, `from_id`, `snr`, `rssi`,
  `hops`, ours or not) and sending to that channel. A narrow, stable contract, not the Mesh page's own API.
- [ ] Serve an outside app's static build under its own path: `/cubesat` → `/opt/cubesat-groundstation`,
  mounted only if the folder exists, before the root mount; `index.html` with `no-cache`. A setting, not
  satellite code. Its own deploy rsyncs `dist/` there; the hub needs no restart.
- [ ] A sidebar item or a link to `/cubesat/` (keep the sidebar within 720 px).
- [ ] Add the `CubeSat` channel (the satellite's key) to the node.

`cubesat-groundstation` (its own repo, listed here so the plan is in one place):

- [ ] A third build, `yarn build:uconsole`: `assetPrefix: '/cubesat/'`, source `lora` (`active.lora.ts`
  through the `#active-source` alias), polling the hub's channel API with `after=<id>`.
- [ ] A layout for what LoRa carries (the beacon only: no attitude, no photo, no full telemetry): voltage
  and charge charts, state and profile timeline (`down=1` as an event), map and track from `lat` / `lon`,
  distance and bearing from the uConsole's GPS, link quality (SNR / RSSI / hops over time, measured on
  the ground), a command console (`ping`, `pos`, `sys`, `env`, `photo`, `profile ground`) with the `re=`
  answers.
- [ ] Remove the weather widget (`useWeather`, `api.meteo.miksoft.pro`) from Ground Station.
- [ ] Keep the airtime low: the channel shares the Bay Area mesh's repeaters, so no frequent pings.

## Tracks and signal maps

What a track records besides the position (Bluetooth, Wi-Fi, sensors, the radio survey) and how to look at it. Two levels: one track at a time, then everything ever recorded on one map.

### One track

Map > Tracks > a track shows what was heard along it, placed by time (`hub/trackheard.py`, `pages/map/TrackHeard.tsx`). To try on real walks:

- [ ] Bluetooth / Wi-Fi by device, not by scan: where each device was heard strongest; a device heard along the whole track is ours or travels with us.
- [ ] A time line under the map with a slider that moves a marker along the track and highlights what was heard then.
- [ ] More sources: mesh packets heard directly (0 hops), aircraft heard (ADS-B), the radio survey levels, field notes / marks made during the walk.
- [ ] The first minutes without a GPS fix lose their place (track 11: 6 of 12 sensor transmissions): warn about a cold start, or wait for a fix before starting.
- [ ] Map colours: Bluetooth is the GPS blue, "other sensor" the route pink, TPMS close to the station amber.
- [ ] Implausible values mark a sensor as doubtful like "heard once": TPMS at 110 °C or -26 °C, a truck tyre at 2596 kPa, humidity 1 %.
- [ ] A walk through San Francisco with 915 + 315 + 433.92 MHz to see whether a dense city has more sensors (915 MHz was dropped from the defaults: nothing ever heard there in this town).
- [x] Track 12: one Bluetooth address was in 213 of 220 scans (travels with the user). Hidden since 2026-12-17: My devices and "moved with you" (`hub/companions.py`).
- [ ] Bluetooth details are recorded since 2026-12-17 (`hub/btinfo.py`: maker, kind, paired, random address). Own devices and what moved with the user are hidden now (`hub/companions.py`). Still to do: warn when a tracker that is not mine moved with me (an AirTag away from its owner keeps its address for about a day, a Tile or SmartTag too); a filter by kind (trackers, headphones, phones); see whether the rule (300 m, 8 scans, half the scans) holds on a bus or a drive.
- [ ] Bluetooth radar (later, the user's idea 2026-12-17): find one chosen device in the field. No real direction with the CM4's single internal antenna (that needs a Bluetooth 5.1 AoA array or a directional antenna), so: (1) hot / cold: a big smoothed RSSI of one device with a Geiger-like sound, from a continuous scan that reports every advertisement (BlueZ discovery filter with duplicates on), not the track's 8 s scan every 20 s; (2) body shielding: turn slowly 360°, the weakest signal is behind you (the body takes 10-20 dB at 2.4 GHz), the screen guides the turn; (3) on the map: each GPS point with its RSSI gives a ring, their crossing a likely spot (about 20-50 m in a forest). Devices with a changing address (Apple Find My about every 15 min) get lost at each change: follow them again by maker / kind and signal.

### Heat map of all tracks

Like Radiaverse for Radiacode devices: the map split into cells, each coloured by what was measured inside it, over every track. The prototype is Map and layers > "Heard on the way" (`hub/heard.py`): how many different Wi-Fi networks, Bluetooth devices and sensors were heard in a place. No Meshtastic or ADS-B in it (user's choice).

- [ ] See the Receiver's sensor decoder (Decode on the SDR page) decode a real sensor: only checked with a stand-in so far.
- [ ] Next for the prototype: a time filter (all / last month / a day / one track), sensor types as separate switches, the signal of one chosen network as its own map (one sensor has it: `#/map/sensor/<id>`), hide what travels with the user.
- [ ] Values to map: Bluetooth / Wi-Fi device density, the signal of one chosen device or network, mesh node SNR (see "Coverage map of the own node" below), the survey's band levels and busy share, sensor transmissions, later the Radiacode dose rate.
- [ ] The hub computes the cells (per zoom level, cached; tracks are only appended to), the browser draws them as a fill layer. Cell size follows the zoom.
- [ ] `survey.db` rows carry no place: join them to the tracks by time, like the sensors.
- [ ] Show how many measurements a cell has: one pass is not a map.

## Radiation (Radiacode)

Discussed 2026-12-21, not started. Roadmap item 8. An optional part for a public project: few people own a uConsole and a Radiacode, so the section stays hidden until a device is found, its service is off by default and the `radiacode` library is installed only on request. Name the section Radiation, with Radiacode as its first driver: USB-serial Geiger counters (GQ GMC-300/320/500) could be a second one, sharing the map, the log and the alerts.

Order: (1) import and dose map (no hardware needed, the user already has a collection of tracks), (2) USB and spectrum sessions, (3) isotope identification, (4) live dose in uConsole tracks and Bluetooth.

Discussed again 2026-12-29, still not started. How the user will use it: the Radiacode is not connected all the time, only for a job. Two main uses: (a) a track recorded on the phone goes onto the hub's map (part 1, no connection to the device needed); (b) connect, take the spectrum of a sample, see the isotopes, save it, print a sticker for it (parts 2, 3 and 5). The device is added over Bluetooth, like the printer, and only then the section appears. To decide at the start: Bluetooth or USB first (part 2 says USB, for overnight sessions; short ones are fine over Bluetooth).

### 1. Tracks from the phone app

The user keeps recording with the Radiacode phone app and uploads the tracks to the hub instead of Radiaverse.

- [ ] Get 2-3 exported track files from the user and check the format before writing the parser (`.rctrk` is believed to be text with time, latitude, longitude, accuracy, dose rate, count rate: not checked).
- [ ] Upload a file in the browser; tracks are their own source ("Radiacode tracks") in their own database. The same file uploaded again adds nothing (points matched by time).
- [ ] Dose map: the average dose rate per cell, not a density heat map (MapLibre's heatmap sums points, so a place where the user walked slowly or stood would turn red at normal background). The hub averages the cells per zoom, the browser draws a smooth, blurred fill (no hexagons). Cells with one or two readings are paler. Same machinery as "Heat map of all tracks" above.
- [ ] Tracks stay on the device: never in the repo (privacy rules).

### 2. Spectrum sessions (overnight measurements)

The phone cannot be left measuring all night; the uConsole can. The Radiacode accumulates the spectrum itself; what the hub adds is around it.

- [ ] A session: sample name, start, end, geometry, note. At the start the hub resets the spectrum (or keeps the starting one), then saves a snapshot every N minutes: the morning shows the result and how it grew, and a disturbance (sample moved, something brought near) shows in the count rate.
- [ ] USB first: steadier, powers the device all night, leaves Bluetooth to the phone. One owner at a time, like the SDR dongle: while the hub holds the Radiacode the phone app cannot connect. Start and Stop are explicit.
- [ ] Watch a running session from the browser (Mac or phone).
- [ ] Background: a session without a sample, best overnight and in the same place, marked as background and picked when viewing a sample.
- [ ] Subtraction in rates, not counts (each spectrum divided by its live time), so 8 h of sample and 12 h of background compare. Show the uncertainty; "below the detection limit" is an honest answer.

- [ ] Short sessions too: a chosen time (1 min, 5 min) or until stopped, the spectrum growing on the screen.

### 3. Isotope identification

- [ ] Energy calibration read from the device; a correction by a known peak (K-40), as the device drifts with time.
- [ ] The isotopes found are listed with a rough confidence.
- [ ] Peak search: smoothing, continuum subtraction, peaks. CsI(Tl) in the 102 resolves about 8-9 % at 662 keV: wide peaks, close lines merge.
- [ ] A small line library of what is really met, from open data (IAEA / NNDC), kept in the repo: K-40 1460, Cs-137 662, Co-60 1173 / 1332, Am-241 59, I-131 364, the uranium / radium chain (Pb-214, Bi-214: 352, 609, 1764), the thorium chain (Pb-212, Tl-208: 239, 583, 2614), Lu-176.
- [ ] Recognise chains by a set of lines, not one peak: 239 + 583 + 2614 is thorium (a lens, a gas mantle); 609 + 1764 without 2614 is radium or uranium (uranium glass, a dial).
- [ ] The user's own reference spectra (potassium chloride, uranium glass...) to compare a new spectrum's shape with.

### 4. Live dose and Bluetooth (later, optional)

- [ ] While a uConsole track is recorded and a Radiacode is connected, each point also gets the dose rate; these tracks go on the same dose map as the imported ones.
- [ ] Bluetooth connection for walks (one BLE connection at a time: the phone app cannot connect meanwhile).
- [ ] Constant dose log (µSv/h, cps, dose, temperature, battery): home background over days, rain spikes (radon progeny), dose by altitude on a flight.
- [ ] Alerts: a threshold or a jump over the own background goes to the journal, desktop, widget and sound like NOAA and Hazards; the current dose as a widget line.
- [ ] Send a reading to a mesh channel with a button (never automatic). A reading as a field note on the map.

### 5. Samples, stickers and the page (ideas of 2026-12-29)

- [ ] Sample card: name, date, dose rate, isotopes found, the spectrum, a note, the place if wanted.
- [ ] Sample library: all saved cards, with search and a filter by isotope (every sample with thorium).
- [ ] Sticker for a sample or an isotope source on the thermal printer: name, date, dose rate, isotopes, a QR code that opens the card in the hub. Uses the existing print service, printed with a button.
- [ ] Compare two spectra, one over the other: a sample and a reference, or two pieces of one mineral.
- [ ] Dose rate of a sample at contact and at a distance: a hint on how to store it.
- [ ] Export of a spectrum in a common format for BecqMoni and InterSpec (check which formats they read).
- [ ] Page: a thin status line on top (connection, battery, dose rate); the spectrum large in the middle, linear / logarithmic scale (weak peaks at high energies need the logarithmic one), zoom, isotope names over the peaks; one large Start / Stop button with a timer below, then Save and Print.

## Printing (Bluetooth thermal printer)

Requirements, use cases and stages: `docs/PRINTING.md` (2026-12-27).

- [x] Stage 1a: the print service and the printer in Settings: add, switch, state, test print, remove (2026-12-27; `docs/notes/printing.md`).
- [x] Stage 1b, first presets: uConsole statistics, Mesh statistics, ADS-B statistics, with a preview over the API (2026-12-27).
- [x] Stage 1b: every strip in the approved look; the Summary (24 h, the period can be chosen) and the track with its map, with a preview over the API (2026-12-27; not printed yet).
- [x] Stage 1c, cards: mesh node, aircraft, sensor, point (QR code with a `geo:` link), with the Print button and its preview in their windows and in a track's row (2026-12-27; not printed yet).
- [x] Stage 1c, the rest: statistics drawn (uConsole, Mesh, ADS-B, Sensors), cards of a sonde, an alert and an earthquake, the buttons on the pages, the printer as one line in Settings (2026-12-27; not printed yet).
- [x] Teletype: chosen events print as they come (2026-12-27; never turned on on the device yet).
- [ ] Printing: print the new strips on paper and look at them; turn the teletype on and see an event come out.
- [ ] Mesh: check that a message received after the clock fix of 2026-12-27 shows the right time (`docs/notes/mesh.md`).
- [x] Stage 2: the Labels page, an editor of the user's own strips: text typed on the paper, pictures and photos, QR codes (link, contact, Wi-Fi, place...), a map of a place, lines, frames, beginnings, saved labels, how dark it prints, copies (2026-12-27; seen in the browser, nothing printed yet).
- [ ] Labels: try the page on a phone (a photo from the camera, typing on the paper).
- [ ] Labels: print a photo in its three ways and the three darknesses on paper; see that a long dense strip comes out whole and that several copies do.
- [ ] Later: teletype. Messages from the mesh channels where it is allowed print by themselves as they come, while a printer is added (user's idea).

## Ideas

Ideas from 2026-12-14, most useful first. Already in the roadmap and not repeated here: Radiacode, Kiwix, GPS time sync, encrypted vault.

- [ ] Event journal, next steps: the rules engine below writes its events there; desktop widget line "N warnings since you looked".
- [ ] Readiness check: the Health card covers the power supply, SD card, clock, LoRa radio, dongle and GPS. Still wanted for "before leaving home": battery wear, region maps stored and how old, last backup.
- [ ] Field notes: a short note with the time and the current position, shown as a point on the map (water, shelter, closed road, a dosimeter reading). Places can hold a point today, but that is a map tool, not a diary.
- [ ] Sky: sunrise, sunset, twilight, moon phase, computed offline from the position. Satellite passes (ISS, Meteor weather satellites on 137 MHz) with a button that tunes the Receiver. Orbit data must be refreshed while online: it goes stale in a couple of weeks.
- [ ] Frequency reference: repeaters and emergency frequencies around the current position from an offline database, a click tunes the Receiver. Bookmarks are the user's own; this is a ready database by place. Where to get it and on what terms is to be checked.
- [ ] Files: take a track, a recording or a backup to the phone, put a PDF or GPX on the device, no SSH. Also a one-button backup of the state to a USB stick.
- [ ] Wi-Fi power save: on by the driver's default (brcmfmac; NetworkManager has `powersave = default`, nothing in the repo sets it). It gives pings of 7 to 500 ms and slows the hub over Wi-Fi (seen 2026-12-18 on a 2.4 GHz link at -65 dBm). Options: off always (a NetworkManager drop-in with `wifi.powersave = 2` from `install.sh`, a little more drain on battery), or off on the charger and on on battery, switched by the hub. Not now (user's choice 2026-12-18).

Less sure:

- [ ] Weather from the mesh: some nodes report temperature and pressure, and the telemetry is stored already. Pressure falling over three hours is a simple forecast with no internet. Works only with sensor nodes nearby: look at the database first.
- [ ] Band survey: a heat map of activity per band over a day (`rtl_power`). Holds the dongle for long and competes with NOAA.

Not doing: a compass (no magnetometer: the heading is known only while moving, from the GPS).

### More ideas (2026-12-14, to review)

Mesh and people:

- [ ] My people: a few marked nodes (family, friends) on one card: last heard, distance, bearing, battery. A rule "tell me when a node is silent for N hours" or "is heard again".
- [ ] Path of a mesh node on the map: a line of its positions over a chosen time, with the age of the last point. The daemon already keeps them for 30 days (`positions` in mesh.db). Start once PATH sends exact positions on our channel.
- [ ] Meeting points: Meshtastic waypoint packets. Send a point from the map to a channel, show received ones on the map. Check whether the daemon stores them already.
- [ ] "I am OK" check-in: a prepared message with the position, one button, to a chosen channel, on a schedule if wanted. Private channel only, switched on by the user only.
- [ ] Coverage map of the own node: while a track records, note which nodes were heard at each point. Built from two things that work already (tracks, mesh log).

Navigation:

- [ ] Trips (put off by the user 2026-12-23: first plain routes that can be followed): a trip holds several saved routes and points, shown or hidden together, with totals (distance, time, climb, by way to go), legs in order, the next leg starting where the last one ended, one GPX for all. How the saved and last routes are shown is to be thought over with it.
- [ ] Long lists of places and tracks (the user's idea 2026-12-23, when there are many): the map window shows the last 10 of a kind, with "All" at the right of its heading ("Points · 500"). It opens a table on its own page inside the Map section: all of them, with a search and sorting. The same for tracks.
- [ ] Go to a point: a large screen with distance, bearing, speed, time to go. "Which way to turn" works only while moving; distance and bearing are always right.
- [ ] Tides (useful in the Bay): computed offline from the harmonic constants of NOAA stations, fits the Sky screen. The format and availability of the data are to be checked.
- [ ] Terrain: a route profile and line of sight between two points ("will LoRa reach that hill"). The heights are stored offline already (Relief).

Situation:

- [ ] Last known situation: weather alerts, earthquakes and wildfires are kept for offline (Hazards). Still wanted: the NWS forecast, and the age of the last copy shown.
- [ ] Data freshness: one screen with the age of everything stored offline (maps, aircraft and airport databases, orbits, library) and "update all". The queue runs by itself when internet appears.
- [ ] Networks around: Wi-Fi and Bluetooth the device sees, signal level, open networks. Helps to find a connection in a new place.

Supplies and reference:

- [ ] Supplies and checklists: water, food, medicine, batteries with expiry dates and a reminder; go-bag lists.
- [ ] Emergency card: contacts, blood group, allergies, medicine. Belongs in the future encrypted vault.
- [ ] Cheat sheets: short offline cards (first aid, distress signals, phonetic alphabet, Morse, knots). One page a topic; Kiwix is an encyclopedia, not this.
- [ ] Tools: coordinate converter (DD, DMS, UTM are in the map code; add MGRS and Maidenhead), units, timers and an alarm with sound on the device.

Device:

- [ ] Power budget: watts per service and how long the battery lasts with a chosen set. The battery is measured already; the split per service is missing.
- [ ] Night mode: a red theme for night vision and a bedside screen at the lowest brightness (clock, battery, last message, active alert).
- [ ] Quiet hours for the sounds (messages, alerts and low battery play on the speaker already).
- [ ] Hotspot clients: who is connected (only their count is shown); sharing the phone's internet over USB.

### Ideas from INTERCEPT (2026-12-14, to review)

INTERCEPT (`github.com/smittix/intercept`, Apache-2.0, looked at 2.32.0: README, module list and headers, not the code in depth). Take ideas and data tables (with the source named), not the code: it is Flask and runs as root. Only what works with one RTL-SDR is listed.

- [ ] Rules and alerts engine: common rules over every source plus geofences ("when X happens, raise an event"). The base for the event journal and "My people", planned apart today. The most valuable idea. Their files: `routes/alerts.py`, `utils/alerts.py`, `utils/geofence.py`.
- [ ] Satellites: pass prediction, polar plot, ground track on the map, orbit store, Doppler correction, a scheduler that receives Meteor images by itself through SatDump. A model for the Sky screen. Whether the CM4 can run SatDump is to be measured. (`routes/satellite.py`, `routes/weather_sat.py`, `utils/tle_store.py`, `utils/doppler.py`)
- [ ] Radiosondes: now its own plan, see "Sondes" above.
- [ ] Marine DSC: distress calls on channel 70 (156.525 MHz) with a log and acknowledge. The pair of AIS (in the decoder table above). (`routes/dsc.py`, `utils/dsc`)
- [ ] "What is this signal" (`pages/sdr/signals.ts`): more entries as real signals show up. INTERCEPT's `data/signals.json` was not taken: it comes from Artemis-DB / SigID Wiki, neither gives a license for the text.
- [ ] Find a device by its signal: Bluetooth or Wi-Fi by address, a level meter, a sound that follows the distance, a trail with GPS marks on the map; tracker detection. Fits "Networks around". (`routes/bt_locate.py`, `utils/bt_locate.py`)
- [ ] Compare the band with a baseline: record the "normal" air at home, show what changed. Gives the Band survey a purpose. (`routes/tscm/baseline.py`)
- [ ] Reference data for ADS-B: ACARS label meanings, airline codes, linking ACARS messages to an aircraft. For the ACARS / VDL2 decoders. (`utils/acars_translator.py`, `utils/airline_codes.py`, `utils/flight_correlator.py`)
- [ ] Space weather: NOAA SWPC data, online only. A candidate for "Last known situation". (`routes/space_weather.py`)
- [ ] IQ recordings: open one in the Receiver again (play it back through the same DSP), and a scheduled recording (a satellite pass).
- [ ] Sensors: stop at a chosen time ("until morning"), or a schedule (on at 22:00, off at 07:00). Not needed while it is run by hand overnight (user's choice 2026-12-15); add if that use case shows up. The same scheduler could serve satellite passes and scheduled IQ recordings.
- [ ] Sensors on the map and in the journal: a sensor heard for the first time, a battery gone low, a sensor silent for a day. Only if the log shows it is useful.
- [ ] Generic OOK decoder: `rtl_433` flex mode for remotes and sensors it does not know. Belongs with Sensors. (`routes/ook.py`)
- [ ] Periodic patterns: "this sensor / node is heard every N seconds", and "silent longer than usual". For 433 MHz sensors and "My people". (`utils/temporal_patterns.py`)
- [ ] Utility meters (`rtlamr`, 910-920 MHz). Low value; `rtl_433` decodes some meters when Sensors listens on 915 MHz. (`routes/rtlamr.py`)

Not taking: Wi-Fi monitor mode (the built-in Wi-Fi is the only one, the link to the hub would drop), everything for HackRF (Sub-GHz analyzer, drone search on 2.4 / 5.8 GHz), remote agents, Postgres, HF decoders (SSTV, fax, Morse: the HF note above).

- [ ] ADS-B: TIS-B and ADS-R messages get a `~` address by their CF field alone; readsb also looks at the IMF bit. Compare with readsb on live traffic before changing `modes.py`.
- [ ] NOAA's watcher cannot tell silence from a quieted carrier (a wedged dongle read "clear"). The pages now show the dongle banner from the Health probe (2026-12-16); the watcher's own `Reception` is still fooled between probes.
