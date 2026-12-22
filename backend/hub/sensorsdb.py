"""The Sensors store: written by hub.sensors_daemon (rtl_433), read by the hub (hub.sensors_api).

sensors.db (state dir, WAL):
- devices: every sensor heard, by rtl_433's model + id + channel: when first and last heard, how often,
  on what frequency and how strong, its last values; `name` is the user's own label.
- readings: its numeric values over time, at most one row a minute per sensor (a sensor repeats each
  transmission two or three times, many send every 30 to 60 s).
- packets: every decoded transmission as rtl_433 gave it, for the Log tab. Kept for good, like the sensors
  (user's choice 2026-12-16: the same tire heard on other days in other places is the interesting part).
- places: where a transmission was heard, one row per placed packet: from the live GPS fix when the daemon
  stored it (`gps`), or later from a recorded track by its time (`track`). Kept when the track is deleted.
  The base for the heat map of all walks.
  A transmission rtl_433 decoded twice (two decoders, see `same_transmission`) is kept once.
- state: the daemon's status (what it listens to now), read by the page.

Settings (sensors.json): the frequencies to listen to (one, or several in turn), the seconds on each,
how many days readings are kept (0: for good, the default). The hub restarts the service when they change.
"""

import bisect
import json
import sqlite3
import time

from . import location
from .config import STATE_DIR
from .geo import Placer
from .state import read_json, write_json

DB_PATH = STATE_DIR / 'sensors.db'
SETTINGS_FILE = STATE_DIR / 'sensors.json'

READING_SECONDS = 60
TRACKS_DB = STATE_DIR / 'tracks.db'  # read only here: hub.gps writes it
TRACK_MARGIN_S = 30   # heard this long before a track's start / after its end still goes on it
TRACK_SETTLE_S = 300  # a track's points around a transmission are in tracks.db by then
DAEMON_STALE_SECONDS = 90  # the daemon writes its status at least this often while it runs
MIN_FREQ, MAX_FREQ = 24_000_000, 1_766_000_000  # R820T tuner range
# where the sensors are in the US: key fobs and tire pressure, Interlogix and Honeywell alarms,
# the 433 MHz band, 915 MHz weather stations
PRESETS = [315_000_000, 319_500_000, 345_000_000, 433_920_000, 915_000_000]
DEFAULT_SETTINGS = {'frequencies': [433_920_000], 'hop': 60, 'keepDays': 0}

# What a sensor is, for the type column and the filter. rtl_433 says it only for tire sensors (`type`):
# the rest comes from the model's name and the fields it sends.
KINDS = ('tpms', 'weather', 'security', 'remote', 'meter', 'other')
_SECURITY_FIELDS = ('contact_open', 'reed_open', 'alarm', 'tamper', 'motion', 'smoke', 'water_leak', 'leak')
_WEATHER_FIELDS = ('temperature', 'humidity', 'wind', 'rain', 'pressure_hPa', 'pressure_inHg', 'uv', 'light',
                   'lux', 'moisture', 'strike', 'storm')


def kind(model: str, event: dict) -> str:
    m = (model or '').lower()
    if event.get('type') == 'TPMS' or 'tpms' in m:
        return 'tpms'
    if 'security' in m or 'smoke' in m or any(k in event for k in _SECURITY_FIELDS):
        return 'security'
    if any(w in m for w in ('ert-', 'meter', 'energy', 'power', 'current')):
        return 'meter'
    if any(k.startswith(_WEATHER_FIELDS) for k in event):
        return 'weather'
    if any(w in m for w in ('remote', 'button', 'switch', 'doorbell', 'door-bell', 'keyfob', 'key-fob', 'garage')) \
            or any(k in event for k in ('button', 'command', 'cmd', 'buttons')):
        return 'remote'
    return 'other'


def _kind_sql(model, data) -> str:
    try:
        event = json.loads(data or '{}')
    except ValueError:
        event = {}
    return kind(model, event if isinstance(event, dict) else {})

# fields of an rtl_433 event that describe the packet, not the sensor's values
META_FIELDS = {'time', 'model', 'id', 'channel', 'subtype', 'mic', 'protocol', 'rssi', 'snr', 'noise', 'freq',
               'freq1', 'freq2', 'mod', 'bits', 'codes', 'raw_msg', 'message_type', 'sequence_num', 'flags'}

