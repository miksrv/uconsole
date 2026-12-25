"""Routes on foot, by bike or by car, computed on the device with no internet (docs/notes/routes.md).

BRouter does the work: a command line Java program, started for one route and gone after it (no service, no
port, nothing at idle). It reads the road files of roads.py and writes a GeoJSON file into a directory of its
own. `engine` runs one job at a time; a new one replaces the old. `book` keeps the active route and the
history in STATE_DIR/routes.json.

Offline with some squares missing the route is tried with what is there: the missing one may be a corner
nobody has to drive through. Only when that fails is the area called not downloaded.

Self-test, no network: python -m hub.routing
"""

import asyncio
import bisect
import json
import logging
import math
import os
import re
import shutil
import tempfile
import time
from pathlib import Path

from . import features, geo, maps, roads
from .config import STATE_DIR
from .state import read_json, write_json

BROUTER_DIR = Path(os.environ.get('HUB_BROUTER', '/opt/uconsole-hub/brouter'))  # brouter.jar, profiles/ (install.sh)
JAVA = os.environ.get('HUB_JAVA', '/usr/bin/java')
ROUTES_FILE = STATE_DIR / 'routes.json'

PROFILES = {'foot': 'hiking-mountain', 'bike': 'trekking', 'car': 'car'}  # ours -> the file in profiles/
HOW = {'foot': 'On foot', 'bike': 'By bike', 'car': 'By car'}
LIMIT_SECONDS = 180
HISTORY = 10
MAX_SQUARES = 9        # about 1000 km across: farther than the time limit reaches on the CM4
MARGIN = (0.1, 1.0)    # degrees around start and end, a tenth of their distance within these: roads do not go straight

# around a point whose nearest road is cut off from the rest another road is looked for, further and further away
RINGS = (400, 1000, 2500, 6000)    # metres; the roads that were loaded reach a little further (MARGIN)
AROUND = 6                               # directions
AT_ONCE = 3                              # Java programs: a core is left for the hub and the radio
NEAR_ENOUGH_M = 200                      # so closely the last place to drive to is looked for along the way on foot
GRACE_SECONDS = 3                        # after the first spot that has a way: another may be nearer
LOOK_SECONDS = 60                        # for all of it, on top of the first try

log = logging.getLogger('routing')


class RouteError(ValueError):
    """What was asked for cannot be a route."""


class JobError(RuntimeError):
    def __init__(self, code: str, text: str, cut_off: str | None = None):
        super().__init__(text)
        self.code = code
        self.cut_off = cut_off      # 'start' or 'target': the road nearest to it leads nowhere (an island, a closed track)


# pure parts (self-test below) ---------------------------------------------------------------------

def check_point(value) -> list[float]:
    try:
        lon, lat = (float(v) for v in value)
    except (TypeError, ValueError):
        raise RouteError('Bad coordinates')
    if not (math.isfinite(lon) and math.isfinite(lat) and -180 <= lon <= 180 and -90 <= lat <= 90):
        raise RouteError('Bad coordinates')
    return [round(lon, 6), round(lat, 6)]


def squares_between(start: list[float], end: list[float]) -> list[str]:
    """The road files a route may need: the box of both points with a margin, the short way round the world."""
    west, east = start[0], end[0]
    if abs(east - west) > 180:
        west, east = (west + 360, east) if west < east else (west, east + 360)
    west, east = min(west, east), max(west, east)
    south, north = min(start[1], end[1]), max(start[1], end[1])
    margin = min(MARGIN[1], max(MARGIN[0], max(east - west, north - south) / 10))
    return roads.squares(west - margin, south - margin, east + margin, north + margin)


