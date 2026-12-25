"""The Sondes store: written by hub.sondes_daemon (weather balloons, 400-406 MHz), read by the hub.

sondes.db (state dir, WAL):
- sondes: every sonde heard, by its serial number: model, frequency, when first and last heard, how many
  frames, the highest point, where it was first and last heard from. One sonde is one flight.
- frames: every frame received (a sonde sends about one a second): when, its number, where the sonde was,
  how it moved, what it measured, how strong the channel was, and where it was seen from here (distance
  over the ground, bearing, elevation above the horizon). Nothing is deleted by itself.
- state: the daemon's status (what it listens to now), read by the hub.

Only what the own antenna heard is stored: nothing from the internet (user's choice 2026-12-18).

Settings (sondes.json): `frequencies` to listen to (none to eight), `scan` (look through the whole band
for sondes on other frequencies), the tuner `gain`, and `keepSamples` (the raw samples of the moments with
a signal are kept, see hub.sondes_daemon).

Launch sites (data/sonde_sites.json, from SondeHub's list): where sondes are launched, at what hours, on
what frequencies, how high they burst and how fast they fall. A reference file, read offline.

The landing forecast (`forecast`) is computed here from the flight's own frames, offline.
"""

import json
import math
import sqlite3
import time

from . import location
from .config import PACKAGE_DIR, STATE_DIR
from .geo import bearing, distance_m
from .state import fresh, read_json, write_json

DB_PATH = STATE_DIR / 'sondes.db'
SETTINGS_FILE = STATE_DIR / 'sondes.json'
SITES_FILE = PACKAGE_DIR / 'data' / 'sonde_sites.json'   # comes with the hub
SITES_UPDATED = STATE_DIR / 'sonde_sites.json'           # brought up to date from the Settings (written by the hub)
SITES_URL = 'https://api.v2.sondehub.org/sites'
# the list is SondeHub's, under its own licence: these lines go with every copy of it (data/README.md)
SITES_CREDIT = {
    'source': f'SondeHub launch sites, {SITES_URL}',
    'attribution': 'Launch sites by SondeHub and its contributors, https://sondehub.org',
    'license': 'CC BY-SA 2.0, https://creativecommons.org/licenses/by-sa/2.0/',
    'changes': 'Shortened: only the fields the hub uses, coordinates rounded to 4 decimals',
}
SITES_MIN = 300            # an answer with fewer sites is not the list

MIN_FREQ, MAX_FREQ = 400_000_000, 406_000_000  # the meteorological aids band
MAX_FREQUENCIES = 8
DEFAULT_SETTINGS = {'frequencies': [], 'scan': True, 'gain': 40.0, 'keepSamples': False}
EARTH_RADIUS_M = 6_371_000
AIR_SECONDS = 600          # heard within this: the sonde is "in the air" for the pages
SITE_NEAR_M = 30_000       # a flight first heard this close to a launch site (over the ground) came from it
NEARBY_SITES_M = 400_000   # launch sites offered in the settings: a sonde is heard about this far at most

# The models the decoders of project RS give, as the pages name them. `detect` is the name of the type
# detector (dft_detect); a model without a decoder here is only named when it is heard.
MODELS = {
    'RS41': 'Vaisala RS41', 'DFM': 'Graw DFM', 'M10': 'Meteomodem M10', 'M20': 'Meteomodem M20',
    'IMET5': 'iMet-54', 'IMET4': 'iMet-4', 'IMET1': 'iMet-1', 'LMS6': 'Lockheed Martin LMS-6',
    'MEISEI': 'Meisei iMS-100 / RS-11G', 'MRZ': 'Meteo-Radiy MRZ', 'MTS01': 'Meteosis MTS-01',
    'RS92': 'Vaisala RS92', 'MK2LMS': 'LMS-6 (1680 MHz)', 'C34C50': 'Meteolabor C34 / C50',
    'WXR301': 'Weathex WxR-301D', 'WXRPN9': 'Weathex WxR (PN9)', 'IMET1AB': 'iMet-1-AB',
}
# The sonde type codes of SondeHub's site list (WMO table 3685) that are sure
SITE_TYPES = {'41': 'RS41', '42': 'RS41', '23': 'RS41', '24': 'RS41', '17': 'DFM', '54': 'DFM', '77': 'M10',
              '82': 'LMS6', '13': 'RS92', '14': 'RS92'}

