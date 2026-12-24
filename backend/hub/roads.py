"""Road files for making routes offline (BRouter's segments): squares of 5x5 degrees named by their
south-west corner (W125_N35.rd5), in STATE_DIR/roads.

They are part of an offline map and never shown as a thing of their own (docs/notes/routes.md): a map
download brings the squares of its area (maps.py), a route brings the ones it lacks while there is internet
(routing.py). What keeps a square: a stored area that covers it, the active route, a job that reads it now
(`hold`), a download in flight. The rest is deleted KEEP_DAYS after its last use, or at once when the area
that needed it is deleted (`drop`).

The names tell a server which 5x5 degree square is wanted, nothing finer: no position leaves the device.
"""

import asyncio
import errno
import itertools
import logging
import math
import os
import re
import shutil
import threading
import time
from collections import Counter
from collections.abc import Callable, Iterable
from contextlib import contextmanager
from pathlib import Path

from .config import STATE_DIR
from .state import read_json, write_json

ROADS_DIR = STATE_DIR / 'roads'
STATE_FILE = STATE_DIR / 'roads.json'
BASE_URL = 'https://brouter.de/brouter/segments4/'
USER_AGENT = 'uconsole-hub/1.0'  # neutral: nothing about the user or the device

SQUARE = 5                       # degrees
KEEP_DAYS = 30
INDEX_SECONDS = 6 * 3600         # the server's list of files (their sizes) is asked again after this
MIN_FREE = 500 * 1024 * 1024     # left on the card for the databases, whatever is downloaded
UNKNOWN_BYTES = 50 * 1000 * 1000  # a square whose size could not be asked: about what one of California takes
CHUNK = 1024 * 1024

NAME_RE = re.compile(r'^[EW]\d{1,3}_[NS]\d{1,2}$')
INDEX_RE = re.compile(r'href="([EW]\d{1,3}_[NS]\d{1,2})\.rd5".*?</a>\s+\S+\s+\S+\s+(\d+)')

log = logging.getLogger('roads')


class RoadsError(RuntimeError):
    """Its text may be shown: nothing in it speaks of road files. `offline`: the server could not be reached at all, as with no internet."""

    def __init__(self, text: str, offline: bool = False):
        super().__init__(text)
        self.offline = offline


# squares --------------------------------------------------------------------------------------

def square(lon: float, lat: float) -> str:
    """The name of the square a point is in. Longitude may be past 180 (a box over the antimeridian)."""
    west = math.floor(lon / SQUARE) * SQUARE
    west = (west + 180) % 360 - 180
    south = max(-90, min(90 - SQUARE, math.floor(lat / SQUARE) * SQUARE))
    return f'{"W" if west < 0 else "E"}{abs(west)}_{"S" if south < 0 else "N"}{abs(south)}'


def squares(west: float, south: float, east: float, north: float) -> list[str]:
    """Every square a box touches; an edge exactly on a border does not reach into the next one.
    `east` may be past 180 or `west` below -180 for a box over the antimeridian."""
    def steps(low: float, high: float) -> range:
        first = math.floor(low / SQUARE)
        return range(first, max(first + 1, math.ceil(high / SQUARE)))

    lats = steps(max(-90.0, south), min(90.0, north))
    # a dict: the order is kept and a box around the whole world does not name a square twice
    return list(dict.fromkeys(square(x * SQUARE, y * SQUARE) for x in steps(west, east) for y in lats))


# what is on the card ----------------------------------------------------------------------------

# Guards the state file, the holds and every deletion: a square is never deleted between "it is there" and
# its use. Never awaited under, never held while the network is asked.
_lock = threading.RLock()
_holds: Counter = Counter()
_keepers: list[Callable[[], Iterable[str]]] = []


def keeps(needed: Callable[[], Iterable[str]]) -> None:
    """Register something that needs squares kept (stored areas, the active route): asked before a deletion."""
    _keepers.append(needed)


def _path(name: str) -> Path:
    if not NAME_RE.match(name):
        raise RoadsError('Bad square name')
    return ROADS_DIR / f'{name}.rd5'


def _state() -> dict:
    saved = read_json(STATE_FILE)
    saved = saved if isinstance(saved, dict) else {}
    return {key: saved[key] if isinstance(saved.get(key), dict) else {} for key in ('squares', 'empty')}


def _files() -> dict[str, os.stat_result]:
    try:
        with os.scandir(ROADS_DIR) as entries:
            return {e.name[:-4]: e.stat() for e in entries if e.name.endswith('.rd5') and NAME_RE.match(e.name[:-4])}
    except OSError:
        return {}