def parse_answer(text: str) -> dict:
    """length_m, time_s, ascend_m and coords of BRouter's GeoJSON. ValueError when it is something else."""
    try:
        feature = json.loads(text)['features'][0]
        props = feature['properties']
        coords = [[round(float(p[0]), 5), round(float(p[1]), 5)] for p in feature['geometry']['coordinates']]
        result = {'length_m': int(props['track-length']), 'time_s': int(float(props['total-time'])),
                  'ascend_m': max(0, int(float(props['filtered ascend'])))}
    except (KeyError, IndexError, TypeError, ValueError) as e:
        raise ValueError(f'not a route: {e!r}')
    # 5 decimals is a metre: points that became the same are one
    coords = [p for i, p in enumerate(coords) if i == 0 or p != coords[i - 1]]
    if len(coords) == 1:
        coords *= 2  # start and end on one spot: still a line
    if not coords:
        raise ValueError('not a route: no points')
    return {**result, 'coords': coords}


ERROR_RE = re.compile(r'^Error \(linksProcessed=.*?\): (.*)$', re.M)


def failure(output: str, lacking: bool) -> JobError:
    """What BRouter's output means (it ends with exit code 0 whatever happened). `lacking`: some of the
    road files were not there, the usual reason for no way through."""
    found = ERROR_RE.search(output)
    lines = [line.strip() for line in output.splitlines() if line.strip()]
    text = found[1].strip() if found else (lines[-1] if lines else 'no answer')
    low = text.lower()
    if 'island detected' in low or 'no track found' in low or 'not mapped' in low or ('datafile' in low and 'not found' in low):
        if lacking:
            return JobError('not_stored', 'This area is not downloaded')
        if 'not mapped' in low or 'datafile' in low:
            return JobError('no_route', 'There is no road or path near the ' + ('start' if low.startswith('from') else 'destination'))
        # the target is looked at first: a search that then finds nothing was shut in at the start
        side = 'target' if 'target island' in low else 'start' if 'start island' in low or 'no track found' in low else None
        return JobError('no_route', 'No way was found between the two points', side)
    if 'timeout' in low:
        return JobError('timeout', f'No route in {LIMIT_SECONDS} seconds')
    if 'outofmemory' in low or 'java heap space' in low or 'memory limit' in low:
        return JobError('failed', 'The route is too long for the memory of the device')
    return JobError('failed', f'The route could not be computed: {text[:200]}')


def ring(point: list[float], metres: float) -> list[list[float]]:
    """Spots around a point, at that distance from it."""
    lon, lat = point
    dy = metres / 111195
    dx = dy / max(0.05, math.cos(math.radians(lat)))
    turns = (2 * math.pi * i / AROUND for i in range(AROUND))
    return [[round((lon + dx * math.sin(a) + 540) % 360 - 180, 6), round(max(-90.0, min(90.0, lat + dy * math.cos(a))), 6)] for a in turns]


def crosses_outside(coords: list[list[float]], boxes: list[list[float]]) -> bool:
    """Part of the line is in none of the boxes (west, south, east, north)."""
    last = None  # a line stays in one box for long: that one is asked first
    for lon, lat in coords:
        if last and last[0] <= lon <= last[2] and last[1] <= lat <= last[3]:
            continue
        last = next((b for b in boxes if b[0] <= lon <= b[2] and b[1] <= lat <= b[3]), None)
        if last is None:
            return True
    return False


def thinned(coords: list, limit: int) -> list:
    """At most `limit` points, both ends kept."""
    if len(coords) <= limit:
        return coords
    step = math.ceil((len(coords) - 1) / (limit - 1))
    return [*coords[:-1:step], coords[-1]]


# the active route and the history ------------------------------------------------------------------

