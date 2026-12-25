"""The ADS-B page's API: what is in the air now (readsb's aircraft.json), what was heard (adsb.db,
written by hub.adsb_daemon), every message (packets.db in RAM), reference data and settings.

Plain `def` routes run in FastAPI's thread pool, so sqlite calls do not block the loop.
"""

import json
import re
import sqlite3
import threading
import time
from contextlib import contextmanager

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel

from . import adsb_data, adsbdb, auth, geo, location, services
from .sqlutil import like
from .web import snapshot

router = APIRouter(prefix='/api/adsb', dependencies=[Depends(auth.require_auth)])

HEX = re.compile(r'^~?[0-9a-f]{6}$')
CALLSIGN = re.compile(r'^[A-Z0-9]{2,8}$')
AIRPORT = re.compile(r'^[A-Za-z0-9-]{2,12}$')
LIVE_SECONDS = 60
EMERGENCY_SQUAWKS = {'7500': 'hijack', '7600': 'radio failure', '7700': 'emergency'}

_lock = threading.Lock()
_conn: sqlite3.Connection | None = None
_packets_lock = threading.Lock()
_packets_conn: sqlite3.Connection | None = None


@contextmanager
def _db():
    """One connection kept open: while ADS-B is off the hub is the only one holding adsb.db, and reopening
    the only connection of a WAL database rewrites its index file every time (the status is polled)."""
    global _conn
    with _lock:
        if _conn is None:
            try:
                _conn = adsbdb.connect()
            except sqlite3.Error as e:
                raise HTTPException(status_code=503, detail=f'ADS-B database unavailable: {e}')
        yield _conn


@contextmanager
def _packets_db():
    """The packet log lives in RAM and exists only once the logger ran since the last boot."""
    global _packets_conn
    with _packets_lock:
        if _packets_conn is None and adsbdb.PACKETS_PATH.exists():
            _packets_conn = sqlite3.connect(f'file:{adsbdb.PACKETS_PATH}?mode=rw', uri=True, check_same_thread=False)
            _packets_conn.row_factory = sqlite3.Row
        yield _packets_conn


def _hex(value: str) -> str:
    value = value.lower()
    if not HEX.match(value):
        raise HTTPException(status_code=400, detail='Bad ICAO address')
    return value


# readsb's view of the air ---------------------------------------------------------------------

_json_cache: dict[str, tuple[float, dict]] = {}


def _readsb(name: str) -> dict | None:
    """aircraft.json or stats.json of readsb, parsed once per write (readsb writes them every second)."""
    path = adsbdb.READSB_DIR / name
    try:
        mtime = path.stat().st_mtime
    except OSError:
        return None
    cached = _json_cache.get(name)
    if cached and cached[0] == mtime:
        return cached[1]
    try:
        data = json.loads(path.read_text())
    except (OSError, ValueError):
        return cached[1] if cached else None
    _json_cache[name] = (mtime, data)
    return data


def _number(value):
    return value if isinstance(value, (int, float)) and not isinstance(value, bool) else None


def _fresh_aircraft() -> dict | None:
    """aircraft.json while readsb runs (it writes the file every second and its directory goes when it stops)."""
    data = _readsb('aircraft.json')
    return data if data and time.time() - data.get('now', 0) < 30 else None


# The list built from one aircraft.json for one station position: the status, the live map and the general
# map of every open page ask for it within the same second.
_now: tuple | None = None


def aircraft_now() -> tuple[float, list[dict]]:
    """Every aircraft readsb heard in the last minute, with what the offline database knows of it."""
    global _now
    data = _fresh_aircraft()
    if not data:
        return time.time(), []
    station = location.load()
    where = (station['lat'], station['lon']) if station else None
    built = _now
    if not (built and built[0] is data and built[1] == where):
        built = _now = (data, where, _aircraft(data, station))
    # copies: the callers add to the items (sighting, route)
    return data.get('now', time.time()), [dict(a) for a in built[2]]