def missing(names: Iterable[str]) -> list[str]:
    """Those of the squares that still have to be fetched: not on the card and not known to be empty (sea)."""
    with _lock:
        state, files = _state(), _files()

    def here(name: str) -> bool:
        if name in state['empty']:
            return True
        # the size as it was fetched: a power cut can leave a renamed file short
        return name in files and files[name].st_size == state['squares'].get(name, {}).get('size', files[name].st_size) > 0

    return [n for n in names if not here(n)]


def is_empty(name: str) -> bool:
    return name in _state()['empty']


def touch(names: Iterable[str]) -> None:
    """The squares were used now (their KEEP_DAYS start again)."""
    with _lock:
        state, files, now = _state(), _files(), time.time()
        for name in names:
            if name in files:
                entry = state['squares'].setdefault(name, {'fetched': files[name].st_mtime, 'size': files[name].st_size})
                entry['used'] = now
        write_json(STATE_FILE, state)


@contextmanager
def hold(names: Iterable[str]):
    """While inside, none of these squares is deleted."""
    names = set(names)
    with _lock:
        _holds.update(names)
    try:
        yield
    finally:
        with _lock:
            _holds.subtract(names)
            for name in names:
                if _holds[name] <= 0:
                    del _holds[name]


def _protected() -> set[str]:
    needed = set(_holds) | set(_flights)
    for keeper in _keepers:
        needed.update(keeper())
    return needed


def _delete(names: Iterable[str]) -> list[str]:
    """Under the lock."""
    state = _state()
    gone = []
    for name in names:
        try:
            _path(name).unlink()
            gone.append(name)
        except FileNotFoundError:
            pass
        state['squares'].pop(name, None)
    if gone:
        write_json(STATE_FILE, state)
        log.info('%d road file(s) deleted', len(gone))
    return gone


def drop(names: Iterable[str]) -> list[str]:
    """Delete those of the squares nothing needs any more (an area was deleted, its download cancelled)."""
    with _lock:
        return _delete(sorted(set(names) & set(_files()) - _protected()))


def expired(files: dict[str, float], protected: set[str], now: float) -> list[str]:
    """Of {square: last use}, the ones to delete by age."""
    return sorted(n for n, used in files.items() if n not in protected and now - used > KEEP_DAYS * 86400)


def clean() -> list[str]:
    """Delete what nothing needs and nothing used for KEEP_DAYS."""
    with _lock:
        state = _state()
        used = {}
        for name, st in _files().items():
            entry = state['squares'].get(name, {})
            used[name] = max(entry.get('used') or 0, entry.get('fetched') or st.st_mtime)
        return _delete(expired(used, _protected(), time.time()))


def tidy() -> None:
    """What a hub restart cut short. Before the first download."""
    with _lock:
        for left in ROADS_DIR.glob('*.rd5.part*'):
            if left.name.split('.')[0] not in _flights:
                left.unlink(missing_ok=True)


# download ---------------------------------------------------------------------------------------

_index: tuple[float, dict[str, int]] | None = None


def parse_index(html: str) -> dict[str, int]:
    """{square: bytes} from the server's directory page."""
    return {name: int(size) for name, size in INDEX_RE.findall(html)}


async def _client():
    import httpx

    # in a thread: reading the certificates takes a while on the CM4
    return await asyncio.to_thread(
        lambda: httpx.AsyncClient(timeout=httpx.Timeout(30, connect=10), headers={'User-Agent': USER_AGENT, 'Accept-Encoding': 'identity'}))


async def index() -> dict[str, int]:
    """The server's squares and their sizes. RoadsError when it cannot be had."""
    import httpx

    global _index
    if _index and time.monotonic() - _index[0] < INDEX_SECONDS:
        return _index[1]
    try:
        async with await _client() as client:
            response = await client.get(BASE_URL)
    except httpx.HTTPError as e:
        raise RoadsError('The server does not answer', offline=isinstance(e, (httpx.ConnectError, httpx.ConnectTimeout)))
    found = parse_index(response.text) if response.status_code == 200 else {}
    if len(found) < 100:  # not the page we know
        raise RoadsError(f'The server answered with something else (HTTP {response.status_code})')
    _index = (time.monotonic(), found)
    return found


async def sizes(names: Iterable[str]) -> dict[str, int]:
    """Bytes to fetch for each of the squares not on the card. The server's list also says which are sea:
    those are remembered. Without the list a size is a guess, and the download will tell."""
    lacking = await asyncio.to_thread(missing, names)
    if not lacking:
        return {}
    try:
        known = await index()
    except RoadsError as e:
        if e.offline:
            raise
        return {n: UNKNOWN_BYTES for n in lacking}
    sea = [n for n in lacking if n not in known]
    if sea:
        await asyncio.to_thread(_remember_empty, sea)
    return {n: known[n] for n in lacking if n in known}