SCHEMA = """
CREATE TABLE IF NOT EXISTS sondes (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    serial    TEXT NOT NULL UNIQUE,
    type      TEXT,
    subtype   TEXT,
    freq      INTEGER,
    first     REAL NOT NULL,
    last      REAL NOT NULL,
    frames    INTEGER NOT NULL DEFAULT 0,
    max_alt   REAL,
    max_alt_time REAL,
    first_lat REAL, first_lon REAL, first_alt REAL,
    last_lat  REAL, last_lon  REAL, last_alt  REAL
);
CREATE TABLE IF NOT EXISTS frames (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    sonde     INTEGER NOT NULL,
    time      REAL NOT NULL,
    frame     INTEGER NOT NULL,
    sonde_time TEXT,
    lat       REAL, lon REAL, alt REAL,
    vel_h     REAL, heading REAL, vel_v REAL,
    temp      REAL, humidity REAL, pressure REAL,
    batt      REAL, sats INTEGER,
    level     REAL,
    snr       REAL,
    dist      REAL, bearing REAL, elevation REAL,
    data      TEXT,
    UNIQUE (sonde, frame)
);
CREATE INDEX IF NOT EXISTS frames_time ON frames (time);
CREATE TABLE IF NOT EXISTS state (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
"""

# the frame's fields that have a column of their own; the rest of what the decoder says goes to `data`
_COLUMNS = ('frame', 'id', 'datetime', 'lat', 'lon', 'alt', 'vel_h', 'heading', 'vel_v', 'temp', 'humidity',
            'pressure', 'batt', 'sats', 'type', 'subtype')
# ...and what is the same in every frame of a decoder and tells nothing
_NOISE = ('version', 'ref_datetime', 'ref_position', 'freq', 'tx_frequency')


def connect() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH, timeout=10, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute('PRAGMA journal_mode=WAL')
    conn.execute('PRAGMA synchronous=NORMAL')
    conn.executescript(SCHEMA)
    return conn


# settings ---------------------------------------------------------------------------------------

def _frequencies(value) -> list[int]:
    if not isinstance(value, list) or len(value) > MAX_FREQUENCIES:
        raise ValueError(f'At most {MAX_FREQUENCIES} frequencies')
    result: list[int] = []
    for item in value:
        try:
            freq = int(round(float(item) / 1000)) * 1000  # sondes sit on a kHz raster
        except (TypeError, ValueError, OverflowError):
            raise ValueError('A frequency is a number in Hz')
        if not MIN_FREQ <= freq <= MAX_FREQ:
            raise ValueError(f'Sondes transmit between {MIN_FREQ / 1e6:g} and {MAX_FREQ / 1e6:g} MHz')
        if freq not in result:
            result.append(freq)
    return result


def settings() -> dict:
    saved = read_json(SETTINGS_FILE)
    if not isinstance(saved, dict):
        saved = {}
    result = {**DEFAULT_SETTINGS, **{k: v for k, v in saved.items() if k in DEFAULT_SETTINGS}}
    try:
        result['frequencies'] = _frequencies(result['frequencies'])
    except ValueError:
        result['frequencies'] = []
    result['scan'] = bool(result['scan'])
    result['keepSamples'] = bool(result['keepSamples'])
    gain = result['gain']
    result['gain'] = float(gain) if isinstance(gain, (int, float)) and 0 <= gain <= 50 else DEFAULT_SETTINGS['gain']
    if not result['frequencies']:
        result['scan'] = True  # nothing to listen to otherwise
    return result


def save_settings(patch: dict) -> dict:
    current = settings()
    if 'frequencies' in patch:
        current['frequencies'] = _frequencies(patch['frequencies'])
    if 'scan' in patch:
        current['scan'] = bool(patch['scan'])
    if 'keepSamples' in patch:
        current['keepSamples'] = bool(patch['keepSamples'])
    if 'gain' in patch:
        gain = patch['gain']
        if not isinstance(gain, (int, float)) or not 0 <= gain <= 50:
            raise ValueError('The gain is 0 to 50 dB')
        current['gain'] = float(gain)
    if not current['frequencies'] and not current['scan']:
        raise ValueError('Pick a frequency or switch the band search on')
    write_json(SETTINGS_FILE, current)
    return current


def get_state(conn: sqlite3.Connection, key: str) -> dict | None:
    row = conn.execute('SELECT value FROM state WHERE key = ?', (key,)).fetchone()
    return json.loads(row['value']) if row else None


