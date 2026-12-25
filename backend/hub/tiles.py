"""Raster map sources (XYZ tile services) and their cache on the device.

Every tile a browser asks for goes through the hub: it answers from the cache, or fetches the tile
from the service, stores it and answers. So whatever was looked at once works offline, and an area
can be stored ahead of time (Bulk). One MBTiles file (SQLite) per source, readable by other tools.

Tile services have usage rules. Sources marked bulk=False (OpenStreetMap's own servers, OpenTopoMap)
forbid mass downloads: they are cached only while browsing. USGS maps are public domain.

`terrain` is not a map but heights (Terrarium PNG: height = R*256 + G + B/256 - 32768 m) from the open
Terrain Tiles on AWS (Mapzen / Tilezen, from SRTM, USGS 3DEP and others; open data, bulk use allowed).
The map draws relief from them (hillshade, contours, colour by height) over any basemap, and the
position popup reads the height there. It is an overlay: never offered as a basemap. Stored up to zoom
12 (about 30 m a pixel here, the resolution of SRTM); the map stretches that for closer zooms.
"""

import asyncio
import logging
import math
import re
import sqlite3
import threading
import time
from pathlib import Path

from . import geo
from .config import STATE_DIR
from .state import read_json, write_json

DIR = STATE_DIR / 'tiles'
SOURCES_FILE = DIR / 'sources.json'
AREAS_FILE = DIR / 'areas.json'
# OpenStreetMap answers "Access blocked" tiles to a User-Agent that mentions offline use
USER_AGENT = 'uconsole-hub/1.0 (self-hosted map viewer)'
ID_RE = re.compile(r'^[a-z0-9][a-z0-9-]{0,30}$')
MAX_JOB_TILES = 60000
MAX_TILE_BYTES = 2 * 1024 * 1024
WORKERS = 4
OFFLINE_HOLD = 20          # s without asking the internet after a connection error
TYPICAL_TILE_BYTES = 22000  # for a size estimate before anything is cached

log = logging.getLogger('tiles')

_USGS = 'https://basemap.nationalmap.gov/arcgis/rest/services/{}/MapServer/tile/{{z}}/{{y}}/{{x}}'
BUILTIN: dict[str, dict] = {
    'usgs-topo': {
        'title': 'USGS Topo', 'url': _USGS.format('USGSTopo'), 'maxzoom': 16, 'bulk': True,
        'attribution': 'USGS The National Map', 'note': 'Topographic map with contours. USA.'},
    'usgs-imagery': {
        'title': 'USGS Satellite', 'url': _USGS.format('USGSImageryOnly'), 'maxzoom': 16, 'bulk': True, 'bytes': 70000,
        'attribution': 'USGS The National Map', 'note': 'Aerial and satellite imagery. Detailed in the USA.'},
    'usgs-imagery-topo': {
        'title': 'USGS Satellite + labels', 'url': _USGS.format('USGSImageryTopo'), 'maxzoom': 16, 'bulk': True,
        'bytes': 80000,
        'attribution': 'USGS The National Map', 'note': 'Imagery with roads, names and contours. USA.'},
    'terrain': {
        'title': 'Terrain (heights)', 'url': 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png',
        'maxzoom': 12, 'bulk': True, 'overlay': True, 'bytes': 90000,
        'attribution': 'Terrain Tiles: Mapzen, Tilezen, AWS Open Data (SRTM, USGS 3DEP, ETOPO1 and others)',
        'note': 'Heights for relief: hillshade, contours, colour by height. Whole world.'},
    'opentopomap': {
        'title': 'OpenTopoMap', 'url': 'https://tile.opentopomap.org/{z}/{x}/{y}.png', 'maxzoom': 17, 'bulk': False,
        'attribution': '© OpenStreetMap contributors, SRTM | style © OpenTopoMap (CC-BY-SA)',
        'note': 'Topographic map of the whole world. Cached while browsing only (service rules).'},
    'osm': {
        'title': 'OpenStreetMap', 'url': 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', 'maxzoom': 19, 'bulk': False,
        'attribution': '© OpenStreetMap contributors',
        'note': 'The standard OSM map. Cached while browsing only (service rules).'},
}


class TileError(RuntimeError):
    pass


def _read(path: Path, default):
    value = read_json(path, default)
    return value if isinstance(value, type(default)) else default


def _write(path: Path, value) -> None:
    DIR.mkdir(parents=True, exist_ok=True)
    write_json(path, value)


