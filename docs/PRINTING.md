# Printing: requirements

What printing on a small Bluetooth thermal printer should do in the hub, and for whom. How to build it is left to whoever builds it. Discussed with the user on 2026-12-27; samples of the summary and of a track (in Russian) were printed the same day and approved: their look (a centred title and subtitle, black bars for the parts, their font sizes, the map) is the one every strip follows. The section "Decisions of 2026-12-27, later the same day" below changes some of what follows; where they differ, it wins.

## Goal

Press a button, get a short paper strip: what happened, the state of the uConsole, a walk with its map.

The printer is an optional extra. Its owner keeps it in a box and takes it out now and then, and most people who install the project do not have one. Without a printer nothing about printing may be seen or run.

## Use cases

1. **Morning summary.** I get up, switch the printer on, press Print and read on paper what happened: alerts, earthquakes nearby, mesh, the state of the device.
2. **After a break.** I have not printed for a week. The summary covers the whole week, as totals.
3. **A walk on paper.** I open a track and print it: a pale map, my line on it, the figures below.
4. **The whole uConsole on one sheet.** How much is stored and received: nodes, messages, aircraft, sensors, tracks, free space.
5. **One section on paper.** On the Mesh page I print the mesh statistics, on the ADS-B page those of ADS-B.
6. **My own text or label.** I type a text, add a picture, see the strip as it will come out, and print it, on plain or self-adhesive paper.
7. **The printer comes out of the box.** It was paired long ago. I switch it on and press Print; nothing has to be set up again.
8. **No printer.** I installed the hub from GitHub. I see no Print buttons and no Print section.

## Requirements

### Settings: the printer

1. Settings gets a Printer section. It is the only place where printing is visible before a printer is added.
2. Printing is off by default. While it is off the hub does not search for or connect to a printer.
3. Adding a printer: search over Bluetooth, choose it from the list, pair. This is done once.
4. A test print: a very short strip that shows the printer works.
5. The section shows the printer's state: its name, whether it answers, battery, the last error.
6. The printer can be removed. Everything about printing then disappears from the interface.
7. The first version supports one model, the CTP500. The layouts are made for its paper width.

### When printing is visible

8. The Print section and all Print buttons are shown only when a printer is added and turned on in Settings.
9. They stay visible while the printer is switched off or out of range: buttons must not come and go with the connection.
10. No widget or card about the printer on the Overview, only the Print buttons.

### Printing

11. Printing starts only when the user presses a button. Nothing prints by itself.
12. The hub finds the paired printer, connects, prints and disconnects. The connection is not kept, to save the printer's battery.
13. When it is done, a usual hub notification says so, with the battery: "Printed, battery 85 %". When the battery is low it also says to charge it.
14. When the printer does not answer within a few seconds, a message says so and what to check: is it on, is it near, is it connected to a phone.
15. Two prints started together must not mix on paper.

### Presets

A preset is a ready layout. A section with no data is left out of the strip, not printed empty: on a usual night only the mesh runs, and NOAA radio and ADS-B are off.

16. **Events summary.**
    - Covers the time since the last printed summary. The first one covers the last 24 hours.
    - The period is always printed at the top.
    - A short period (a night) has details; a long one (days, a week) has totals.
    - Contents: weather alerts, from the radio and from the internet, with their dates; earthquakes nearby with time, magnitude, distance and a small map; mesh packets, nodes, new nodes and messages; aircraft, sensors and weather balloons if they were received; the state of the device (battery, temperature, uptime, problems).
    - Alerts that began and ended inside the period belong in it too.
17. **uConsole statistics**, one sheet: free space, uptime, nodes and messages in the database, aircraft and packets received from them, sensors, tracks and their total distance.
18. **Track:** a pale map with the track, start, finish and kilometre marks; distance, time, average speed, number of points; altitude; what was found on the way (sensors by kind, Bluetooth addresses).
19. **Mesh statistics.**
20. **ADS-B statistics.**

### Where the buttons are

| Page | Prints |
|---|---|
| Overview | events summary, uConsole statistics |
| A track | this track |
| Mesh | mesh statistics |
| ADS-B | ADS-B statistics |
| Print section | every preset, and the editor |

### The Print section

21. A section of its own in the sidebar, next to Journal. It holds all presets; the buttons on the pages are shortcuts to them.
22. An editor for the user's own strip: text in several sizes, pictures (turned into black and white by the hub), margins, so that a label is easy to cut off.
23. An exact preview of the strip before printing, for the editor and for the presets.
24. No choice of paper type anywhere: the paper is changed by hand in the printer, and the printer does not know which one is in it.

### Look of a strip

Strips are printed in English, like the hub's interface. Names and messages are printed as they are.

Checked on paper by the user:

| What | Rule |
|---|---|
| Smallest text | 10 px, never smaller |
| Text and subheadings | 12, 14, 16, 20 px |
| Headings | 26 to 38 px, bold |
| QR code | 3 or 5 dots a module; 2 is read by a good phone camera only |
| Map | pale streets, a thick track with a white edge |
| Alphabets | Latin and Cyrillic (names and messages come in both) |

### Privacy

25. A strip can show where the user lives and walks. The printed data goes to the printer only, never to an outside service.
26. The repo is public: no real strip, position, track or printer address goes into it. Examples use invented data.

## Decisions of 2026-12-27, later the same day

The user's, after the first part was built. They replace what is said above where the two differ.

