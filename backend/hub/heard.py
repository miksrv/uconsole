"""Everything heard with a place, for the map's heat map (prototype, 2026-12-16): Wi-Fi networks and Bluetooth
devices from the scans a track records (tracks.db `samples`), sensors from sensors.db `places` (tire sensors as
their own kind `tpms`, off on the map by default: they ride around town).

The sources grow with time (a scan every 15 s, up to 80 networks each); the map must not read them per
request. So the hub keeps an index, `heard.db`: derived data, only the hub writes it, delete the file and it
is built again.

- things: one row per network / device / sensor: when it was seen, how often, and where it was strongest
  (the best guess of where it is).
- cells: "this thing was heard in this cell", in web-mercator cells at a few zoom levels (LEVELS). A row per
  thing and cell, so the table grows with the ground covered, not with the hours recorded: walking the same
  street again adds nothing.

A request takes the cells of the view at the stored level just finer than the screen needs and counts the
different things per screen cell: at most a few thousand numbers, whatever was recorded.

The index follows its sources in steps (`refresh`: a bounded batch per call, the answer says how much is
left, the page asks again). Scans: a time cursor (their time only grows). Sensor places can appear late
(put on a track afterwards) or go (duplicates removed), so they are added by packet id while only new ones
came, and counted again from scratch when anything else changed.

Bluetooth: a track's scans come in when the track has ended, without the devices hub/companions.py keeps off
the maps (the user's own, and whatever moved with the user on that track). A change of My devices builds the
index again."""

import json
import math
import sqlite3
import threading
import time

from . import btinfo, companions, sensorsdb
from .config import STATE_DIR
from .geo import TRACK_BRIDGE_S, WEB_MERCATOR_LAT, Placer

DB_PATH = STATE_DIR / 'heard.db'
VERSION = 4            # of the index: another number in the file means "build again"
KINDS = ('wifi', 'bluetooth', 'sensor', 'tpms')
# tire sensors are their own kind: they ride around town, so they have a switch of their own on the map (off by default)
# and do not make the cells of the stationary sensors (weather stations, meters) hot along every road
LEVELS = (21, 18, 15, 12, 9)   # stored cell levels (z of a tile of that size); 21 is about 15 m here
FINEST = LEVELS[0]
SCREEN_SHIFT = 5       # a heat cell is 1/32 of a 512 px tile at the view's whole zoom: 16 to 32 px on the screen
THINGS_ZOOM = 15       # from this zoom the things themselves are sent, each where it was strongest
MAX_THINGS = 800
BATCH = 400            # scans per refresh call (about 15 000 rows of the index)
SETTLE_S = TRACK_BRIDGE_S + 30  # a scan without its own fix waits until the track has the points around it
REFRESH_S = 20         # sources are looked at this often at most (unless a batch was left)

SCHEMA = """
CREATE TABLE IF NOT EXISTS things (
    id    INTEGER PRIMARY KEY,
    kind  TEXT NOT NULL,                -- wifi | bluetooth | sensor | tpms (a tire sensor)
    key   TEXT NOT NULL,                -- BSSID, Bluetooth address, sensors.db device id
    name  TEXT,
    info  TEXT NOT NULL,                -- JSON: channel and security, maker / what / own / changing of a
                                        -- Bluetooth device (btinfo.describe), or model / ident / type of a sensor
    first REAL NOT NULL,
    last  REAL NOT NULL,
    seen  INTEGER NOT NULL,             -- scans or transmissions with a place
    best  REAL,                         -- the strongest signal (Wi-Fi 0..100, Bluetooth dBm, sensors dB)
    lat   REAL NOT NULL,                -- where that was
    lon   REAL NOT NULL,
    UNIQUE (kind, key)
);
CREATE INDEX IF NOT EXISTS things_place ON things (lat, lon);

CREATE TABLE IF NOT EXISTS cells (
    lvl   INTEGER NOT NULL,
    kind  TEXT NOT NULL,
    x     INTEGER NOT NULL,
    y     INTEGER NOT NULL,
    thing INTEGER NOT NULL,
    n     INTEGER NOT NULL,
    last  REAL NOT NULL,
    PRIMARY KEY (lvl, kind, x, y, thing)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS state (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
"""

