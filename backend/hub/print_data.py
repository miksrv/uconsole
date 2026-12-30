"""What the presets print: the figures of a strip, gathered by the hub from its own stores.

The print service only lays a strip out (print_strips.py); it reads no database. Each function here returns the
plain data of one preset. A part that has nothing (a section never used, a database that is not there) is left
out, and the strip leaves it out too. Blocking: called through asyncio.to_thread.
"""

import json
import logging
import socket
import sqlite3
import time
from pathlib import Path

from . import adsb_data, adsbdb, alerts, areas, features, gps, hazards, health, location, maps, meshdb, metrics, power, sensorsdb, sondesdb, system, trackheard
from .config import STATE_DIR
from .geo import distance_km

log = logging.getLogger('printer')
HOURS = 24

PORTS = {
    'TEXT_MESSAGE_APP': 'Text messages', 'POSITION_APP': 'Positions', 'NODEINFO_APP': 'Node info',
    'TELEMETRY_APP': 'Telemetry', 'ENCRYPTED': 'Encrypted', 'STORE_FORWARD_APP': 'Store and forward',
    'ROUTING_APP': 'Routing', 'TRACEROUTE_APP': 'Traceroutes', 'NEIGHBORINFO_APP': 'Neighbor info',
    'WAYPOINT_APP': 'Waypoints', 'MAP_REPORT_APP': 'Map reports', 'RANGE_TEST_APP': 'Range tests',
}


def _part(name: str, read):
    """One part of a strip, or None when its store cannot be read: the rest is still printed."""
    try:
        return read()
    except (sqlite3.Error, OSError, ValueError, KeyError, TypeError) as e:
        log.info('%s is left out of the strip: %s', name, e)
        return None


def _head() -> dict:
    return {'host': socket.gethostname(), 'time': time.time()}


def _count(db: sqlite3.Connection, query: str, *args) -> int:
    return db.execute(query, args).fetchone()[0] or 0


def _mesh_totals() -> dict | None:
    db = meshdb.connect()
    try:
        nodes = _count(db, 'SELECT COUNT(*) FROM nodes')
        return nodes and {'nodes': nodes, 'messages': _count(db, 'SELECT COUNT(*) FROM messages WHERE emoji = 0'),
                          'packets': _count(db, 'SELECT COUNT(*) FROM packets')}
    finally:
        db.close()


def _adsb_totals() -> dict | None:
    db = adsbdb.connect()
    try:
        row = db.execute('SELECT COUNT(*) AS aircraft, MAX(max_dist) AS farthest FROM aircraft').fetchone()
        return row['aircraft'] and {'aircraft': row['aircraft'], 'farthest': row['farthest'],
                                    'messages': _count(db, 'SELECT SUM(messages) FROM hourly')}
    finally:
        db.close()


def _sensor_totals() -> dict | None:
    db = sensorsdb.connect()
    try:
        sensors = _count(db, 'SELECT COUNT(*) FROM devices')
        return sensors and {'sensors': sensors, 'packets': _count(db, 'SELECT COUNT(*) FROM packets')}
    finally:
        db.close()


def _sonde_totals() -> dict | None:
    db = sondesdb.connect()
    try:
        row = db.execute('SELECT COUNT(*) AS sondes, SUM(frames) AS frames, MAX(max_alt) AS highest FROM sondes').fetchone()
        return row['sondes'] and dict(row)
    finally:
        db.close()


def _track_totals() -> dict | None:
    tracks = gps.get().tracks()
    return tracks and {'tracks': len(tracks), 'metres': sum(t.get('distance') or 0 for t in tracks),
                       'points': sum(t.get('points') or 0 for t in tracks)}


def overall(throttled: list[str] | None = None) -> dict:
    """The whole uConsole on one sheet: how it is, how much is stored and received."""
    uptime = float(Path('/proc/uptime').read_text().split()[0]) if Path('/proc/uptime').exists() else None
    storage = _part('storage', system.storage) or {}
    latest = metrics.metrics.latest or {}
    return {**_head(), 'uptime': uptime,
            'storage': {key: storage.get(key) for key in ('total', 'free', 'hub')} if storage.get('total') else None,
            'kept': [[item['name'], item['bytes']] for item in storage.get('items') or [] if item['bytes'] >= 1e6][:8],
            'load': {key: latest.get(key) for key in ('cpu', 'memory', 'temperature', 'battery')} if latest else None,
            'health': _part('health', lambda: [{'label': c['label'], 'state': c['state'], 'text': c['text']} for c in health.collect(throttled)
                                              if c['id'] != 'teletype']),     # a state, not a part's health
            'mesh': _part('mesh', _mesh_totals), 'adsb': _part('adsb', _adsb_totals),
            'sensors': _part('sensors', _sensor_totals), 'sondes': _part('sondes', _sonde_totals),
            'tracks': _part('tracks', _track_totals)}


