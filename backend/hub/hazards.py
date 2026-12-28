"""Hazards: weather alerts, earthquakes and wildfires of the state the device is in, from the internet.

A background task of the hub (no service of its own: it holds no hardware and is a few small requests in several
minutes). While the setting is on, there is a default route and a position is known, it asks:
- api.weather.gov for the active alerts of the state (every 3 min),
- earthquake.usgs.gov for the earthquakes of the last week inside the state's box (every 3 min),
- NIFC (WFIGS) for the current wildfires of the state and their perimeters (every 30 min).
No request carries the position: the state is asked for, "near" is worked out here. With the setting off or
no default route nothing is asked at all. The last answer of each source is kept in the state dir, so the map
shows it without a network, with its time.

Everything of the state is on the map; only what is near is told:
- a weather alert whose area holds the device: Severe / Extreme and due now = `alert`, else `notice`;
- an earthquake of `quakeMagnitude` or more within `quakeKm`: `warning` (`alert` when strong or very close);
- a wildfire of FIRE_NEAR_ACRES or more within `fireKm`: `warning` (`alert` when large or very close).
All of them are in the banner of the Overview while they last. An `alert` or a `warning` goes to the journal
(source `hazards`: a notification and the siren). A `notice` (an advisory, a statement, a watch) and a strong
event far away in the state are only told (`journal.tell`: a notification with the two falling notes, not
recorded: the journal keeps real alarms only, user's choice).

Alerts heard on the weather radio (alerts.db) are drawn on the map from the stored county shapes with no
internet at all, and count as near when they name the county the device is in.
"""

import asyncio
import datetime as dt
import hashlib
import json
import logging
import re
import threading
import time

from . import alerts, areas, journal, location, same, state
from .config import STATE_DIR
from .geo import distance_km
from .proc import has_route

SETTINGS_FILE = STATE_DIR / 'hazards.json'
DIR = STATE_DIR / 'hazards'
TOLD_FILE = DIR / 'told.json'

DEFAULTS = {'online': True, 'quakeMagnitude': 3.5, 'quakeKm': 100, 'fireKm': 50}
LIMITS = {'quakeMagnitude': (1.0, 9.0), 'quakeKm': (5, 2000), 'fireKm': (5, 1000)}

SOURCES = ('nws', 'quakes', 'fires')
INTERVALS = {'nws': 180, 'quakes': 180, 'fires': 1800}
RETRY_MAX = 1800
TICK_SECONDS = 30
USER_AGENT = 'uconsole-hub/1.0'

QUAKE_MIN_MAGNITUDE = 1.5       # what is asked for and drawn
QUAKE_DAYS = 7
QUAKE_NEWS_SECONDS = 1800       # an earthquake older than this is not news (the hub was off, the first run)
QUAKE_BANNER_SECONDS = 6 * 3600
QUAKE_STRONG = 5.0              # near and this strong, or this close, is an `alert`
QUAKE_CLOSE_KM = 30
QUAKE_FAR_MAGNITUDE = 4.5       # told (not recorded) anywhere in the state
FIRE_NEAR_ACRES = 10
FIRE_LARGE_ACRES = 300
FIRE_CLOSE_KM = 15
FIRE_FAR_ACRES = 1000
FIRE_OLD_DAYS = 14              # a small old incident still listed as current is not drawn
ALERT_NEWS_SECONDS = 1800
ZONE_TRIES = 3
ZONES_A_TICK = 6
RADIO_SAME_SECONDS = 2 * 3600   # the radio and the internet telling the same alert: one siren
TOLD_KEEP_DAYS = 30

NWS_URL = 'https://api.weather.gov/alerts/active'
USGS_URL = 'https://earthquake.usgs.gov/fdsnws/event/1/query'
NIFC_BASE = 'https://services3.arcgis.com/T4QMspbfLg3qTGWY/arcgis/rest/services'
FIRE_POINTS_URL = f'{NIFC_BASE}/WFIGS_Incident_Locations_Current/FeatureServer/0/query'
FIRE_AREAS_URL = f'{NIFC_BASE}/WFIGS_Interagency_Perimeters_Current/FeatureServer/0/query'
VTEC_RE = re.compile(r'/[OTEX]\.[A-Z]{3}\.([A-Z]{4})\.([A-Z]{2})\.([A-Z])\.(\d{4})\.')

log = logging.getLogger('hub.hazards')
_lock = threading.RLock()


# settings ---------------------------------------------------------------------------------------