_lock = threading.Lock()
_conn: sqlite3.Connection | None = None
_checked = 0.0
_pending = 0


def cell(lat: float, lon: float, level: int = FINEST) -> tuple[int, int]:
    """The web-mercator cell (x, y) of a place: the tile of that zoom it falls in."""
    n = 1 << level
    lat = max(-WEB_MERCATOR_LAT, min(WEB_MERCATOR_LAT, lat))
    x = int((lon + 180) / 360 * n)
    y = int((1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n)
    return min(n - 1, max(0, x)), min(n - 1, max(0, y))


def cell_centre(x: float, y: float, level: int) -> tuple[float, float]:
    """(lon, lat) of the middle of a cell."""
    n = 1 << level
    lon = (x + 0.5) / n * 360 - 180
    lat = math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * (y + 0.5) / n))))
    return lon, lat


def _get(conn: sqlite3.Connection, key: str, default=None):
    row = conn.execute('SELECT value FROM state WHERE key = ?', (key,)).fetchone()
    return json.loads(row[0]) if row else default


def _set(conn: sqlite3.Connection, key: str, value) -> None:
    conn.execute('INSERT INTO state VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
                 (key, json.dumps(value)))


def _open() -> sqlite3.Connection:
    global _conn
    if _conn is None:
        conn = sqlite3.connect(DB_PATH, timeout=10, check_same_thread=False, isolation_level=None)
        conn.execute('PRAGMA journal_mode=WAL')
        conn.execute('PRAGMA synchronous=NORMAL')
        conn.executescript(SCHEMA)
        if _get(conn, 'version') != VERSION:
            conn.executescript('DELETE FROM things; DELETE FROM cells; DELETE FROM state;')
            _set(conn, 'version', VERSION)
        _conn = conn
    return _conn


def _source(path) -> sqlite3.Connection | None:
    """A source database, read only; None while it does not exist."""
    try:
        conn = sqlite3.connect(f'file:{path}?mode=ro', uri=True, timeout=5)
        conn.execute('SELECT 1 FROM sqlite_master LIMIT 1')
        return conn
    except sqlite3.Error:
        return None