class Book:
    """Changed on the event loop only, one change at a time; every change is written before it is answered."""

    def __init__(self, path: Path = ROUTES_FILE):
        self._path = path
        self._lock = asyncio.Lock()
        self._outside: dict[int, tuple] = {}
        saved = read_json(path)
        saved = saved if isinstance(saved, dict) else {}
        self.active: dict | None = saved.get('active') if self._sound(saved.get('active')) else None
        history = saved.get('history')
        self.history: list[dict] = [r for r in history if self._sound(r)] if isinstance(history, list) else []
        self._last = max([r['id'] for r in [self.active, *self.history] if r], default=0)
        if isinstance(saved.get('last'), int):
            self._last = max(self._last, saved['last'])

    @staticmethod
    def _sound(route) -> bool:
        return (isinstance(route, dict) and isinstance(route.get('id'), int) and isinstance(route.get('coords'), list)
                and all(k in route for k in ('profile', 'from', 'to', 'label', 'length_m', 'time_s')))

    async def _write(self) -> None:
        data = {'active': self.active, 'history': self.history, 'last': self._last}
        try:
            await asyncio.to_thread(write_json, self._path, data, separators=(',', ':'))
        except OSError:  # a full card: the route is still there until the hub stops
            log.exception('the routes could not be written')

    def _retire(self) -> None:
        """The active one goes back among the last ones, to its own place there: they stay in the order they were made."""
        if self.active:
            self.history = sorted([self.active, *self.history], key=lambda r: -r['id'])
            self.active = None

    async def add(self, route: dict) -> dict:
        async with self._lock:
            if route.get('place'):  # followed again: one line of the history is enough
                self.history = [r for r in self.history if r.get('place') != route['place']]
            self._last += 1
            self._retire()
            # ten to look at, the new one among them; those saved to Places are not shown and take no room
            rest = [r for r in self.history if not r.get('place')][:HISTORY - (0 if route.get('place') else 1)]
            rest += [r for r in self.history if r.get('place')][:HISTORY]
            self.history = sorted(rest, key=lambda r: -r['id'])
            self.active = {'id': self._last, **route}
            await self._write()
            return self.active

    async def end(self) -> int | None:
        async with self._lock:
            if not self.active:
                return None
            ended = self.active['id']
            self._retire()
            await self._write()
            return ended

    async def open(self, route_id: int) -> bool:
        async with self._lock:
            if self.active and self.active['id'] == route_id:
                return True
            route = next((r for r in self.history if r['id'] == route_id), None)
            if not route:
                return False
            self.history = [r for r in self.history if r is not route]
            self._retire()
            self.active = route
            await self._write()
            return True

    async def saved(self, route_id: int, place: int) -> None:
        """The route is among the user's places now: the map draws it once."""
        async with self._lock:
            route = self.find(route_id)
            if route:
                route['place'] = place
                await self._write()

    def find(self, route_id: int) -> dict | None:
        return next((r for r in [self.active, *self.history] if r and r['id'] == route_id), None)

    def view(self) -> dict:
        """For the pages. `outside` follows the stored areas, so it is worked out here, once per change of them.
        The history is the last routes with the active one in its own place, but for those saved to Places:
        they are listed there, and come back here when that place is deleted."""
        active = self.active
        last = sorted([r for r in [active, *self.history] if r], key=lambda r: -r['id'])
        kept = features.existing({r['place'] for r in last if r.get('place')})
        history = [r for r in last if r.get('place') not in kept]
        boxes = list(maps.boxes().values())
        fresh = {}
        for route in [active, *history]:
            if route:
                known = self._outside.get(route['id'])
                fresh[route['id']] = known if known and known[0] == boxes else (boxes, crosses_outside(route['coords'], boxes))
        self._outside = fresh

        def shown(route: dict) -> dict:
            return {**route, 'outside': fresh[route['id']][1]}

        return {'active': shown(active) if active else None,
                'history': [{k: v for k, v in shown(r).items() if k != 'coords'} for r in history]}


# the job ---------------------------------------------------------------------------------------------