def _remember_empty(names: Iterable[str]) -> None:
    with _lock:
        state = _state()
        state['empty'].update({n: time.time() for n in names})
        write_json(STATE_FILE, state)


class _Flight:
    """One square on its way. Several jobs may wait for it; it stops when the last of them gives up."""

    def __init__(self, name: str):
        self.done = 0
        self.size: int | None = None
        self.waiting = 0
        self.number = next(_numbers)
        self.task = asyncio.create_task(_download(name, self))


_flights: dict[str, _Flight] = {}
_numbers = itertools.count(1)


def _landed(name: str, flight: _Flight) -> None:
    if _flights.get(name) is flight:
        del _flights[name]


async def _download(name: str, flight: _Flight) -> None:
    import httpx

    path = _path(name)
    # a name of its own: a download given up may still be closing its file when the next one starts
    tmp = path.with_name(f'{path.name}.part{flight.number}')
    try:
        await asyncio.to_thread(ROADS_DIR.mkdir, exist_ok=True)
        async with await _client() as client, client.stream('GET', BASE_URL + path.name) as response:
            if response.status_code == 404:
                # sea, but only when the server's own list says so too (or raises): remembered for good, a file
                # moved away or being built again just now would leave the area without roads for ever
                if name in await index():
                    raise RoadsError('The server has no file for this square just now')
                await asyncio.to_thread(_remember_empty, [name])
                return
            length = response.headers.get('content-length', '')
            if response.status_code != 200 or not length.isdigit() or int(length) == 0:
                raise RoadsError(f'The server answered HTTP {response.status_code}')
            flight.size = int(length)
            if shutil.disk_usage(ROADS_DIR).free < flight.size + MIN_FREE:
                raise RoadsError('Not enough space on the card')
            with open(tmp, 'wb') as file:
                async for chunk in response.aiter_bytes(CHUNK):
                    await asyncio.to_thread(file.write, chunk)
                    flight.done += len(chunk)
                await asyncio.to_thread(lambda: (file.flush(), os.fsync(file.fileno())))
        if flight.done != flight.size:
            raise RoadsError('The file came incomplete')
        await asyncio.to_thread(_store, name, tmp, flight.size)
    except httpx.HTTPError as e:
        raise RoadsError('The connection to the server was lost' if flight.done else 'The server does not answer',
                         offline=isinstance(e, (httpx.ConnectError, httpx.ConnectTimeout)))
    except OSError as e:
        raise RoadsError('Not enough space on the card' if e.errno == errno.ENOSPC else f'The file could not be written: {e.strerror}')
    finally:
        tmp.unlink(missing_ok=True)


def _store(name: str, tmp: Path, size: int) -> None:
    now = time.time()
    with _lock:
        os.replace(tmp, _path(name))
        state = _state()
        state['squares'][name] = {'fetched': now, 'used': now, 'size': size}
        state['empty'].pop(name, None)
        write_json(STATE_FILE, state)


class Fetch:
    """Brings the squares that are not on the card, one after another. `done` / `total` are bytes, for a
    progress line. Cancelling the task that runs it stops the download unless another job waits for it too."""

    def __init__(self, names: Iterable[str]):
        self.names = list(names)
        self.fetched: list[str] = []
        self._sizes: dict[str, int] = {}
        self._ready = 0
        self._now: _Flight | None = None

    @property
    def total(self) -> int:
        return sum(self._sizes.values())

    @property
    def done(self) -> int:
        return self._ready + (self._now.done if self._now else 0)

    async def measure(self) -> int:
        self._sizes = await sizes(self.names)
        return self.total

    async def run(self) -> None:
        if not self._sizes:
            await self.measure()
        for name in list(self._sizes):
            if not await asyncio.to_thread(missing, [name]):
                self._ready += self._sizes[name]   # another job brought it meanwhile
                continue
            await self._one(name)

    async def _one(self, name: str) -> None:
        flight = _flights.get(name)
        if flight is None:
            flight = _flights[name] = _Flight(name)
            flight.task.add_done_callback(lambda t: t.cancelled() or t.exception())  # nobody may be left to ask
        flight.waiting += 1
        self._now = flight
        try:
            await asyncio.shield(flight.task)
        finally:
            flight.waiting -= 1
            self._now = None
            if not flight.waiting:
                _landed(name, flight)  # before the wait: nobody joins a download that is being stopped
                if not flight.task.done():
                    flight.task.cancel()
                    await asyncio.wait([flight.task])  # its .part is gone when we return
        self._sizes[name] = flight.size or 0
        self._ready += self._sizes[name]
        self.fetched.append(name)