class Batch:
    """Observations gathered in memory, then written at once: things first (for their ids), then the cells.
    Repeats of one thing in one cell collapse here, so a slow walk costs a few rows a scan."""

    def __init__(self):
        self.things: dict[tuple[str, str], list] = {}
        self.cells: dict[tuple[int, str, int, int, str], list] = {}

    def add(self, kind: str, key: str, name: str | None, info: dict, at: float, lat: float, lon: float,
            signal: float | None) -> None:
        t = self.things.get((kind, key))
        if t is None:
            self.things[(kind, key)] = [name, info, at, at, 1, signal, lat, lon]
        else:
            t[0], t[1] = name or t[0], info or t[1]
            t[2], t[3], t[4] = min(t[2], at), max(t[3], at), t[4] + 1
            if t[5] is None or (signal is not None and signal > t[5]):
                t[5], t[6], t[7] = signal if signal is not None else t[5], lat, lon
        x, y = cell(lat, lon)
        for level in LEVELS:
            shift = FINEST - level
            c = self.cells.setdefault((level, kind, x >> shift, y >> shift, key), [0, at])
            c[0] += 1
            c[1] = max(c[1], at)

    def write(self, conn: sqlite3.Connection) -> None:
        if not self.things:
            return
        conn.executemany(
            'INSERT INTO things (kind, key, name, info, first, last, seen, best, lat, lon) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) '
            'ON CONFLICT(kind, key) DO UPDATE SET name = COALESCE(excluded.name, name), '
            "info = CASE WHEN excluded.info = '{}' THEN info ELSE excluded.info END, "
            'first = MIN(first, excluded.first), last = MAX(last, excluded.last), seen = seen + excluded.seen, '
            # a stronger signal moves the thing there; one never heard with a figure sits where it was seen last
            'lat = CASE WHEN best IS NULL OR excluded.best > best THEN excluded.lat ELSE lat END, '
            'lon = CASE WHEN best IS NULL OR excluded.best > best THEN excluded.lon ELSE lon END, '
            'best = CASE WHEN best IS NULL OR excluded.best > best THEN excluded.best ELSE best END',
            [(kind, key, t[0], json.dumps(t[1], separators=(',', ':')), t[2], t[3], t[4], t[5], t[6], t[7])
             for (kind, key), t in self.things.items()])
        ids: dict[tuple[str, str], int] = {}
        by_kind: dict[str, list[str]] = {}
        for kind, key in self.things:
            by_kind.setdefault(kind, []).append(key)
        for kind, keys in by_kind.items():
            for i in range(0, len(keys), 500):
                part = keys[i:i + 500]
                for row in conn.execute(f'SELECT id, key FROM things WHERE kind = ? AND key IN ({",".join("?" * len(part))})',
                                        (kind, *part)):
                    ids[(kind, row[1])] = row[0]
        conn.executemany(
            'INSERT INTO cells VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO UPDATE SET n = n + excluded.n, last = MAX(last, excluded.last)',
            [(level, kind, x, y, ids[(kind, key)], c[0], c[1]) for (level, kind, x, y, key), c in self.cells.items()])


def _scan_items(kind: str, data: dict):
    """(key, name, info, signal) of every network / device of one stored scan."""
    if kind == 'wifi':
        for item in data.get('nets') or []:
            if len(item) >= 5 and item[0]:
                yield str(item[0]), (item[1] or None), {'channel': item[2], 'security': item[4] or ''}, item[3]
    else:
        for item in data.get('devs') or []:
            if len(item) >= 3 and item[0]:
                yield str(item[0]), (item[1] or None), btinfo.describe(item[3] if len(item) > 3 else None, str(item[0])), item[2]


def _index_scans(conn: sqlite3.Connection, limit: int) -> int:
    """The scans recorded since the cursor, oldest first, `limit` at most. Returns how many are left."""
    tracks = _source(sensorsdb.TRACKS_DB)
    if tracks is None:
        return 0
    try:
        cursor = _get(conn, 'scans', 0)
        now = time.time()
        batch = Batch()
        done = left = 0
        blocked = False
        for track_id, ended in tracks.execute('SELECT id, ended FROM tracks WHERE ended IS NULL OR ended > ? ORDER BY started',
                                              (cursor,)).fetchall():
            if blocked or ended is None:
                break  # a track being recorded comes in when it ends: only then is it known what moved with the user
            skip = None
            rows = tracks.execute(
                "SELECT time, kind, lat, lon, data FROM samples WHERE track_id = ? AND kind IN ('wifi', 'bluetooth') AND time > ? "
                'ORDER BY time LIMIT ?', (track_id, cursor, limit - done + 1)).fetchall()
            placer = None
            for at, kind, lat, lon, data in rows:
                if done >= limit:
                    left += 1
                    blocked = True
                    break
                if lat is None:
                    if at > now - SETTLE_S:
                        blocked = True  # its place comes from points the track does not have yet: next time
                        break
                    if placer is None:
                        placer = Placer(tracks.execute('SELECT time, lon, lat FROM points WHERE track_id = ? ORDER BY time',
                                                       (track_id,)).fetchall())
                    spot = placer.at(at)
                    lon, lat = spot if spot else (None, None)
                done += 1
                cursor = at
                if lat is None:
                    continue  # no fix near that moment: heard, but nowhere
                try:
                    parsed = json.loads(data)
                except ValueError:
                    continue
                if kind == 'bluetooth' and skip is None:
                    scans = companions.track_scans(tracks, track_id)
                    skip = companions.hidden(scans, companions.track_moving(tracks, track_id, ended, scans))
                for key, name, info, signal in _scan_items(kind, parsed):
                    if kind == 'bluetooth' and key in skip:
                        continue  # the user's own device or one that travelled with them: not of this place
                    batch.add(kind, key, name, info, at, lat, lon, signal)
        if left:
            left = tracks.execute("SELECT COUNT(*) FROM samples WHERE kind IN ('wifi', 'bluetooth') AND time > ?", (cursor,)).fetchone()[0]
        if done:
            conn.execute('BEGIN')
            batch.write(conn)
            _set(conn, 'scans', cursor)
            conn.execute('COMMIT')
        return left
    except sqlite3.Error:
        if conn.in_transaction:
            conn.execute('ROLLBACK')
        return 0  # tracks.db busy: the cursor stays, tried again next time
    finally:
        tracks.close()


