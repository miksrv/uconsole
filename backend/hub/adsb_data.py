"""Reference data of the ADS-B page, used by the hub.

Offline (downloaded once from the Settings tab, then used without internet):
- aircraft: registration, type, owner of ~600 000 airframes by ICAO address (tar1090-db, from the
  Mictronics database), with the military / interesting / privacy flags.
- airports: every airport, its runways and radio frequencies (OurAirports, public domain).
- countries: the country of an ICAO address block (ICAO Annex 10, data/icao_ranges.json, in the repo).

Online (only when there is internet and the setting is on; answers are cached):
- route of a callsign, aircraft facts: adsbdb.com.
The photo of an airframe (planespotters.net) is asked by the browser, not here: their API wants a contact
URL or e-mail in the User-Agent of a server, and the hub has none to give.
"""

import asyncio
import bisect
import csv
import gzip
import json
import logging
import re
import sqlite3
import time
from pathlib import Path

from . import adsbdb
from .sqlutil import like as _like
from .state import read_json, write_json

DATA_DIR = adsbdb.STATE_DIR / 'adsb'
AIRCRAFT_DB = DATA_DIR / 'aircraft.db'
AIRPORTS_DB = DATA_DIR / 'airports.db'
ONLINE_DB = adsbdb.STATE_DIR / 'adsb-online.db'
RANGES_FILE = Path(__file__).resolve().parent / 'data' / 'icao_ranges.json'
USER_AGENT = 'uconsole-hub/1.0'

SOURCES = {
    'aircraft': {
        'title': 'Aircraft database',
        'note': 'Registration, type and owner by ICAO address (tar1090-db, Mictronics). About 9 MB to download.',
        'urls': {'aircraft': 'https://raw.githubusercontent.com/wiedehopf/tar1090-db/csv/aircraft.csv.gz'},
        'path': AIRCRAFT_DB,
    },
    'airports': {
        'title': 'Airports',
        'note': 'Airports, runways and radio frequencies of the world (OurAirports). About 18 MB to download.',
        'urls': {
            'airports': 'https://davidmegginson.github.io/ourairports-data/airports.csv',
            'runways': 'https://davidmegginson.github.io/ourairports-data/runways.csv',
            'frequencies': 'https://davidmegginson.github.io/ourairports-data/airport-frequencies.csv',
        },
        'path': AIRPORTS_DB,
    },
}

AIRCRAFT_URL = 'https://api.adsbdb.com/v0/aircraft/{hex}'
ROUTE_URL = 'https://api.adsbdb.com/v0/callsign/{callsign}'
CACHE_SECONDS = {'info': 7 * 86400, 'route': 86400}
MISS_SECONDS = 86400       # "nothing known" is asked again after a day

log = logging.getLogger('adsb')


# countries ------------------------------------------------------------------------------------

_ranges: list | None = None
_starts: list[int] = []


def country(hex_id: str) -> dict | None:
    global _ranges, _starts
    if _ranges is None:
        try:
            _ranges = json.loads(RANGES_FILE.read_text())
        except (OSError, ValueError):
            _ranges = []
        _starts = [r[0] for r in _ranges]
    try:
        value = int(hex_id.lstrip('~'), 16)
    except ValueError:
        return None
    if hex_id.startswith('~'):
        return None
    i = bisect.bisect_right(_starts, value) - 1
    if i >= 0 and _ranges[i][0] <= value <= _ranges[i][1]:
        return {'name': _ranges[i][2], 'code': _ranges[i][3]}
    return None


# the offline aircraft database ----------------------------------------------------------------

_lookup_cache: dict[str, dict | None] = {}
_aircraft_conn: sqlite3.Connection | None = None
_aircraft_mtime = 0.0


def _aircraft_db() -> sqlite3.Connection | None:
    global _aircraft_conn, _aircraft_mtime
    try:
        mtime = AIRCRAFT_DB.stat().st_mtime
    except OSError:
        return None
    if _aircraft_conn is None or mtime != _aircraft_mtime:
        if _aircraft_conn is not None:
            _aircraft_conn.close()
        _aircraft_conn = sqlite3.connect(f'file:{AIRCRAFT_DB}?mode=ro', uri=True, check_same_thread=False)
        _aircraft_conn.row_factory = sqlite3.Row
        _aircraft_mtime = mtime
        _lookup_cache.clear()
    return _aircraft_conn


def _flags(value: str | None) -> dict:
    value = value or ''
    return {'military': value[:1] == '1', 'interesting': value[1:2] == '1', 'pia': value[2:3] == '1', 'ladd': value[3:4] == '1'}