SCHEMA = """
CREATE TABLE IF NOT EXISTS devices (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    key       TEXT NOT NULL UNIQUE,     -- model|id|channel
    model     TEXT NOT NULL,
    ident     TEXT,
    channel   TEXT,
    protocol  INTEGER,
    first     REAL NOT NULL,
    last      REAL NOT NULL,
    count     INTEGER NOT NULL DEFAULT 0,
    freq      REAL,                     -- MHz, as rtl_433 measured it
    rssi      REAL,
    snr       REAL,
    data      TEXT,                     -- the last event, JSON
    name      TEXT                      -- the user's label
);
CREATE INDEX IF NOT EXISTS devices_last ON devices (last);

CREATE TABLE IF NOT EXISTS readings (
    device INTEGER NOT NULL,
    time   REAL NOT NULL,
    data   TEXT NOT NULL                -- the numeric values, JSON
);
CREATE INDEX IF NOT EXISTS readings_device ON readings (device, time);

CREATE TABLE IF NOT EXISTS packets (
    id     INTEGER PRIMARY KEY AUTOINCREMENT,
    time   REAL NOT NULL,
    device INTEGER,
    freq   REAL,
    rssi   REAL,
    snr    REAL,
    data   TEXT NOT NULL                -- the event as rtl_433 gave it
);
CREATE INDEX IF NOT EXISTS packets_time ON packets (time);
CREATE INDEX IF NOT EXISTS packets_device ON packets (device, id);

CREATE TABLE IF NOT EXISTS places (
    packet   INTEGER PRIMARY KEY,       -- packets.id
    device   INTEGER NOT NULL,
    time     REAL NOT NULL,
    lat      REAL NOT NULL,
    lon      REAL NOT NULL,
    accuracy REAL,                      -- m, of the GPS fix; NULL when placed on a track
    rssi     REAL,
    snr      REAL,
    source   TEXT NOT NULL              -- gps | track | saved (the last known position; a track replaces it)
);
CREATE INDEX IF NOT EXISTS places_device ON places (device, time);
CREATE INDEX IF NOT EXISTS places_time ON places (time);

CREATE TABLE IF NOT EXISTS state (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
"""


def connect() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH, timeout=10, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute('PRAGMA journal_mode=WAL')
    conn.execute('PRAGMA synchronous=NORMAL')
    conn.executescript(SCHEMA)
    conn.create_function('sensor_kind', 2, _kind_sql, deterministic=True)
    return conn


def settings() -> dict:
    saved = read_json(SETTINGS_FILE)
    if not isinstance(saved, dict):
        saved = {}
    return {**DEFAULT_SETTINGS, **{k: v for k, v in saved.items() if k in DEFAULT_SETTINGS}}


def save_settings(patch: dict) -> dict:
    current = settings()
    if 'frequencies' in patch:
        freqs = patch['frequencies']
        if not isinstance(freqs, list) or not 1 <= len(freqs) <= 8:
            raise ValueError('Pick one to eight frequencies')
        try:
            freqs = [int(round(float(f))) for f in freqs]
        except (TypeError, ValueError):
            raise ValueError('A frequency is a number of Hz')
        if any(not MIN_FREQ <= f <= MAX_FREQ for f in freqs):
            raise ValueError('Frequencies are 24 to 1766 MHz')
        current['frequencies'] = list(dict.fromkeys(freqs))
    if 'hop' in patch:
        if not isinstance(patch['hop'], int) or not 10 <= patch['hop'] <= 3600:
            raise ValueError('Each frequency gets 10 to 3600 seconds')
        current['hop'] = patch['hop']
    if 'keepDays' in patch:
        if not isinstance(patch['keepDays'], int) or not 0 <= patch['keepDays'] <= 3650:
            raise ValueError('Readings are kept for good (0) or 1 to 3650 days')
        current['keepDays'] = patch['keepDays']
    write_json(SETTINGS_FILE, current)
    return current


def device_key(event: dict) -> str:
    return '|'.join(str(event.get(k, '')) for k in ('model', 'id', 'channel'))


def values(event: dict) -> dict:
    """The sensor's own numeric values (temperature, humidity, battery...), without the packet's."""
    return {k: v for k, v in event.items()
            if k not in META_FIELDS and isinstance(v, (int, float)) and not isinstance(v, bool)}


# One transmission, two decoders. Seen on the 2026-12-16 walk: rtl_433 printed the same packet as Hyundai-VDO
# and Truck (the id shifted by a nibble, 2596 kPa), as Hyundai-VDO and Renault (110 °C), as Renault and
# Abarth-124Spider (-26 °C): two lines in the same instant with the very same signal level. A sensor's own
# repeats come about 0.13 s apart, each with its own level. LaCrosse-TX141THBv2 and TFA-303221 took turns on
# the repeats of one sensor: same id, same readings, a fraction of a second apart.
SAME_SIGNAL_SECONDS = 0.05
ALIAS_SECONDS = 2
SIGNAL_FIELDS = ('rssi', 'snr', 'noise', 'freq', 'freq1')
MEASURED = ('temperature_C', 'temperature_F', 'humidity', 'pressure_kPa', 'pressure_PSI', 'wind_avg_km_h', 'rain_mm')


