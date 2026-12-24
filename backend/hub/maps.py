"""Maps: Protomaps PMTiles. Offline regions stored on the device, and the online planet build.

A region is cut out of the daily Protomaps planet build with `pmtiles extract` (HTTP range requests,
only the needed tiles are fetched). Downloads run one at a time in the background.

An offline map is the map and the roads of its area (roads.py), one size and one progress for the user. A map
whose roads could not be had is kept, says `roads: missing` and gets them later by itself (keep_roads).
"""

import asyncio
import json
import logging
import os
import re
import shutil
import threading
import time
import urllib.request
from pathlib import Path

from . import geo, proc, roads
from .proc import has_route
from .config import STATE_DIR
from .state import fresh, read_json, write_json

MAPS_DIR = STATE_DIR / 'maps'
PMTILES = os.environ.get('HUB_PMTILES', '/usr/local/bin/pmtiles')
BUILDS_URL = 'https://build-metadata.protomaps.dev/builds.json'
BUILD_BASE = 'https://build.protomaps.com/'
NAME_RE = re.compile(r'^[a-z0-9][a-z0-9-]{0,40}$')
BUILD_RE = re.compile(r'^\d{8}\.pmtiles$')
# One piece of the online map the hub fetches for a browser: a tile or a directory, never the archive
ONLINE_MAX_RANGE = 8 * 1024 * 1024
MAX_ZOOM = 15
RUN_SECONDS = 180  # a dry run of an extract reads the build's directories over the network
KEEPER_START = 60             # the roads keeper lets the hub start first
KEEPER_IDLE = 6 * 3600        # ... looks again this often when every area has its roads (and cleans once a day)
KEEPER_OFFLINE = 300          # ... and this often for a network, while an area lacks them
KEEPER_RETRY = (900, 7200)    # after a failure: the first wait, doubled up to the second
# An area stored earlier gets its roads without being asked, but not this much of them: a rough map of half a
# continent would fill the card
KEEPER_MAX_BYTES = 1000 * 1000 * 1000

log = logging.getLogger('maps')


class MapError(RuntimeError):
    pass


def _meta_path(name: str) -> Path:
    return MAPS_DIR / f'{name}.json'


def file_path(name: str) -> Path:
    if not NAME_RE.match(name):
        raise MapError('Bad map name')
    return MAPS_DIR / f'{name}.pmtiles'


def _meta(name: str) -> dict:
    meta = fresh(_meta_path(name))
    return meta if isinstance(meta, dict) else {}


def boxes() -> dict[str, list[float]]:
    """{name: west, south, east, north} of the stored areas."""
    found = {path.stem: _meta(path.stem).get('bbox') for path in sorted(MAPS_DIR.glob('*.pmtiles'))}
    return {name: bbox for name, bbox in found.items() if isinstance(bbox, list) and len(bbox) == 4}


def _road_squares() -> set[str]:
    return {square for bbox in boxes().values() for square in roads.squares(*bbox)}


roads.keeps(_road_squares)


def regions() -> list[dict]:
    result = []
    areas = {name: roads.squares(*bbox) for name, bbox in boxes().items()}
    lacking = set(roads.missing({square for squares in areas.values() for square in squares}))
    for path in sorted(MAPS_DIR.glob('*.pmtiles')):
        name = path.stem
        meta = read_json(_meta_path(name))
        if not isinstance(meta, dict):
            meta = {}
        ready = name in areas and lacking.isdisjoint(areas[name])
        result.append({'name': name, 'size': path.stat().st_size, **meta, 'roads': 'ready' if ready else 'missing'})
    return result


def delete(name: str) -> None:
    path = file_path(name)
    bbox = boxes().get(name)
    path.unlink(missing_ok=True)
    _meta_path(name).unlink(missing_ok=True)
    if bbox:
        roads.drop(roads.squares(*bbox))


def latest_build(timeout: float = 15) -> str:
    request = urllib.request.Request(BUILDS_URL, headers={'User-Agent': 'uconsole-hub/1.0'})
    with urllib.request.urlopen(request, timeout=timeout) as response:
        builds = json.load(response)
    return builds[-1]['key']


