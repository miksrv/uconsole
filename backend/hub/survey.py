"""Radio survey: what the daemon measures and where it keeps it. No numpy here: the hub imports this.

A target is a piece of spectrum, {name, from, to} in Hz. The dongle sees SPAN_HZ at once, so a wider
target is taken in steps. For each target and each WRITE_SECONDS the daemon stores one row in survey.db
(it is the only writer): the noise floor, the strongest signal, the mean level, how much of the target
is occupied, and a coarse spectrum. The rows carry only the time: the place comes from the track that
was recorded then (tracks.db), joined by time.

Levels are dB relative to the dongle's full scale at a fixed tuner gain, not dBm: good for comparing
places and walks, not for absolute figures.
"""

import json
import math
import sqlite3
import time

from .config import RUN_DIR, STATE_DIR
from .state import read_json

DB_PATH = STATE_DIR / 'survey.db'
STATUS_FILE = RUN_DIR / 'survey.json'   # RAM: what the daemon does now, also its sign of life
SETTINGS_FILE = STATE_DIR / 'track.json'  # the track recording settings (hub/trackrec.py) hold the targets

SAMPLE_RATE = 2_048_000
SPAN_HZ = 1_536_000       # the part of a step that is used: the edges of the dongle's filter are left out
STEP_SECONDS = 0.16       # one step: retune, let the tuner settle, measure (an estimate for the settings window)
WRITE_SECONDS = 5         # one row per target this often (or once a round, if a round takes longer)
MIN_HZ, MAX_HZ = 24_000_000, 1_766_000_000   # what the R820T tunes
MAX_TARGETS = 12
MAX_WIDTH_HZ = 60_000_000
DEFAULT_GAIN = 32.8       # dB, fixed: with automatic gain the levels of two places could not be compared

# US band plan. `note` is what the figure tells.
PRESETS = [
    {'name': 'FM broadcast', 'from': 87_500_000, 'to': 108_000_000, 'note': 'Radio stations: strong, heard everywhere'},
    {'name': 'Airband', 'from': 118_000_000, 'to': 137_000_000, 'note': 'Aircraft and towers (AM voice)'},
    {'name': '2 m ham', 'from': 144_000_000, 'to': 148_000_000, 'note': 'Amateur repeaters and APRS'},
    {'name': 'NOAA weather', 'from': 162_350_000, 'to': 162_600_000, 'note': 'Where the weather radio is heard'},
    {'name': '315 MHz', 'from': 314_500_000, 'to': 315_500_000, 'note': 'Car keys, tire pressure sensors'},
    {'name': '433 MHz ISM', 'from': 433_050_000, 'to': 434_790_000, 'note': 'Weather stations, remotes, sensors'},
    {'name': 'FRS / GMRS', 'from': 462_500_000, 'to': 467_750_000, 'note': 'Handheld radios'},
    {'name': 'LTE 700', 'from': 729_000_000, 'to': 768_000_000, 'note': 'Cell towers (bands 12, 13, 17), downlink'},
    {'name': 'Cellular 850', 'from': 869_000_000, 'to': 894_000_000, 'note': 'Cell towers (band 5), downlink'},
    {'name': '915 MHz ISM', 'from': 902_000_000, 'to': 928_000_000, 'note': 'LoRa and Meshtastic, meters: the noise the mesh lives in'},
    {'name': 'ADS-B 1090', 'from': 1_089_000_000, 'to': 1_091_000_000, 'note': 'Aircraft transponders'},
]

SCHEMA = """
CREATE TABLE IF NOT EXISTS samples (
    time   REAL NOT NULL,
    target TEXT NOT NULL,
    lo     INTEGER NOT NULL,
    hi     INTEGER NOT NULL,
    data   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS samples_time ON samples (time);
"""


def connect() -> sqlite3.Connection:
    db = sqlite3.connect(DB_PATH, timeout=10, isolation_level=None)
    db.row_factory = sqlite3.Row
    db.execute('PRAGMA journal_mode=WAL')
    db.executescript(SCHEMA)
    return db


def steps(target: dict) -> int:
    return max(1, math.ceil((target['to'] - target['from']) / SPAN_HZ))


def round_seconds(targets: list[dict]) -> float:
    """About how long one round over the targets takes."""
    return round(sum(steps(t) for t in targets) * STEP_SECONDS, 1)


def clean_targets(value) -> list[dict]:
    """The targets of a settings file or a request, checked. ValueError says what is wrong."""
    if not isinstance(value, list):
        raise ValueError('targets must be a list')
    if len(value) > MAX_TARGETS:
        raise ValueError(f'At most {MAX_TARGETS} targets')
    result, seen = [], set()
    for item in value:
        try:
            lo, hi = int(item['from']), int(item['to'])
            name = str(item.get('name') or '').strip()[:40]
        except (KeyError, TypeError, ValueError, AttributeError):
            raise ValueError('A target needs from and to in Hz')
        if not (MIN_HZ <= lo < hi <= MAX_HZ):
            raise ValueError(f'A target must lie between {MIN_HZ / 1e6:g} and {MAX_HZ / 1e6:g} MHz')
        if hi - lo > MAX_WIDTH_HZ:
            raise ValueError(f'A target is at most {MAX_WIDTH_HZ / 1e6:g} MHz wide')
        if (lo, hi) in seen:
            continue
        seen.add((lo, hi))
        result.append({'name': name or f'{(lo + hi) / 2e6:g} MHz', 'from': lo, 'to': hi})
    return result


def settings() -> dict:
    """What the daemon reads at its start: the targets and the gain."""
    data = read_json(SETTINGS_FILE)
    data = data if isinstance(data, dict) else {}
    try:
        targets = clean_targets(data.get('targets', []))
    except ValueError:
        targets = []
    gain = data.get('gain')
    return {'targets': targets, 'gain': float(gain) if isinstance(gain, (int, float)) else DEFAULT_GAIN}


def status() -> dict | None:
    """The daemon's last report, None when it does not run (the file is older than 3 write intervals)."""
    data = read_json(STATUS_FILE)
    if not isinstance(data, dict) or time.time() - data.get('heartbeat', 0) > max(20, 3 * data.get('round', 0)):
        return None
    return data


def count(since: float, until: float | None = None) -> int:
    """Rows in a time range (a track's)."""
    if not DB_PATH.exists():
        return 0
    db = connect()
    try:
        return db.execute('SELECT COUNT(*) FROM samples WHERE time >= ? AND time <= ?',
                          (since, until or time.time())).fetchone()[0]
    finally:
        db.close()


def dumps(data: dict) -> str:
    return json.dumps(data, separators=(',', ':'))