async def compute(start: list[float], end: list[float], profile: str, lacking: bool) -> dict:
    """One run of BRouter. Cancelled, or out of time, it is killed and reaped before this returns."""
    if not (os.path.exists(JAVA) and (BROUTER_DIR / 'brouter.jar').exists()):
        raise JobError('failed', 'The route program is not installed')
    folder = Path(tempfile.mkdtemp(prefix='route-'))
    try:
        try:
            child = await asyncio.create_subprocess_exec(
                '/usr/bin/nice', '-n', '10', JAVA, '-Xmx256m', '-XX:+UseSerialGC', '-XX:TieredStopAtLevel=1',
                '-XX:-UsePerfData', f'-XX:ErrorFile={folder}/crash.log', f'-Djava.io.tmpdir={folder}',
                '-cp', str(BROUTER_DIR / 'brouter.jar'), 'btools.server.BRouter',
                str(roads.ROADS_DIR), str(BROUTER_DIR / 'profiles'), '0', PROFILES[profile],
                f'{start[0]:.6f},{start[1]:.6f}|{end[0]:.6f},{end[1]:.6f}', 'format=geojson&alternativeidx=0',
                cwd=folder, stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT)
        except OSError as e:
            raise JobError('failed', f'The route program could not be started: {e.strerror}')
        try:
            output, _ = await asyncio.wait_for(child.communicate(), LIMIT_SECONDS)
        except TimeoutError:
            raise JobError('timeout', f'No route in {LIMIT_SECONDS} seconds')
        finally:
            if child.returncode is None:
                child.kill()  # it has nothing to save
                await child.wait()

        def read() -> dict | None:
            try:
                return parse_answer((folder / 'testtrack0.geojson').read_text())  # the name is BRouter's own
            except (OSError, ValueError):
                return None

        answer = await asyncio.to_thread(read)
        if answer:
            return answer
        raise failure(output.decode(errors='replace'), lacking)
    finally:
        await asyncio.to_thread(shutil.rmtree, folder, True)


async def compute_near(start: list[float], end: list[float], profile: str, lacking: bool) -> dict:
    """A route that comes as near to the point as the roads allow. BRouter goes to the nearest road by itself, however
    far that is, but gives up when that one is cut off from the rest: a closed track in a park, an island."""
    try:
        return await compute(start, end, profile, lacking)
    except JobError as e:
        if not e.cut_off:
            raise
        trouble = e
    look = _Look(start, end, profile, lacking)
    answer = await look.on_foot(trouble.cut_off) if profile != 'foot' else None
    answer = answer or await look.around(trouble.cut_off)
    if not answer:
        raise trouble
    return answer


class _Look:
    """Looks for a spot near one of the ends that has a way to the other one."""

    def __init__(self, start: list[float], end: list[float], profile: str, lacking: bool):
        self.ends = {'start': start, 'target': end}
        self.profile, self.lacking = profile, lacking
        self.until = time.monotonic() + LOOK_SECONDS
        self.gate = asyncio.Semaphore(AT_ONCE)

    async def _try(self, side: str, spots: list[list[float]], grace: float | None = None) -> dict[int, dict]:
        """The answers by the number of the spot. `grace`: seconds the rest still gets after the first one."""
        found: dict[int, dict] = {}

        async def one(i: int, spot: list[float]) -> None:
            ends = {**self.ends, side: spot}
            async with self.gate:
                try:
                    found[i] = await compute(ends['start'], ends['target'], self.profile, self.lacking)
                except JobError:
                    pass

        tasks = {asyncio.create_task(one(i, spot)) for i, spot in enumerate(spots)}
        waiting = tasks
        try:
            while waiting and time.monotonic() < self.until and not (found and grace is not None):
                _, waiting = await asyncio.wait(waiting, timeout=self.until - time.monotonic(), return_when=asyncio.FIRST_COMPLETED)
            if waiting and found and grace:
                await asyncio.wait(waiting, timeout=grace)
        finally:
            # each kills its Java program first
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
        return found

    async def on_foot(self, side: str) -> dict | None:
        """One can walk there: the last place on that way one can drive to."""
        try:
            async with asyncio.timeout(LOOK_SECONDS / 2):
                walk = (await compute(self.ends['start'], self.ends['target'], 'foot', self.lacking))['coords']
        except (JobError, TimeoutError):
            return None
        line = walk[::-1] if side == 'start' else walk      # towards the end that is cut off
        at = [0.0]
        for a, b in zip(line, line[1:]):
            at.append(at[-1] + geo.distance_m(a[1], a[0], b[1], b[0]))
        near, far, best = 0.0, at[-1], None                 # metres: can be driven to, cannot
        while far - near > NEAR_ENOUGH_M and time.monotonic() < self.until:
            marks = [near + (far - near) * i / (AT_ONCE + 1) for i in range(1, AT_ONCE + 1)]
            found = await self._try(side, [line[bisect.bisect_left(at, m)] for m in marks])
            last = max(found, default=-1)
            if last >= 0:
                best, near = found[last], marks[last]
            if last + 1 < len(marks):
                far = marks[last + 1]
        return best

    async def around(self, side: str) -> dict | None:
        """The spots around it, further and further away."""
        point, other = self.ends[side], self.ends['start' if side == 'target' else 'target']
        for metres in RINGS:
            if time.monotonic() >= self.until:
                break
            # the side one comes from first: the road that was meant is more often there
            spots = sorted(ring(point, metres), key=lambda s: geo.distance_m(other[1], other[0], s[1], s[0]))
            found = await self._try(side, spots, GRACE_SECONDS)
            if found:
                def off(answer: dict) -> float:
                    lon, lat = answer['coords'][0 if side == 'start' else -1]
                    return geo.distance_m(point[1], point[0], lat, lon)
                return min(found.values(), key=off)
        return None