def _hours(counts: dict[int, float], now: float | None = None) -> list[list]:
    """[label, value] of each of the last 24 hours from {unix hour: value}; every third hour is named, by the device's clock."""
    last = int((now or time.time()) // 3600)
    columns = []
    for hour in range(last - 23, last + 1):
        at = time.localtime(hour * 3600)
        columns.append([f'{at.tm_hour:02d}' if at.tm_hour % 3 == 0 else '', counts.get(hour, 0)])
    return columns


def _by_hour(counted) -> dict[int, float]:
    """{unix hour: sum} from (time, count) pairs, whatever the width of their buckets."""
    hours: dict[int, float] = {}
    for at, count in counted:
        hours[int(at // 3600)] = hours.get(int(at // 3600), 0) + count
    return hours


def sensors() -> dict:
    """The sensors over the last day: how many, of what kind, which models, packets by the hour."""
    since = time.time() - HOURS * 3600
    db = sensorsdb.connect()
    try:
        total = _count(db, 'SELECT COUNT(*) FROM devices')
        kinds: dict[str, int] = {}
        models: dict[str, int] = {}
        heard = 0
        for row in db.execute('SELECT model, data FROM devices WHERE last >= ?', (since,)):
            try:
                event = json.loads(row['data'] or '{}')
            except ValueError:
                event = {}
            kind = sensorsdb.kind(row['model'], event) or 'other'
            kinds[kind] = kinds.get(kind, 0) + 1
            models[row['model']] = models.get(row['model'], 0) + 1
            heard += 1
        hours = {int(b): n for b, n in db.execute('SELECT CAST(time / 3600 AS INTEGER) AS b, COUNT(*) FROM packets WHERE time >= ? GROUP BY b', (since,))}
        new = _count(db, 'SELECT COUNT(*) FROM devices WHERE first >= ?', since)
        return {**_head(), 'hours': HOURS, 'total': total, 'heard': heard, 'new': new, 'packets': sum(hours.values()),
                'packetsKept': _count(db, 'SELECT COUNT(*) FROM packets'), 'placed': _count(db, 'SELECT COUNT(DISTINCT device) FROM places'),
                'kinds': sorted(kinds.items(), key=lambda k: -k[1]), 'models': sorted(models.items(), key=lambda m: -m[1])[:8],
                'columns': _hours(hours) if hours else []}
    finally:
        db.close()


def mesh() -> dict:
    """The mesh over the last day, as the Activity tab of the Mesh page counts it."""
    db = meshdb.connect()
    try:
        stats = meshdb.stats(db, HOURS, meshdb.me_position(db, location.load()))
        names = meshdb.node_names(db)

        def name(node: str) -> str:
            known = names.get(node, {})
            return known.get('long') or known.get('short') or node

        records = stats['records'] or {}
        busy = [u['channelUtilization'] for u in stats['utilization'] if u.get('channelUtilization') is not None]
        return {
            **_head(), 'hours': HOURS, 'totals': stats['totals'],
            'columns': _hours(_by_hour((row['t'], sum(row['ports'].values())) for row in stats['series'])),
            'ports': sorted(((PORTS.get(port) or port.removesuffix('_APP').replace('_', ' ').capitalize(), n)
                             for port, n in stats['ports'].items()), key=lambda p: -p[1]),
            'hops': [[int(h), n] for h, n in sorted(stats['hops'].items(), key=lambda h: int(h[0]))],
            'talkers': [{'name': name(t['id']), 'packets': t['packets']} for t in stats['talkers'][:5]],
            'relays': [{'name': name(r['id']), 'packets': r['packets']} for r in stats['relays'][:3]],
            'farthestDirect': records.get('farthestDirect') and {k: records['farthestDirect'].get(k) for k in ('km', 'snr')},
            'farthestHeard': records.get('farthestHeard') and {k: records['farthestHeard'].get(k) for k in ('km', 'hops')},
            'channel': {'mean': sum(busy) / len(busy), 'peak': max(busy)} if busy else None,
        }
    finally:
        db.close()


def adsb() -> dict:
    """Aircraft over the last day and since the first one."""
    db = adsbdb.connect()
    try:
        stats = adsbdb.stats(db, HOURS)
    finally:
        db.close()
    known = adsb_data.lookup(stats['hexes'])
    types: dict[str, int] = {}
    operators: dict[str, int] = {}
    for info in known.values():
        if info.get('type'):
            types[info['type']] = types.get(info['type'], 0) + 1
        if info.get('owner'):
            operators[info['owner']] = operators.get(info['owner'], 0) + 1

    def top(counts: dict[str, int], rows: int) -> list:
        return sorted(counts.items(), key=lambda c: -c[1])[:rows]

    def flights(rows: list[dict], key: str) -> list:
        return [[r.get('callsign') or r['hex'].upper(), r[key]] for r in rows[:3]]

    return {
        **_head(), 'hours': HOURS,
        'columns': _hours({int(r['hour']): r['aircraft'] or 0 for r in stats['series']}) if stats['totals'].get('aircraft') else [],
        'day': stats['totals'] if stats['totals'].get('aircraft') else None,
        'allTime': stats['allTime'] if stats['allTime'].get('aircraft') else None,
        'farthest': flights(stats['farthest'], 'max_dist'), 'highest': flights(stats['highest'], 'max_alt'),
        'types': top(types, 5), 'operators': top(operators, 5),
        'military': sum(1 for info in known.values() if info.get('military')),
        'emergencies': len(stats['emergencies']),
    }


# The summary -------------------------------------------------------------------------------------------------

QUAKE_KM = 50           # an earthquake this close is listed and drawn; the rest of the state is a number
DETAIL_HOURS = 48       # up to here hours and the texts of messages; a longer period is days and totals
TEXTS = 6
MAX_HOURS = 7 * 24      # the earthquakes are kept a week, the packets of the mesh two


def _summary_alerts(since: float) -> list[dict]:
    """What is in force near the device, and what the weather radio said in the period (the hub does not keep
    internet alerts that have ended)."""
    rows, seen = [], set()
    for near in hazards.status()['near']:
        if near['kind'] not in ('alert', 'radio', 'fire'):
            continue
        full = hazards.alert(near['id'][2:]) if near['kind'] == 'alert' else None
        seen.add(near['id'])
        rows.append({'title': near['title'], 'from': (full or {}).get('onset'), 'until': near.get('until'),
                     'received': near.get('since') or near.get('time'),
                     'source': {'alert': 'weather service', 'radio': 'weather radio', 'fire': 'wildfire'}[near['kind']]})
    db = alerts.connect()
    try:
        for row in db.execute("SELECT id, name, received, expires FROM alerts WHERE received >= ? AND level != 'test' ORDER BY received", (since,)):
            if f"r-{row['id']}" not in seen:
                rows.append({'title': row['name'], 'from': None, 'until': row['expires'], 'received': row['received'], 'source': 'weather radio'})
    finally:
        db.close()
    return rows


def _cities(box: tuple[float, float, float, float]) -> list[list]:
    """[name, lat, lon] of the towns in a box, the largest first: from the search index of the stored maps."""
    west, south, east, north = (round(v * 1e5) for v in box)
    found: dict[str, tuple] = {}
    for path in sorted((STATE_DIR / 'search').glob('*.db')):
        db = sqlite3.connect(f'file:{path}?mode=ro', uri=True)
        try:
            for name, lon, lat, size in db.execute(
                    "SELECT name, lon, lat, size FROM place WHERE kind = 'city' AND lon BETWEEN ? AND ? AND lat BETWEEN ? AND ? "
                    'ORDER BY size DESC LIMIT 12', (west, east, south, north)):
                found.setdefault(name, (size, lat / 1e5, lon / 1e5))
        except sqlite3.Error:
            pass    # an index that is being built
        finally:
            db.close()
    return [[name, lat, lon] for name, (_size, lat, lon) in sorted(found.items(), key=lambda c: -c[1][0])[:12]]


def _summary_quakes(since: float) -> dict | None:
    where = location.load()
    quakes = [f['properties'] | {'lon': f['geometry']['coordinates'][0], 'lat': f['geometry']['coordinates'][1]}
              for f in hazards.map_data()['quakes']['features']]
    quakes = [q for q in quakes if q['time'] >= since]
    if not where or not quakes:
        return None
    near = []
    for q in quakes:
        km = distance_km(where['lat'], where['lon'], q['lat'], q['lon'])
        if km <= QUAKE_KM:
            near.append({'time': q['time'], 'mag': q['mag'], 'km': km, 'lat': q['lat'], 'lon': q['lon'], 'place': q.get('place') or ''})
    if not near:
        return {'near': [], 'all': len(quakes), 'km': QUAKE_KM, 'least': hazards.QUAKE_MIN_MAGNITUDE}
    near.sort(key=lambda q: q['time'])
    # the ground the small map shows, with room to spare: the strip decides the exact window
    lats, lons = [q['lat'] for q in near] + [where['lat']], [q['lon'] for q in near] + [where['lon']]
    box = (min(lons) - 1.2, min(lats) - 0.8, max(lons) + 1.2, max(lats) + 0.8)
    return {'near': near, 'all': len(quakes), 'km': QUAKE_KM, 'least': hazards.QUAKE_MIN_MAGNITUDE,
            'me': [where['lat'], where['lon']], 'land': _part('counties', lambda: areas.shores(box, 0.003)) or [],
            'cities': _part('cities', lambda: _cities(box)) or []}


def _summary_mesh(since: float, now: float, hours: float) -> dict | None:
    db = meshdb.connect()
    try:
        packets, nodes = db.execute("SELECT COUNT(*), COUNT(DISTINCT from_id) FROM packets WHERE time >= ? AND direction = 'in'", (since,)).fetchone()
        if not packets:
            return None
        new = _count(db, "SELECT COUNT(*) FROM (SELECT from_id FROM packets WHERE direction = 'in' GROUP BY from_id HAVING MIN(time) >= ?)", since)
        # by the time the hub logged the packet: `messages.rx_time` is the radio's clock, which was found a day ahead
        said = ("FROM packets p CROSS JOIN messages m ON m.packet_id = p.packet_id AND m.from_id = p.from_id "
                "WHERE p.time >= ? AND p.direction = 'in' AND p.port = 'TEXT_MESSAGE_APP' AND m.direction = 'in' AND m.emoji = 0")
        messages = _count(db, f'SELECT COUNT(DISTINCT m.id) {said}', since)
        detailed = hours <= DETAIL_HOURS
        step = 3600 if detailed else 86400
        shift = time.localtime(now).tm_gmtoff
        counts = {b: n for b, n in db.execute(
            "SELECT CAST((time + ?) / ? AS INTEGER) AS b, COUNT(*) FROM packets WHERE time >= ? AND direction = 'in' GROUP BY b", (shift, step, since))}
        first, last = int((since + shift) // step), int((now + shift) // step)
        if detailed and last - first > 23:
            first = last - 23       # 24 columns: the hour that is cut at the start of the period is left out
        columns = []
        for b in range(first, last + 1):
            at = time.gmtime(b * step)
            label = (f'{at.tm_hour:02d}' if at.tm_hour % 3 == 0 or last - first < 12 else '') if detailed else f'{at.tm_mday}'
            columns.append([label, counts.get(b, 0)])
        texts = []
        if detailed and messages:
            names = meshdb.node_names(db)
            for row in db.execute(f'SELECT MIN(p.time) AS time, m.from_id, m.text {said} GROUP BY m.id ORDER BY time DESC LIMIT ?', (since, TEXTS)):
                known = names.get(row['from_id'], {})
                texts.insert(0, {'time': row['time'], 'id': row['from_id'] or '?', 'from': known.get('short') or known.get('long') or '', 'text': row['text']})
        return {'packets': packets, 'nodes': nodes, 'new': new, 'messages': messages, 'by': 'hour' if detailed else 'day',
                'columns': columns, 'texts': texts}
    finally:
        db.close()


def _summary_received(since: float, hours: float) -> dict:
    def aircraft():
        db = adsbdb.connect()
        try:
            totals = adsbdb.stats(db, hours)['totals']
            return totals['aircraft'] and {'aircraft': totals['aircraft'], 'farthest': totals['max_dist']}
        finally:
            db.close()

    def sensors():
        db = sensorsdb.connect()
        try:
            n, packets = db.execute('SELECT COUNT(DISTINCT device), COUNT(*) FROM packets WHERE time >= ?', (since,)).fetchone()
            return packets and {'sensors': n, 'packets': packets}
        finally:
            db.close()

    def sondes():
        db = sondesdb.connect()
        try:
            row = db.execute('SELECT COUNT(*) AS sondes, MAX(max_alt) AS highest FROM sondes WHERE last >= ?', (since,)).fetchone()
            return row['sondes'] and dict(row)
        finally:
            db.close()

    return {'adsb': _part('adsb', aircraft), 'sensors': _part('sensors', sensors), 'sondes': _part('sondes', sondes)}


def _summary_system(throttled: list[str] | None) -> dict:
    checks = health.collect(throttled)
    heat = [v for v in metrics.metrics.history('24h')['temperature'] if v is not None]
    return {'state': health.summary(checks),
            'problems': [{'label': c['label'], 'text': c['text']} for c in checks if c['state'] in ('warn', 'fail')],
            'battery': power.monitor.percent, 'charging': (power.monitor.last or {}).get('status') in ('Charging', 'Full'),
            'heat': [min(heat), max(heat)] if heat else None,
            'uptime': float(Path('/proc/uptime').read_text().split()[0]) if Path('/proc/uptime').exists() else None}


def summary(hours: float = HOURS, throttled: list[str] | None = None) -> dict:
    """What happened in the last hours: alerts, earthquakes nearby, the mesh, what else was received, the device."""
    hours = min(MAX_HOURS, max(1.0, float(hours)))
    head = _head()
    since = head['time'] - hours * 3600
    return {**head, 'hours': hours, 'since': since,
            'alerts': _part('alerts', lambda: _summary_alerts(since)) or [],
            'quakes': _part('quakes', lambda: _summary_quakes(since)),
            'mesh': _part('mesh', lambda: _summary_mesh(since, head['time'], hours)),
            **_summary_received(since, hours),
            'system': _part('system', lambda: _summary_system(throttled))}


# A track -----------------------------------------------------------------------------------------------------

LINE_POINTS = 1500      # of a track on the map: the paper is 384 dots wide
PROFILE_POINTS = 340
SMOOTH = 15             # points each way: the altitude of a GPS wanders by metres


def _thin(points: list, most: int) -> list:
    """At most about `most` of the points, evenly taken; the last one always stays."""
    step = -(-len(points) // most)
    return points if step <= 1 else points[::step] + ([] if (len(points) - 1) % step == 0 else points[-1:])


def _map_file(lats: list[float], lons: list[float]) -> str | None:
    """The stored map that holds the whole track; failing that, the one that holds its middle."""
    lat, lon = (min(lats) + max(lats)) / 2, (min(lons) + max(lons)) / 2
    middle = None
    for name, box in maps.boxes().items():
        if not box:
            continue
        if box[0] <= min(lons) and box[2] >= max(lons) and box[1] <= min(lats) and box[3] >= max(lats):
            return str(maps.file_path(name))
        if box[0] <= lon <= box[2] and box[1] <= lat <= box[3]:
            middle = str(maps.file_path(name))
    return middle


def _found_on_the_way(track_id: int) -> dict | None:
    heard = trackheard.heard(track_id)
    if not heard:
        return None
    kinds: dict[str, int] = {}
    for device, kind in {s['device']: s['kind'] for s in heard['sensors']}.items():
        kinds[kind or 'other'] = kinds.get(kind or 'other', 0) + 1
    count = lambda scans: len({str(item[0]) for scan in scans for item in scan.get('items') or []})
    return {'sensors': sum(kinds.values()), 'kinds': sorted(kinds.items(), key=lambda k: -k[1])[:4],
            'bluetooth': count(heard['bluetooth']), 'wifi': count(heard['wifi'])}


def track(track_id: int) -> dict | None:
    """A recorded track: its line for the map with the distance marks, the figures, the altitude along it."""
    follower = gps.get()
    found = follower.track(track_id)
    rows = follower.db.execute('SELECT time, lat, lon, alt FROM points WHERE track_id = ? ORDER BY time', (track_id,)).fetchall() if found else []
    if len(rows) < 2:
        return None
    # the way walked up to each point, stretched to the distance the track was stored with
    along = [0.0]
    for a, b in zip(rows, rows[1:]):
        along.append(along[-1] + distance_km(a['lat'], a['lon'], b['lat'], b['lon']))
    km = (found['distance'] or 0) / 1000 or along[-1]
    if along[-1]:
        along = [v * km / along[-1] for v in along]
    every = next((s for s in (1, 2, 5, 10, 20, 50, 100) if km / s <= 12), 200)
    marks, at = [], every
    for i, v in enumerate(along):
        if v >= at:
            # after a gap in the track (a tunnel, a pause) the point carries the last mark it passed
            at += every * int((v - at) // every)
            marks.append([rows[i]['lat'], rows[i]['lon'], f'{at:g}'])
            at += every
    line = [[round(r['lat'], 6), round(r['lon'], 6)] for r in _thin(rows, LINE_POINTS)]
    high = [(v, r['alt']) for v, r in zip(along, rows) if r['alt'] is not None]
    profile = []
    if len(high) >= 10 and km:
        heights = [h for _, h in high]
        smooth = [sum(heights[max(0, i - SMOOTH):i + SMOOTH + 1]) / len(heights[max(0, i - SMOOTH):i + SMOOTH + 1]) for i in range(len(heights))]
        step = max(1, len(high) // PROFILE_POINTS)
        profile = [[round(high[i][0], 3), round(smooth[i], 1)] for i in range(0, len(high), step)]
    lats, lons = [r['lat'] for r in rows], [r['lon'] for r in rows]
    return {**_head(), 'id': track_id, 'name': found['name'], 'start': rows[0]['time'], 'end': rows[-1]['time'], 'km': km,
            'points': found['points'] or len(rows), 'line': line, 'marks': marks, 'profile': profile,
            'heard': _part('heard', lambda: _found_on_the_way(track_id)), 'map': _part('map', lambda: _map_file(lats, lons))}


# Cards: one thing on a strip ----------------------------------------------------------------------------------

def map_at(lat: float, lon: float) -> str | None:
    """The stored map that holds a point (also for a map in a label)."""
    return _map_file([lat], [lon])


def node(node_id: str) -> dict | None:
    """A mesh node as the hub knows it. Its QR code holds the place it last told, when it told one: the hub does
    not keep a node's public key, so a code that adds it as a contact cannot be made."""
    db = meshdb.connect()
    try:
        row = db.execute('SELECT * FROM nodes WHERE id = ?', (node_id,)).fetchone()
        if not row:
            return None
        row = dict(row)
        since = time.time() - HOURS * 3600
        day = _count(db, "SELECT COUNT(*) FROM packets WHERE from_id = ? AND direction = 'in' AND time >= ?", node_id, since)
        me = meshdb.me_position(db, location.load())
    finally:
        db.close()
    placed = row.get('lat') is not None and row.get('lon') is not None
    keys = ('id', 'long_name', 'short_name', 'hw', 'role', 'first_seen', 'last_heard', 'snr', 'rssi', 'hops', 'via_mqtt', 'battery', 'voltage',
            'channel_util', 'air_util', 'uptime', 'temperature', 'humidity', 'pressure', 'packets', 'direct_time', 'alt', 'pos_time')
    return {**_head(), **{k: row.get(k) for k in keys}, 'day': day,
            'at': [row['lat'], row['lon']] if placed else None,
            'km': distance_km(me['lat'], me['lon'], row['lat'], row['lon']) if placed and me else None,
            'map': _part('map', lambda: map_at(row['lat'], row['lon'])) if placed else None}


def channel(index: int) -> dict | None:
    """A channel of the user's node: its name and the link that adds it, with its key, to another node."""
    db = meshdb.connect()
    try:
        found = next((c for c in meshdb.get_state(db, 'channels', []) if c['index'] == index), None)
    finally:
        db.close()
    if not found or not found.get('url'):
        return None
    return {**_head(), 'index': index, 'name': found['name'], 'url': found['url']}


def aircraft(hex_id: str) -> dict | None:
    """An aircraft: what the offline database says of it, how it was received, the way of its last pass."""
    hex_id = hex_id.strip().lower()
    db = adsbdb.connect()
    try:
        row = adsbdb.aircraft(db, hex_id)
        if not row:
            return None
        passes = adsbdb.sightings_of(db, hex_id, 5)
        callsigns = adsbdb.callsigns_of(db, hex_id)
        line = []
        for seen in passes:     # the latest pass that has a way to draw
            line = [[r['lat'], r['lon']] for r in db.execute('SELECT lat, lon FROM positions WHERE sighting = ? ORDER BY time', (seen['id'],))]
            if len(line) >= 2:
                break
    finally:
        db.close()
    station = location.load()
    lats, lons = [p[0] for p in line], [p[1] for p in line]
    return {**_head(), 'hex': hex_id, 'aircraft': row, 'info': adsb_data.lookup([hex_id]).get(hex_id), 'country': (adsb_data.country(hex_id) or {}).get('name'),
            'callsigns': callsigns[:6], 'passes': [{k: p.get(k) for k in ('start', 'end', 'callsign', 'max_alt', 'min_dist', 'max_dist')} for p in passes],
            'line': _thin(line, 600) if len(line) >= 2 else [],
            'station': [station['lat'], station['lon']] if station and len(line) >= 2 else None,
            'map': _part('map', lambda: _map_file(lats, lons)) if len(line) >= 2 else None}


SENSOR_HOURS = 24
SENSOR_SERIES = ('temperature_C', 'temperature_F', 'humidity', 'pressure_hPa', 'pressure_kPa', 'pressure_PSI', 'wind_avg_km_h', 'rain_mm')


def sensor(device_id: int) -> dict | None:
    """A sensor: what it is, how it is heard, its last values and a day of the first value worth a chart."""
    from . import sensors_api       # the hub's one kept connection to sensors.db
    since = time.time() - SENSOR_HOURS * 3600
    with sensors_api._db() as db:
        row = db.execute('SELECT * FROM devices WHERE id = ?', (device_id,)).fetchone()
        if not row:
            return None
        found = sensors_api._device(row)
        readings = db.execute('SELECT time, data FROM readings WHERE device = ? AND time >= ? ORDER BY time', (device_id, since)).fetchall()
        place = db.execute('SELECT lat, lon, accuracy FROM places WHERE device = ? ORDER BY rssi IS NULL, rssi DESC, accuracy IS NULL, accuracy, '
                           'time DESC LIMIT 1', (device_id,)).fetchone()
    series, field, start = [], None, None
    values = [(r['time'], json.loads(r['data'])) for r in readings]
    for name in SENSOR_SERIES:
        points = [(t, v[name]) for t, v in values if isinstance(v.get(name), (int, float))]
        if len(points) >= 5 and points[-1][0] - points[0][0] >= 1800:
            start = points[0][0]
            series, field = [[round((t - start) / 3600, 3), v] for t, v in _thin(points, PROFILE_POINTS)], name
            break
    return {**_head(), **{k: found[k] for k in ('id', 'model', 'ident', 'channel', 'first', 'last', 'count', 'freq', 'rssi', 'snr', 'name', 'values', 'kind')},
            'series': series, 'field': field, 'seriesStart': start,
            'at': [place['lat'], place['lon']] if place else None, 'accuracy': place['accuracy'] if place else None}


def point(feature_id: int) -> dict | None:
    """A point the user saved on the map: its name, note and address, the streets around it, where it is."""
    found = features.get(feature_id)
    if not found or found['geometry'].get('type') != 'Point':
        return None
    lon, lat = found['geometry']['coordinates'][:2]
    properties = found['properties']
    return {**_head(), 'id': feature_id, 'name': properties['name'], 'note': properties.get('note') or '', 'address': properties.get('address') or '',
            'at': [lat, lon], 'map': _part('map', lambda: map_at(lat, lon))}


def sonde(sonde_id: int) -> dict | None:
    """A weather balloon's flight: what was heard, its way, how high it went, and where it comes down: the sheet
    to take along when going to look for it."""
    db = sondesdb.connect()
    try:
        row = db.execute('SELECT * FROM sondes WHERE id = ?', (sonde_id,)).fetchone()
        if not row:
            return None
        frames = db.execute('SELECT time, lat, lon, alt, vel_h, heading, vel_v, dist FROM frames WHERE sonde = ? ORDER BY time', (sonde_id,)).fetchall()
    finally:
        db.close()
    site = sondesdb.launch_site(row)
    placed = [f for f in frames if f['lat'] is not None and f['lon'] is not None]
    line = [[f['lat'], f['lon']] for f in _thin(placed, 600)]
    high = [f for f in frames if f['alt'] is not None]
    profile = [[round((f['time'] - high[0]['time']) / 60, 2), round(f['alt'] / 1000, 2)] for f in _thin(high, PROFILE_POINTS)] if len(high) >= 5 else []
    forecast = _part('forecast', lambda: sondesdb.forecast(frames, site))
    burst = _part('burst', lambda: sondesdb.burst(frames))
    station = sondesdb.station()
    kind = row['type'] or ''
    spots = [p[0] for p in line] + ([forecast['lat']] if forecast else []), [p[1] for p in line] + ([forecast['lon']] if forecast else [])
    return {**_head(), 'id': sonde_id, 'serial': row['serial'], 'model': row['subtype'] or sondesdb.MODELS.get(kind.upper(), kind), 'freq': row['freq'],
            'first': row['first'], 'last': row['last'], 'frames': row['frames'], 'highest': row['max_alt'], 'phase': sondesdb.phase(row),
            'site': (site or {}).get('name'), 'farthest': max((f['dist'] for f in frames if f['dist'] is not None), default=None),
            'lastPlace': [row['last_lat'], row['last_lon'], row['last_alt']] if row['last_lat'] is not None else None,
            'line': line if len(line) >= 2 else [], 'profile': profile, 'burst': burst,
            'forecast': {k: forecast[k] for k in ('lat', 'lon', 'time', 'falling')} if forecast else None,
            'station': [station['lat'], station['lon']] if station and len(line) >= 2 else None,
            'map': _part('map', lambda: _map_file(*spots)) if len(line) >= 2 else None}


def _unwrapped(text: str) -> str:
    """A forecaster's text without its hard line breaks: a paragraph is a paragraph again."""
    return '\n'.join(' '.join(part.split()) for part in (text or '').replace('\r', '').split('\n\n') if part.strip())


def hazard(ident: str) -> dict | None:
    """One thing of the Hazards layer by its id on the map: a weather alert (a-), an alert of the weather radio (r-),
    an earthquake (q-)."""
    kind, _, key = ident.partition('-')
    where = location.load()
    if kind == 'a':
        found = hazards.alert(key)
        return found and {**_head(), 'kind': 'alert', 'title': found['event'], 'headline': found.get('headline') or '',
                          'text': _unwrapped(found.get('description') or ''), 'what': _unwrapped(found.get('instruction') or ''),
                          'areas': found.get('areas') or '', 'sender': found.get('sender') or '', 'severity': found.get('severity'),
                          'from': found.get('onset'), 'until': found.get('until'), 'sent': found.get('sent')}
    if kind == 'r' and key.isdigit():
        db = alerts.connect()
        try:
            row = db.execute('SELECT * FROM alerts WHERE id = ?', (int(key),)).fetchone()
            found = alerts._row(row) if row else None
        finally:
            db.close()
        return found and {**_head(), 'kind': 'radio', 'title': found['name'], 'areas': ', '.join(a['label'] for a in found['areas']),
                          'sender': found.get('originator') or '', 'from': found.get('issued'), 'until': found.get('expires'),
                          'received': found['received'], 'frequency': found.get('frequency'), 'station': found.get('sender')}
    if kind == 'q':
        quake = next((f for f in hazards.map_data()['quakes']['features'] if f['properties']['id'] == ident), None)
        if not quake:
            return None
        lon, lat = quake['geometry']['coordinates'][:2]
        properties = quake['properties']
        box = (lon - 1.2, lat - 0.8, lon + 1.2, lat + 0.8)
        return {**_head(), 'kind': 'quake', **{k: properties.get(k) for k in ('mag', 'place', 'depth', 'felt', 'tsunami')}, 'at': properties.get('time'), 'lat': lat, 'lon': lon,
                'km': distance_km(where['lat'], where['lon'], lat, lon) if where else None, 'me': [where['lat'], where['lon']] if where else None,
                'land': _part('counties', lambda: areas.shores(box, 0.003)) or [], 'cities': _part('cities', lambda: _cities(box)) or []}
    return None


PRESETS = {'overall': overall, 'mesh': mesh, 'adsb': adsb, 'sensors': sensors, 'summary': summary}
CARDS = {'node': node, 'channel': channel, 'aircraft': aircraft, 'sensor': sensor, 'point': point, 'track': track, 'sonde': sonde, 'hazard': hazard}
