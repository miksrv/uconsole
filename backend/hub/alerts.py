"""Alert store (SQLite) shared by the NOAA watcher (writer) and the hub API."""

import json
import os
import sqlite3
import time
from pathlib import Path

from . import same
from .config import RUN_DIR, STATE_DIR
from .state import read_json, write_json

DB_PATH = Path(os.environ.get('HUB_ALERTS_DB', STATE_DIR / 'alerts.db'))
CONFIG_FILE = STATE_DIR / 'noaa.json'
DEFAULT_FREQUENCY = 162.425  # MHz, strongest NOAA channel found by scan at setup
CHANNELS = [162.400, 162.425, 162.450, 162.475, 162.500, 162.525, 162.550]
DEDUPE_SECONDS = 15 * 60  # each SAME header is sent 3 times
# The watcher's sign of life and what it hears, rewritten every 2 s (RAM, not the SD card),
# and the socket where it hands out the audio of the broadcast (int16 mono at AUDIO_RATE).
STATE_FILE = RUN_DIR / 'noaa.json'
AUDIO_SOCKET = RUN_DIR / 'noaa-audio.sock'
AUDIO_RATE = 22050  # also multimon-ng's raw input rate
WATCHER_STALE_SECONDS = 8


def rtl_tool(name: str) -> str:
    """rtl-sdr tool of the `rtl-sdr` package (install.sh installs it). Never a build in /usr/local:
    the hub must not depend on what another program installed."""
    return f'/usr/bin/{name}'

SCHEMA = """
CREATE TABLE IF NOT EXISTS alerts (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    received  REAL NOT NULL,
    header    TEXT NOT NULL,
    event     TEXT NOT NULL,
    name      TEXT NOT NULL,
    level     TEXT NOT NULL,
    originator TEXT,
    areas     TEXT,
    issued    REAL,
    expires   REAL,
    sender    TEXT,
    frequency REAL,
    read      INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS alerts_received ON alerts (received);
CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value TEXT);
"""


_ready = False


def connect() -> sqlite3.Connection:
    db = sqlite3.connect(DB_PATH, timeout=10, isolation_level=None, check_same_thread=False)
    db.row_factory = sqlite3.Row
    global _ready
    if not _ready:  # once per process: the status is polled every few seconds
        db.execute('PRAGMA journal_mode=WAL')
        db.executescript(SCHEMA)
        _ready = True
    return db


def config() -> dict:
    data = read_json(CONFIG_FILE)
    if not isinstance(data, dict):
        data = {}
    return {'frequency': data.get('frequency', DEFAULT_FREQUENCY), 'scan': data.get('scan')}


def save_config(**changes) -> dict:
    data = config() | changes
    write_json(CONFIG_FILE, data)
    return data


def set_state(db, key: str, value) -> None:
    db.execute('INSERT INTO state VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
               (key, json.dumps(value)))


def get_state(db, key: str, default=None):
    row = db.execute('SELECT value FROM state WHERE key = ?', (key,)).fetchone()
    return json.loads(row['value']) if row else default


def store(db, alert: dict, frequency: float) -> bool:
    """Insert unless the same header arrived recently. Returns True if new."""
    recent = db.execute('SELECT 1 FROM alerts WHERE header = ? AND received > ?',
                        (alert['header'], time.time() - DEDUPE_SECONDS)).fetchone()
    if recent:
        return False
    db.execute(
        'INSERT INTO alerts (received, header, event, name, level, originator, areas, issued, expires, sender, '
        'frequency) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        (time.time(), alert['header'], alert['event'], alert['name'], alert['level'], alert['originator'],
         json.dumps(alert['areas']), alert['issued'], alert['expires'], alert['sender'], frequency))
    return True


def _row(row: sqlite3.Row) -> dict:
    d = dict(row)
    # named again on every read: alerts stored before the county list was added get their names too
    d['areas'] = [{'code': a['code'], 'label': same.area_label(a['code'])} for a in json.loads(d['areas'] or '[]')]
    d['read'] = bool(d['read'])
    d['active'] = bool(d['expires'] and d['expires'] > time.time())
    return d


def listing(db, limit: int = 100) -> list[dict]:
    return [_row(r) for r in db.execute('SELECT * FROM alerts ORDER BY id DESC LIMIT ?', (limit,))]


def watcher() -> dict | None:
    """What the running watcher last wrote, None when it does not run."""
    state = read_json(STATE_FILE)
    if not isinstance(state, dict):
        return None
    return state if time.time() - state.get('time', 0) < WATCHER_STALE_SECONDS else None


def status(db) -> dict:
    unread = db.execute("SELECT COUNT(*) FROM alerts WHERE read = 0 AND level != 'test'").fetchone()[0]
    unread_tests = db.execute("SELECT COUNT(*) FROM alerts WHERE read = 0 AND level = 'test'").fetchone()[0]
    # what came since the NOAA page was last open, tests too: the sidebar count and a notification each
    fresh = [_row(r) for r in db.execute('SELECT * FROM alerts WHERE read = 0 ORDER BY id DESC LIMIT 10')]
    active = [_row(r) for r in db.execute(
        "SELECT * FROM alerts WHERE expires > ? AND level != 'test' ORDER BY id DESC", (time.time(),))]
    test = db.execute("SELECT name, received FROM alerts WHERE level = 'test' ORDER BY id DESC LIMIT 1").fetchone()
    live = watcher()
    settings = config()
    return {
        'watching': live is not None,
        'frequency': settings['frequency'],
        'scan': settings['scan'],
        'unread': unread,
        'unreadTests': unread_tests,
        'fresh': fresh,
        'active': active,
        'lastHeader': get_state(db, 'last_header'),
        'lastTest': {'name': test['name'], 'time': test['received']} if test else None,
        # the watcher is asked to start again when it fails: this is its last start, kept after it stops
        'startedAt': get_state(db, 'started_at'),
        'reception': live.get('reception') if live else None,
        'listeners': live.get('listeners', 0) if live else 0,
        'total': db.execute('SELECT COUNT(*) FROM alerts').fetchone()[0],
    }


def mark_read(db) -> None:
    """The NOAA page was open: everything heard so far is read, tests too. Alerts are never deleted."""
    db.execute('UPDATE alerts SET read = 1 WHERE read = 0')