def settings() -> dict:
    saved = state.fresh(SETTINGS_FILE)
    saved = saved if isinstance(saved, dict) else {}
    result = dict(DEFAULTS)
    result['online'] = bool(saved.get('online', DEFAULTS['online']))
    for key, (low, high) in LIMITS.items():
        value = saved.get(key)
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            result[key] = max(low, min(high, value))
    return result


def save_settings(changes: dict) -> dict:
    current = settings()
    for key, value in changes.items():
        if key == 'online' and isinstance(value, bool):
            current[key] = value
        elif key in LIMITS and isinstance(value, (int, float)) and not isinstance(value, bool):
            low, high = LIMITS[key]
            if not low <= value <= high:
                raise ValueError(f'{key} must be {low:g} to {high:g}')
            current[key] = value
    state.write_json(SETTINGS_FILE, current)
    poke()
    return current


# what the sources said ----------------------------------------------------------------------------

_store: dict[str, dict] = {}     # source -> {'time', 'state', 'items'}: the last good answer
_checked: dict[str, float] = {}  # the last good request (the answer may have been "nothing new")
_errors: dict[str, str] = {}
_reason: str | None = 'starting'
_where: dict = {}                # what the last tick knew: lat, lon, fips
_near: list[dict] = []
_news: list[dict] = []           # what was told lately, for the pages (the desktop is told through the journal)
_told: dict | None = None
_version = 0                     # grows when something the map draws changed


def _load(name: str) -> dict:
    if name not in _store:
        saved = state.read_json(DIR / f'{name}.json')
        _store[name] = saved if isinstance(saved, dict) and isinstance(saved.get('items'), list) else {'time': None, 'state': None, 'items': []}
        _checked.setdefault(name, _store[name].get('time') or 0)
    return _store[name]


def _keep(name: str, state_code: str, items: list) -> None:
    global _version
    now = time.time()
    with _lock:
        before = _load(name)
        _checked[name] = now
        _errors.pop(name, None)
        if before['items'] == items and before['state'] == state_code:
            return
        _store[name] = {'time': now, 'state': state_code, 'items': items}
        _version += 1
    DIR.mkdir(parents=True, exist_ok=True)
    state.write_json(DIR / f'{name}.json', _store[name], separators=(',', ':'))


def _told_state() -> dict:
    global _told
    if _told is None:
        saved = state.read_json(TOLD_FILE)
        _told = saved if isinstance(saved, dict) else {}
        for key in ('nws', 'quakes', 'fires', 'started'):
            if not isinstance(_told.get(key), dict):
                _told[key] = {}
    return _told


def _save_told() -> None:
    told, limit = _told_state(), time.time() - TOLD_KEEP_DAYS * 86400
    for key in ('nws', 'quakes'):
        told[key] = {k: v for k, v in told[key].items() if v.get('time', 0) > limit}
    current = {f['id'] for f in _load('fires')['items']}
    told['fires'] = {k: v for k, v in told['fires'].items() if k in current or v.get('time', 0) > limit}
    DIR.mkdir(parents=True, exist_ok=True)
    state.write_json(TOLD_FILE, told)


def _unix(text: str | None) -> float | None:
    try:
        return dt.datetime.fromisoformat(text).timestamp() if text else None
    except ValueError:
        return None


def _clock(unix: float) -> str:
    return time.strftime('%b %d %H:%M', time.localtime(unix))


# the three sources ----------------------------------------------------------------------------------

def _nws_items(data: dict) -> list[dict]:
    items = []
    for feature in data.get('features', []):
        p = feature.get('properties') or {}
        if p.get('status') != 'Actual' or p.get('messageType') == 'Cancel' or not p.get('id') or not p.get('event'):
            continue
        parameters = p.get('parameters') or {}
        vtec = VTEC_RE.search(' '.join(parameters.get('VTEC') or []))
        zones = sorted(url for url in (p.get('affectedZones') or []) if areas.zone_id(url))
        sent = _unix(p.get('sent'))
        if vtec:
            # the same event through its updates: office, phenomenon, significance, number of the year
            key = '.'.join(vtec.groups()) + '.' + time.strftime('%Y', time.gmtime(sent or time.time()))
        else:
            key = hashlib.sha1((p['event'] + '|' + '|'.join(zones)).encode()).hexdigest()[:14]
        geocode = p.get('geocode') or {}
        codes = [c for c in ((p.get('eventCode') or {}).get('SAME') or []) if c != 'NWS']
        geometry = feature.get('geometry')
        # the same through the updates of an alert, so that links to it and a closed banner hold
        ident = hashlib.sha1('|'.join([key, *zones]).encode()).hexdigest()[:12]
        if any(i['id'] == ident for i in items):
            ident = hashlib.sha1(p['id'].encode()).hexdigest()[:12]
        items.append({
            'id': ident,
            'key': key,
            'event': p['event'],
            'severity': p.get('severity') or 'Unknown',
            'urgency': p.get('urgency') or 'Unknown',
            'headline': ((parameters.get('NWSheadline') or [None])[0] or p.get('headline') or '')[:300],
            'description': (p.get('description') or '')[:4000],
            'instruction': (p.get('instruction') or '')[:2000],
            'areas': (p.get('areaDesc') or '')[:400],
            'sender': p.get('senderName'),
            'sent': sent,
            'onset': _unix(p.get('onset')),
            # when the event ends; `expires` is only when this message gets old
            'until': _unix(p.get('ends')) or _unix(p.get('expires')),
            'same': [c for c in (geocode.get('SAME') or []) if re.fullmatch(r'\d{6}', c)],
            'zones': zones,
            'code': codes[0] if codes else None,
            'geometry': areas.thinned(geometry, 0.0005) if geometry and geometry.get('type') in ('Polygon', 'MultiPolygon') else None,
        })
    return sorted(items, key=lambda a: a['id'])


