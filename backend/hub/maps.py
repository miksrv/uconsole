"""Maps: Protomaps PMTiles. Offline regions stored on the device, and the online planet build.

A region is cut out of the daily Protomaps planet build with `pmtiles extract` (HTTP range requests,
only the needed tiles are fetched). Downloads run one at a time in the background.
"""

import asyncio
import json
import logging
import re
import threading
import time
import urllib.request
from pathlib import Path

from . import geo, proc
from .proc import has_route
from .config import STATE_DIR
from .state import read_json, write_json

MAPS_DIR = STATE_DIR / 'maps'
PMTILES = '/usr/local/bin/pmtiles'
BUILDS_URL = 'https://build-metadata.protomaps.dev/builds.json'
BUILD_BASE = 'https://build.protomaps.com/'
NAME_RE = re.compile(r'^[a-z0-9][a-z0-9-]{0,40}$')
BUILD_RE = re.compile(r'^\d{8}\.pmtiles$')
# One piece of the online map the hub fetches for a browser: a tile or a directory, never the archive
ONLINE_MAX_RANGE = 8 * 1024 * 1024
MAX_ZOOM = 15
RUN_SECONDS = 180  # a dry run of an extract reads the build's directories over the network

log = logging.getLogger('maps')


class MapError(RuntimeError):
    pass


def _meta_path(name: str) -> Path:
    return MAPS_DIR / f'{name}.json'


def file_path(name: str) -> Path:
    if not NAME_RE.match(name):
        raise MapError('Bad map name')
    return MAPS_DIR / f'{name}.pmtiles'


def regions() -> list[dict]:
    result = []
    for path in sorted(MAPS_DIR.glob('*.pmtiles')):
        name = path.stem
        meta = read_json(_meta_path(name))
        if not isinstance(meta, dict):
            meta = {}
        result.append({'name': name, 'size': path.stat().st_size, **meta})
    return result


def delete(name: str) -> None:
    file_path(name).unlink(missing_ok=True)
    _meta_path(name).unlink(missing_ok=True)


def latest_build(timeout: float = 15) -> str:
    request = urllib.request.Request(BUILDS_URL, headers={'User-Agent': 'uconsole-hub/1.0'})
    with urllib.request.urlopen(request, timeout=timeout) as response:
        builds = json.load(response)
    return builds[-1]['key']


# Online map: with internet the map works without a stored region. The browser cannot read the
# Protomaps build itself (no CORS headers), so the hub fetches the pieces for it (fetch_online).
_online: tuple[float, dict | None] = (0.0, None)
# one check at a time: without internet it takes 5 s, and the pages that poll would each start their own
_online_lock = threading.Lock()


def online() -> dict | None:
    """The planet build to show while the device has internet, or None. Checked at most once a minute."""
    global _online
    with _online_lock:
        checked, value = _online
        if time.monotonic() - checked < (900 if value else 60) and checked:
            return value
        try:
            if not has_route():
                raise OSError('no network')  # no wait for a DNS answer that cannot come
            build = latest_build(timeout=5)
            value = {'build': build, 'maxzoom': MAX_ZOOM} if BUILD_RE.match(build) else None
        except (OSError, ValueError, KeyError, IndexError):
            value = None
        _online = (time.monotonic(), value)
        return value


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
    response = await _client.get(BUILD_BASE + build, headers={'Range': f'bytes={first}-{last}'})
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


async def estimate(bbox: list[float], maxzoom: int) -> dict:
    build = await asyncio.to_thread(latest_build)
    code, out = await _run('extract', BUILD_BASE + build, '/dev/null', f'--bbox={_bbox_arg(bbox)}',
                           f'--maxzoom={maxzoom}', '--dry-run')
    match = re.search(r'archive size of ([\d.]+) (\w+)', out)
    if code != 0 or not match:
        raise MapError(f'Estimate failed: {out.strip().splitlines()[-1] if out.strip() else code}')
    units = {'B': 1, 'kB': 1e3, 'KB': 1e3, 'MB': 1e6, 'GB': 1e9}
    return {'build': build, 'bytes': int(float(match[1]) * units.get(match[2], 1))}


class Downloader:
    def __init__(self):
        self.job: dict | None = None
        self._proc: asyncio.subprocess.Process | None = None
        self._starting = False

    def status(self) -> dict | None:
        job = self.job
        if job and job['state'] == 'running':
            tmp = MAPS_DIR / f'{job["name"]}.pmtiles.part'
            job['done'] = tmp.stat().st_size if tmp.exists() else 0
        return job

    async def start(self, name: str, title: str, bbox: list[float], maxzoom: int) -> dict:
        if self._starting or (self.job and self.job['state'] == 'running'):
            raise MapError('Another download is running')
        file_path(name)
        if not 0 <= maxzoom <= MAX_ZOOM:
            raise MapError(f'Max zoom must be 0..{MAX_ZOOM}')
        self._starting = True  # the estimate takes a while: a second click must not start a second download
        try:
            est = await estimate(bbox, maxzoom)
        finally:
            self._starting = False
        # what a hub restart cut short: pmtiles died with the hub and nothing else removes its file
        for left in MAPS_DIR.glob('*.pmtiles.part'):
            left.unlink(missing_ok=True)
        self.job = {'name': name, 'title': title, 'bbox': bbox, 'maxzoom': maxzoom, 'build': est['build'],
                    'total': est['bytes'], 'done': 0, 'state': 'running', 'error': None, 'started': time.time()}
        self._task = asyncio.create_task(self._download(self.job))  # kept: a task nobody holds may be collected
        return self.job

    async def cancel(self) -> None:
        if self._proc and self._proc.returncode is None:
            self._proc.terminate()

    async def _download(self, job: dict) -> None:
        tmp = MAPS_DIR / f'{job["name"]}.pmtiles.part'
        try:
            self._proc = await asyncio.create_subprocess_exec(
                PMTILES, 'extract', BUILD_BASE + job['build'], str(tmp), f'--bbox={_bbox_arg(job["bbox"])}',
                f'--maxzoom={job["maxzoom"]}', '--download-threads=4',
                stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.PIPE)
            _, err = await self._proc.communicate()
            if self._proc.returncode != 0:
                cancelled = self._proc.returncode < 0
                job['state'] = 'cancelled' if cancelled else 'failed'
                job['error'] = None if cancelled else (err.decode(errors='replace').strip().splitlines() or ['pmtiles failed'])[-1]
                tmp.unlink(missing_ok=True)
                return
            tmp.rename(file_path(job['name']))
            write_json(_meta_path(job['name']), {
                'title': job['title'], 'bbox': job['bbox'], 'maxzoom': job['maxzoom'], 'build': job['build'],
                'downloaded': time.time()})
            job['state'] = 'done'
            job['done'] = job['total']
        except Exception as e:  # keep the job visible with its error
            log.exception('map download failed')
            job['state'] = 'failed'
            job['error'] = str(e)
            tmp.unlink(missing_ok=True)


downloader = Downloader()