def lookup(hexes: list[str]) -> dict[str, dict]:
    """Registration, type, description, owner, year and flags of each address found offline."""
    db = _aircraft_db()
    out: dict[str, dict] = {}
    missing = []
    for h in hexes:
        if h in _lookup_cache:
            if _lookup_cache[h]:
                out[h] = _lookup_cache[h]
        else:
            missing.append(h)
    if db is None or not missing:
        return out
    if len(_lookup_cache) > 20000:
        _lookup_cache.clear()
    for start in range(0, len(missing), 500):
        chunk = missing[start:start + 500]
        found = {}
        for r in db.execute(f"SELECT * FROM aircraft WHERE hex IN ({','.join('?' * len(chunk))})", chunk):
            found[r['hex']] = {'reg': r['reg'] or None, 'type': r['type'] or None, 'desc': r['desc'] or None,
                               'owner': r['owner'] or None, 'year': r['year'] or None, **_flags(r['flags'])}
        for h in chunk:
            _lookup_cache[h] = found.get(h)
            if h in found:
                out[h] = found[h]
    return out


def search_hexes(text: str, heard: list[str], limit: int = 400) -> list[str]:
    """Which of the `heard` aircraft have `text` in the registration, type, description or owner. Not a search of
    the whole register: \"boeing\" is tens of thousands there, and the first of them were never heard here."""
    db = _aircraft_db()
    text = text.strip()
    if db is None or len(text) < 2:
        return []
    like = _like(text)
    found: list[str] = []
    for start in range(0, len(heard), 500):
        chunk = heard[start:start + 500]
        rows = db.execute(f"SELECT hex FROM aircraft WHERE hex IN ({','.join('?' * len(chunk))}) AND (reg LIKE ? ESCAPE '\\' "
                          "OR type = ? COLLATE NOCASE OR desc LIKE ? ESCAPE '\\' OR owner LIKE ? ESCAPE '\\')",
                          (*chunk, like, text, like, like))
        found += [r[0] for r in rows]
        if len(found) >= limit:
            break
    return found[:limit]


# airports -------------------------------------------------------------------------------------

_airports_conn: sqlite3.Connection | None = None
_airports_mtime = 0.0

AIRPORT_TYPES = ('large_airport', 'medium_airport', 'small_airport', 'heliport', 'seaplane_base', 'balloonport')


def _airports_db() -> sqlite3.Connection | None:
    global _airports_conn, _airports_mtime
    try:
        mtime = AIRPORTS_DB.stat().st_mtime
    except OSError:
        return None
    if _airports_conn is None or mtime != _airports_mtime:
        if _airports_conn is not None:
            _airports_conn.close()
        _airports_conn = sqlite3.connect(f'file:{AIRPORTS_DB}?mode=ro', uri=True, check_same_thread=False)
        _airports_conn.row_factory = sqlite3.Row
        _airports_mtime = mtime
    return _airports_conn


def airports(bbox: list[float], types: list[str], limit: int = 1500) -> dict:
    db = _airports_db()
    if db is None:
        return {'airports': [], 'runways': [], 'available': False}
    west, south, east, north = bbox
    lon_clause = 'lon BETWEEN ? AND ?' if west <= east else '(lon >= ? OR lon <= ?)'
    types = [t for t in types if t in AIRPORT_TYPES] or ['large_airport', 'medium_airport']
    rows = db.execute(
        f"SELECT ident, type, name, lat, lon, elev, iata, icao, city, country, scheduled FROM airports "
        f"WHERE lat BETWEEN ? AND ? AND {lon_clause} AND type IN ({','.join('?' * len(types))}) "
        f"ORDER BY CASE type WHEN 'large_airport' THEN 0 WHEN 'medium_airport' THEN 1 ELSE 2 END LIMIT ?",
        (south, north, west, east, *types, limit))
    found = [dict(r) for r in rows]
    runways = []
    # runways only for a view small enough to see them
    if found and (north - south) < 1.5:
        idents = [a['ident'] for a in found]
        for r in db.execute(f"SELECT airport, le_lat, le_lon, he_lat, he_lon, le_ident, he_ident, length, surface FROM runways "
                            f"WHERE airport IN ({','.join('?' * len(idents))}) AND le_lat IS NOT NULL AND he_lat IS NOT NULL "
                            f"AND closed = 0", idents):
            runways.append(dict(r))
    return {'airports': found, 'runways': runways, 'available': True}


