"""SQLite stores of the ADS-B page: written by the ADS-B daemon (hub.adsb_daemon), read by the hub.

- adsb.db (state dir, kept): every aircraft heard, each pass of it over the station ("sighting"),
  its track (thinned positions), the range reached in each direction per day, and figures per hour.
- adsb-packets.db (/run/uconsole-hub, RAM): every Mode S message, decoded. Hundreds a second near an airport: kept in
  memory for a few hours, so the SD card is not written to death. Gone after a reboot.

Settings of the page (gain, how long tracks are kept, online lookups) are in adsb.json; the receiver
options readsb takes are written to adsb.env (systemd drop-in, see deploy/dropins/readsb.service.d).
"""

import json
import sqlite3
import time
from pathlib import Path

from . import state
from .config import RUN_DIR, STATE_DIR
from .sqlutil import like as _like

DB_PATH = STATE_DIR / 'adsb.db'
# the hub's runtime dir: the hub (ProtectSystem=strict) may write only there, and SQLite writes even to read
PACKETS_PATH = RUN_DIR / 'adsb-packets.db'
SETTINGS_FILE = STATE_DIR / 'adsb.json'
RECEIVER_ENV = STATE_DIR / 'adsb.env'
READSB_DIR = Path('/run/readsb')

DAEMON_STALE_SECONDS = 30
SIGHTING_GAP = 600          # an aircraft not heard this long is a new pass when it comes back
KEEP_PACKETS_SECONDS = 3 * 3600
KEEP_PACKETS_ROWS = 400_000
SECTOR_DEG = 5              # the range outline: best distance per 5° of bearing
BANDS = [(0, 10000), (10000, 25000), (25000, 10 ** 6)]   # feet: low, middle, high
BAND_LABELS = ['below 10 000 ft', '10 000 to 25 000 ft', 'above 25 000 ft']

DEFAULT_SETTINGS = {'gain': 'auto', 'ppm': 0, 'keepDays': 14, 'online': True}
GAINS = [0.0, 0.9, 1.4, 2.7, 3.7, 7.7, 8.7, 12.5, 14.4, 15.7, 16.6, 19.7, 20.7, 22.9, 25.4, 28.0, 29.7, 32.8,
         33.8, 36.4, 37.2, 38.6, 40.2, 42.1, 43.4, 43.9, 44.5, 48.0, 49.6]

SCHEMA = """
CREATE TABLE IF NOT EXISTS aircraft (
    hex        TEXT PRIMARY KEY,
    first_seen REAL NOT NULL,
    last_seen  REAL NOT NULL,
    callsign   TEXT,
    squawk     TEXT,
    category   TEXT,
    source     TEXT,                      -- adsb_icao, mlat, tisb_icao, mode_s...
    sightings  INTEGER NOT NULL DEFAULT 0,
    messages   INTEGER NOT NULL DEFAULT 0,
    positions  INTEGER NOT NULL DEFAULT 0,
    max_alt    INTEGER,
    min_dist   REAL,                      -- km from the station
    max_dist   REAL,
    max_rssi   REAL,
    last_lat   REAL,
    last_lon   REAL,
    last_alt   INTEGER
);
CREATE INDEX IF NOT EXISTS aircraft_last ON aircraft (last_seen);

CREATE TABLE IF NOT EXISTS sightings (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    hex       TEXT NOT NULL,
    start     REAL NOT NULL,
    end       REAL NOT NULL,
    callsign  TEXT,
    squawk    TEXT,
    emergency TEXT,
    messages  INTEGER NOT NULL DEFAULT 0,
    positions INTEGER NOT NULL DEFAULT 0,
    min_alt   INTEGER,
    max_alt   INTEGER,
    min_dist  REAL,
    max_dist  REAL,
    max_gs    REAL,
    max_rssi  REAL,
    last_lat  REAL,
    last_lon  REAL
);
CREATE INDEX IF NOT EXISTS sightings_hex ON sightings (hex, start);
CREATE INDEX IF NOT EXISTS sightings_end ON sightings (end);

CREATE TABLE IF NOT EXISTS positions (
    sighting INTEGER NOT NULL,
    time     REAL NOT NULL,
    lat      REAL NOT NULL,
    lon      REAL NOT NULL,
    alt      INTEGER,                     -- feet, barometric
    ground   INTEGER NOT NULL DEFAULT 0,
    gs       REAL,
    track    REAL,
    PRIMARY KEY (sighting, time)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS coverage (
    day    INTEGER NOT NULL,              -- unix time / 86400
    sector INTEGER NOT NULL,              -- bearing / SECTOR_DEG
    band   INTEGER NOT NULL,              -- BANDS
    dist   REAL NOT NULL,
    lat    REAL NOT NULL,
    lon    REAL NOT NULL,
    alt    INTEGER,
    hex    TEXT,
    time   REAL,
    PRIMARY KEY (day, sector, band)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS hourly (
    hour      INTEGER PRIMARY KEY,        -- unix time / 3600
    messages  INTEGER NOT NULL DEFAULT 0,
    aircraft  INTEGER NOT NULL DEFAULT 0,
    positions INTEGER NOT NULL DEFAULT 0,
    max_dist  REAL
);

CREATE TABLE IF NOT EXISTS state (
    key   TEXT PRIMARY KEY,
    value TEXT
);
"""