async def _fetch_nws(client, where: dict) -> list[dict]:
    response = await client.get(NWS_URL, params={'area': where['code']}, headers={'Accept': 'application/geo+json'})
    response.raise_for_status()
    # parsed in the thread too: megabytes of JSON on the loop would stall the receiver's sound
    return await asyncio.to_thread(lambda: _nws_items(response.json()))


def _quake_items(data: dict) -> list[dict]:
    items = []
    for feature in data.get('features', []):
        p, geometry = feature.get('properties') or {}, feature.get('geometry') or {}
        coordinates = geometry.get('coordinates') or []
        if p.get('type') != 'earthquake' or p.get('mag') is None or len(coordinates) < 2 or not feature.get('id'):
            continue
        items.append({
            'id': str(feature['id']),
            'mag': round(float(p['mag']), 1),
            'place': p.get('place') or '',
            'time': (p.get('time') or 0) / 1000,
            'depth': round(float(coordinates[2]), 1) if len(coordinates) > 2 and coordinates[2] is not None else None,
            'lon': round(float(coordinates[0]), 4),
            'lat': round(float(coordinates[1]), 4),
            'url': p.get('url'),
            'felt': p.get('felt'),
            'tsunami': bool(p.get('tsunami')),
        })
    return sorted(items, key=lambda q: -q['time'])


async def _fetch_quakes(client, where: dict) -> list[dict]:
    west, south, east, north = where['bbox']
    start = dt.datetime.now(dt.timezone.utc) - dt.timedelta(days=QUAKE_DAYS)
    response = await client.get(USGS_URL, params={
        'format': 'geojson', 'starttime': start.strftime('%Y-%m-%dT%H:%M:%S'), 'minmagnitude': QUAKE_MIN_MAGNITUDE,
        'minlatitude': south, 'maxlatitude': north, 'minlongitude': west, 'maxlongitude': east, 'orderby': 'time'})
    response.raise_for_status()
    return await asyncio.to_thread(lambda: _quake_items(response.json()))


def _fire_items(points: dict, perimeters: dict) -> list[dict]:
    shapes: dict[str, dict] = {}
    for feature in perimeters.get('features', []):
        p, geometry = feature.get('properties') or {}, feature.get('geometry')
        fire = (p.get('attr_IrwinID') or '').strip('{}').lower()
        if fire and geometry and geometry.get('type') in ('Polygon', 'MultiPolygon'):
            shapes[fire] = {'geometry': areas.thinned(geometry, 0.0003), 'acres': p.get('poly_GISAcres'),
                            'name': p.get('poly_IncidentName')}
    items, limit = [], time.time() - FIRE_OLD_DAYS * 86400
    for feature in points.get('features', []):
        p, geometry = feature.get('properties') or {}, feature.get('geometry') or {}
        coordinates = geometry.get('coordinates') or []
        fire = (p.get('IrwinID') or '').strip('{}').lower()
        if not fire or len(coordinates) < 2 or p.get('FireOutDateTime'):
            continue
        shape = shapes.get(fire)
        acres = p.get('IncidentSize') if p.get('IncidentSize') is not None else (shape or {}).get('acres')
        discovered = (p.get('FireDiscoveryDateTime') or 0) / 1000 or None
        if not shape and (acres or 0) < FIRE_NEAR_ACRES and (discovered or 0) < limit:
            continue
        items.append({
            'id': fire,
            'name': (p.get('IncidentName') or (shape or {}).get('name') or 'Wildfire').strip().title(),
            'acres': round(float(acres), 1) if acres is not None else None,
            'contained': p.get('PercentContained'),
            'discovered': discovered,
            'modified': (p.get('ModifiedOnDateTime_dt') or 0) / 1000 or None,
            'county': p.get('POOCounty'),
            'lon': round(float(coordinates[0]), 4),
            'lat': round(float(coordinates[1]), 4),
            'geometry': shape['geometry'] if shape else None,
        })
    return sorted(items, key=lambda f: f['id'])