def _aircraft(data: dict, station: dict | None) -> list[dict]:
    raw = [a for a in data.get('aircraft', []) if a.get('seen', 99) < LIVE_SECONDS]
    known = adsb_data.lookup([a['hex'] for a in raw])
    out = []
    for a in raw:
        hex_id = a['hex']
        info = known.get(hex_id, {})
        alt = a.get('alt_baro')
        squawk = a.get('squawk')
        emergency = a.get('emergency') if a.get('emergency') not in (None, 'none') else EMERGENCY_SQUAWKS.get(squawk or '')
        item = {
            'hex': hex_id,
            'flight': (a.get('flight') or '').strip() or None,
            'reg': info.get('reg') or a.get('r'),
            'type': info.get('type') or a.get('t'),
            'desc': info.get('desc'),
            'owner': info.get('owner'),
            'military': info.get('military', False),
            'interesting': info.get('interesting', False),
            'category': a.get('category'),
            'source': a.get('type'),
            'alt': alt if isinstance(alt, int) else None,
            'ground': alt == 'ground',
            'altGeom': _number(a.get('alt_geom')),
            'gs': _number(a.get('gs')),
            'ias': _number(a.get('ias')),
            'tas': _number(a.get('tas')),
            'mach': _number(a.get('mach')),
            'track': _number(a.get('track')),
            'heading': _number(a.get('true_heading')) if a.get('true_heading') is not None else _number(a.get('mag_heading')),
            'vrate': _number(a.get('baro_rate')) if a.get('baro_rate') is not None else _number(a.get('geom_rate')),
            'squawk': squawk,
            'emergency': emergency,
            'navAlt': _number(a.get('nav_altitude_mcp')) or _number(a.get('nav_altitude_fms')),
            'navHeading': _number(a.get('nav_heading')),
            'navQnh': _number(a.get('nav_qnh')),
            'wind': [a['wd'], a['ws']] if _number(a.get('wd')) is not None and _number(a.get('ws')) is not None else None,
            'oat': _number(a.get('oat')),
            'version': a.get('version'),
            'seen': round(a.get('seen', 0), 1),
            'seenPos': round(a['seen_pos'], 1) if 'seen_pos' in a else None,
            # when the position was heard: the maps fly the icon on from there
            'posAt': round(data['now'] - a['seen_pos'], 1) if 'seen_pos' in a and 'now' in data else None,
            'rssi': _number(a.get('rssi')),
            'messages': a.get('messages', 0),
            'country': adsb_data.country(hex_id),
            'lat': a.get('lat') if a.get('seen_pos', 99) < LIVE_SECONDS else None,
            'lon': a.get('lon') if a.get('seen_pos', 99) < LIVE_SECONDS else None,
            'dist': None,
            'dir': None,
        }
        if station and item['lat'] is not None:
            item['dist'] = round(geo.distance_km(station['lat'], station['lon'], item['lat'], item['lon']), 2)
            item['dir'] = round(geo.bearing(station['lat'], station['lon'], item['lat'], item['lon']), 1)
        out.append(item)
    return out


def receiver() -> dict | None:
    stats = _readsb('stats.json')
    if not stats or time.time() - stats.get('now', 0) > 120:
        return None
    last = stats.get('last1min', {})
    local = last.get('local', {})
    seconds = max(1.0, last.get('end', 0) - last.get('start', 0))
    return {
        'gain': stats.get('gain_db'),
        'signal': local.get('signal'),
        'noise': local.get('noise'),
        'peak': local.get('peak_signal'),
        'strong': local.get('strong_signals'),
        'rate': round(last.get('messages_valid', last.get('messages', 0)) / seconds, 1),
        'withPos': stats.get('aircraft_with_pos'),
        'withoutPos': stats.get('aircraft_without_pos'),
        'maxDistance': round(last.get('max_distance', 0) / 1000, 1) if last.get('max_distance') else None,
    }


# status and the live map ----------------------------------------------------------------------

@router.get('/status')
def status():
    """Polled by every page (emergencies become notifications): small and cheap, also while ADS-B is off."""
    with _db() as db:
        logger = adsbdb.status(db)
    now, aircraft = aircraft_now()
    emergencies = [{k: a[k] for k in ('hex', 'flight', 'reg', 'squawk', 'emergency', 'lat', 'lon', 'alt')}
                   for a in aircraft if a['emergency']]
    return {
        **logger,
        'readsb': _fresh_aircraft() is not None,
        'aircraft': len(aircraft),
        'positions': sum(1 for a in aircraft if a['lat'] is not None),
        'receiver': receiver(),
        'emergencies': emergencies,
        'station': location.load() is not None,
    }