# sources --------------------------------------------------------------------------

# The added sources, kept in memory: every tile request asks for its source, and only the hub writes the file.
_custom: dict[str, dict] | None = None


def _custom_sources() -> dict[str, dict]:
    global _custom
    if _custom is None:
        _custom = _read(SOURCES_FILE, {})
    return _custom


def _save_sources(custom: dict[str, dict]) -> None:
    global _custom
    _write(SOURCES_FILE, custom)
    _custom = custom


def sources() -> dict[str, dict]:
    custom = {k: {**v, 'custom': True, 'bulk': True} for k, v in _custom_sources().items()}
    return {**BUILTIN, **custom}


def source(source_id: str) -> dict:
    found = sources().get(source_id)
    if not found:
        raise TileError('Unknown map source')
    return found


def _tile_url(url: str, z: int, x: int, y: int) -> str:
    return url.replace('{z}', str(z)).replace('{x}', str(x)).replace('{y}', str(y))


def add_source(title: str, url: str, maxzoom: int, attribution: str) -> str:
    title = title.strip()[:60]
    url = url.strip()
    if not title:
        raise TileError('A name is needed')
    if not re.match(r'^https?://', url) or not all(p in url for p in ('{z}', '{x}', '{y}')):
        raise TileError('The address must start with http(s):// and contain {z}, {x} and {y}')
    try:
        import httpx
        httpx.URL(_tile_url(url, 0, 0, 0))
    except httpx.InvalidURL:
        raise TileError('The address is not a valid one')
    if not 1 <= maxzoom <= 22:
        raise TileError('Max zoom must be 1..22')
    source_id = re.sub(r'[^a-z0-9]+', '-', title.lower()).strip('-')[:30] or 'source'
    custom = dict(_custom_sources())
    if source_id in BUILTIN or source_id in custom:
        source_id = f'{source_id[:24]}-{int(time.time()) % 100000}'
    custom[source_id] = {'title': title, 'url': url, 'maxzoom': maxzoom, 'attribution': attribution.strip()[:120]}
    _save_sources(custom)
    return source_id


def remove_source(source_id: str) -> None:
    custom = dict(_custom_sources())
    if source_id not in custom:
        raise TileError('Only added sources can be removed')
    del custom[source_id]
    _save_sources(custom)
    clear(source_id)


# cache ----------------------------------------------------------------------------

_dbs: dict[str, sqlite3.Connection] = {}
# tile() reads and stores in worker threads (the event loop must not wait for the SD card), the bulk
# download and the API on their own: one at a time on these connections
_db_lock = threading.RLock()


def _path(source_id: str) -> Path:
    if not ID_RE.match(source_id):
        raise TileError('Bad source name')
    return DIR / f'{source_id}.mbtiles'


def _db(source_id: str) -> sqlite3.Connection:
    with _db_lock:
        return _open_db(source_id)


def _open_db(source_id: str) -> sqlite3.Connection:
    db = _dbs.get(source_id)
    if db is None:
        path = _path(source_id)
        DIR.mkdir(parents=True, exist_ok=True)
        db = sqlite3.connect(path, timeout=10, isolation_level=None, check_same_thread=False)
        db.execute('PRAGMA journal_mode=WAL')
        db.execute('PRAGMA synchronous=NORMAL')
        db.executescript("""
            CREATE TABLE IF NOT EXISTS metadata (name TEXT PRIMARY KEY, value TEXT);
            CREATE TABLE IF NOT EXISTS tiles (
                zoom_level INTEGER, tile_column INTEGER, tile_row INTEGER, tile_data BLOB);
            -- the standard MBTiles index; counting tiles reads it alone, never the images
            CREATE UNIQUE INDEX IF NOT EXISTS tile_index ON tiles (zoom_level, tile_column, tile_row);
        """)
        info = source(source_id)
        for name, value in (('name', info['title']), ('format', 'png'), ('type', 'baselayer'),
                            ('attribution', info.get('attribution', ''))):
            db.execute('INSERT OR IGNORE INTO metadata VALUES (?, ?)', (name, value))
        _dbs[source_id] = db
    return db


def _cached(source_id: str, z: int, x: int, y: int) -> bytes | None:
    # MBTiles counts rows from the south
    with _db_lock:
        row = _db(source_id).execute(
            'SELECT tile_data FROM tiles WHERE zoom_level = ? AND tile_column = ? AND tile_row = ?',
            (z, x, (1 << z) - 1 - y)).fetchone()
    return row[0] if row else None