1. **Summary.** The preset is called Summary, not a night's or an events summary. It covers the last 24 hours by default; the period can be chosen before printing (a day, several days, a week).
2. **No Print section that lists the presets.** A Print button is on the thing it prints: on the page of a section for its statistics, and in the window of a thing for that thing.
3. **Print from the window of a thing.** A track (its window), a mesh node (the node window), an aircraft (the aircraft window), a point on the map (its popup).
4. **Statistics are drawn, not listed.** The uConsole statistics and those of the sections use the paper: meters for how full the storage is, the load of the system, the health checks, bar charts. Statistics of a section: Mesh, ADS-B, Sensors (new).
5. **Cards.** A mesh node with a QR code; an aircraft; a point on the map with a QR code. The code of a point holds a plain `geo:` link with its coordinates, tied to no map service, so the phone opens it in its own map application.
6. **Own strip instead of an editor.** One page, Print: a strip put together from blocks (text in a few sizes, a picture or photo, a QR code), an exact preview, a Print button. It replaces the phone application of the printer for a text, a label, a photo. No layout editor. Built after the presets.
7. **Not now:** statistics of Sondes, a strip about power and the battery, a single alert, a list of earthquakes, a mesh chat, a radio survey along a track.

## Stages

1. The printer in Settings (done), the presets in the approved look (Summary, track, statistics), the cards (node, aircraft, point), the Print buttons on the pages and in the windows.
2. The Print page with the own strip.

## Not now

- **Teletype** (in `TODO.md`): messages from chosen mesh channels print by themselves as they come.
- Ideas without a decision: a NOAA alert, a chosen mesh chat, a point or route with a QR code, a search sheet for a weather balloon, a Radiacode spectrum report.
- Ready labels (hotspot Wi-Fi, sensors, nodes): not needed, the editor covers them.
- Automatic printing, other printer models, a widget.

## Open question

- In the events summary: how long a period still gets details, and from where on only totals.

## What is known about the printer

Measured on the user's CTP500 on 2026-12-27, from the uConsole:

- Paired and printed with no vendor app. It takes a picture 384 dots wide (48 mm, 8 dots per mm); a strip of 10 to 13 cm takes about 10 seconds to send.
- It answers a status request with its battery voltage, not a percentage.
- Classic Bluetooth serial port (RFCOMM), channel 1. Status: `1e 47 03`. A print that worked: `1b 40`, a pause, `1d 49 f0 19`, a pause, one ESC/POS raster image (`1d 76 30 00`, width in bytes and height as 16-bit little-endian, rows with 1 = black), then line feeds.
- After one print it answered the status request with a single byte `16` instead of the text. The meaning is not known.
- The first attempts to pair failed. The next one, with the printer moved next to the uConsole, worked. The cause is not certain: distance, or a phone already paired with the printer.
- Other owners report CTP500 units with a second, different protocol ("cat printer"): [CTP500-Print-Server](https://github.com/jamesccupps/CTP500-Print-Server), [CTP500PrinterApp](https://github.com/thirtythreedown/CTP500PrinterApp).
- The journal alone is not enough for the events summary: on the sampled night it had no entries, while the mesh, the earthquakes and the alerts did. The hub does not keep the text of internet alerts that have ended.
- GPS altitude jumps when a walk ends indoors, so a climb total from it is not reliable.

## Decision of 2026-12-27: the teletype

Chosen events may print by themselves, the moment they come: alerts of the weather radio, weather alerts here, earthquakes nearby, and the Meshtastic messages the Mesh section notifies of (a muted chat only when it answers or names the user). It is off until the user turns it on in Settings, and it is the only thing that prints without a press. No queue for a printer that is off, a limit of strips an hour, Bluetooth is not turned on for it.


## Decision of 2026-12-27: Labels

The own strip became a section of its own, Labels, next to Journal in the sidebar (the user: not "Print", it is an editor too). It replaces the phone application of the printer.

- A label is blocks one under another: text (sizes, three faces, bold, white on black, a word that fills the width), a picture or photo from the phone, a QR code, a line, a space. A frame around the whole label.
- A QR code does something when a phone reads it: opens a link, adds a contact (a business card), joins a Wi-Fi network, opens a place in the maps, calls, writes a message or a letter, shows a text.
- The paper next to the blocks shows the label dot for dot as it will come out.
- Labels can be saved on the uConsole and opened again. A label started from a ready beginning (text label, link, business card, Wi-Fi, place, photo).
- How dark it is printed (light, medium, dark) and how many copies are chosen before printing.
- Still no free placing of things on the sheet: a label is a column of blocks.

Later the same day, after the user tried it: the page is a text editor, not a list of cards. The paper is in the middle and is the editor: an element is picked on it and text is typed on it; a bar adds elements, a panel sets the picked one (size, face, side, width). The page opens with the editor, not with a choice. New offers ready beginnings, Open the saved labels, Save and Save as keep a label under any name. Leaving the page with work that is not saved asks first. A map of a place is an element too; more kinds of element may follow.

And once more, after the second try: it is to work like Google Docs or Word. A bar on top with the face, the size, bold, italic, underlined, white on black and the side; removing an element is one press; the sheet one edits is at the left and the preview of what prints at the right; on a phone the preview opens by a button, so there are not two sheets on the screen.

The map element was made fuller the next day: the place is chosen on a map, the mark can be an icon with a caption, and a place no stored map holds is drawn from OpenStreetMap while there is internet. Elements can be dragged to another place of the sheet.

The next day the live preview at the right was taken away: it jumped when an element was picked, and the window of printing shows the label anyway.