def same_transmission(a: dict, a_time: float, b: dict, b_time: float) -> bool:
    """Two events of different sensors that are one transmission decoded twice."""
    if device_key(a) == device_key(b):
        return False  # the sensor's own repeat: the daemon handles those
    gap = abs(b_time - a_time)
    if gap <= SAME_SIGNAL_SECONDS and a.get('rssi') is not None \
            and all(a.get(k) == b.get(k) for k in SIGNAL_FIELDS):
        return True
    if gap <= ALIAS_SECONDS and a.get('id') is not None and str(a.get('id')) == str(b.get('id')):
        va, vb = values(a), values(b)
        common = [k for k in MEASURED if k in va and k in vb]
        return bool(common) and all(va[k] == vb[k] for k in common)
    return False


def plausible(event: dict) -> bool:
    """False for readings no real sensor here gives: a decoder that took someone else's packet."""
    v = values(event)
    temp = v.get('temperature_C')
    if temp is None and 'temperature_F' in v:
        temp = (v['temperature_F'] - 32) / 1.8
    if temp is not None and not -40 <= temp <= 70:
        return False
    if 'humidity' in v and not 1 < v['humidity'] <= 100:
        return False
    kpa = v.get('pressure_kPa', v['pressure_PSI'] * 6.895 if 'pressure_PSI' in v else None)
    if event.get('type') == 'TPMS' and kpa is not None and not 20 <= kpa <= 1100:
        return False
    return True


def rank(event: dict) -> tuple:
    """Which of two decodes of one transmission to keep: the plausible one, then a CRC over a checksum."""
    mic = {'CRC': 2, 'CHECKSUM': 1}.get(str(event.get('mic', '')).upper(), 0)
    return (plausible(event), mic)


def drop_packet(conn: sqlite3.Connection, packet_id: int) -> None:
    """Forget one stored transmission: its packet, its reading, and its sensor if nothing else was heard from it."""
    row = conn.execute('SELECT time, device FROM packets WHERE id = ?', (packet_id,)).fetchone()
    if not row:
        return
    conn.execute('DELETE FROM packets WHERE id = ?', (packet_id,))
    conn.execute('DELETE FROM places WHERE packet = ?', (packet_id,))
    conn.execute('DELETE FROM readings WHERE device = ? AND time = ?', (row['device'], row['time']))
    left = conn.execute('UPDATE devices SET count = count - 1 WHERE id = ? RETURNING count',
                        (row['device'],)).fetchone()
    if left and left['count'] <= 0:
        conn.execute('DELETE FROM readings WHERE device = ?', (row['device'],))
        conn.execute('DELETE FROM places WHERE device = ?', (row['device'],))
        conn.execute('DELETE FROM devices WHERE id = ?', (row['device'],))
    elif left:
        last = conn.execute('SELECT time, data FROM packets WHERE device = ? ORDER BY time DESC LIMIT 1',
                            (row['device'],)).fetchone()
        if last:
            conn.execute('UPDATE devices SET last = ?, data = ? WHERE id = ?', (last['time'], last['data'], row['device']))


def dedupe(conn: sqlite3.Connection) -> int:
    """Apply `same_transmission` to the stored packets (a daemon that stopped between the two decodes of one
    transmission, and those stored before the rule existed). Only the packets after the last check are read
    (cursor `deduped` in `state`): the table is kept for good. Returns how many went."""
    window: list[tuple[int, float, dict]] = []
    dropped = 0
    since = (get_state(conn, 'deduped') or {}).get('id', 0)
    last = conn.execute('SELECT MAX(id) FROM packets').fetchone()[0] or 0
    if last <= since:
        return 0
    rows = conn.execute('SELECT id, time, data FROM packets WHERE id > ? ORDER BY time, id', (since,)).fetchall()
    set_state(conn, 'deduped', {'id': last})
    for row in rows:
        event = json.loads(row['data'])
        window = [w for w in window if row['time'] - w[1] <= ALIAS_SECONDS]
        keep = True
        for w in list(window):
            if same_transmission(w[2], w[1], event, row['time']):
                if rank(event) > rank(w[2]):
                    drop_packet(conn, w[0])
                    window.remove(w)
                else:
                    drop_packet(conn, row['id'])
                    keep = False
                dropped += 1
                break
        if keep:
            window.append((row['id'], row['time'], event))
    return dropped