def airport(ident: str) -> dict | None:
    db = _airports_db()
    if db is None:
        return None
    row = db.execute('SELECT * FROM airports WHERE ident = ? OR icao = ? OR iata = ? LIMIT 1', (ident, ident, ident)).fetchone()
    if not row:
        return None
    result = dict(row)
    result['frequencies'] = [dict(r) for r in db.execute(
        'SELECT type, description, mhz FROM frequencies WHERE airport = ? ORDER BY mhz', (row['ident'],))]
    result['runways'] = [dict(r) for r in db.execute(
        'SELECT le_ident, he_ident, length, width, surface, lighted, closed FROM runways WHERE airport = ? ORDER BY length DESC',
        (row['ident'],))]
    return result


# downloads ------------------------------------------------------------------------------------

def _float(value: str):
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def _int(value: str):
    try:
        return int(float(value))
    except (TypeError, ValueError):
        return None


def _import_aircraft(files: dict[str, Path], target: Path) -> int:
    db = sqlite3.connect(target)
    db.executescript('CREATE TABLE aircraft (hex TEXT PRIMARY KEY, reg TEXT, type TEXT, flags TEXT, desc TEXT, year TEXT, owner TEXT) '
                     'WITHOUT ROWID; CREATE INDEX aircraft_reg ON aircraft (reg);')
    count = 0
    with gzip.open(files['aircraft'], 'rt', encoding='utf-8', errors='replace') as f:
        batch = []
        for line in f:
            parts = line.rstrip('\n').split(';')
            if len(parts) < 7 or len(parts[0]) != 6:
                continue
            batch.append((parts[0].lower(), parts[1], parts[2], parts[3], parts[4], parts[5], parts[6]))
            if len(batch) >= 5000:
                db.executemany('INSERT OR REPLACE INTO aircraft VALUES (?, ?, ?, ?, ?, ?, ?)', batch)
                count += len(batch)
                batch = []
        db.executemany('INSERT OR REPLACE INTO aircraft VALUES (?, ?, ?, ?, ?, ?, ?)', batch)
        count += len(batch)
    db.commit()
    db.close()
    return count


def _import_airports(files: dict[str, Path], target: Path) -> int:
    db = sqlite3.connect(target)
    db.executescript("""
        CREATE TABLE airports (ident TEXT PRIMARY KEY, type TEXT, name TEXT, lat REAL, lon REAL, elev INTEGER, country TEXT,
                               region TEXT, city TEXT, scheduled INTEGER, icao TEXT, iata TEXT, gps TEXT, wiki TEXT, home TEXT);
        CREATE INDEX airports_lat ON airports (lat);
        CREATE INDEX airports_iata ON airports (iata);
        CREATE TABLE runways (airport TEXT, length INTEGER, width INTEGER, surface TEXT, lighted INTEGER, closed INTEGER,
                              le_ident TEXT, le_lat REAL, le_lon REAL, he_ident TEXT, he_lat REAL, he_lon REAL);
        CREATE INDEX runways_airport ON runways (airport);
        CREATE TABLE frequencies (airport TEXT, type TEXT, description TEXT, mhz REAL);
        CREATE INDEX frequencies_airport ON frequencies (airport);
    """)
    count = 0
    with open(files['airports'], encoding='utf-8', errors='replace', newline='') as f:
        rows = []
        for r in csv.DictReader(f):
            if r['type'] == 'closed':
                continue
            rows.append((r['ident'], r['type'], r['name'], _float(r['latitude_deg']), _float(r['longitude_deg']),
                         _int(r['elevation_ft']), r['iso_country'], r['iso_region'], r['municipality'],
                         1 if r['scheduled_service'] == 'yes' else 0, r.get('icao_code') or None, r['iata_code'] or None,
                         r['gps_code'] or None, r['wikipedia_link'] or None, r['home_link'] or None))
        db.executemany('INSERT OR REPLACE INTO airports VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', rows)
        count = len(rows)
    with open(files['runways'], encoding='utf-8', errors='replace', newline='') as f:
        db.executemany('INSERT INTO runways VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', (
            (r['airport_ident'], _int(r['length_ft']), _int(r['width_ft']), r['surface'], _int(r['lighted']), _int(r['closed']),
             r['le_ident'], _float(r['le_latitude_deg']), _float(r['le_longitude_deg']), r['he_ident'],
             _float(r['he_latitude_deg']), _float(r['he_longitude_deg'])) for r in csv.DictReader(f)))
    with open(files['frequencies'], encoding='utf-8', errors='replace', newline='') as f:
        db.executemany('INSERT INTO frequencies VALUES (?, ?, ?, ?)', (
            (r['airport_ident'], r['type'], r['description'], _float(r['frequency_mhz'])) for r in csv.DictReader(f)))
    db.commit()
    db.close()
    return count