def _index_sensors(conn: sqlite3.Connection) -> None:
    sensors = _source(sensorsdb.DB_PATH)
    if sensors is None:
        return
    try:
        count, top = sensors.execute('SELECT COUNT(*), COALESCE(MAX(packet), 0) FROM places').fetchone()
        was = _get(conn, 'sensors', {'count': 0, 'top': 0})
        # a place first taken from the saved position is corrected later, in the same row
        saved_before = sensors.execute("SELECT COUNT(*) FROM places WHERE source = 'saved' AND packet <= ?", (was['top'],)).fetchone()[0]
        if (count, top, saved_before) == (was['count'], was['top'], was.get('saved')):
            return
        newer = sensors.execute('SELECT COUNT(*) FROM places WHERE packet > ?', (was['top'],)).fetchone()[0]
        appended = count == was['count'] + newer and saved_before == was.get('saved')
        rows = sensors.execute(
            'SELECT p.device, p.time, p.lat, p.lon, p.rssi, d.model, d.ident, d.channel, d.name, d.data '
            'FROM places p JOIN devices d ON d.id = p.device WHERE p.packet > ? ORDER BY p.time',
            (was['top'] if appended else 0,)).fetchall()
        batch = Batch()
        kinds: dict[int, dict] = {}
        for device, at, lat, lon, rssi, model, ident, channel, name, data in rows:
            info = kinds.get(device)
            if info is None:
                try:
                    event = json.loads(data or '{}')
                except ValueError:
                    event = {}
                info = kinds[device] = {'model': model, 'ident': ident, 'channel': channel,
                                        'type': sensorsdb.kind(model, event if isinstance(event, dict) else {})}
            batch.add('tpms' if info['type'] == 'tpms' else 'sensor', str(device), name or None, info, at, lat, lon, rssi)
        conn.execute('BEGIN')
        if not appended:
            conn.execute("DELETE FROM cells WHERE kind IN ('sensor', 'tpms')")
            conn.execute("DELETE FROM things WHERE kind IN ('sensor', 'tpms')")
        batch.write(conn)
        saved = sensors.execute("SELECT COUNT(*) FROM places WHERE source = 'saved' AND packet <= ?", (top,)).fetchone()[0]
        _set(conn, 'sensors', {'count': count, 'top': top, 'saved': saved})
        conn.execute('COMMIT')
    except sqlite3.Error:
        if conn.in_transaction:
            conn.execute('ROLLBACK')
    finally:
        sensors.close()


def refresh(force: bool = False) -> int:
    """Bring the index a step closer to its sources. Returns how many scans still wait (0: up to date)."""
    global _checked, _pending
    with _lock:
        conn = _open()
        now = time.monotonic()
        if force or _pending or now - _checked >= REFRESH_S:
            _checked = now
            mine = companions.signature()
            if _get(conn, 'mine', []) != mine:   # My devices changed: what they left on the map must go
                conn.executescript('DELETE FROM things; DELETE FROM cells; DELETE FROM state;')
                _set(conn, 'version', VERSION)
                _set(conn, 'mine', mine)
            _index_sensors(conn)
            _pending = _index_scans(conn, BATCH)
        return _pending