class Engine:
    def __init__(self, book: Book):
        self.book = book
        self.job: dict | None = None
        self._task: asyncio.Task | None = None
        self._fetch: roads.Fetch | None = None
        self._clock = 0.0
        self._lock = asyncio.Lock()   # two requests at once: the second replaces the first, in turn

    def running(self) -> bool:
        return bool(self.job and self.job['state'] == 'running')

    def status(self) -> dict | None:
        job = self.job
        if job and job['state'] == 'running':
            job['elapsed'] = round(time.monotonic() - self._clock, 1)
            if self._fetch:
                job['done'], job['total'] = self._fetch.done, self._fetch.total
        return dict(job) if job else None

    async def start(self, start, end, profile: str, label: str) -> dict:
        if profile not in PROFILES:
            raise RouteError('Unknown way to go')
        start, end = check_point(start), check_point(end)
        names = squares_between(start, end)
        if len(names) > MAX_SQUARES:
            raise RouteError('Too far for a route on this device')
        async with self._lock:
            await self._stop()
            self._fetch = None
            self._clock = time.monotonic()
            self.job = {'state': 'running', 'stage': 'computing', 'started': time.time(), 'elapsed': 0, 'done': 0, 'total': 0,
                        'code': None, 'error': None, 'profile': profile, 'from': start, 'to': end,
                        'label': label.strip()[:80]}
            self._task = asyncio.create_task(self._run(self.job, start, names))
            return self.status()

    async def _stop(self) -> None:
        if self._task and not self._task.done():
            self._task.cancel()
            await asyncio.wait([self._task])

    async def cancel(self) -> None:
        """Stops a running job; one that ended without a route is taken off the page."""
        async with self._lock:
            if self.running():
                await self._stop()
            elif self.job and self.job['state'] != 'done':
                self.job = None

    def forget(self) -> None:
        """The user moved on (ended or opened a route): what the last job came to is old news."""
        if not self.running():
            self.job = None

    async def _run(self, job: dict, start: list[float], names: list[str]) -> None:
        try:
            with roads.hold(names):
                trouble = await self._bring_roads(job, names)
                lacking = await asyncio.to_thread(roads.missing, names)
                if trouble and lacking and not trouble.offline:
                    not_there = JobError('download', str(trouble))
                else:
                    not_there = JobError('not_stored', 'This area is not downloaded')
                ends = {roads.square(*start), roads.square(*job['to'])}
                if ends & set(lacking):
                    raise not_there  # certain, no need to start Java for it
                job['stage'] = 'computing'
                try:
                    answer = await compute_near(start, job['to'], job['profile'], bool(lacking))
                except JobError as e:
                    raise not_there if e.code == 'not_stored' else e
                await asyncio.to_thread(roads.touch, names)
                saving = asyncio.create_task(self.book.add({
                    'profile': job['profile'], 'from': start, 'to': job['to'], 'label': job['label'],
                    'created': time.time(), **answer}))
                try:
                    await asyncio.shield(saving)
                except asyncio.CancelledError:
                    await saving  # too late to cancel: the route has taken its place
            job['state'] = 'done'
        except asyncio.CancelledError:
            job['state'] = 'cancelled'
        except JobError as e:
            job.update(state='failed', code=e.code, error=str(e))
        except Exception:
            log.exception('route job failed')
            job.update(state='failed', code='failed', error='The route could not be computed')
        finally:
            job['elapsed'] = round(time.monotonic() - self._clock, 1)
            if self._fetch:
                job['done'], job['total'] = self._fetch.done, self._fetch.total

    async def _bring_roads(self, job: dict, names: list[str]) -> roads.RoadsError | None:
        """Loads what is missing when there is a network. An error is returned, not raised: what is on the
        card may be enough."""
        if not await asyncio.to_thread(roads.missing, names):
            return None
        if not await asyncio.to_thread(maps.online):  # the same answer the map goes by
            return roads.RoadsError('There is no internet', offline=True)
        job['stage'] = 'roads'
        try:
            self._fetch = roads.Fetch(names)
            await self._fetch.measure()
            await self._fetch.run()
        except roads.RoadsError as e:
            log.info('roads for a route: %s', e)
            if e.offline:
                maps.doubt_online()
                # the internet is there and only this server is not: that is no missing download of the user's
                e.offline = not await asyncio.to_thread(maps.online)
            return e
        return None

    async def close(self) -> None:
        """The hub stops: no Java process is left behind."""
        await self._stop()