# Online map: with internet the map works without a stored region. The browser cannot read the
# Protomaps build itself (no CORS headers), so the hub fetches the pieces for it (fetch_online).
_online: tuple[float, dict | None] = (0.0, None)
# A piece of the map did not come: the answer above is asked again (at most every DOUBT_SECONDS), and only that
# answer decides. One lost request does not turn the map.
_online_doubt = False
DOUBT_SECONDS = 10
# one check at a time: without internet it takes 5 s, and the pages that poll would each start their own
_online_lock = threading.Lock()


def online() -> dict | None:
    """The planet build to show while the device has internet, or None. Without internet it is checked at most
    once a minute; with it, every 15 minutes, at once when the network is gone, and after a failed piece."""
    global _online, _online_doubt
    with _online_lock:
        checked, value = _online
        if value and not has_route():
            _online = (time.monotonic(), None)
            return None
        good_for = (DOUBT_SECONDS if _online_doubt else 900) if value else 60
        if time.monotonic() - checked < good_for and checked:
            return value
        _online_doubt = False
        try:
            if not has_route():
                raise OSError('no network')  # no wait for a DNS answer that cannot come
            build = latest_build(timeout=5)
            value = {'build': build, 'maxzoom': MAX_ZOOM} if BUILD_RE.match(build) else None
        except (OSError, ValueError, KeyError, IndexError):
            value = None
        _online = (time.monotonic(), value)
        return value


def doubt_online() -> None:
    """Something on the internet did not answer: the next online() looks again instead of trusting its memory."""
    global _online_doubt
    _online_doubt = True


_client = None


async def fetch_online(build: str, range_header: str | None) -> tuple[int, dict, bytes]:
    """One byte range of a planet build: (status, headers, body)."""
    import httpx

    global _client
    match = re.fullmatch(r'bytes=(\d+)-(\d+)', range_header or '')
    if not BUILD_RE.match(build) or not match:
        raise MapError('A byte range of a build is needed')
    first, last = int(match[1]), int(match[2])
    if not 0 <= last - first < ONLINE_MAX_RANGE:
        raise MapError('Range too large')
    if _client is None:
        # one connection kept open: a map view is dozens of small requests
        _client = httpx.AsyncClient(timeout=20, headers={'User-Agent': 'uconsole-hub/1.0'})
    try:
        response = await _client.get(BUILD_BASE + build, headers={'Range': f'bytes={first}-{last}'})
    except httpx.TransportError:
        doubt_online()
        raise
    if response.status_code == 200:
        # the range was ignored: this would be the whole planet file in memory
        raise MapError('The map server did not answer with a range')
    headers = {k: response.headers[k] for k in ('content-range', 'etag') if k in response.headers}
    return response.status_code, headers, response.content


def _bbox_arg(bbox: list[float]) -> str:
    try:
        geo.check_bbox(bbox, max_lat=85)
    except ValueError as e:
        raise MapError(str(e))
    return ','.join(f'{v:.5f}' for v in bbox)


async def _run(*args: str) -> tuple[int, str]:
    try:
        code, out, _err = await proc.run(PMTILES, *args, timeout=RUN_SECONDS, stderr='merge')
    except TimeoutError:
        raise MapError('pmtiles did not answer in time')
    return code, out


async def _estimate(bbox: list[float], maxzoom: int) -> dict:
    """The build to cut from, the bytes of the map and of the roads that are not on the card yet."""
    build = await asyncio.to_thread(latest_build)
    code, out = await _run('extract', BUILD_BASE + build, '/dev/null', f'--bbox={_bbox_arg(bbox)}',
                           f'--maxzoom={maxzoom}', '--dry-run')
    match = re.search(r'archive size of ([\d.]+) (\w+)', out)
    if code != 0 or not match:
        raise MapError(f'Estimate failed: {out.strip().splitlines()[-1] if out.strip() else code}')
    units = {'B': 1, 'kB': 1e3, 'KB': 1e3, 'MB': 1e6, 'GB': 1e9}
    names = roads.squares(*bbox)
    try:
        road_bytes = sum((await roads.sizes(names)).values())
    except roads.RoadsError:  # the map server answers, that one does not: about right is better than nothing
        road_bytes = roads.UNKNOWN_BYTES * len(await asyncio.to_thread(roads.missing, names))
    return {'build': build, 'map': int(float(match[1]) * units.get(match[2], 1)), 'roads': road_bytes}