def set_state(conn: sqlite3.Connection, key: str, value: dict) -> None:
    conn.execute('INSERT OR REPLACE INTO state (key, value) VALUES (?, ?)', (key, json.dumps(value)))


# launch sites -----------------------------------------------------------------------------------

def _load_sites(path) -> dict:
    try:
        data = json.loads(path.read_text())
        return {'sites': data['sites'], 'updated': data.get('updated')}
    except (OSError, ValueError, KeyError, TypeError):
        return {'sites': [], 'updated': None}


def _site_list() -> dict:
    """The list brought up to date on this device, else the one that came with the hub."""
    own = fresh(SITES_UPDATED, _load_sites)
    return own if own and own['sites'] else (fresh(SITES_FILE, _load_sites) or {'sites': [], 'updated': None})


def sites() -> list[dict]:
    return _site_list()['sites']


def sites_info() -> dict:
    """How many launch sites the list has and when it was fetched from SondeHub (unix seconds)."""
    data = _site_list()
    return {'total': len(data['sites']), 'updated': data['updated']}


def compact_sites(raw: dict) -> list[dict]:
    """SondeHub's site list (station id -> record) as the hub keeps it: only what the pages and the forecast use."""
    out = []
    for key, s in raw.items():
        try:
            lon, lat = float(s['position'][0]), float(s['position'][1])
            if not (-90 <= lat <= 90 and -180 <= lon <= 180):
                continue
            types = []
            for t in s.get('rs_types') or []:
                # a model alone, [model] or [model, MHz]
                code, freq = (t[0], t[1] if len(t) > 1 else None) if isinstance(t, list) else (t, None)
                try:
                    freq = round(float(freq), 3) if freq not in (None, '') else None
                except (TypeError, ValueError):
                    freq = None
                types.append([str(code), freq])
            site = {'id': str(s.get('station', key)), 'name': str(s['station_name']), 'lat': round(lat, 4), 'lon': round(lon, 4),
                    'alt': s.get('alt'), 'types': types}
            # "0:12:00" = day : hour : minute of the launch, UTC
            hours = sorted({int(t.split(':')[1]) for t in s.get('times') or [] if t.count(':') == 2})
            if hours:
                site['hours'] = hours
            for name, source in (('burst', 'burst_altitude'), ('ascent', 'ascent_rate'), ('descent', 'descent_rate')):
                if isinstance(s.get(source), (int, float)):
                    site[name] = s[source]
            out.append(site)
        except (KeyError, TypeError, ValueError, IndexError, AttributeError):
            continue  # one odd record must not lose the list
    return sorted(out, key=lambda site: site['id'])


def save_sites(raw: dict) -> dict:
    """Keep a list just fetched from SondeHub. ValueError when it does not look like the list."""
    found = compact_sites(raw) if isinstance(raw, dict) else []
    if len(found) < SITES_MIN:
        raise ValueError(f'SondeHub answered with {len(found)} launch sites: not the list, the old one is kept')
    write_json(SITES_UPDATED, {**SITES_CREDIT, 'updated': int(time.time()), 'sites': found})
    return sites_info()


def site_view(site: dict, lat: float | None = None, lon: float | None = None) -> dict:
    """A launch site for the pages: its models by name, its frequencies in Hz, and how far it is from a point."""
    models, freqs = [], []
    for code, freq in site.get('types', []):
        model = SITE_TYPES.get(code)
        if model and model not in models:
            models.append(model)
        if freq and MIN_FREQ <= freq * 1e6 <= MAX_FREQ and int(round(freq * 1e6)) not in freqs:
            freqs.append(int(round(freq * 1e6)))
    view = {'id': site['id'], 'name': site['name'], 'lat': site['lat'], 'lon': site['lon'], 'alt': site.get('alt'),
            'models': models, 'frequencies': freqs, 'hours': site.get('hours', []), 'burst': site.get('burst'),
            'ascent': site.get('ascent'), 'descent': site.get('descent')}
    if lat is not None and lon is not None:
        view['dist'] = round(distance_m(lat, lon, site['lat'], site['lon']))
        view['bearing'] = round(bearing(lat, lon, site['lat'], site['lon']))
    return view