async def _fetch_fires(client, where: dict) -> list[dict]:
    common = {'outSR': 4326, 'geometryPrecision': 4, 'f': 'geojson'}
    points = await client.get(FIRE_POINTS_URL, params={
        **common, 'where': f"POOState='US-{where['code']}' AND IncidentTypeCategory='WF'",
        'outFields': 'IrwinID,IncidentName,IncidentSize,PercentContained,FireDiscoveryDateTime,ModifiedOnDateTime_dt,POOCounty,FireOutDateTime'})
    points.raise_for_status()
    perimeters = await client.get(FIRE_AREAS_URL, params={
        **common, 'where': f"attr_POOState='US-{where['code']}'", 'maxAllowableOffset': 0.0003,
        'outFields': 'attr_IrwinID,poly_IncidentName,poly_GISAcres'})
    perimeters.raise_for_status()
    found, shapes = await asyncio.to_thread(lambda: (points.json(), perimeters.json()))
    if 'error' in found or 'error' in shapes:
        raise RuntimeError(str((found.get('error') or shapes.get('error') or {}).get('message') or 'the fire service refused the request'))
    return await asyncio.to_thread(_fire_items, found, shapes)


FETCH = {'nws': _fetch_nws, 'quakes': _fetch_quakes, 'fires': _fetch_fires}


# near or far ------------------------------------------------------------------------------------------

_zone_fails: dict[str, int] = {}


def _zones_missing(alert: dict) -> list[str]:
    return [url for url in alert['zones'] if areas.zone(areas.zone_id(url)) is None and _zone_fails.get(url, 0) < ZONE_TRIES]


def _alert_shape(alert: dict) -> dict | None:
    """The alert's own polygon, else its zones, else the counties it names."""
    if alert.get('geometry'):
        return alert['geometry']
    zones = [areas.zone(areas.zone_id(url)) for url in alert['zones']]
    shapes = [z['geometry'] for z in zones if z and z.get('geometry')]
    if shapes and all(zones):
        return areas.merged(shapes)
    return areas.merged([g for g in (areas.same_geometry(code) for code in alert['same']) if g])


def _in_same(codes: list[str], fips: str | None) -> bool:
    return bool(fips) and any(code[1:] in (fips, '00000') or (code[1:3] == fips[:2] and code[3:] == '000') for code in codes)


def _alert_near(alert: dict, where: dict) -> bool | None:
    """The device is inside the alert's area. None: its zones are still to be fetched."""
    if where.get('lat') is None:
        return False
    if not alert.get('geometry') and _zones_missing(alert):
        return None
    shape = _alert_shape(alert) if (alert.get('geometry') or alert['zones']) else None
    if shape:
        return areas.contains(shape, where['lon'], where['lat'])
    return _in_same(alert['same'], where.get('fips'))


def _alert_level(alert: dict) -> str:
    return 'alert' if alert['severity'] in ('Extreme', 'Severe') and alert['urgency'] in ('Immediate', 'Expected') else 'notice'


def _quake_level(quake: dict, km: float) -> str:
    return 'alert' if quake['mag'] >= QUAKE_STRONG or km <= QUAKE_CLOSE_KM else 'warning'


def _fire_km(fire: dict, where: dict) -> float:
    """To the nearest point of the fire: where it started, or its perimeter."""
    km = distance_km(where['lat'], where['lon'], fire['lat'], fire['lon'])
    if fire.get('geometry'):
        km = min([km] + [distance_km(where['lat'], where['lon'], p[1], p[0]) for p in areas.vertices(fire['geometry'])])
    return km


def _fire_level(fire: dict, km: float) -> str:
    return 'alert' if (fire.get('acres') or 0) >= FIRE_LARGE_ACRES or km <= FIRE_CLOSE_KM else 'warning'


def _acres(value) -> str:
    return f'{value:,.0f} acres'.replace(',', ' ') if value and value >= 1 else 'under 1 acre' if value else 'size unknown'


def _fire_text(fire: dict, km: float | None) -> str:
    parts = [_acres(fire.get('acres')), f"{fire['contained']:g} % contained" if fire.get('contained') is not None else None,
             f"{fire['county']} County" if fire.get('county') else None, f'{km:.0f} km away' if km is not None else None]
    return ' · '.join(p for p in parts if p)