@router.get('/live')
def live(trails: str = 'none', minutes: float = 10, selected: str | None = None):
    """What is in the air now. `trails`: none | selected | all; the selected aircraft gets its whole pass,
    the others the last `minutes`."""
    now, aircraft = aircraft_now()
    out_trails: dict[str, list] = {}
    if trails in ('all', 'selected') and aircraft:
        with _db() as db:
            passes = adsbdb.live_sightings(db, now - adsbdb.SIGHTING_GAP)
            wanted = {}
            for a in aircraft:
                if a['hex'] in passes and (trails == 'all' or a['hex'] == selected):
                    wanted[passes[a['hex']]] = a['hex']
            if selected in passes:
                wanted[passes[selected]] = selected
            if wanted:
                short = [s for s, h in wanted.items() if h != selected]
                found = adsbdb.trails(db, short, now - minutes * 60) if short else {}
                if selected in passes:
                    found.update(adsbdb.trails(db, [passes[selected]], 0))
                for sighting_id, points in found.items():
                    out_trails[wanted[sighting_id]] = points
            for a in aircraft:
                a['sighting'] = passes.get(a['hex'])
    for a in aircraft:
        if a['flight'] and CALLSIGN.match(a['flight']):
            route = adsb_data.cached_route(a['flight'])
            if route and route.get('origin') and route.get('destination'):
                a['route'] = [route['origin'].get('iata') or route['origin'].get('icao'),
                              route['destination'].get('iata') or route['destination'].get('icao')]
    with _db() as db:
        logger = adsbdb.status(db)
    station = location.load()
    return {
        'now': now,
        'station': {'lat': station['lat'], 'lon': station['lon']} if station else None,
        'aircraft': aircraft,
        'trails': out_trails,
        'rate': logger['rate'],
        'daemon': logger['daemon'],
        'online': adsbdb.settings()['online'],
    }


@router.get('/coverage')
def coverage(request: Request, days: float = 1):
    with _db() as db:
        return snapshot(request, {'bands': adsbdb.coverage(db, max(0.0, min(days, 3650)), location.load())})


# history --------------------------------------------------------------------------------------

def _enrich(rows: list[dict]) -> list[dict]:
    known = adsb_data.lookup([r['hex'] for r in rows])
    for r in rows:
        info = known.get(r['hex'], {})
        r.update(reg=info.get('reg'), type=info.get('type'), desc=info.get('desc'), owner=info.get('owner'),
                 military=info.get('military', False), country=adsb_data.country(r['hex']))
    return rows


@router.get('/aircraft')
def aircraft_list(request: Request, q: str | None = None, sort: str = 'last', limit: int = 100, offset: int = 0,
                  hours: float | None = None):
    text = (q or '').strip()
    with _db() as db:
        extra = adsb_data.search_hexes(text, adsbdb.heard_hexes(db)) if text else []
        rows, total = adsbdb.aircraft_list(db, text, extra, sort, max(1, min(limit, 2000)), max(0, offset),
                                           time.time() - hours * 3600 if hours else None)
    return snapshot(request, {'aircraft': _enrich(rows), 'total': total})


@router.get('/aircraft/{hex_id}')
def aircraft_detail(request: Request, hex_id: str):
    hex_id = _hex(hex_id)
    with _db() as db:
        row = adsbdb.aircraft(db, hex_id)
        sightings = adsbdb.sightings_of(db, hex_id)
        callsigns = adsbdb.callsigns_of(db, hex_id)
    info = adsb_data.lookup([hex_id]).get(hex_id)
    return snapshot(request, {
        'hex': hex_id,
        'aircraft': row,
        'info': info,
        'country': adsb_data.country(hex_id),
        'sightings': sightings,
        'callsigns': callsigns,
        'online': adsbdb.settings()['online'],
    })


@router.get('/sightings/{sighting_id}')
def sighting_track(request: Request, sighting_id: int):
    with _db() as db:
        row = adsbdb.sighting(db, sighting_id)
        if not row:
            raise HTTPException(status_code=404, detail='No such pass')
        points = adsbdb.track(db, sighting_id)
    return snapshot(request, {'sighting': row, 'points': points})


@router.get('/packets')
def packets(after: int | None = None, before: int | None = None, kind: str | None = None, hex: str | None = None,
            q: str | None = None, limit: int = 200):
    text = (q or '').strip()
    hexes = None
    if hex:
        hexes = [_hex(hex)]
    elif text:
        # a callsign or a registration stands for the aircraft that used it
        with _db() as db:
            # escaped: an underscore typed in the search is an underscore, not "any character"
            hexes = [r[0] for r in db.execute(
                "SELECT DISTINCT hex FROM sightings WHERE callsign LIKE ? ESCAPE '\\' LIMIT 200", (like(text.upper()),))]
            hexes += adsb_data.search_hexes(text, adsbdb.heard_hexes(db), 200)
    with _packets_db() as pk:
        if pk is None:
            return []
        rows = adsbdb.packets(pk, after, before, hexes if hex else (hexes or None), kind or None, None if hex else text,
                              max(1, min(limit, 1000)))
    if rows:
        names = {}
        wanted = list({r['hex'] for r in rows if r['hex']})
        with _db() as db:
            for start in range(0, len(wanted), 500):
                chunk = wanted[start:start + 500]
                for r in db.execute(f"SELECT hex, callsign FROM aircraft WHERE hex IN ({','.join('?' * len(chunk))})", chunk):
                    names[r['hex']] = r['callsign']
        known = adsb_data.lookup(wanted)
        for r in rows:
            r['callsign'] = names.get(r['hex'])
            r['reg'] = known.get(r['hex'], {}).get('reg')
    return rows


