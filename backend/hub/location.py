"""The station's position: the one place every part of the hub takes "where am I" from.

The last known position lives in the state dir (never in the repo): from the GPS (put here by the GPS
follower, hub/gps.py) or entered by hand. Readers take it as it is, however old: ADS-B (distances, the
readsb receiver location), the maps, the mesh pages. Asking the GPS for a fresh fix is gps.request().

Writes are thinned to spare the SD card: a GPS fix is saved when it moved SAVE_MOVE_M or the saved
one is SAVE_EVERY_S old. Besides, every good fix goes to a file in RAM (LIVE_FILE, at most once a second) for
the daemons that need "where exactly, right now" (the Sensors logger places what it hears): `live()` gives
it only while it is fresh, so a GPS gone to sleep never places anything at an old position. readsb takes the position only at its start (receiver.env, see deploy/dropins):
it is restarted only when the station moved RECEIVER_MOVE_M, far enough to matter for decoding.
"""

import time

from . import state
from .config import RUN_DIR, STATE_DIR
from .geo import distance_m

LOCATION_FILE = STATE_DIR / 'location.json'
RECEIVER_ENV = STATE_DIR / 'receiver.env'
LIVE_FILE = RUN_DIR / 'fix.json'

SAVE_MOVE_M = 50
SAVE_EVERY_S = 300
RECEIVER_MOVE_M = 20000
LIVE_EVERY_S = 1
LIVE_FRESH_S = 10
# A service that needs the GPS awake while it runs (Sensors: every packet gets the fix of its moment) says so
# with a file named after it here, touched every HOLD_EVERY_S; the GPS follower stays awake while one is fresher
# than HOLD_FRESH_S (a daemon killed without cleaning up lets go by itself). Several at once are fine, and a track
# or Live keep the GPS awake on their own besides.
HOLD_DIR = RUN_DIR / 'gps-hold'
HOLD_EVERY_S = 30
HOLD_FRESH_S = 90
FIX_MODES = {0: 'unknown', 1: 'no fix', 2: '2D', 3: '3D'}


# Both files are read on every map poll and every GPS fix: state.fresh parses them once per change.

def load() -> dict | None:
    saved = state.fresh(LOCATION_FILE)
    return dict(saved) if isinstance(saved, dict) else None  # a copy: callers may add to it


def save(lat: float, lon: float, alt: float | None, source: str, extra: dict | None = None) -> dict:
    if not (-90 <= lat <= 90 and -180 <= lon <= 180):
        raise ValueError('Latitude must be -90..90 and longitude -180..180')
    location = {'lat': lat, 'lon': lon, 'alt': alt, 'source': source, 'time': time.time(), **(extra or {})}
    state.write_json(LOCATION_FILE, location)
    return location


def _receiver(path) -> tuple[float, float] | None:
    try:
        # the line is LOCATION_OPTIONS="--lat .. --lon ..": without the quotes, or --lat is never a word of
        # its own, the position read back as unknown and every GPS fix restarted readsb
        words = path.read_text().replace('"', ' ').split()
        return float(words[words.index('--lat') + 1]), float(words[words.index('--lon') + 1])
    except (OSError, ValueError, IndexError):
        return None


def receiver() -> tuple[float, float] | None:
    """The position readsb was given (receiver.env)."""
    return state.fresh(RECEIVER_ENV, _receiver)


def receiver_stale() -> bool:
    """The station moved far from where readsb thinks it is (or readsb was never told)."""
    now, given = load(), receiver()
    if not now:
        return False
    return given is None or distance_m(now['lat'], now['lon'], *given) >= RECEIVER_MOVE_M


def write_receiver() -> None:
    now = load()
    if now:
        state.write_text(RECEIVER_ENV, f'LOCATION_OPTIONS="--lat {now["lat"]:.6f} --lon {now["lon"]:.6f}"\n')


def from_gps(fix: dict) -> dict | None:
    """Put a GPS fix on the bus. Saved only when it moved or the saved one got old; returns what was saved."""
    saved = load()
    if saved and saved.get('source') == 'gps':
        moved = distance_m(saved['lat'], saved['lon'], fix['lat'], fix['lon'])
        if moved < SAVE_MOVE_M and fix['received'] - saved['time'] < SAVE_EVERY_S:
            return None
    alt = fix.get('alt')
    return save(round(fix['lat'], 6), round(fix['lon'], 6), round(alt, 1) if alt is not None else None, 'gps',
                {'accuracy': round(fix['accuracy'], 1) if fix.get('accuracy') else None,
                 'mode': FIX_MODES.get(fix.get('mode', 0), '?')})


_live_written = 0.0


def put_live(fix: dict) -> None:
    """The GPS follower's every good fix (RAM file, thinned to one a second)."""
    global _live_written
    if fix['received'] - _live_written < LIVE_EVERY_S:
        return
    _live_written = fix['received']
    try:
        state.write_json(LIVE_FILE, {'lat': fix['lat'], 'lon': fix['lon'], 'accuracy': fix.get('accuracy'),
                                     'time': fix['received']})
    except OSError:
        pass


def hold(name: str) -> None:
    """Keep the GPS awake for the next HOLD_FRESH_S: called by the holder at its start and every HOLD_EVERY_S."""
    try:
        HOLD_DIR.mkdir(exist_ok=True)
        (HOLD_DIR / name).write_text(str(time.time()))
    except OSError:
        pass


def release(name: str) -> None:
    (HOLD_DIR / name).unlink(missing_ok=True)


def holders() -> list[str]:
    """Who holds the GPS awake now (a look at a directory in RAM, no process)."""
    now = time.time()
    try:
        return sorted(p.name for p in HOLD_DIR.iterdir() if now - p.stat().st_mtime < HOLD_FRESH_S)
    except OSError:
        return []


def live(max_age: float = LIVE_FRESH_S) -> dict | None:
    """The GPS position of right now, or None when the GPS gave none in the last max_age seconds."""
    fix = state.fresh(LIVE_FILE)
    if isinstance(fix, dict) and time.time() - fix.get('time', 0) <= max_age:
        return fix
    return None
