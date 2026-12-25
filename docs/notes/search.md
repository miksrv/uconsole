# Search on the map, addresses of points

One field on the Map page for everything, and the address of every saved point. Agreed with the user on 2026-12-24. Status: on the device since 2026-12-24, tried and accepted by the user the same day. The rest of the map is in `map.md`.

## Decisions (the user's: do not undo)

1. A button in the map's tools opens a bar with a field; it finds the hub's own things (saved places, mesh nodes, sensors, aircraft, balloons, tracks), streets, cities, named places and addresses.
2. Seamless: the stored maps are asked first, the internet only when they have nothing sure. **The page never says where an answer came from or that it is asking somewhere.** The only sign is the turning icon in the field.
3. Nothing extra is downloaded for the offline search (no TIGER, no OpenAddresses): a rough search over the stored maps is enough. An approximate house is marked "Approximate".
4. **An exception to the privacy rule**: the typed text may go to a geocoder, and so may the coordinates of a saved point for its address. Not the GPS position, not the station. The view goes along rounded to whole degrees.
5. A saved point has its address, asked on the internet by the hub and shown in its popup. Points saved earlier got theirs too.

## What a stored map has

The Protomaps build has streets, places and house numbers as points (`buildings`, `addr_housenumber`), but **a house has no street**. Measured on the Bay Area map (158 MB): 958 000 numbers, 56 000 street names, 74 000 named places, 805 cities and districts.

`hub/search_index.py` (a process of its own, `nice 19`) makes `STATE_DIR/search/<map>.db` next to each map: `place` (cities, streets, places, water) with an FTS5 index `names`, and `house` with the **three nearest streets** of each. At a search the typed street is known, so the second or the third may be the right one; only the nearest counts as sure. A street belongs to the nearest city, weighted by population (the map has no city borders); `near` keeps the three cities nearest, so a street at a border is found under each.

- The numbers of highways (`ref`: "I 580", "CA 84") are entries too: some highways have no name in the map. `ROAD` in `search.py` takes "hwy 84", "i-580", "interstate 680".
- Size about half of the map (76 MB for 158 MB); 5 minutes on the uConsole, 20 s on the Mac.
- `keep_indexes` looks once a minute: a new or changed map (size, mtime, `VERSION`) is indexed, the index of a deleted map goes away. Written as `.part`, then renamed. A build that fails is tried again after an hour, three times for one file (`<map>.failed` keeps the count); a damaged tile is left out.
- Change what is stored or how: bump `VERSION`.

## Search (`hub/search.py`)

- `local()`: a number first and more words: houses. Same number twice on a street (one of them of a parallel street): the one among its neighbours by number. No such house: placed between the nearest numbers of its side of the street (`_between`), marked `approx`.
- Order: how well the name fits (`_ranker`), then cities, streets, the rest, then the distance from the middle of the view.
- `SHORT`: ave, blvd, dr...; `ORDINAL`: the map has both "1st Street" and "First Street". The flat, the end of "100-102" and the last four digits of a postcode are cut off. States and postcodes at the end are left out, but the full words are looked for too ("Hotel California") and win.
- A name with exactly its city ("mission st san francisco") is as good as the bare name: before Mission Rock Street, and no question to the internet.
- Sure is only an exact name or a house that is on the map (`_sure`): "Paris Way" does not answer "paris".
- `GET /api/search` answers `{results, more}`; with `more` the page asks `GET /api/search/online` after 0.7 s without typing: the whole list again, merged.
- Photon (photon.komoot.io) for the typed text: made for search as you type, "be fair". Nominatim is not used for it: its rules forbid autocomplete. `location_bias_scale` 0.6: with the default the Eiffel Tower is in Nevada.
- Coordinates in any of the hub's formats are read by the page (`parseCoord`, `map/geo.ts`) and **never sent out** (`_is_spot`): the popup's copy button may have given the user's own.
- Each server has its own queue. A question typed over by a newer one is not asked; after Photon fails to answer it is left alone for 30 s.
- Nominatim for the address of a point: one request in 1.1 s, at most 100 a day (`ONLINE_DAY`), 20 of them kept for points saved just now, so an import of a thousand is no flood. A point the server refuses is not asked for again until it moves; with the server away the pauses grow from 10 minutes to 2 hours.
- `features.db`: `address` (NULL: not known yet, empty: there is none), `located` (1: from the internet, final). With no internet the address is a guess of the stored maps and is asked for again later. A moved point loses its address and gets a new one.

Checked on 355 real OpenStreetMap addresses in six towns (60 each at most): within 60 m Berkeley 56, Alameda 56, Oakland 54, a smaller town 51, San Jose 42, Campbell 37. Most of the "not found" were lists ("254,256,258") nobody types; San Jose and Campbell have large buildings with one number and gaps in the map.

Try it: `python -m hub.search 1200 market st san francisco`.

## Page

`pages/map/SearchBar.tsx`: the hub's own things are matched in the browser from what the map already polls (sensors through `/api/sensors/devices-page`), "37.66, -121.87", degrees with minutes and UTM go to the spot. A saved place that matches only by its address comes after the streets and cities. `/` opens it, arrows and Enter pick, Escape clears, then closes. It is a `Pane` of the Map page: a window and the search are never open together. Enter pressed before the answer takes its first line when it comes. While a route waits for its start, what is picked is the start.

`MapPopup` (`map/MapView.tsx`) moves the map so that a popup fits, but only after the map has arrived: doing it on the way stopped the flight half way. It keeps a popup below the search field.