async def estimate(bbox: list[float], maxzoom: int) -> dict:
    est = await _estimate(bbox, maxzoom)
    return {'build': est['build'], 'bytes': est['map'] + est['roads']}


class Downloader:
    """Cuts an area out of the build, then brings its roads; the area appears when both are there. The map waits
    as `<name>.pmtiles.part`: a cancelled download leaves an older area of that name as it was."""

    def __init__(self):
        self.job: dict | None = None
        self._task: asyncio.Task | None = None
        self._roads: roads.Fetch | None = None
        self._map_bytes = 0      # of the finished map file, while the roads come
        self._starting = False

    def status(self) -> dict | None:
        job = self.job
        if job and job['state'] == 'running':
            if self._roads:
                job['total'] = self._map_bytes + self._roads.total
                job['done'] = self._map_bytes + self._roads.done
            else:
                try:
                    job['done'] = _part(job['name']).stat().st_size
                except OSError:
                    job['done'] = 0
        return job

    def running(self) -> bool:
        return self._starting or bool(self.job and self.job['state'] == 'running')

    async def start(self, name: str, title: str, bbox: list[float], maxzoom: int) -> dict:
        if self.running():
            raise MapError('Another download is running')
        file_path(name)
        if not 0 <= maxzoom <= MAX_ZOOM:
            raise MapError(f'Max zoom must be 0..{MAX_ZOOM}')
        self._starting = True  # the estimate takes a while: a second click must not start a second download
        try:
            est = await _estimate(bbox, maxzoom)
            total = est['map'] + est['roads']
            await asyncio.to_thread(recover)
            if shutil.disk_usage(MAPS_DIR).free < total + roads.MIN_FREE:
                raise MapError('Not enough space on the card for this area')
        finally:
            self._starting = False
        self._roads = None
        self.job = {'name': name, 'title': title, 'bbox': bbox, 'maxzoom': maxzoom, 'build': est['build'],
                    'total': total, 'done': 0, 'state': 'running', 'error': None, 'started': time.time()}
        self._task = asyncio.create_task(self._download(self.job))  # kept: a task nobody holds may be collected
        return self.job

    async def cancel(self) -> None:
        if self._task and not self._task.done():
            self._task.cancel()
            await asyncio.wait([self._task], timeout=10)

    async def _download(self, job: dict) -> None:
        names = roads.squares(*job['bbox'])
        stored = False
        try:
            with roads.hold(names):
                await self._cut(job)
                self._map_bytes = await asyncio.to_thread(lambda: _part(job['name']).stat().st_size)
                # the map is whole: from here a hub restart keeps it (recover) and the roads come later
                await asyncio.to_thread(write_json, _part_meta(job['name']), {
                    'title': job['title'], 'bbox': job['bbox'], 'maxzoom': job['maxzoom'], 'build': job['build'],
                    'downloaded': time.time()})
                failure = await self._bring_roads(names)
                _put(job['name'])  # two renames, not awaited: a Cancel comes before them or after
                stored = True
            job['done'] = job['total'] = self._map_bytes + self._roads.done
            job['state'] = 'done'
            if failure:
                # not "done": it is not all there. Not thrown away either: a map is worth having without routes
                job['state'] = 'failed'
                job['error'] = f'The map is stored, but routes will not work in it yet ({failure}). The rest comes by itself with internet.'
                _roads_wanted.set()
        except asyncio.CancelledError:
            job['state'] = 'done' if stored else 'cancelled'
        except Exception as e:  # keep the job visible with its error
            if not isinstance(e, MapError):
                log.exception('map download failed')
            job['state'] = 'failed'
            job['error'] = str(e)
        finally:
            if not stored:
                _drop_part(job['name'])
                if self._roads and self._roads.fetched:
                    await asyncio.to_thread(roads.drop, self._roads.fetched)

    async def _bring_roads(self, names: list[str]) -> str | None:
        """What went wrong, or None."""
        fetch = roads.Fetch(names)
        try:
            await fetch.measure()
            self._roads = fetch
            await fetch.run()
        except roads.RoadsError as e:
            self._roads = fetch
            return str(e)
        return None

    async def _cut(self, job: dict) -> None:
        cutter = await asyncio.create_subprocess_exec(
            PMTILES, 'extract', BUILD_BASE + job['build'], str(_part(job['name'])), f'--bbox={_bbox_arg(job["bbox"])}',
            f'--maxzoom={job["maxzoom"]}', '--download-threads=4',
            stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.PIPE)
        try:
            _, err = await cutter.communicate()
        finally:
            if cutter.returncode is None:  # cancelled
                cutter.terminate()
                try:
                    await asyncio.wait_for(cutter.wait(), 5)
                except TimeoutError:
                    cutter.kill()
                    await cutter.wait()
        if cutter.returncode != 0:
            raise MapError((err.decode(errors='replace').strip().splitlines() or ['pmtiles failed'])[-1])