def _box(bbox: tuple[float, float, float, float], level: int) -> tuple[int, int, int, int]:
    west, south, east, north = bbox
    x0, y0 = cell(north, west, level)
    x1, y1 = cell(south, east, level)
    return x0, y0, x1, y1


def heat(bbox: tuple[float, float, float, float], zoom: float, kinds: list[str]) -> dict:
    """The heat map of a view: `cells` = [lon, lat, how many different things were heard there] at `level`,
    `inView` = different things per kind in the view, `total` = all of them, `things` from THINGS_ZOOM on
    (None below it), `pending` = scans not in the index yet."""
    pending = refresh()
    kinds = [k for k in kinds if k in KINDS]
    level = max(LEVELS[-1], min(FINEST, int(zoom) + SCREEN_SHIFT))
    stored = min(lv for lv in LEVELS if lv >= level)
    shift = stored - level
    marks = ','.join('?' * len(kinds))
    with _lock:
        conn = _open()
        total = {k: 0 for k in KINDS} | dict(conn.execute('SELECT kind, COUNT(*) FROM things GROUP BY kind').fetchall())
        cells: list[list] = []
        in_view = {k: 0 for k in kinds}
        things = None
        more = False
        if kinds:
            x0, y0, x1, y1 = _box(bbox, stored)
            where = f'lvl = ? AND kind IN ({marks}) AND x BETWEEN ? AND ? AND y BETWEEN ? AND ?'
            args = (stored, *kinds, x0, x1, y0, y1)
            for cx, cy, n in conn.execute(f'SELECT x >> ?, y >> ?, COUNT(DISTINCT thing) FROM cells WHERE {where} GROUP BY 1, 2',
                                          (shift, shift, *args)):
                lon, lat = cell_centre(cx, cy, level)
                cells.append([round(lon, 6), round(lat, 6), n])
            in_view |= dict(conn.execute(f'SELECT kind, COUNT(DISTINCT thing) FROM cells WHERE {where} GROUP BY kind', args).fetchall())
            if zoom >= THINGS_ZOOM:
                west, south, east, north = bbox
                rows = conn.execute(
                    f'SELECT id, kind, key, name, info, first, last, seen, best, lat, lon FROM things '
                    f'WHERE lat BETWEEN ? AND ? AND lon BETWEEN ? AND ? AND kind IN ({marks}) ORDER BY seen DESC LIMIT ?',
                    (south, north, west, east, *kinds, MAX_THINGS + 1)).fetchall()
                more = len(rows) > MAX_THINGS
                things = [{'id': r[0], 'kind': r[1], 'key': r[2], 'name': r[3], 'info': json.loads(r[4]), 'first': r[5],
                           'last': r[6], 'seen': r[7], 'best': r[8], 'lat': r[9], 'lon': r[10]} for r in rows[:MAX_THINGS]]
    return {'level': level, 'cells': cells, 'max': max((c[2] for c in cells), default=0), 'inView': in_view,
            'total': total, 'things': things, 'more': more, 'pending': pending}


if __name__ == '__main__':
    # python -m hub.heard: build the whole index and say what is in it
    started = time.time()
    while refresh(force=True):
        pass
    db = _open()
    print(f'indexed in {time.time() - started:.1f} s')
    for row in db.execute('SELECT kind, COUNT(*), SUM(seen) FROM things GROUP BY kind'):
        print(f'{row[0]}: {row[1]} things, seen {row[2]} times')
    for row in db.execute('SELECT lvl, COUNT(*) FROM cells GROUP BY lvl ORDER BY lvl DESC'):
        print(f'level {row[0]}: {row[1]} rows')