def _store(source_id: str, z: int, x: int, y: int, data: bytes) -> None:
    with _db_lock:
        _db(source_id).execute('INSERT OR REPLACE INTO tiles VALUES (?, ?, ?, ?)', (z, x, (1 << z) - 1 - y, data))


def media_type(data: bytes) -> str | None:
    if data[:8] == b'\x89PNG\r\n\x1a\n':
        return 'image/png'
    if data[:2] == b'\xff\xd8':
        return 'image/jpeg'
    if data[:4] == b'RIFF' and data[8:12] == b'WEBP':
        return 'image/webp'
    return None


_client = None
_offline_until = 0.0


async def _fetch(info: dict, z: int, x: int, y: int) -> bytes | None:
    """A tile from the service, or None when it has none there. Raises OSError when it cannot be reached."""
    import httpx

    global _client, _offline_until
    if time.monotonic() < _offline_until:
        raise OSError('offline')
    if _client is None:
        _client = httpx.AsyncClient(timeout=15, follow_redirects=True, headers={'User-Agent': USER_AGENT},
                                    limits=httpx.Limits(max_connections=8))
    url = _tile_url(info['url'], z, x, y)
    try:
        response = await _client.get(url)
    except (httpx.HTTPError, httpx.InvalidURL) as e:  # also what is not a transport error: too many redirects, a broken body
        if isinstance(e, httpx.TransportError):
            _offline_until = time.monotonic() + OFFLINE_HOLD
        raise OSError(str(e) or type(e).__name__)
    if response.status_code == 404:
        return None
    if response.status_code != 200:
        raise OSError(f'HTTP {response.status_code}')
    data = response.content
    if len(data) > MAX_TILE_BYTES or not media_type(data):
        raise OSError('not an image')
    return data


async def tile(source_id: str, z: int, x: int, y: int) -> bytes | None:
    """A tile from the cache, else from the service (and then cached). None: no tile and no way to get it."""
    info = source(source_id)
    if not (0 <= z <= info['maxzoom'] and 0 <= x < (1 << z) and 0 <= y < (1 << z)):
        return None
    data = await asyncio.to_thread(_cached, source_id, z, x, y)
    if data is not None:
        return data
    try:
        data = await _fetch(info, z, x, y)
    except OSError:
        return None
    if data:
        await asyncio.to_thread(_store, source_id, z, x, y, data)
    return data


def stats(source_id: str) -> dict:
    path = _path(source_id)
    if not path.exists():
        return {'tiles': 0, 'size': 0}
    with _db_lock:
        db = _db(source_id)
        count = db.execute('SELECT count(*) FROM tiles').fetchone()[0]
        pages, free, page = (db.execute(f'PRAGMA {name}').fetchone()[0] for name in ('page_count', 'freelist_count', 'page_size'))
    size = (pages - free) * page  # pages of deleted tiles wait for new ones: not counted
    return {'tiles': count, 'size': size}


def clear(source_id: str) -> None:
    with _db_lock:
        db = _dbs.pop(source_id, None)
        if db:
            db.close()
        for path in DIR.glob(f'{_path(source_id).name}*'):
            path.unlink(missing_ok=True)
        _write(AREAS_FILE, [a for a in areas() if a['source'] != source_id])


def catalog() -> list[dict]:
    return [{'id': source_id, **{k: v for k, v in info.items() if k not in ('url', 'bytes')}, 'custom': info.get('custom', False),
             **stats(source_id)} for source_id, info in sources().items()]


# areas stored ahead of time ------------------------------------------------------------

def areas() -> list[dict]:
    return _read(AREAS_FILE, [])