def get_state(conn: sqlite3.Connection, key: str) -> dict | None:
    row = conn.execute('SELECT value FROM state WHERE key = ?', (key,)).fetchone()
    return json.loads(row['value']) if row else None


def set_state(conn: sqlite3.Connection, key: str, value: dict) -> None:
    conn.execute('INSERT OR REPLACE INTO state (key, value) VALUES (?, ?)', (key, json.dumps(value)))


def cleanup(conn: sqlite3.Connection, keep_days: int) -> None:
    """Readings older than keepDays (0: kept for good). Sensors, transmissions and places are never deleted."""
    if keep_days > 0:
        conn.execute('DELETE FROM readings WHERE time < ?', (time.time() - keep_days * 86400,))


def place_live(conn: sqlite3.Connection, packet_id: int, device: int, at: float, event: dict) -> bool:
    """Where it was heard: the GPS fix of right now (location.live), else the last known position (location.load,
    the GPS asleep: a balcony, a desk). A recorded track of that time replaces the latter (place_from_tracks)."""
    fix, source = location.live(), 'gps'
    if not fix:
        fix, source = location.load(), 'saved'
    if not fix or fix.get('lat') is None or fix.get('lon') is None:
        return False
    conn.execute('INSERT OR IGNORE INTO places VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
                 (packet_id, device, at, fix['lat'], fix['lon'], fix.get('accuracy'),
                  event.get('rssi'), event.get('snr'), source))
    return True


def track_accuracy(points: list, times: list[float], t: float) -> float | None:
    """The GPS accuracy of a place put on a track at time t: the worse of the two points around it (each row is
    time, lon, lat, accuracy, sorted by time; `times` are the rows' times). None when the track stored no accuracy there."""
    i = bisect.bisect_left(times, t)
    near = [points[j][3] for j in (i - 1, i) if 0 <= j < len(points) and points[j][3] is not None]
    return max(near) if near else None


def place_from_tracks(conn: sqlite3.Connection, until: float | None = None) -> int:
    """Put on the recorded tracks the transmissions heard during them that have no place yet (stored before
    places existed) or only the last known position (`saved`: the GPS was asleep, the device may have moved). Goes on from the cursor in `state` (`placed`):
    each stretch of time is looked at once, TRACK_SETTLE_S after it. Returns how many got a place."""
    until = until if until is not None else time.time() - TRACK_SETTLE_S
    since = (get_state(conn, 'placed') or {}).get('until', 0)
    if until <= since:
        return 0
    try:
        tracks = sqlite3.connect(f'file:{TRACKS_DB}?mode=ro', uri=True, timeout=10)
    except sqlite3.Error:
        return 0
    placed = 0
    try:
        spans = tracks.execute(
            'SELECT id, started, COALESCE(ended, (SELECT MAX(time) FROM points WHERE track_id = tracks.id), started) '
            'FROM tracks WHERE started - ? <= ? AND COALESCE(ended, 1e12) + ? >= ?',
            (TRACK_MARGIN_S, until, TRACK_MARGIN_S, since)).fetchall()
        for track_id, started, ended in spans:
            lo, hi = max(started - TRACK_MARGIN_S, since), min(ended + TRACK_MARGIN_S, until)
            rows = conn.execute(
                'SELECT p.id, p.device, p.time, p.rssi, p.snr FROM packets p LEFT JOIN places l ON l.packet = p.id '
                'WHERE p.time > ? AND p.time <= ? AND (l.packet IS NULL OR l.source = \'saved\') AND p.device IS NOT NULL', (lo, hi)).fetchall()
            if not rows:
                continue
            points = tracks.execute('SELECT time, lon, lat, accuracy FROM points WHERE track_id = ? AND time BETWEEN ? AND ? '
                                    'ORDER BY time', (track_id, lo - 600, hi + 600)).fetchall()
            placer = Placer([p[:3] for p in points])
            times = [p[0] for p in points]
            for r in rows:
                at = placer.at(r['time'])
                if at:
                    conn.execute('INSERT OR REPLACE INTO places VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
                                 (r['id'], r['device'], r['time'], at[1], at[0], track_accuracy(points, times, r['time']),
                                  r['rssi'], r['snr'], 'track'))
                    placed += 1
    except sqlite3.Error:
        return placed  # tracks.db busy or missing: the cursor stays, tried again next time
    finally:
        tracks.close()
    set_state(conn, 'placed', {'until': until})
    return placed