PACKETS_SCHEMA = """
CREATE TABLE IF NOT EXISTS packets (
    id   INTEGER PRIMARY KEY AUTOINCREMENT,
    time REAL NOT NULL,
    hex  TEXT,
    df   INTEGER,
    kind TEXT,
    text TEXT,
    rssi REAL,
    raw  TEXT
);
CREATE INDEX IF NOT EXISTS packets_hex ON packets (hex, id);
"""

_ready: set[Path] = set()


def _open(path: Path, schema: str) -> sqlite3.Connection:
    db = sqlite3.connect(path, timeout=10, check_same_thread=False, isolation_level=None)
    db.row_factory = sqlite3.Row
    db.execute('PRAGMA synchronous=NORMAL')
    if path not in _ready:
        db.execute('PRAGMA journal_mode=WAL')
        db.executescript(schema)
        _ready.add(path)
    return db


def connect() -> sqlite3.Connection:
    return _open(DB_PATH, SCHEMA)


def connect_packets() -> sqlite3.Connection:
    return _open(PACKETS_PATH, PACKETS_SCHEMA)


def set_state(db: sqlite3.Connection, key: str, value) -> None:
    db.execute('INSERT INTO state (key, value) VALUES (?, ?) '
               'ON CONFLICT (key) DO UPDATE SET value = excluded.value', (key, json.dumps(value)))


def get_state(db: sqlite3.Connection, key: str, default=None):
    row = db.execute('SELECT value FROM state WHERE key = ?', (key,)).fetchone()
    return json.loads(row['value']) if row else default


# settings -----------------------------------------------------------------------------------

def settings() -> dict:
    saved = state.fresh(SETTINGS_FILE)  # asked by every poll of the live map
    if not isinstance(saved, dict):
        saved = {}
    return {**DEFAULT_SETTINGS, **{k: v for k, v in saved.items() if k in DEFAULT_SETTINGS}}


def save_settings(patch: dict) -> dict:
    current = settings()
    if 'gain' in patch:
        gain = patch['gain']
        if gain != 'auto' and not (isinstance(gain, (int, float)) and 0 <= gain <= 50):
            raise ValueError('Gain is "auto" or 0 to 50 dB')
        current['gain'] = gain
    if 'ppm' in patch:
        if not isinstance(patch['ppm'], int) or not -200 <= patch['ppm'] <= 200:
            raise ValueError('Frequency correction is -200 to 200 ppm')
        current['ppm'] = patch['ppm']
    if 'keepDays' in patch:
        if not isinstance(patch['keepDays'], int) or not 1 <= patch['keepDays'] <= 365:
            raise ValueError('Tracks are kept 1 to 365 days')
        current['keepDays'] = patch['keepDays']
    if 'online' in patch:
        current['online'] = bool(patch['online'])
    state.write_json(SETTINGS_FILE, current)
    gain = current['gain']
    state.write_text(RECEIVER_ENV, f'ADSB_OPTIONS="--gain {gain if gain == "auto" else f"{float(gain):g}"} --ppm {current["ppm"]}"\n')
    return current


# coverage bands (distances and bearings are in hub/geo.py) -------------------------------------

def band_of(alt: int | None, ground: bool = False) -> int:
    if ground or alt is None:
        return 0
    return next(i for i, (low, high) in enumerate(BANDS) if low <= alt < high) if alt >= 0 else 0


# reads for the hub --------------------------------------------------------------------------

def status(db: sqlite3.Connection) -> dict:
    heartbeat = get_state(db, 'heartbeat', 0)
    return {
        'daemon': time.time() - heartbeat < DAEMON_STALE_SECONDS,
        'feed': get_state(db, 'feed', False),
        'rate': get_state(db, 'rate', 0),
        'heartbeat': heartbeat,
    }


def live_sightings(db: sqlite3.Connection, since: float) -> dict[str, int]:
    """hex -> the id of the pass going on now."""
    return {r['hex']: r['id'] for r in db.execute('SELECT id, hex FROM sightings WHERE end >= ? ORDER BY id', (since,))}