def _part(name: str) -> Path:
    return MAPS_DIR / f'{name}.pmtiles.part'


def _part_meta(name: str) -> Path:
    """Next to a .part: the map in it is whole, only its roads are not there yet."""
    return MAPS_DIR / f'{name}.json.part'


def _put(name: str) -> None:
    os.replace(_part(name), file_path(name))
    os.replace(_part_meta(name), _meta_path(name))


def _drop_part(name: str) -> None:
    _part_meta(name).unlink(missing_ok=True)
    _part(name).unlink(missing_ok=True)


def recover() -> None:
    """What a hub restart cut short (pmtiles dies with the hub): a whole map is put in its place, half of one
    is deleted. Only while no download runs."""
    for left in MAPS_DIR.glob('*.pmtiles.part'):
        name = left.name.removesuffix('.pmtiles.part')
        if _part_meta(name).exists():
            _put(name)
        else:
            left.unlink(missing_ok=True)
    for left in MAPS_DIR.glob('*.json.part'):
        # the map got its name and the hub died before its description did
        name = left.name.removesuffix('.json.part')
        if file_path(name).exists():
            os.replace(left, _meta_path(name))
        else:
            left.unlink(missing_ok=True)


downloader = Downloader()


# Roads for the areas stored without them, and the cleaning of those nothing uses -----------------------------

_roads_wanted = asyncio.Event()


async def _wait(seconds: float) -> None:
    try:
        await asyncio.wait_for(_roads_wanted.wait(), seconds)
    except TimeoutError:
        pass
    _roads_wanted.clear()


def _lacking() -> list[list[str]]:
    """The squares each stored area still lacks (areas that have all are left out)."""
    found = (roads.missing(roads.squares(*bbox)) for bbox in boxes().values())
    return [names for names in found if names]


async def keep_roads() -> None:
    """Background job: one square at a time, only with a network, never in a hurry. Idle it is one look at the
    card every KEEPER_IDLE."""
    await asyncio.to_thread(roads.tidy)
    if not downloader.running():
        await asyncio.to_thread(recover)
    await asyncio.sleep(KEEPER_START)
    cleaned, failures, too_large = None, 0, set()
    while True:
        if cleaned is None or time.monotonic() - cleaned > 86400:
            await asyncio.to_thread(roads.clean)
            cleaned = time.monotonic()
        areas = [names for names in await asyncio.to_thread(_lacking) if frozenset(names) not in too_large]
        if not areas:
            await _wait(KEEPER_IDLE)
            continue
        if downloader.running() or not await asyncio.to_thread(online):
            await _wait(KEEPER_OFFLINE)
            continue
        lacking = areas[failures % len(areas)]  # a square that cannot be had must not hold up the other areas
        try:
            wanted = await roads.sizes(lacking)
            if sum(wanted.values()) > KEEPER_MAX_BYTES:
                too_large.add(frozenset(await asyncio.to_thread(roads.missing, lacking)))
                log.info('the roads of a stored area are too large to be fetched unasked')
                continue
            if wanted:
                name = next(iter(wanted))
                await roads.Fetch([name]).run()
                await asyncio.to_thread(roads.drop, [name])  # the area may have been deleted meanwhile
            failures = 0
        except roads.RoadsError as e:
            retry = min(KEEPER_RETRY[0] * 2 ** min(failures, 8), KEEPER_RETRY[1])
            failures += 1
            if e.offline:
                doubt_online()
            log.info('roads of a stored area: %s, again in %d min', e, retry // 60)
            await _wait(retry)