_radio_db = None


def _radio_rows() -> list[dict]:
    """The alerts of the weather radio that are in effect (its tests too): one connection kept, see main._alerts_db."""
    global _radio_db
    try:
        if _radio_db is None:
            if not alerts.DB_PATH.exists():
                return []
            _radio_db = alerts.connect()
        rows = _radio_db.execute('SELECT * FROM alerts WHERE expires > ? ORDER BY id DESC LIMIT 20', (time.time(),)).fetchall()
        return [alerts._row(r) for r in rows]
    except Exception:
        log.exception('could not read the radio alerts')
        return []


def _same_ground(a: list[str], b: list[str]) -> bool:
    """Two lists of SAME area codes share a county (the first digit, a part of the county, aside)."""
    counties = {code[1:] for code in a}
    return any(code[1:] in counties for code in b)


def _radio_heard(alert: dict) -> bool:
    """The weather radio already told this alert: the same event code for one of its counties, lately."""
    if not alert.get('code') or _radio_db is None:
        return False
    try:
        rows = _radio_db.execute('SELECT areas FROM alerts WHERE event = ? AND received > ?',
                                 (alert['code'], time.time() - RADIO_SAME_SECONDS)).fetchall()
        return any(_same_ground([a['code'] for a in json.loads(r['areas'] or '[]')], alert['same']) for r in rows)
    except Exception:
        return False


def told(code: str | None, codes: list[str]) -> bool:
    """An alert with this SAME event code for one of these areas was already told from the internet, as near,
    a short while ago (asked by the journal when the weather radio hears it too)."""
    if not code:
        return False
    limit = time.time() - RADIO_SAME_SECONDS
    with _lock:
        return any(t.get('code') == code and t.get('near') and t.get('time', 0) > limit and _same_ground(t.get('same') or [], codes)
                   for t in _told_state()['nws'].values())


def news(since: float) -> list[dict]:
    """What was told after `since`, oldest first (the teletype prints from it)."""
    with _lock:
        return [dict(n) for n in _news if n['time'] > since]


def _announce(kind: str, key: str, level: str, near: bool, title: str, text: str, link: str, quiet: bool = False) -> None:
    sound = None if quiet else 'siren' if near and level in ('alert', 'warning') else 'notice'
    with _lock:
        _news.append({'id': f'{kind}:{key}:{int(near)}', 'time': time.time(), 'kind': kind, 'level': level, 'near': near,
                      'title': title, 'text': text, 'link': link, 'sound': sound})
        del _news[:-30]
    if near and level in ('alert', 'warning'):
        journal.add('hazards', level, title, text, link, key=f"hazard:{kind}:{key}", quiet=quiet)
    elif not quiet:
        journal.tell('hazards', 'notice', title, text, link, sound='notice')