def nearest_site(lat: float, lon: float, within_m: float) -> dict | None:
    best, best_d = None, within_m
    box = within_m / 111_000 + 0.01  # degrees of latitude: a cheap first cut
    for site in sites():
        if abs(site['lat'] - lat) > box:
            continue
        d = distance_m(lat, lon, site['lat'], site['lon'])
        if d <= best_d:
            best, best_d = site, d
    return site_view(best, lat, lon) if best else None


def nearby_sites(lat: float, lon: float, within_m: float = NEARBY_SITES_M, limit: int = 12) -> list[dict]:
    box = within_m / 111_000 + 0.01
    found = [site_view(s, lat, lon) for s in sites() if abs(s['lat'] - lat) <= box]
    return sorted((s for s in found if s['dist'] <= within_m), key=lambda s: s['dist'])[:limit]


def launch_site(row) -> dict | None:
    """Where a flight was launched: the site next to where it was first heard, when that was low enough to
    be sure, else the site its path leads back to is not guessed."""
    if row['first_lat'] is None:
        return None
    # a sonde climbs about 5 m/s and drifts with the wind: 3 km up it is still within SITE_NEAR_M of its site
    reach = SITE_NEAR_M if (row['first_alt'] or 0) < 5000 else SITE_NEAR_M * 3
    return nearest_site(row['first_lat'], row['first_lon'], reach)


# frames -----------------------------------------------------------------------------------------

def seen_from(here: dict | None, lat: float, lon: float, alt: float) -> tuple[float, float, float] | None:
    """Where a sonde is seen from the station: distance over the ground (m), bearing and elevation above the
    horizon (degrees, negative = below it). The Earth is a sphere here: over 300 km that is within a degree."""
    if not here:
        return None
    ground = distance_m(here['lat'], here['lon'], lat, lon)
    own = EARTH_RADIUS_M + (here.get('alt') or 0)
    arc = ground / EARTH_RADIUS_M
    up = (EARTH_RADIUS_M + alt) * math.cos(arc) - own
    along = (EARTH_RADIUS_M + alt) * math.sin(arc)
    return ground, bearing(here['lat'], here['lon'], lat, lon), math.degrees(math.atan2(up, along))


def station() -> dict | None:
    """Where the station is: the GPS fix of right now, else the last known position."""
    saved = location.load()
    live = location.live()
    if live and live.get('alt') is None and saved and saved.get('alt') is not None:
        # the fix of right now carries no height: the saved one is nearer the truth than the sea
        return {**live, 'alt': saved['alt']}
    return live or saved


def valid(event: dict) -> bool:
    """A frame with a serial, a number and a place on the Earth. The decoder's checksums passed already."""
    try:
        return bool(event['id']) and int(event['frame']) >= 0 and -90 <= event['lat'] <= 90 \
            and -180 <= event['lon'] <= 180 and -1000 <= event['alt'] <= 60000 \
            and not (event['lat'] == 0 and event['lon'] == 0)
    except (KeyError, TypeError, ValueError):
        return False


def store(conn: sqlite3.Connection, event: dict, at: float, freq: int, level: float | None, snr: float | None) -> int | None:
    """One frame as the decoder gave it. Returns the sonde's row id, None when this frame is stored already."""
    lat, lon, alt = event['lat'], event['lon'], event['alt']
    # not an upsert: with AUTOINCREMENT every frame of a known sonde would use up an id, and flights are numbered by it
    known = conn.execute('SELECT id FROM sondes WHERE serial = ?', (str(event['id']),)).fetchone()
    if known:
        sonde = known['id']
    else:
        sonde = conn.execute(
            """INSERT INTO sondes (serial, type, subtype, freq, first, last, first_lat, first_lon, first_alt)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (str(event['id']), event.get('type'), event.get('subtype'), freq, at, at, lat, lon, alt)).lastrowid
    seen = seen_from(station(), lat, lon, alt)
    rest = {k: v for k, v in event.items() if k not in _COLUMNS and k not in _NOISE}
    added = conn.execute(
        """INSERT OR IGNORE INTO frames (sonde, time, frame, sonde_time, lat, lon, alt, vel_h, heading, vel_v,
               temp, humidity, pressure, batt, sats, level, snr, dist, bearing, elevation, data)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        (sonde, at, int(event['frame']), event.get('datetime'), lat, lon, alt, event.get('vel_h'),
         event.get('heading'), event.get('vel_v'), event.get('temp'), event.get('humidity'), event.get('pressure'),
         event.get('batt'), event.get('sats'), level, snr, *(seen or (None, None, None)),
         json.dumps(rest) if rest else None)).rowcount
    if not added:
        return None  # and the flight is left as it was: a frame told twice is not "heard again"
    conn.execute(
        """UPDATE sondes SET frames = frames + 1, last = MAX(last, ?), freq = ?, subtype = COALESCE(?, subtype),
               last_lat = ?, last_lon = ?, last_alt = ?,
               max_alt_time = CASE WHEN max_alt IS NULL OR ? > max_alt THEN ? ELSE max_alt_time END,
               max_alt = CASE WHEN max_alt IS NULL OR ? > max_alt THEN ? ELSE max_alt END
           WHERE id = ?""",
        (at, freq, event.get('subtype'), lat, lon, alt, alt, at, alt, alt, sonde))
    return sonde