@router.get('/stats')
def stats(request: Request, hours: float = 24):
    with _db() as db:
        result = adsbdb.stats(db, max(1.0, min(hours, 24 * 3650)))
    hexes = result.pop('hexes')
    known = adsb_data.lookup(hexes)
    types: dict[str, int] = {}
    operators: dict[str, int] = {}
    military = 0
    for h in hexes:
        info = known.get(h)
        if not info:
            continue
        if info.get('type'):
            types[info['type']] = types.get(info['type'], 0) + 1
        if info.get('owner'):
            operators[info['owner']] = operators.get(info['owner'], 0) + 1
        military += 1 if info.get('military') else 0
    result['types'] = sorted(({'type': t, 'count': n, 'desc': None} for t, n in types.items()), key=lambda x: -x['count'])[:12]
    result['operators'] = sorted(({'owner': o, 'count': n} for o, n in operators.items()), key=lambda x: -x['count'])[:10]
    result['military'] = military
    result['known'] = len(known)
    for group in ('farthest', 'highest', 'frequent', 'emergencies'):
        _enrich(result[group])
    # a description for each type, from any airframe of that type
    descs = {}
    for info in known.values():
        if info.get('type') and info.get('desc') and info['type'] not in descs:
            descs[info['type']] = info['desc']
    for t in result['types']:
        t['desc'] = descs.get(t['type'])
    return snapshot(request, result)


@router.delete('/history')
def forget_history():
    with _db() as db:
        adsbdb.forget(db)
    return {'ok': True}


# reference data -------------------------------------------------------------------------------

@router.get('/airports')
def airports(bbox: str, types: str = 'large_airport,medium_airport'):
    try:
        box = [float(v) for v in bbox.split(',')]
    except ValueError:
        raise HTTPException(status_code=400, detail='bbox is west,south,east,north')
    if len(box) != 4:
        raise HTTPException(status_code=400, detail='bbox is west,south,east,north')
    return adsb_data.airports(box, types.split(','))


@router.get('/airports/{ident}')
def airport(ident: str):
    if not AIRPORT.match(ident):
        raise HTTPException(status_code=400, detail='Bad airport code')
    found = adsb_data.airport(ident.upper())
    if not found:
        raise HTTPException(status_code=404, detail='Airport not found (is the airports database downloaded?)')
    return found


def _online_allowed():
    if not adsbdb.settings()['online']:
        raise HTTPException(status_code=409, detail='Online lookups are off (ADS-B settings)')


@router.get('/online/aircraft/{hex_id}', dependencies=[Depends(_online_allowed)])
async def online_aircraft(hex_id: str):
    hex_id = _hex(hex_id)
    if hex_id.startswith('~'):
        return {'info': None, 'offline': False}
    return await adsb_data.online_aircraft(hex_id)


@router.get('/online/route/{callsign}', dependencies=[Depends(_online_allowed)])
async def online_route(callsign: str):
    callsign = callsign.upper()
    if not CALLSIGN.match(callsign):
        raise HTTPException(status_code=400, detail='Bad callsign')
    return await adsb_data.online_route(callsign)


# settings -------------------------------------------------------------------------------------

class SettingsBody(BaseModel):
    gain: float | str | None = None
    ppm: int | None = None
    keepDays: int | None = None
    online: bool | None = None


def _settings_answer() -> dict:
    return {'settings': adsbdb.settings(), 'gains': adsbdb.GAINS, 'data': adsb_data.data_status(),
            'download': adsb_data.downloader.status(), 'packetsHours': adsbdb.KEEP_PACKETS_SECONDS // 3600}


@router.get('/settings')
def get_settings():
    return _settings_answer()


@router.post('/settings')
async def set_settings(body: SettingsBody):
    patch = body.model_dump(exclude_none=True)
    before = adsbdb.settings()
    try:
        saved = adsbdb.save_settings(patch)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    restarted = False
    if (saved['gain'], saved['ppm']) != (before['gain'], before['ppm']):
        # readsb takes receiver options only when it starts
        async with services.control_lock:
            restarted = await services.restart_if_active('readsb.service', service_id='adsb')
    return {**_settings_answer(), 'restarted': restarted}


@router.post('/data/cancel')
async def cancel_download():
    adsb_data.downloader.cancel()
    return {'ok': True}


@router.post('/data/{name}')
async def download_data(name: str):
    try:
        adsb_data.downloader.start(name)
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except RuntimeError as e:
        raise HTTPException(status_code=409, detail=str(e))
    return _settings_answer()


@router.delete('/data/{name}')
def remove_data(name: str):
    try:
        adsb_data.remove(name)
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))
    return _settings_answer()