def trails(db: sqlite3.Connection, sighting_ids: list[int], since: float) -> dict[int, list]:
    """Points of these passes newer than `since`: [lon, lat, alt, ground] each."""
    out: dict[int, list] = {}
    for start in range(0, len(sighting_ids), 400):
        chunk = sighting_ids[start:start + 400]
        marks = ','.join('?' * len(chunk))
        for r in db.execute(f'SELECT sighting, lon, lat, alt, ground FROM positions WHERE sighting IN ({marks}) AND time >= ? '
                            'ORDER BY sighting, time', (*chunk, since)):
            out.setdefault(r['sighting'], []).append([round(r['lon'], 5), round(r['lat'], 5), r['alt'], r['ground']])
    return out


def track(db: sqlite3.Connection, sighting: int) -> list[dict]:
    return [dict(r) for r in db.execute('SELECT time, lat, lon, alt, ground, gs, track FROM positions WHERE sighting = ? ORDER BY time',
                                        (sighting,))]


def sighting(db: sqlite3.Connection, sighting_id: int) -> dict | None:
    row = db.execute('SELECT * FROM sightings WHERE id = ?', (sighting_id,)).fetchone()
    return dict(row) if row else None


SORTS = {'last': 'last_seen DESC', 'first': 'first_seen DESC', 'sightings': 'sightings DESC, last_seen DESC',
         'dist': 'max_dist DESC NULLS LAST', 'alt': 'max_alt DESC NULLS LAST', 'messages': 'messages DESC'}


def aircraft_list(db: sqlite3.Connection, q: str | None, extra_hexes: list[str], sort: str, limit: int, offset: int,
                  since: float | None = None) -> tuple[list[dict], int]:
    """Every aircraft heard, newest first. `q`: part of the address or a callsign it used; `extra_hexes`: addresses
    that match `q` in the offline database (registration, type, owner)."""
    where, args = ['1'], []
    text = (q or '').strip()
    if text:
        like = _like(text)
        clause = ("(hex LIKE ? ESCAPE '\\' OR callsign LIKE ? ESCAPE '\\' OR squawk = ? "
                  "OR hex IN (SELECT hex FROM sightings WHERE callsign LIKE ? ESCAPE '\\')")
        args += [like, like, text, like]
        if extra_hexes:
            clause += f" OR hex IN ({','.join('?' * len(extra_hexes))})"
            args += extra_hexes
        where.append(clause + ')')
    if since:
        where.append('last_seen >= ?')
        args.append(since)
    condition = ' AND '.join(where)
    total = db.execute(f'SELECT COUNT(*) FROM aircraft WHERE {condition}', args).fetchone()[0]
    rows = db.execute(f'SELECT * FROM aircraft WHERE {condition} ORDER BY {SORTS.get(sort, SORTS["last"])} LIMIT ? OFFSET ?',
                      (*args, limit, offset))
    return [dict(r) for r in rows], total


def aircraft(db: sqlite3.Connection, hex_id: str) -> dict | None:
    row = db.execute('SELECT * FROM aircraft WHERE hex = ?', (hex_id,)).fetchone()
    return dict(row) if row else None


def sightings_of(db: sqlite3.Connection, hex_id: str, limit: int = 100) -> list[dict]:
    return [dict(r) for r in db.execute('SELECT * FROM sightings WHERE hex = ? ORDER BY start DESC LIMIT ?', (hex_id, limit))]


def callsigns_of(db: sqlite3.Connection, hex_id: str) -> list[str]:
    return [r[0] for r in db.execute("SELECT callsign FROM sightings WHERE hex = ? AND callsign IS NOT NULL AND callsign != '' "
                                     'GROUP BY callsign ORDER BY MAX(start) DESC LIMIT 12', (hex_id,))]


def packets(db: sqlite3.Connection, after: int | None, before: int | None, hexes: list[str] | None, kind: str | None,
            q: str | None, limit: int) -> list[dict]:
    """Newest first, like the mesh packet log. `hexes`: only these aircraft (a search by callsign found them)."""
    query, args = 'SELECT * FROM packets WHERE 1', []
    if after is not None:
        query += ' AND id > ?'
        args.append(after)
    if before is not None:
        query += ' AND id < ?'
        args.append(before)
    if kind:
        query += ' AND kind = ?'
        args.append(kind)
    text = (q or '').strip()
    if text or hexes:
        parts = []
        if text:
            like = _like(text)
            parts.append("hex LIKE ? ESCAPE '\\' OR text LIKE ? ESCAPE '\\' OR raw LIKE ? ESCAPE '\\'")
            args += [like, like, like]
        if hexes:
            parts.append(f"hex IN ({','.join('?' * len(hexes))})")
            args += hexes
        query += f" AND ({' OR '.join(parts)})"
    query += ' ORDER BY id DESC LIMIT ?'
    args.append(limit)
    return [dict(r) for r in db.execute(query, args)]