IMPORTERS = {'aircraft': _import_aircraft, 'airports': _import_airports}


def data_status() -> dict:
    result = {}
    for name, source in SOURCES.items():
        meta = read_json(source['path'].with_suffix('.json'))
        if not isinstance(meta, dict):
            meta = None
        size = source['path'].stat().st_size if source['path'].exists() else 0
        result[name] = {'title': source['title'], 'note': source['note'], 'installed': bool(meta and size), 'size': size,
                        'rows': meta and meta.get('rows'), 'updated': meta and meta.get('updated')}
    return result


class Downloader:
    """One download at a time, in the background; the page polls `status`."""

    def __init__(self) -> None:
        self.task: asyncio.Task | None = None
        self.state: dict | None = None

    def status(self) -> dict | None:
        return self.state

    def start(self, name: str) -> dict:
        if name not in SOURCES:
            raise ValueError('Unknown database')
        if self.task and not self.task.done():
            raise RuntimeError('A download is already running')
        self.state = {'name': name, 'phase': 'download', 'bytes': 0, 'error': None, 'done': False}
        self.task = asyncio.create_task(self._run(name))
        return self.state

    def cancel(self) -> None:
        if self.task and not self.task.done():
            self.task.cancel()

    async def _run(self, name: str) -> None:
        import httpx

        source = SOURCES[name]
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        files: dict[str, Path] = {}
        try:
            async with httpx.AsyncClient(timeout=60, follow_redirects=True, headers={'User-Agent': USER_AGENT}) as client:
                for key, url in source['urls'].items():
                    path = DATA_DIR / f'.{name}-{key}.part'
                    async with client.stream('GET', url) as response:
                        response.raise_for_status()
                        with open(path, 'wb') as f:
                            async for chunk in response.aiter_bytes(65536):
                                f.write(chunk)
                                self.state['bytes'] += len(chunk)
                    files[key] = path
            self.state['phase'] = 'import'
            target = source['path'].with_suffix('.new')
            target.unlink(missing_ok=True)
            rows = await asyncio.to_thread(IMPORTERS[name], files, target)
            target.replace(source['path'])
            write_json(source['path'].with_suffix('.json'), {'rows': rows, 'updated': time.time()})
            self.state.update(phase='done', done=True, rows=rows)
            log.info('%s database: %d rows', name, rows)
        except asyncio.CancelledError:
            self.state.update(phase='cancelled', done=True)
            raise
        except Exception as e:  # network, disk, a changed file format: say what happened
            log.warning('%s database download failed: %s', name, e)
            self.state.update(phase='failed', done=True, error=str(e) or e.__class__.__name__)
        finally:
            for path in files.values():
                path.unlink(missing_ok=True)
            for path in DATA_DIR.glob(f'.{name}-*.part'):
                path.unlink(missing_ok=True)


downloader = Downloader()


def remove(name: str) -> None:
    if name not in SOURCES:
        raise ValueError('Unknown database')
    global _aircraft_conn, _airports_conn
    # close first: an open handle keeps the deleted file's space taken
    if name == 'aircraft' and _aircraft_conn is not None:
        _aircraft_conn.close()
        _aircraft_conn = None
    if name == 'airports' and _airports_conn is not None:
        _airports_conn.close()
        _airports_conn = None
    SOURCES[name]['path'].unlink(missing_ok=True)
    SOURCES[name]['path'].with_suffix('.json').unlink(missing_ok=True)
    _lookup_cache.clear()


# online lookups -------------------------------------------------------------------------------

_online_conn: sqlite3.Connection | None = None
_client = None


def _online_db() -> sqlite3.Connection:
    global _online_conn
    if _online_conn is None:
        _online_conn = sqlite3.connect(ONLINE_DB, check_same_thread=False, isolation_level=None)
        _online_conn.execute('PRAGMA journal_mode=WAL')
        _online_conn.execute('CREATE TABLE IF NOT EXISTS cache (key TEXT PRIMARY KEY, fetched REAL NOT NULL, data TEXT)')
        # answers long past their use: a callsign or an aircraft not looked at for a month is asked again
        _online_conn.execute('DELETE FROM cache WHERE fetched < ?', (time.time() - 30 * 86400,))
    return _online_conn


def _cached(key: str, kind: str) -> tuple[bool, object]:
    row = _online_db().execute('SELECT fetched, data FROM cache WHERE key = ?', (key,)).fetchone()
    if not row:
        return False, None
    data = json.loads(row[1]) if row[1] else None
    fresh = time.time() - row[0] < (CACHE_SECONDS[kind] if data is not None else MISS_SECONDS)
    if kind == 'info' and data is not None and 'photo' not in data:
        fresh = False  # stored before photos were kept: ask once more
    return fresh, data


