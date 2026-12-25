# Routes and the stitched offline map

A route on foot, by bike or by car to any point of the map, computed on the uConsole with no internet. Agreed with the user on 2026-12-23. Status: prototype on the device since 2026-12-23, not yet accepted by the user. Rules that hold everywhere are in `CLAUDE.md`; the rest of the map is in `map.md`.

## Decisions (the user's: do not undo)

1. **Stored areas are one map.** Offline, every stored vector area is drawn together, seamless and native: no visible borders between areas, no switching, any download order, overlaps welcome. This is the first part of the work.
2. **An offline map is map and roads together.** The interface never speaks of road files. A download shows one size and one progress and is ready only when both are there. Areas stored earlier get their roads by themselves when there is internet.
3. **Making a route never downloads a map.** Where no map is stored the line runs over the empty background.
4. Online, roads missing for a route are loaded for it (the stage reads "Loading roads"). The hub deletes them on its own 30 days after their last use, never while the active route needs them or a stored area covers them. **No line and no button for them in Offline maps**: the interface stays simple.
5. Online, a route that leaves the stored areas shows one notice per route: without internet the line stays, the map under it does not; download the area. A button opens Offline maps there. Offline there is no notice.
6. Offline with no roads for the place: say plainly that this area is not downloaded.
7. While computing: the stage and the seconds passed, never a percent. Cancel stops the computation only; a route already on the map is not touched.
8. A finished route is written to disk at once and is back on the map after a reboot. "End route" is a separate action with an Undo. The last 10 routes stay in a history: open again, or save to Places.
9. From the GPS position; with no fix, the user picks the start on the map or clicks the underlined "last position" in the same line, shown with its age (2026-12-23). The line is as short as it can be: "Set the start: click the map or use last position (3h)". It is never taken by itself.
10. BRouter runs only while a route is computed: no service, nothing at idle.
11. A route leads to a point of the map, whatever is there. Nothing depends on it being a mesh node, and nothing is said about a rounded position (the user's choice, 2026-12-23).
12. Out of scope: voice, automatic rerouting. (Address search was too; since 2026-12-24 it is there, offline and online: `search.md`.) No online routing service: it would get the position.

## Measured on the CM4 (2026-12-23)

BRouter 1.7.11, one process per route, `-Xmx256m -XX:+UseSerialGC -XX:TieredStopAtLevel=1`. JVM start about 0.8 s. Hike 6 km 1.6 s, bike 15 km 4 s, car 56 km 7 s, car 139 km 6.5 s (tuned) / 14.6 s (stock), San Francisco to Yosemite 302 km 35 s (tuned) / 74 s (stock). 60 to 170 MB of RAM, one core.

The tuned car profile is a copy of `car-fast.brf` with three changes:

- `vmax = 115` in place of 160, and `assign pass2coefficient = 1` after `pass1coefficient`: half the time, same length.
- In `---context:node`, `not barrier=gate|bollard|lift_gate|cycle_barrier` becomes `switch barrier=gate|lift_gate ( greater way:priorityclassifier 11 ) not barrier=bollard|cycle_barrier`. The stock profile takes an open untagged gate on CA 140 at Yosemite for closed: 158 km from El Portal to the valley in place of 23.6. The price: a gate that is really shut on a big road, and not tagged so, passes too.

Foot is `hiking-mountain`, bike is `trekking`.

## Part 1: the stitched map (frontend)

- `map/stored.ts`: a MapLibre protocol `stored://{z}/{x}/{y}` over all stored archives (the `pmtiles` library, one `PMTiles` per area, opened once). A tile comes from the first area that has it. An extract holds whole tiles, so any area's copy of a tile is complete and edges need no clipping. No area has it: the request fails, and MapLibre draws the parent tile it has, scaled.
- Areas may differ in `maxzoom`: the source's `maxzoom` is the highest one; a less detailed area shows its last zoom scaled up. This must be seen working, not assumed.
- `basemapList` gives one stored vector basemap for all areas, with no `bbox` limit on panning. A changed list of areas (download, delete) redraws the map without a page reload.
- Every map of the hub gets it through `useBasemap`. Going online / offline must not move the view.

## Part 2: roads and routes (backend)

- `hub/roads.py`: road files, squares of 5x5 degrees named by their south-west corner (`W125_N35.rd5`), in `STATE_DIR/roads`, from `https://brouter.de/brouter/segments4/`. Neutral User-Agent, written as `.part`, checked against `Content-Length`, renamed. `roads.json` keeps when each was fetched and last used. A square that does not exist on the server (sea) is remembered as empty, not an error.
- `hub/routing.py`: runs BRouter (command line, no server, no port, killed on Cancel, `nice`), limit 180 s, one computation at a time (a new one replaces the old one), the active route and history in `STATE_DIR/routes.json` through `state.py`.
- `hub/routes_api.py`: the router. `deploy/routing/car.brf`: the tuned profile. `install.sh`: `openjdk-17-jre-headless`, BRouter pinned with sha256 into `/opt/uconsole-hub/brouter`, off the paths `deploy.sh` syncs with `--delete`.
- Self-test: `python -m hub.routing` (squares of a box, parsing of an answer, cleaning rules), no network.

### API

`Route`: `{id, profile, from:[lon,lat], to:[lon,lat], label, created, length_m, time_s, ascend_m, coords:[[lon,lat],...], outside}`. `outside`: part of the line is outside every stored area. The history has the same without `coords`, the active route included, those saved to Places not.

`Job`: `{state:'running'|'failed'|'cancelled'|'done', stage:'roads'|'computing', started, elapsed, done, total, code, error, profile, to, label}`. `done` / `total` are bytes of roads. `code`: `not_stored`, `no_route`, `timeout`, `download`, `failed`.

| Call | Does |
|---|---|
| `GET /api/route` | `{active: Route or null, job: Job or null, history: [...]}` |
| `POST /api/route` `{to, label, profile:'foot'\|'bike'\|'car', from?}` | starts a job. No `from`: the live GPS position; none: 409 with detail `no_fix` |
| `POST /api/route/cancel` | stops the job |
| `POST /api/route/end` | the active route goes to the history: `{id}` |
| `POST /api/route/{id}/open` | makes it active again (Undo, history) |
| `POST /api/route/{id}/save` | copies it to Places as a route: `{id}` of the place |

`GET /api/maps`: a region also has `roads: 'ready'|'missing'`. `estimate` answers `bytes` with the roads that are still to be fetched included. The download job's `total` / `done` cover both. Deleting an area deletes the squares nothing else needs.

## Part 3: the interface (frontend)

- "Route" in the popup of every point of the map (it belongs next to `PointPlace`), then On foot / Bike / Car: three separate buttons, none looks chosen (the user's rule). From a popup on another page it opens the Map page with the target.
- `pages/map/RouteBar.tsx`: computing (stage, seconds, Cancel), ready (length, time, climb, End), failed (what happened, Try again). `pages/map/useRoute.ts`: polls fast only while a job runs.
- The line is drawn above the basemap and below the marks, colours in `map/colors.ts`.
- `RouteEndsLayer` (`map/layers.tsx`): marks on both ends of a route. The start is a small open circle, there once the start is known (picked, or the GPS position the job was given: `job.from`), with the word "Start" while there is no line yet; the live position is drawn over it. The destination has a mark from the moment it is picked until the route ends: a flat ring with a dot in the route's colour, drawn like every other mark of the map (a drop-shaped pin with a shadow was refused as foreign to the hub's style), with the word "Destination" while there is no line to it yet (the user's rule: the picked point must not get lost while the map is moved). A target from another page is brought into view once. An older route is faded while a new one is made.
- Another start (2026-12-23): "Change start" on a ready route, no From / To fields. The line "Set the start" comes back: a click on the map, on a saved point or a node (then exactly from it), a point of the Places list, or "my position" while the GPS has a fix (else "last position"). The old route stays, faded, until the new one is there; Cancel leaves it as it was. Not offered while a route is followed.
- Following (2026-12-23, `map/guide.ts` the geometry, `pages/map/useGuide.ts` the state): "Go" on a ready route. The map goes with the position (a drag stops that, a button in the bar brings it back), the way behind fades, the bar tells what is left; the time is the computed one in proportion. Off the line (50 m on foot and by bike, 100 m by car, plus the GPS error) for 3 positions in a row: "Off route" with Reroute, a new route from here to the same place, followed at once. Rerouting is a button, never automatic: the GPS jumps between houses, and one turns off on purpose. "Arrived" within 30 m (car 50 m) of the end plus the GPS error (20 m at most). How far one got is kept in the browser, so a loop goes on where it was after a reload; on a loop the first look is only in its first half, or the start would count as the end. No turn by turn, no voice. It runs in the page: its polls (`follow=true`) keep the GPS awake, 30 s after the Map is left the GPS sleeps, coming back goes on (`hub.route.guide` in the browser).
- A route saved in Places can be followed again as it was saved ("Route" in its popup, `POST /api/route/follow` `{place, profile?}`). Its way to go, time and climb are kept with it (`features.db`, `route`); a drawn or imported line has none: the way is asked, the time is a guess by speed, no climb. While it is active the map draws it once.
- History ("Last routes" in the Places panel, only when there is one; the user's rule 2026-12-23): the routes stay in the order they were made, the one on the map is among them and its row is lit, as in Tracks. Picking or ending one moves nothing. Only Save takes a route off the list, into Routes above; it comes back if that place is deleted.
- Interface texts in English, short; components and tokens of `DESIGN.md`.

## As built (2026-12-23)

- Stitching: a tile no area has is answered as a 404 and the source is `sparse` (MapLibre, marked experimental there): MapLibre cuts the piece from the nearest stored parent. So around the stored areas a coarse map is seen, not an empty background. Overlaps are drawn from the newest build.
- `maps.online()` turns off at once when the default route is gone; a failed piece of the online map triggers a real check (at most every 10 s).
- Roads that fail in a map download: the map is kept, the job says so, `roads: missing`, `maps.keep_roads` brings them later. Over 1 GB of roads for an area is not fetched unasked. Cancel stores nothing.
- A route over more than 9 squares (about 1000 km) is refused. A GPS fix up to 30 s old is a start. Cancel on a failed job clears it.
- A point with no road (2026-12-24, the user's wish: no error, as Google does it): the line ends at the nearest road, from there **straight dashes** lead to the place itself (`RouteGapLayer`, from 25 m; at the start too), the bar says "then 780 m without a road" (from 100 m), and the end of a followed route is "End of the road" with the distance and bearing left. `from` / `to` stay what was asked for; a route saved in Places keeps them.
- BRouter snaps to the nearest road by itself, however far: the middle of a mall, a building, a lake, the bay and the ocean 30 km out all get a route. It fails when that road is cut off from the rest. Then `compute_near` (`routing.py`) looks for another: by bike and by car the way on foot is made and the last place on it one can drive to is found (Henry Coe park, 12 s); where one cannot walk either (Alcatraz by car, 13 s) the spots around are tried, 0.4 to 6 km away. At most 60 s and three Java programs at once; Cancel stops all. "No way was found" is left for when that finds nothing.
- "Try again" after a page reload starts from the GPS position again: the job does not keep a start picked by hand.
- Checked on the device: car 56 km 12 s with the roads download, bike 15 km 3.5 s; in a network namespace with no network El Portal to the valley 23.6 km 1 s; cancel, end, undo, a hub restart; three overlapping areas of zoom 12, 14 and 15 with a route across them (browser on the Mac, online map switched off). Not checked: Wi-Fi really off with the device in hand, a reboot, the device's own screen, 30 days of cleaning.

## Acceptance

1. Two or more areas side by side, overlapping, with different detail: offline they look like one map, no seam, no blank strip, in either download order.
2. Along a road stored in several areas, offline: make a route, end it, make it again. It crosses all areas.
3. A route survives a restart of the hub and a reboot.
4. Cancel during a long route: the Java process is gone, the earlier route stays.
5. With nothing running: no Java process, no new polling load.