def heard_hexes(db: sqlite3.Connection) -> list[str]:
    """Every aircraft heard here, the latest first."""
    return [r[0] for r in db.execute('SELECT hex FROM aircraft ORDER BY last_seen DESC')]


def coverage(db: sqlite3.Connection, days: float, station: dict | None) -> list[dict]:
    """The farthest point in each direction, per altitude band, over the last `days` (0: all kept)."""
    since = int(time.time() // 86400 - days + 1) if days else 0
    best: dict[tuple[int, int], dict] = {}
    for r in db.execute('SELECT sector, band, dist, lat, lon, alt, hex, time FROM coverage WHERE day >= ?', (since,)):
        key = (r['band'], r['sector'])
        if key not in best or r['dist'] > best[key]['dist']:
            best[key] = dict(r)
    bands = []
    for band, label in enumerate(BAND_LABELS):
        points = [best[(band, s)] for s in range(360 // SECTOR_DEG) if (band, s) in best]
        bands.append({'band': band, 'label': label, 'points': points})
    return bands


def stats(db: sqlite3.Connection, hours: float) -> dict:
    now = time.time()
    since = now - hours * 3600
    first_hour = int(since // 3600)
    series = [dict(r) for r in db.execute('SELECT hour, messages, aircraft, positions, max_dist FROM hourly WHERE hour >= ? ORDER BY hour',
                                          (first_hour,))]
    totals = db.execute('SELECT COUNT(*) AS sightings, COUNT(DISTINCT hex) AS aircraft, SUM(messages) AS messages, '
                        'SUM(positions) AS positions, MAX(max_dist) AS max_dist FROM sightings WHERE end >= ?', (since,)).fetchone()
    farthest = [dict(r) for r in db.execute(
        'SELECT id, hex, callsign, start, end, max_dist, max_alt FROM sightings WHERE end >= ? AND max_dist IS NOT NULL '
        'ORDER BY max_dist DESC LIMIT 10', (since,))]
    highest = [dict(r) for r in db.execute(
        'SELECT id, hex, callsign, start, end, max_alt, max_dist FROM sightings WHERE end >= ? AND max_alt IS NOT NULL '
        'ORDER BY max_alt DESC LIMIT 5', (since,))]
    frequent = [dict(r) for r in db.execute(
        'SELECT hex, COUNT(*) AS sightings, MAX(callsign) AS callsign, MAX(end) AS last FROM sightings WHERE end >= ? '
        'GROUP BY hex ORDER BY sightings DESC, last DESC LIMIT 10', (since,))]
    emergencies = [dict(r) for r in db.execute(
        "SELECT id, hex, callsign, squawk, emergency, start, end FROM sightings WHERE end >= ? "
        "AND ((emergency IS NOT NULL AND emergency != 'none') OR squawk IN ('7500', '7600', '7700')) ORDER BY start DESC LIMIT 20",
        (since,))]
    hexes = [r['hex'] for r in db.execute('SELECT DISTINCT hex FROM sightings WHERE end >= ?', (since,))]
    alltime = db.execute('SELECT COUNT(*) AS aircraft, MIN(first_seen) AS since, MAX(max_dist) AS max_dist FROM aircraft').fetchone()
    return {
        'hours': hours,
        'series': series,
        'totals': dict(totals),
        'allTime': dict(alltime),
        'farthest': farthest,
        'highest': highest,
        'frequent': frequent,
        'emergencies': emergencies,
        'hexes': hexes,
    }


def forget(db: sqlite3.Connection) -> None:
    """Every aircraft, pass, track and figure. The daemon starts over with what is in the air now."""
    db.execute('BEGIN IMMEDIATE')
    try:
        for table in ('positions', 'sightings', 'aircraft', 'coverage', 'hourly'):
            db.execute(f'DELETE FROM {table}')
        db.execute('COMMIT')
    except Exception:
        db.execute('ROLLBACK')  # else the kept connection stays inside a transaction and every later write fails
        raise
    set_state(db, 'forgotten', time.time())


def prune(db: sqlite3.Connection, keep_days: int) -> None:
    """Tracks older than `keep_days`. Aircraft, passes, figures and the range outline stay."""
    cutoff = time.time() - keep_days * 86400
    row = db.execute('SELECT MIN(id) FROM sightings WHERE end >= ?', (cutoff,)).fetchone()
    first_kept = row[0] if row and row[0] is not None else db.execute('SELECT COALESCE(MAX(id), 0) + 1 FROM sightings').fetchone()[0]
    db.execute('DELETE FROM positions WHERE sighting < ?', (first_kept,))
    db.execute('PRAGMA wal_checkpoint(TRUNCATE)')