def forget(conn: sqlite3.Connection, sonde: int) -> None:
    conn.execute('DELETE FROM frames WHERE sonde = ?', (sonde,))
    conn.execute('DELETE FROM sondes WHERE id = ?', (sonde,))


# what a flight is doing -------------------------------------------------------------------------

BURST_DROP_M = 300  # this far under its highest point a sonde is falling, not bobbing


def phase(row, now: float | None = None) -> str:
    """ascent, descent, or lost (not heard for AIR_SECONDS: landed, or behind the horizon)."""
    now = time.time() if now is None else now
    if now - row['last'] > AIR_SECONDS:
        return 'lost'
    if row['max_alt'] is not None and row['last_alt'] is not None and row['max_alt'] - row['last_alt'] > BURST_DROP_M:
        return 'descent'
    return 'ascent'


BURST_GAP_SECONDS = 20  # the frames on both sides of the top are this close: the burst itself was heard


def burst(frames: list) -> dict | None:
    """Where a sonde burst: for one heard rising and then falling (rows with time, alt, vel_v, oldest first),
    else None. The highest frame is the burst only when the frames around it are close. A weak signal drops
    out for minutes, and then the sonde went on up unheard: the climb before the pause and the fall after it
    meet higher (the first real flight: heard to 31.0 km, burst at 33.3 km; this gives 33.4). `heard` says
    which of the two it is."""
    frames = [f for f in frames if f['alt'] is not None]
    if len(frames) < 3:
        return None
    top = max(range(len(frames)), key=lambda i: frames[i]['alt'])
    high = frames[top]
    if high['alt'] - frames[-1]['alt'] <= BURST_DROP_M or high['alt'] - frames[0]['alt'] <= BURST_DROP_M:
        return None
    after = frames[top + 1]
    pause = after['time'] - high['time']
    heard = {'alt': high['alt'], 'time': high['time'], 'heard': True}
    if pause <= BURST_GAP_SECONDS:
        return heard
    climb = _median([f['vel_v'] for f in frames[max(0, top - 59):top + 1] if f['vel_v'] is not None and f['vel_v'] > 0.5])
    fall = _median([-f['vel_v'] / math.exp(max(f['alt'], 0) / (2 * SCALE_HEIGHT_M))
                    for f in frames[top + 1:top + 31] if f['vel_v'] is not None and f['vel_v'] < -1])
    if not climb or not fall:
        return heard

    def seconds(alt: float) -> float:
        """Up to `alt` at the climb rate, then down to the first frame after the pause (see `_fall`)."""
        down = 2 * SCALE_HEIGHT_M / fall * (math.exp(-after['alt'] / (2 * SCALE_HEIGHT_M)) - math.exp(-alt / (2 * SCALE_HEIGHT_M)))
        return (alt - high['alt']) / climb + down

    low, up = high['alt'], high['alt'] + climb * pause
    if seconds(low) >= pause:
        return heard  # it fell slower than that: no room for a higher top
    for _ in range(40):
        middle = (low + up) / 2
        low, up = (middle, up) if seconds(middle) < pause else (low, middle)
    return {'alt': round(low), 'time': high['time'] + (low - high['alt']) / climb, 'heard': False}


# the landing forecast ---------------------------------------------------------------------------

LAYER_M = 250              # the wind is kept per layer this thick
SCALE_HEIGHT_M = 7200      # the air thins e times per this much height
DEFAULT_BURST_M = 30000
DEFAULT_ASCENT = 5.0       # m/s
DEFAULT_DESCENT = 6.0      # m/s at sea level, under a parachute
GROUND_WIND = 0.5          # under the lowest layer measured the wind weakens to this part of it at the ground