def remove_area(area_id: int, drop_tiles: bool = False) -> int:
    """Forget the outline. The tiles stay (other areas of the source may share them) unless `drop_tiles`:
    then the area's tiles go too, except those another stored area of the same source still covers (the
    heights of an offline map are deleted with the map). Answers how many tiles were deleted."""
    with _db_lock:  # areas.json is read and written back: the API (threads) and a finishing download must not mix
        stored = areas()
        gone = next((a for a in stored if a['id'] == area_id), None)
        _write(AREAS_FILE, [a for a in stored if a['id'] != area_id])
        if not gone or not drop_tiles or not _path(gone['source']).exists():
            return 0
        others = [a for a in stored if a['id'] != area_id and a['source'] == gone['source']]
        db = _db(gone['source'])
        deleted = 0
        db.execute('BEGIN')  # one write to the card, not one per tile
        for z in range(gone['minzoom'], gone['maxzoom'] + 1):
            keep = [_span(a['bbox'], z) for a in others if a['minzoom'] <= z <= a['maxzoom']]
            x0, x1, y0, y1 = _span(gone['bbox'], z)
            for x in range(x0, x1 + 1):
                for y in range(y0, y1 + 1):
                    if any(k[0] <= x <= k[1] and k[2] <= y <= k[3] for k in keep):
                        continue
                    deleted += db.execute('DELETE FROM tiles WHERE zoom_level = ? AND tile_column = ? AND tile_row = ?',
                                          (z, x, (1 << z) - 1 - y)).rowcount
        db.execute('COMMIT')
        pages, free = (db.execute(f'PRAGMA {name}').fetchone()[0] for name in ('page_count', 'freelist_count'))
        if free > pages / 4:
            try:
                db.execute('VACUUM')  # give the space back to the card
                db.execute('PRAGMA wal_checkpoint(TRUNCATE)')
            except sqlite3.Error as e:  # a full card: new tiles use the free pages
                log.warning('%s not made smaller: %s', gone['source'], e)
        return deleted


def _check_bbox(bbox: list[float]) -> tuple[float, float, float, float]:
    try:
        return geo.check_bbox(bbox)
    except ValueError as e:
        raise TileError(str(e))


def _span(bbox: list[float], z: int) -> tuple[int, int, int, int]:
    """Tile columns and rows that cover the box at a zoom: x0, x1, y0, y1 (inclusive)."""
    west, south, east, north = _check_bbox(bbox)
    n = 1 << z

    def col(lon: float) -> int:
        return min(n - 1, max(0, int((lon + 180) / 360 * n)))

    def row(lat: float) -> int:
        r = math.radians(lat)
        return min(n - 1, max(0, int((1 - math.asinh(math.tan(r)) / math.pi) / 2 * n)))

    return col(west), col(east - 1e-9), row(north), row(south + 1e-9)


def count(bbox: list[float], minzoom: int, maxzoom: int) -> int:
    total = 0
    for z in range(minzoom, maxzoom + 1):
        x0, x1, y0, y1 = _span(bbox, z)
        total += (x1 - x0 + 1) * (y1 - y0 + 1)
    return total


TERRAIN = 'terrain'


def estimate(source_id: str, bbox: list[float], minzoom: int, maxzoom: int, terrain: bool = False) -> dict:
    """Tiles and bytes of an area; `terrain`: plus the heights of the same area (a map stored with its relief)."""
    if terrain and source_id != TERRAIN:
        own = estimate(source_id, bbox, minzoom, maxzoom)
        heights = estimate(TERRAIN, bbox, minzoom, maxzoom)
        return {**own, 'tiles': own['tiles'] + heights['tiles'], 'bytes': own['bytes'] + heights['bytes'],
                'terrain': heights}
    info = source(source_id)
    maxzoom = min(maxzoom, info['maxzoom'])
    if not 0 <= minzoom <= maxzoom:
        raise TileError('Bad zoom range')
    tiles = count(bbox, minzoom, maxzoom)
    have = stats(source_id)
    average = have['size'] / have['tiles'] if have['tiles'] > 200 else info.get('bytes', TYPICAL_TILE_BYTES)
    return {'tiles': tiles, 'bytes': int(tiles * average), 'limit': MAX_JOB_TILES, 'maxzoom': maxzoom}