book = Book()
engine = Engine(book)


def _active_squares() -> list[str]:
    active = book.active
    return squares_between(active['from'], active['to']) if active else []


roads.keeps(_active_squares)


def save_to_places(route: dict) -> int:
    """A copy of the route among the user's places; its id there."""
    km, minutes = route['length_m'] / 1000, round(route['time_s'] / 60)
    took = f'{minutes // 60} h {minutes % 60} min' if minutes >= 60 else f'{minutes} min'
    note = f"{HOW.get(route['profile'], 'Route')}, {km:.1f} km, {took}"
    line = {'type': 'LineString', 'coordinates': thinned(route['coords'], features.MAX_VERTICES)}
    return features.create('route', route['label'] or 'Route', line, note, route=route)['properties']['id']


# metres a second, for a line nobody computed: drawn by hand or from a file
SPEED = {'foot': 1.25, 'bike': 4.2, 'car': 12.5}


def from_place(place: dict, profile: str | None) -> dict:
    """A route saved in the user's places as one to follow. A drawn line has no figures: its time is a guess by
    the way to go, its climb is not known."""
    props, geometry = place['properties'], place['geometry']
    if geometry['type'] != 'LineString':
        raise RouteError('Only a route can be followed')
    known = props['route']
    profile = known['profile'] if known else profile
    if profile not in PROFILES:
        raise RouteError('Unknown way to go')
    coords = [p[:2] for p in geometry['coordinates']]
    length = sum(geo.distance_m(a[1], a[0], b[1], b[0]) for a, b in zip(coords, coords[1:]))
    ends = {'from': coords[0], 'to': coords[-1], **{k: known[k] for k in ('from', 'to') if known and known.get(k)}}
    return {'profile': profile, **ends, 'label': props['name'], 'created': time.time(),
            'length_m': round(length), 'time_s': known['time_s'] if known else round(length / SPEED[profile]),
            'ascend_m': known['ascend_m'] if known else None, 'coords': coords, 'place': props['id']}


# self-test ----------------------------------------------------------------------------------------------