_route_memo: dict[str, tuple[float, object]] = {}


def _store(key: str, data) -> None:
    _route_memo.pop(key.removeprefix('route:'), None)
    _online_db().execute('INSERT OR REPLACE INTO cache (key, fetched, data) VALUES (?, ?, ?)',
                         (key, time.time(), json.dumps(data) if data is not None else None))


class Offline(RuntimeError):
    pass


async def _get_json(url: str):
    """The answer, None for "not known" (404), Offline when the internet is not there."""
    global _client
    import httpx

    if _client is None:
        _client = httpx.AsyncClient(timeout=8, follow_redirects=True, headers={'User-Agent': USER_AGENT, 'Accept': 'application/json'})
    try:
        response = await _client.get(url)
    except httpx.TransportError as e:
        raise Offline(str(e) or 'No connection')
    if response.status_code == 404:
        return None
    if response.status_code >= 400:
        raise Offline(f'HTTP {response.status_code}')
    return response.json()


async def _online(key: str, kind: str, url: str, parse) -> dict:
    fresh, data = _cached(key, kind)
    if fresh:
        return {'data': data, 'cached': True}
    try:
        data = parse(await _get_json(url))
    except Offline as e:
        # stale data beats none
        return {'data': data, 'cached': True, 'offline': True, 'error': str(e)}
    except (ValueError, KeyError, TypeError, IndexError) as e:
        return {'data': data, 'cached': True, 'error': f'Unexpected answer: {e}'}
    _store(key, data)
    return {'data': data, 'cached': False}


PHOTO_FILE = re.compile(r'https://image\.airport-data\.com/aircraft/(\d+)\.jpg')


def _photo(url) -> dict | None:
    """A photo on airport-data.com (adsbdb knows its address) and the page it belongs to. The browser loads it."""
    found = PHOTO_FILE.fullmatch(url) if isinstance(url, str) else None
    return {'src': url, 'link': f'https://airport-data.com/aircraft/photo/{found[1]}'} if found else None


def _parse_info(answer):
    a = ((answer or {}).get('response') or {})
    if not isinstance(a, dict) or 'aircraft' not in a:
        return None
    a = a['aircraft']
    return {'type': a.get('type'), 'icaoType': a.get('icao_type'), 'manufacturer': a.get('manufacturer'),
            'registration': a.get('registration'), 'owner': a.get('registered_owner'),
            'ownerCountry': a.get('registered_owner_country_name'), 'operatorFlag': a.get('registered_owner_operator_flag_code'),
            'photo': _photo(a.get('url_photo'))}


def _airport_of(a: dict | None):
    if not a:
        return None
    return {'icao': a.get('icao_code'), 'iata': a.get('iata_code'), 'name': a.get('name'), 'city': a.get('municipality'),
            'country': a.get('country_name'), 'lat': a.get('latitude'), 'lon': a.get('longitude')}


def _parse_route(answer):
    r = ((answer or {}).get('response') or {})
    if not isinstance(r, dict) or 'flightroute' not in r:
        return None
    r = r['flightroute']
    airline = r.get('airline') or {}
    return {'callsign': r.get('callsign'), 'airline': airline.get('name'), 'airlineIcao': airline.get('icao'),
            'origin': _airport_of(r.get('origin')), 'midpoint': _airport_of(r.get('midpoint')),
            'destination': _airport_of(r.get('destination'))}


async def online_aircraft(hex_id: str) -> dict:
    info = await _online(f'info:{hex_id}', 'info', AIRCRAFT_URL.format(hex=hex_id), _parse_info)
    return {'info': info['data'], 'offline': bool(info.get('offline'))}


async def online_route(callsign: str) -> dict:
    route = await _online(f'route:{callsign}', 'route', ROUTE_URL.format(callsign=callsign), _parse_route)
    return {'route': route['data'], 'offline': bool(route.get('offline'))}


def cached_route(callsign: str):
    """A route known from before, without asking the internet (for the list and the map)."""
    hit = _route_memo.get(callsign)  # the map asks for every aircraft every 2 s
    if hit and time.monotonic() - hit[0] < 60:
        return hit[1]
    _fresh, data = _cached(f'route:{callsign}', 'route')
    if len(_route_memo) > 2000:
        _route_memo.clear()
    _route_memo[callsign] = (time.monotonic(), data)
    return data