class Bulk:
    """Stores an area of a raster source ahead of time. One job at a time."""

    def __init__(self):
        self.job: dict | None = None
        self._task: asyncio.Task | None = None

    def status(self) -> dict | None:
        return self.job

    async def start(self, source_id: str, title: str, bbox: list[float], minzoom: int, maxzoom: int,
              terrain: bool = False) -> dict:
        """One job; `terrain`: the heights of the same area after the map (stored as an area of its own)."""
        if self.job and self.job['state'] == 'running':
            raise TileError('Another download is running')
        info = source(source_id)
        if not info.get('bulk'):
            raise TileError(f"{info['title']} does not allow storing areas ahead of time; it is cached while you browse")
        terrain = terrain and source_id != TERRAIN
        # in a thread: it waits for the database, which a large area being deleted holds for a while
        est = await asyncio.to_thread(estimate, source_id, bbox, minzoom, maxzoom, terrain)
        if self.job and self.job['state'] == 'running':     # started meanwhile
            raise TileError('Another download is running')
        if est['tiles'] > MAX_JOB_TILES:
            raise TileError(f"{est['tiles']} tiles is too much for one download (limit {MAX_JOB_TILES}): "
                            'pick a smaller area or less detail')
        title = title.strip()[:60] or info['title']
        bbox = [round(v, 5) for v in bbox]
        parts = [(source_id, est['maxzoom'])]
        if terrain:
            parts.append((TERRAIN, est['terrain']['maxzoom']))
        self.job = {'kind': 'raster', 'source': source_id, 'title': title, 'bbox': bbox, 'minzoom': minzoom,
                    'maxzoom': parts[0][1], 'terrain': terrain, 'total': est['tiles'], 'done': 0, 'failed': 0,
                    'state': 'running', 'error': None, 'started': time.time()}
        self._task = asyncio.create_task(self._run(self.job, parts))
        return self.job

    def cancel(self) -> None:
        if self._task and not self._task.done():
            self._task.cancel()

    async def _run(self, job: dict, parts: list[tuple[str, int]]) -> None:
        # what each part fetched: an area is stored per source (the heights are an area of their own)
        tally = {source_id: {'done': 0, 'failed': 0} for source_id, _ in parts}
        queue: asyncio.Queue = asyncio.Queue(maxsize=WORKERS * 4)

        async def worker() -> None:
            while True:
                source_id, z, x, y = await queue.get()
                try:
                    if job['error']:
                        continue  # the job has failed: the rest of the queue is only emptied
                    info = source(source_id)
                    # the card is read and written in a thread, like tile(): the loop also carries the
                    # receiver's sound and every page
                    if await asyncio.to_thread(_cached, source_id, z, x, y) is None:
                        data = None
                        for attempt in range(3):
                            try:
                                data = await _fetch(info, z, x, y)
                                break
                            except OSError:
                                if attempt == 2:
                                    job['failed'] += 1
                                    tally[source_id]['failed'] += 1
                                else:
                                    await asyncio.sleep(OFFLINE_HOLD + 1 if time.monotonic() < _offline_until else 1)
                        if data:
                            await asyncio.to_thread(_store, source_id, z, x, y, data)
                    job['done'] += 1
                    tally[source_id]['done'] += 1
                except (TileError, sqlite3.Error) as e:
                    # the source was removed, the card is full: a dead worker would leave the job "running" for good
                    job['error'] = str(e)
                finally:
                    queue.task_done()

        workers = [asyncio.create_task(worker()) for _ in range(WORKERS)]
        try:
            # the map first, then its heights; low zooms first: a cancelled download still leaves an overview
            for source_id, maxzoom in parts:
                for z in range(job['minzoom'], maxzoom + 1):
                    x0, x1, y0, y1 = _span(job['bbox'], z)
                    for x in range(x0, x1 + 1):
                        for y in range(y0, y1 + 1):
                            await queue.put((source_id, z, x, y))
            await queue.join()
            if job['error']:
                state = 'failed'
            elif job['failed'] > job['total'] * 0.5:
                state = 'failed'
                job['error'] = 'Most tiles could not be fetched. Is there internet?'
            else:
                state = 'done'
        except asyncio.CancelledError:
            state = 'cancelled'
        except Exception as e:  # keep the job visible with its error
            log.exception('tile download failed')
            state = 'failed'
            job['error'] = str(e)
        for w in workers:
            w.cancel()
        try:
            # whatever came down is on the map, also after a cancel. The state is told after that: the page
            # reads the areas when it sees the job end
            await asyncio.to_thread(self._keep_areas, job, parts, tally, state == 'done')
        except OSError as e:
            state = 'failed'
            job['error'] = str(e)
        finally:
            job['state'] = state

    @staticmethod
    def _keep_areas(job: dict, parts: list[tuple[str, int]], tally: dict, complete: bool) -> None:
        with _db_lock:
            stored = areas()
            for source_id, maxzoom in parts:
                got = tally[source_id]
                if got['done'] > got['failed']:
                    stored.append({
                        'id': max((a['id'] for a in stored), default=0) + 1, 'source': source_id, 'title': job['title'],
                        'bbox': job['bbox'], 'minzoom': job['minzoom'], 'maxzoom': maxzoom,
                        'tiles': got['done'] - got['failed'], 'complete': complete, 'time': time.time()})
            _write(AREAS_FILE, stored)


bulk = Bulk()