def _selftest() -> None:
    sf, la, palo_alto = [-122.3937, 37.7955], [-118.2437, 34.0522], [-122.1430, 37.4419]

    # squares
    assert roads.square(*sf) == 'W125_N35' and roads.square(0, 0) == 'E0_N0' and roads.square(-0.1, -0.1) == 'W5_S5'
    assert roads.square(180, 90) == 'W180_N85' and roads.square(179.9, -90) == 'E175_S90'
    assert squares_between(sf, palo_alto) == ['W125_N35']
    assert set(squares_between(sf, la)) == {'W125_N30', 'W125_N35', 'W120_N30', 'W120_N35'}
    assert set(squares_between(sf, la)) == set(squares_between(la, sf))
    assert set(squares_between([179.95, -17], [-179.95, -17])) == {'E175_S20', 'W180_S20'}
    assert set(squares_between([-179.95, -17], [179.95, -17])) == {'E175_S20', 'W180_S20'}
    assert roads.squares(-125, 35, -120, 40) == ['W125_N35']   # its borders do not reach into the neighbours
    assert len(roads.squares(-180, -85, 180, 85)) == 72 * 34
    assert roads.squares(5, 5, 5, 5) == ['E5_N5']
    assert len(squares_between([-122, 37], [2, 48])) > MAX_SQUARES
    listing = '<a href="W125_N35.rd5">W125_N35.rd5</a>          23-Dec-2026 01:03            56337299\n<a href="../">../</a>'
    assert roads.parse_index(listing) == {'W125_N35': 56337299}

    # points
    assert check_point([-122.12345678, '37.5']) == [-122.123457, 37.5]
    for bad in ([1], [1, 2, 3], ['x', 1], [float('nan'), 1], [181, 0], [0, 91], None, [float('inf'), 0]):
        try:
            check_point(bad)
        except RouteError:
            continue
        raise AssertionError(bad)

    # answers
    answer = {'features': [{'properties': {'track-length': '5907', 'total-time': '4921', 'filtered ascend': '-3'},
                            'geometry': {'coordinates': [[-122.393701, 37.7955, 3.5], [-122.393702, 37.7955, 3.5], [-122.4, 37.8, 4]]}}]}
    assert parse_answer(json.dumps(answer)) == {'length_m': 5907, 'time_s': 4921, 'ascend_m': 0,
                                                'coords': [[-122.3937, 37.7955], [-122.4, 37.8]]}
    for bad in ('', '{}', '{"features": []}', '[]', 'null'):
        try:
            parse_answer(bad)
        except ValueError:
            continue
        raise AssertionError(bad)

    # failures
    def code(text: str, lacking: bool = False) -> str:
        return failure(f'BRouter 1.7.11 / 02072024\nError (linksProcessed=0 open paths: 0): {text}\nexpression cache stats=x\n', lacking).code

    assert code('target island detected for section 0') == 'no_route' == code('no track found at pass=0')
    assert code('target island detected for section 0', True) == 'not_stored' == code('datafile W120_N35.rd5 not found', True)
    assert code('from-position not mapped in existing datafile') == 'no_route'
    assert 'near the start' in str(failure('Error (linksProcessed=0 open paths: 0): from-position not mapped in existing datafile', False))
    assert code('java.lang.OutOfMemoryError: Java heap space') == 'failed' == code('something new', True)
    assert failure('Error (linksProcessed=0 open paths: 0): start island detected for section 0', False).cut_off == 'start'
    assert failure('Error (linksProcessed=0 open paths: 0): target island detected for section 0', False).cut_off == 'target'
    assert failure('', False).cut_off is None and failure('Error (linksProcessed=9 open paths: 0): no track found at pass=0', False).cut_off == 'start'
    spots = ring([179.999, 60], 1500)
    assert len(spots) == AROUND and all(abs(geo.distance_m(60, 179.999, lat, lon) - 1500) < 15 and -180 <= lon <= 180 for lon, lat in spots)
    assert failure('', False).code == 'failed' and failure('x timeout after 60 seconds', True).code == 'timeout'

    # outside the stored areas
    west, east = [0, 0, 10, 10], [9, 0, 20, 10]
    assert not crosses_outside([[1, 1], [9.5, 5], [15, 5]], [west, east])
    assert crosses_outside([[1, 1], [15, 5]], [west]) and crosses_outside([[1, 1], [2, 2]], [])

    # thinning
    line = [[i, 0] for i in range(1001)]
    assert thinned(line, 2000) is line and len(thinned(line, 100)) <= 100
    assert thinned(line, 100)[0] == line[0] and thinned(line, 100)[-1] == line[-1]

    # a saved route to follow again, a drawn one
    line = {'type': 'LineString', 'coordinates': [[*sf, 3.0], palo_alto]}
    figures = {'profile': 'car', 'time_s': 60, 'ascend_m': 5}
    beside = [-122.15, 37.45]   # the place itself, away from the last road
    again = from_place({'properties': {'id': 4, 'name': 'A', 'route': figures}, 'geometry': line}, None)
    assert again['time_s'] == 60 and again['coords'] == [sf, palo_alto] and again['place'] == 4 and Book._sound({'id': 1, **again})
    assert again['to'] == palo_alto
    assert from_place({'properties': {'id': 4, 'name': 'A', 'route': {**figures, 'to': beside}}, 'geometry': line}, None)['to'] == beside
    drawn = from_place({'properties': {'id': 5, 'name': 'B', 'route': None}, 'geometry': line}, 'foot')
    assert drawn['ascend_m'] is None and 40000 < drawn['length_m'] < 50000 and abs(drawn['time_s'] - drawn['length_m'] / 1.25) < 1

    # cleaning by age
    now, day = 1e9, 86400
    used = {'old': now - 31 * day, 'needed': now - 90 * day, 'new': now - 29 * day, 'future': now + day}
    assert roads.expired(used, {'needed'}, now) == ['old']

    # the book: history of ten, open, end, a restart, a broken file
    async def books(path: Path) -> None:
        def route(n: int) -> dict:
            return {'profile': 'foot', 'from': sf, 'to': palo_alto, 'label': str(n), 'created': n,
                    'length_m': 1, 'time_s': 1, 'ascend_m': 0, 'coords': [sf, palo_alto]}

        b = Book(path)
        for n in range(1, 14):
            await b.add(route(n))
        assert b.active['id'] == 13 and [r['id'] for r in b.history] == list(range(12, 3, -1))
        # picked, ended, picked again: the list the pages show does not move
        listed = [r['id'] for r in b.view()['history']]
        assert listed == list(range(13, 3, -1))
        assert await b.end() == 13 and b.active is None and await b.end() is None
        assert await b.open(13) and b.active['id'] == 13 and len(b.history) == 9
        assert await b.open(5) and b.history[0]['id'] == 13 and not await b.open(999)
        assert [r['id'] for r in b.view()['history']] == listed
        await b.end()
        assert [r['id'] for r in b.view()['history']] == listed and await b.open(5)
        again = Book(path)
        assert again.active == b.active and again.history == b.history
        assert (await again.add(route(14)))['id'] == 14
        path.write_text('{"active": {"id": 1}, "history": 7}')
        assert Book(path).active is None and Book(path).history == []

    # what is deleted and what is not
    def files(folder: Path) -> None:
        roads.ROADS_DIR, roads.STATE_FILE = folder / 'roads', folder / 'roads.json'
        keepers, roads._keepers[:] = list(roads._keepers), [lambda: ['W120_N35']]
        try:
            roads.ROADS_DIR.mkdir()
            names = ['W125_N35', 'W120_N35', 'W120_N30', 'W125_N30']
            for name in names:
                (roads.ROADS_DIR / f'{name}.rd5').write_bytes(b'x')
            roads.touch(names[:3])
            state = read_json(roads.STATE_FILE)
            for name in names[:3]:
                state['squares'][name].update(used=1, fetched=1)
            write_json(roads.STATE_FILE, state)
            with roads.hold(['W120_N30']):
                assert roads.clean() == ['W125_N35']   # one is kept by an area, one held, one has a fresh date
            assert roads.clean() == ['W120_N30'] and roads.missing(names) == ['W125_N35', 'W120_N30']
            assert roads.drop(names) == ['W125_N30']
            roads._remember_empty(['W125_N30'])
            assert roads.missing(names) == ['W125_N35', 'W120_N30']
            (roads.ROADS_DIR / 'W120_N35.rd5').write_bytes(b'cut')
            assert 'W120_N35' in roads.missing(names)   # not the size that was fetched
        finally:
            roads._keepers[:] = keepers

    with tempfile.TemporaryDirectory() as tmp:
        asyncio.run(books(Path(tmp) / 'routes.json'))
        files(Path(tmp))
    print('routing: ok')


if __name__ == '__main__':
    _selftest()