def evaluate() -> None:
    """Tell what is new and worth it, and work out what is near right now (the banner). No network."""
    global _near
    cfg, where, now = settings(), dict(_where), time.time()
    placed = where.get('lat') is not None
    record = _told_state()
    changed = False
    near: list[dict] = []
    radio = _radio_rows()

    # weather alerts. One event often comes as several messages (one per period or group of zones): told once a round
    nws = _load('nws')['items']
    # an alert without a number of its own (no VTEC) comes back under the same key next time: once it is over
    # it is forgotten, or the next one would be silent
    current = {a['key'] for a in nws if not a.get('until') or a['until'] >= now}
    if _load('nws')['time'] is not None:
        over = [k for k, t in record['nws'].items()
                if '.' not in k and k not in current and t.get('time', 0) < now - RADIO_SAME_SECONDS]
        for key in over:
            del record['nws'][key]
            changed = True
    said: set[tuple] = set()
    for alert in nws:
        if alert.get('until') and alert['until'] < now:
            continue
        inside = _alert_near(alert, where)
        if inside is None:
            continue   # after its zones came
        level = _alert_level(alert)
        link = f"#/map/hazard/a-{alert['id']}"
        until = f"until {_clock(alert['until'])}" if alert.get('until') else None
        text = ' · '.join(p for p in (until, alert['areas'] if len(alert['areas']) <= 160 else alert['areas'][:159] + '…') if p)
        before = record['nws'].get(alert['key'])
        news_key = f"{alert['key']}@{int(now)}"
        if inside:
            graver = bool(before and before.get('near') and level == 'alert' and before.get('level', level) != 'alert')
            if not before or not before.get('near') or graver:
                if (alert['event'], True) not in said:
                    _announce('alert', news_key, level, True, alert['event'], text, link, quiet=_radio_heard(alert))
                said.add((alert['event'], True))
                before = record['nws'][alert['key']] = {'time': now, 'near': True, 'level': level, 'code': alert.get('code'),
                                                        'same': alert['same']}
                changed = True
            near.append({'since': int(before['time']), 'id': f"a-{alert['id']}", 'kind': 'alert', 'level': level, 'title': alert['event'], 'text': alert.get('sender') or '',
                         'time': alert.get('sent'), 'until': alert.get('until'), 'link': link, 'code': alert.get('code')})
        elif not before:
            if alert['severity'] == 'Extreme' and (alert.get('sent') or 0) > now - ALERT_NEWS_SECONDS and (alert['event'], False) not in said:
                _announce('alert', news_key, 'notice', False, alert['event'], text, link)
                said.add((alert['event'], False))
            record['nws'][alert['key']] = {'time': now, 'near': False, 'code': alert.get('code')}
            changed = True

    # the weather radio: near when it names the county the device is in (any county when the place is unknown)
    fips = where.get('fips')
    for row in radio:
        if row['level'] == 'test':
            continue
        codes = [a['code'] for a in row['areas']]
        if fips and not _in_same(codes, fips):
            continue
        if any(n['kind'] == 'alert' and n.get('code') == row['event'] for n in near):
            continue   # the same alert is there from the internet, with its exact area
        near.append({'id': f"r-{row['id']}", 'kind': 'radio', 'level': {'warning': 'alert', 'watch': 'warning'}.get(row['level'], 'notice'),
                     'title': row['name'], 'text': ', '.join(a['label'] for a in row['areas']) or (row.get('originator') or ''),
                     'time': row['received'], 'until': row['expires'], 'link': f"#/map/hazard/r-{row['id']}"})

    # earthquakes
    for quake in _load('quakes')['items']:
        km = distance_km(where['lat'], where['lon'], quake['lat'], quake['lon']) if placed else None
        close = km is not None and quake['mag'] >= cfg['quakeMagnitude'] and km <= cfg['quakeKm']
        link = f"#/map/hazard/q-{quake['id']}"
        title = f"Earthquake M {quake['mag']:.1f}" + (f', {km:.0f} km away' if km is not None else '')
        text = ' · '.join(p for p in (quake['place'], f"depth {quake['depth']:.0f} km" if quake.get('depth') is not None else None) if p)
        if close and quake['time'] > now - QUAKE_BANNER_SECONDS:
            near.append({'id': f"q-{quake['id']}", 'kind': 'quake', 'level': _quake_level(quake, km), 'title': title, 'text': text,
                         'time': quake['time'], 'until': quake['time'] + QUAKE_BANNER_SECONDS, 'link': link})
        if quake['id'] in record['quakes']:
            continue
        old, far = quake['time'] < now - QUAKE_NEWS_SECONDS, quake['mag'] >= max(QUAKE_FAR_MAGNITUDE, cfg['quakeMagnitude'])
        if not (old or close or far):
            continue   # too small to tell: the first figures are often revised upwards
        record['quakes'][quake['id']] = {'time': now}
        changed = True
        if old:
            continue
        if close:
            _announce('quake', quake['id'], _quake_level(quake, km), True, title, text, link)
        else:
            _announce('quake', quake['id'], 'notice', False, title, text, link)

    # wildfires: told when one grows past a size (near: FIRE_NEAR_ACRES within fireKm; far: FIRE_FAR_ACRES)
    fires = _load('fires')
    first = fires['time'] is not None and not record['started'].get('fires')
    for fire in fires['items']:
        km = _fire_km(fire, where) if placed else None
        acres = fire.get('acres') or 0
        out = fire.get('contained') is not None and fire['contained'] >= 100
        close = km is not None and km <= cfg['fireKm'] and acres >= FIRE_NEAR_ACRES and not out
        link = f"#/map/hazard/f-{fire['id']}"
        title = f"Wildfire {fire['name']}" + (f', {km:.0f} km away' if km is not None else '')
        if close:
            near.append({'id': f"f-{fire['id']}", 'kind': 'fire', 'level': _fire_level(fire, km), 'title': title, 'text': _fire_text(fire, None),
                         'time': fire.get('discovered'), 'until': None, 'link': link})
        before = record['fires'].get(fire['id'], {}).get('told', '')
        now_told = 'near' if close else 'far' if acres >= FIRE_FAR_ACRES and not out else ''
        if now_told and (before == '' or (now_told == 'near' and before == 'far')):
            if not first:
                if close:
                    _announce('fire', fire['id'], _fire_level(fire, km), True, title, _fire_text(fire, None), link)
                else:
                    _announce('fire', fire['id'], 'notice', False, title, _fire_text(fire, None), link)
            record['fires'][fire['id']] = {'time': now, 'told': now_told}
            changed = True
    if first:
        record['started']['fires'] = True
        changed = True

    # the banner: one line per event of the weather service, the message that lasts longest
    last: dict[str, dict] = {}
    for n in near:
        if n['kind'] == 'alert' and (n['title'] not in last or (n.get('until') or 0) > (last[n['title']].get('until') or 0)):
            last[n['title']] = n
    near = [n for n in near if n['kind'] != 'alert' or last[n['title']] is n]
    order = {'alert': 0, 'warning': 1, 'notice': 2}
    near.sort(key=lambda n: (order.get(n['level'], 3), -(n.get('time') or 0)))
    with _lock:
        _near = near
        if changed:
            _save_told()