def _fall(alt: float, at_sea_level: float) -> float:
    """How fast a sonde falls at a height: the thinner the air, the faster (drag ~ density x speed squared)."""
    return at_sea_level * math.exp(max(alt, 0) / (2 * SCALE_HEIGHT_M))


def _median(values: list[float]) -> float | None:
    values = sorted(values)
    return values[len(values) // 2] if values else None


def forecast(frames: list, site: dict | None = None) -> dict | None:
    """Where a sonde comes down, from its own frames (rows with time, lat, lon, alt, vel_h, heading, vel_v,
    oldest first). The wind of every layer is what the sonde itself drifted with there, on the way up or down;
    above the highest point reached the top layer's wind is taken, under the lowest the bottom layer's,
    weakening to GROUND_WIND of it at the ground (a sonde first heard kilometres up: the wind near the
    ground is nearly always the weaker one).

    Checked on the first real flight (2026-12-19, against where SondeHub saw it come down): 1 to 2 km off
    once it was falling, under 1 km at the burst. While it rises the winds above it are not known: 10 km off
    from 25 km up, tens of km from below 20 km (the jet stream's wind taken for the whole stratosphere).

    Rising: it goes on to the height where the site's sondes burst (DEFAULT_BURST_M when not known) at its
    own climb rate, then falls. Falling: from where it is, at its own rate scaled by the air's density.
    Lands at the launch site's height (sea level when not known): no terrain here.
    """
    frames = [f for f in frames if f['lat'] is not None and f['alt'] is not None]
    if len(frames) < 5:
        return None
    layers: dict[int, list[float]] = {}  # layer -> [east sum, north sum, count]
    for f in frames:
        if f['vel_h'] is None or f['heading'] is None:
            continue
        cell = layers.setdefault(int(f['alt'] // LAYER_M), [0.0, 0.0, 0])
        cell[0] += f['vel_h'] * math.sin(math.radians(f['heading']))
        cell[1] += f['vel_h'] * math.cos(math.radians(f['heading']))
        cell[2] += 1
    if not layers:
        return None
    known = sorted(layers)

    ground = float((site or {}).get('alt') or 0)
    lowest = known[0] * LAYER_M

    def wind(alt: float) -> tuple[float, float]:
        layer = int(alt // LAYER_M)
        part = 1.0
        if layer < known[0] and lowest > ground:
            part = GROUND_WIND + (1 - GROUND_WIND) * max(alt - ground, 0) / (lowest - ground)
        if layer not in layers:
            # the nearest layer that was measured
            layer = min(known, key=lambda k: abs(k - layer))
        east, north, count = layers[layer]
        return east / count * part, north / count * part

    last = frames[-1]
    top = max(f['alt'] for f in frames)
    falling = top - last['alt'] > BURST_DROP_M
    recent = [f for f in frames[-60:] if f['vel_v'] is not None]
    east = north = seconds = 0.0
    alt = last['alt']
    if falling:
        burst = top
        rate = _median([-f['vel_v'] / math.exp(max(f['alt'], 0) / (2 * SCALE_HEIGHT_M)) for f in recent if f['vel_v'] < -1])
        # the first seconds after the burst it tumbles faster than it will under the parachute
        sea_level = min(max(rate, 2.0), 30.0) if rate else (site or {}).get('descent') or DEFAULT_DESCENT
    else:
        burst = max((site or {}).get('burst') or DEFAULT_BURST_M, alt + LAYER_M)
        climb = _median([f['vel_v'] for f in recent if f['vel_v'] > 0.5]) or (site or {}).get('ascent') or DEFAULT_ASCENT
        climb = min(max(climb, 1.0), 15.0)
        sea_level = (site or {}).get('descent') or DEFAULT_DESCENT
        while alt < burst:
            step = min(LAYER_M - alt % LAYER_M, burst - alt)
            e, n = wind(alt + step / 2)
            east, north, seconds = east + e * step / climb, north + n * step / climb, seconds + step / climb
            alt += step
    while alt > ground:
        step = min(alt % LAYER_M or LAYER_M, alt - ground)
        rate = _fall(alt - step / 2, sea_level)
        e, n = wind(alt - step / 2)
        east, north, seconds = east + e * step / rate, north + n * step / rate, seconds + step / rate
        alt -= step
    lat = last['lat'] + math.degrees(north / EARTH_RADIUS_M)
    lon = last['lon'] + math.degrees(east / (EARTH_RADIUS_M * max(math.cos(math.radians(last['lat'])), 0.01)))
    return {'lat': round(lat, 5), 'lon': round(lon, 5), 'alt': ground, 'time': last['time'] + seconds,
            'from': last['time'], 'falling': falling, 'burst': round(burst), 'rate': round(sea_level, 1)}


def _selftest() -> None:
    raw = {'72493': {'station_name': 'Oakland (United States)', 'station': '72493', 'position': [-122.2236, 37.7444], 'alt': 1,
                     'rs_types': [['41', '404.0']], 'times': ['0:00:00', '0:12:00'], 'burst_altitude': 33800, 'ascent_rate': 6.1,
                     'descent_rate': 12.7},
           '-10': {'station_name': 'Karlskoga (Sweden)', 'station': '-10', 'position': [14.62458, 59.32765], 'alt': 163, 'rs_types': ['41']},
           '-33': {'station_name': 'Lohtaja (Finland)', 'station': '-33', 'position': [23.386039, 64.055581], 'alt': 5, 'rs_types': [['41']]},
           'bad': {'station_name': 'No place'}}
    assert compact_sites(raw) == [
        {'id': '-10', 'name': 'Karlskoga (Sweden)', 'lat': 59.3276, 'lon': 14.6246, 'alt': 163, 'types': [['41', None]]},
        {'id': '-33', 'name': 'Lohtaja (Finland)', 'lat': 64.0556, 'lon': 23.386, 'alt': 5, 'types': [['41', None]]},
        {'id': '72493', 'name': 'Oakland (United States)', 'lat': 37.7444, 'lon': -122.2236, 'alt': 1, 'types': [['41', 404.0]],
         'hours': [0, 12], 'burst': 33800, 'ascent': 6.1, 'descent': 12.7}], compact_sites(raw)
    conn = sqlite3.connect(':memory:')
    conn.row_factory = sqlite3.Row
    conn.executescript(SCHEMA)
    frame = {'type': 'RS41', 'frame': 100, 'id': 'Y1234567', 'datetime': '2026-12-18T23:10:00.000Z', 'lat': 37.7,
             'lon': -122.2, 'alt': 1000.0, 'vel_h': 5.0, 'heading': 90.0, 'vel_v': 5.1, 'sats': 9, 'bt': 65535,
             'batt': 2.9, 'temp': 10.5, 'humidity': 60.0, 'subtype': 'RS41-SG', 'version': 'x'}
    assert valid(frame) and not valid({**frame, 'lat': 91}) and not valid({'frame': 1}) and not valid({**frame, 'lat': 0, 'lon': 0})
    first = store(conn, frame, 1000.0, 404_000_000, -40.0, 12.0)
    assert first is not None
    assert store(conn, frame, 1001.0, 404_000_000, -40.0, 12.0) is None, 'the same frame twice'
    assert store(conn, {**frame, 'frame': 101, 'alt': 1005.0}, 1001.0, 404_000_000, -41.0, 11.0) == first
    assert store(conn, {**frame, 'frame': 102, 'alt': 900.0}, 1002.0, 404_000_000, None, None) == first
    row = conn.execute('SELECT * FROM sondes').fetchone()
    assert (row['frames'], row['max_alt'], row['max_alt_time'], row['last_alt'], row['first_alt']) == (3, 1005.0, 1001.0, 900.0, 1000.0)
    assert json.loads(conn.execute('SELECT data FROM frames').fetchone()['data']) == {'bt': 65535}
    assert phase(row, 1010.0) == 'ascent' and phase(row, 1002.0 + AIR_SECONDS + 1) == 'lost'
    assert phase({'last': 1000.0, 'max_alt': 30000.0, 'last_alt': 20000.0}, 1010.0) == 'descent'
    # straight above: 90 degrees; a sonde at the station's height 100 km away is under the horizon
    here = {'lat': 37.0, 'lon': -122.0, 'alt': 0}
    assert abs(seen_from(here, 37.0, -122.0, 20000)[2] - 90) < 0.01
    ground, direction, elevation = seen_from(here, 37.0 + 100 / 111.195, -122.0, 0)
    assert abs(ground - 100_000) < 200 and direction < 0.01 and -0.5 < elevation < -0.4, (ground, direction, elevation)
    assert seen_from(None, 37, -122, 0) is None

    # settings: a kHz raster, the band, never "nothing to do"
    assert _frequencies([404_000_400, '403000000', 404_000_000]) == [404_000_000, 403_000_000]
    for bad in ([399_000_000], [1] * 9, ['x']):
        try:
            _frequencies(bad)
            raise AssertionError(bad)
        except ValueError:
            pass

    # launch sites: Oakland is in the list with its frequency, and a flight first heard over it is its own
    oakland = nearest_site(37.75, -122.22, SITE_NEAR_M)
    assert oakland and oakland['id'] == '72493' and oakland['frequencies'] == [404_000_000] and oakland['models'] == ['RS41'], oakland
    assert nearest_site(0.0, -150.0, SITE_NEAR_M) is None
    assert nearby_sites(37.7, -121.9)[0]['id'] == '72493'
    assert launch_site({'first_lat': 37.75, 'first_lon': -122.22, 'first_alt': 800.0})['id'] == '72493'
    assert launch_site({'first_lat': None, 'first_lon': None, 'first_alt': None}) is None

    # forecast. A wind of 10 m/s to the east at every height, a climb of 5 m/s from 1 km, burst at 30 km:
    # 5800 s up, then down from 30 km at 6 m/s (sea level) scaled by the density: 1 / 6 * integral of
    # exp(-h / 2H) dh = 2H / 6 * (1 - exp(-30000 / 2H)) = 2101 s. In all 7901 s = 79 km east.
    climb = [{'time': 1000.0 + i, 'lat': 37.0, 'lon': -122.0 + i * 1e-5, 'alt': 1000.0 + 5 * i, 'vel_h': 10.0,
              'heading': 90.0, 'vel_v': 5.0} for i in range(200)]
    f = forecast(climb, {'burst': 30000})
    travelled = distance_m(climb[-1]['lat'], climb[-1]['lon'], f['lat'], f['lon'])
    seconds = (30000 - climb[-1]['alt']) / 5 + 2 * SCALE_HEIGHT_M / 6 * (1 - math.exp(-30000 / (2 * SCALE_HEIGHT_M)))
    assert not f['falling'] and abs(f['time'] - climb[-1]['time'] - seconds) < 30, (f, seconds)
    assert abs(travelled - 10 * seconds) < 500 and abs(f['lat'] - 37.0) < 1e-3 and f['lon'] > -122.0, (travelled, f)
    # falling from 20 km at 12 m/s there = 3 m/s at sea level; the wind was measured only below 2 km (to the north)
    fall = [{'time': 0.0 + i, 'lat': 37.0, 'lon': -122.0, 'alt': 500.0 + 5 * i, 'vel_h': 4.0, 'heading': 0.0, 'vel_v': 5.0}
            for i in range(300)]
    fall += [{'time': 5000.0 + i, 'lat': 37.5, 'lon': -122.0, 'alt': 20000.0 - 12 * i, 'vel_h': None, 'heading': None,
              'vel_v': -12.0 * math.exp(-12 * i / (2 * SCALE_HEIGHT_M))} for i in range(40)]
    f = forecast(fall)
    assert f['falling'] and 2.8 < f['rate'] < 3.2 and f['lat'] > 37.5 and abs(f['lon'] + 122.0) < 1e-6, f
    assert forecast(climb[:3]) is None

    # the burst. Heard all the way: the highest frame. Not heard for 400 s around the top (up at 6 m/s from
    # 30 km, down from 30 km at 10 m/s of sea level = 80 m/s there): it went on to about 32.2 km
    up = [{'time': float(i), 'alt': 20000.0 + 6 * i, 'vel_v': 6.0} for i in range(0, 1667)]
    down = [{'time': 1667.0 + i, 'alt': 30000.0 - 80 * i, 'vel_v': -80.0} for i in range(1, 30)]
    assert burst(up + down) == {'alt': up[-1]['alt'], 'time': 1666.0, 'heard': True}
    assert burst(up) is None and burst(down) is None, 'only rising, only falling'
    late = [{**f, 'time': f['time'] + 400} for f in down]
    guess = burst(up + late)
    assert not guess['heard'] and 32000 < guess['alt'] < 32400 and 2000 < guess['time'] < 2060, guess
    print('sondesdb: ok')


if __name__ == '__main__':
    _selftest()