# the pages --------------------------------------------------------------------------------------------

def status() -> dict:
    now = time.time()
    with _lock:
        sources = {}
        for name in SOURCES:
            store = _load(name)
            sources[name] = {'time': _checked.get(name) or store.get('time'), 'count': len(store['items']), 'error': _errors.get(name)}
        return {
            'settings': settings(),
            # why nothing is asked right now: off, offline, no-position, outside (not in the US), counties (no shapes yet)
            'reason': _reason,
            'state': next((s['state'] for s in map(_load, SOURCES) if s.get('state')), None),
            'counties': areas.counties_ready(),
            'sources': sources,
            'near': [{k: v for k, v in n.items() if k != 'code'} for n in _near if not n.get('until') or n['until'] > now],
            'news': [n for n in _news if n['time'] > now - journal.NEWS_AGE],
            'now': now,
        }


def alert(alert_id: str) -> dict | None:
    """One weather alert with its texts (the map popup)."""
    found = next((a for a in _load('nws')['items'] if a['id'] == alert_id), None)
    return {k: v for k, v in found.items() if k not in ('geometry', 'zones', 'same', 'key')} if found else None


_map: tuple[tuple, dict] | None = None


def map_data() -> dict:
    """Everything the map draws, as GeoJSON. Built again only when a source, a zone or the radio changed."""
    global _map
    radio = _radio_rows()
    with _lock:
        near = {n['id'] for n in _near}
        key = (_version, len(_zone_fails), areas.counties_ready(), tuple(r['id'] for r in radio), tuple(sorted(near)))
        if _map and _map[0] == key:
            return _map[1]
        nws, quakes, fires = _load('nws'), _load('quakes'), _load('fires')
    now = time.time()
    zones, points, shapes = [], [], []
    for a in nws['items']:
        if a.get('until') and a['until'] < now:
            continue
        shape = _alert_shape(a)
        if shape:
            zones.append({'type': 'Feature', 'geometry': shape, 'properties': {
                'id': f"a-{a['id']}", 'source': 'nws', 'level': _alert_level(a), 'title': a['event'], 'areas': a['areas'],
                'until': a.get('until'), 'near': f"a-{a['id']}" in near}})
    for row in radio:
        shape = areas.merged([g for g in (areas.same_geometry(area['code']) for area in row['areas']) if g])
        if shape:
            zones.append({'type': 'Feature', 'geometry': shape, 'properties': {
                'id': f"r-{row['id']}", 'source': 'radio', 'title': row['name'],
                'level': {'warning': 'alert', 'test': 'test'}.get(row['level'], 'notice'),
                'areas': ', '.join(area['label'] for area in row['areas']), 'until': row['expires'], 'frequency': row.get('frequency'),
                'near': f"r-{row['id']}" in near}})
    # the lesser first: a warning is drawn over an advisory of the same ground
    zones.sort(key=lambda f: {'test': 0, 'notice': 1, 'alert': 2}.get(f['properties']['level'], 1))
    quake_points = [{'type': 'Feature', 'geometry': {'type': 'Point', 'coordinates': [q['lon'], q['lat']]}, 'properties': {
        'id': f"q-{q['id']}", **{k: q[k] for k in ('mag', 'place', 'time', 'depth', 'url', 'felt', 'tsunami')}}} for q in quakes['items']]
    for f in fires['items']:
        properties = {'id': f"f-{f['id']}", **{k: f[k] for k in ('name', 'acres', 'contained', 'discovered', 'modified', 'county')}}
        points.append({'type': 'Feature', 'geometry': {'type': 'Point', 'coordinates': [f['lon'], f['lat']]}, 'properties': properties})
        if f.get('geometry'):
            shapes.append({'type': 'Feature', 'geometry': f['geometry'], 'properties': properties})
    collection = lambda features: {'type': 'FeatureCollection', 'features': features}
    data = {
        'alerts': collection(zones), 'quakes': collection(quake_points), 'fires': collection(points), 'perimeters': collection(shapes),
        'times': {'nws': nws.get('time'), 'quakes': quakes.get('time'), 'fires': fires.get('time')},
        'counties': areas.counties_ready(),
    }
    with _lock:
        _map = (key, data)
    return data


# the task ---------------------------------------------------------------------------------------------

_poke: asyncio.Event | None = None
_loop: asyncio.AbstractEventLoop | None = None
_force = False


def poke(force: bool = False) -> None:
    """Look again now (a setting changed, "Check now"). force: ask every source whatever its interval."""
    global _force
    _force = _force or force
    if _poke is not None and _loop is not None:
        _loop.call_soon_threadsafe(_poke.set)


class Runner:
    def __init__(self):
        self._client = None
        self._tried: dict[str, float] = {}
        self._fails: dict[str, int] = {}
        self._counties_tried = 0.0

    def client(self):
        if self._client is None:
            import httpx
            self._client = httpx.AsyncClient(timeout=25, follow_redirects=True, headers={'User-Agent': USER_AGENT})
        return self._client

    async def run(self) -> None:
        global _poke, _loop
        _poke, _loop = asyncio.Event(), asyncio.get_running_loop()
        await asyncio.sleep(12)   # the hub's start first
        while True:
            try:
                await self.tick()
            except Exception:
                log.exception('hazards: the round failed')
            try:
                await asyncio.wait_for(_poke.wait(), TICK_SECONDS)
            except asyncio.TimeoutError:
                pass
            _poke.clear()

    async def tick(self) -> None:
        global _reason, _force
        force, _force = _force, False
        cfg, position = settings(), location.load()
        where: dict = {}
        if position:
            where = {'lat': position['lat'], 'lon': position['lon'], 'fips': areas.locate(position['lat'], position['lon'])}
        reason = None
        if not cfg['online']:
            reason = 'off'
        elif not await asyncio.to_thread(has_route):
            reason = 'offline'
        elif not position:
            reason = 'no-position'
        if reason is None and not areas.counties_ready():
            reason = 'counties'
            if force or time.time() - self._counties_tried > 600:
                self._counties_tried = time.time()
                try:
                    await areas.download_counties(self.client())
                    where['fips'] = areas.locate(position['lat'], position['lon'])
                    reason = None
                    log.info('county shapes stored')
                except Exception as e:
                    _errors['counties'] = _short(e)
                    log.warning('county shapes: %s', e)
        if reason is None and not where.get('fips'):
            reason = 'outside'
        _where.clear()
        _where.update(where)
        if reason is None:
            fips = where['fips'][:2]
            place = {'fips': fips, 'code': same.STATES.get(fips), 'bbox': areas.state_bbox(fips)}
            if place['code'] and place['bbox']:
                for name in SOURCES:
                    await self.fetch(name, place, force)
                await self.zones()
            else:
                reason = 'outside'
        _reason = reason
        await asyncio.to_thread(evaluate)

    async def fetch(self, name: str, place: dict, force: bool) -> None:
        store, now = _load(name), time.time()
        fails = self._fails.get(name, 0)
        wait = min(INTERVALS[name] * 2 ** fails, RETRY_MAX) if fails else INTERVALS[name]
        moved = store.get('state') != place['code']
        if not force and not moved and now - max(self._tried.get(name, 0), _checked.get(name, 0) if not fails else 0) < wait:
            return
        self._tried[name] = now
        try:
            items = await FETCH[name](self.client(), place)
        except Exception as e:
            self._fails[name] = fails + 1
            _errors[name] = _short(e)
            log.warning('%s: %s', name, e)
            return
        self._fails.pop(name, None)
        await asyncio.to_thread(_keep, name, place['code'], items)

    async def zones(self) -> None:
        """The shapes of the zones the alerts name, a few a round, each fetched once for good."""
        global _version
        missing: list[str] = []
        for a in _load('nws')['items']:
            if not a.get('geometry'):
                missing += [url for url in _zones_missing(a) if url not in missing]
        for url in missing[:ZONES_A_TICK]:
            try:
                await areas.fetch_zone(self.client(), url)
                _version += 1
            except Exception as e:
                _zone_fails[url] = _zone_fails.get(url, 0) + 1
                log.warning('zone %s: %s', url, e)
        if len(missing) > ZONES_A_TICK:
            poke()   # the rest right after, not in half a minute


def _short(e: Exception) -> str:
    text = str(e) or type(e).__name__
    return text if len(text) <= 140 else text[:139] + '…'


runner = Runner()
