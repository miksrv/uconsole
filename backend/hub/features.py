"""Things the user puts on the map: points, routes (lines) and areas (polygons).

Stored in /var/lib/uconsole-hub/features.db with their GeoJSON geometry. Import and export:
GPX (waypoints, routes, tracks), GeoJSON and KML in; GPX and GeoJSON out. Everything works offline.
"""

import json
import math
import re
import sqlite3
import threading
import time
from collections.abc import Callable
import xml.etree.ElementTree as ET
from xml.sax.saxutils import escape

from .config import STATE_DIR

DB_PATH = STATE_DIR / 'features.db'
KINDS = {'point': 'Point', 'route': 'LineString', 'area': 'Polygon'}
MAX_VERTICES = 20000
MAX_IMPORT_BYTES = 20 * 1024 * 1024

SCHEMA = """
CREATE TABLE IF NOT EXISTS features (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    kind     TEXT NOT NULL,
    name     TEXT NOT NULL,
    note     TEXT NOT NULL DEFAULT '',
    color    TEXT NOT NULL DEFAULT '',
    icon     TEXT NOT NULL DEFAULT '',
    route    TEXT NOT NULL DEFAULT '',
    geometry TEXT NOT NULL,
    created  REAL NOT NULL,
    updated  REAL NOT NULL
);
"""


class FeatureError(ValueError):
    pass


_db: sqlite3.Connection | None = None
_db_lock = threading.Lock()


def _connect() -> sqlite3.Connection:
    connection = sqlite3.connect(DB_PATH, timeout=10, isolation_level=None, check_same_thread=False)
    connection.row_factory = sqlite3.Row
    return connection


def db() -> sqlite3.Connection:
    global _db
    if _db is None:
        with _db_lock:      # the first requests come together: one of them makes the tables
            if _db is None:
                connection = _connect()
                connection.execute('PRAGMA journal_mode=WAL')
                connection.executescript(SCHEMA)
                # since 2026-12-23: the icon of a point; how a computed route goes (JSON, see clean_route)
                there = {row['name'] for row in connection.execute('PRAGMA table_info(features)')}
                for column in ('icon', 'route'):
                    if column not in there:
                        connection.execute(f"ALTER TABLE features ADD COLUMN {column} TEXT NOT NULL DEFAULT ''")
                # since 2026-12-24: the address of a point (search.py). NULL: not known yet, empty: there is none.
                # `located`: it came from the internet and is not asked for again; 0: a guess of the stored maps, or nothing yet
                if 'address' not in there:
                    connection.execute('ALTER TABLE features ADD COLUMN address TEXT')
                if 'located' not in there:
                    connection.execute('ALTER TABLE features ADD COLUMN located INTEGER NOT NULL DEFAULT 0')
                _db = connection
    return _db


def _position(value) -> list[float]:
    try:
        lon, lat = float(value[0]), float(value[1])
    except (TypeError, ValueError, LookupError, OverflowError):
        raise FeatureError('Bad coordinates')
    if not (-180 <= lon <= 180 and -90 <= lat <= 90):
        raise FeatureError('Coordinates out of range')
    # 7 decimals is about a centimetre; a third value (height) is kept when it is a number
    position = [round(lon, 7), round(lat, 7)]
    if len(value) > 2 and isinstance(value[2], (int, float)) and math.isfinite(value[2]):
        position.append(round(float(value[2]), 1))
    return position


def clean_geometry(kind: str, geometry: dict) -> dict:
    """The geometry of a kind, validated: Point, LineString (2+ points) or Polygon (one closed ring)."""
    if kind not in KINDS or not isinstance(geometry, dict) or geometry.get('type') != KINDS[kind]:
        raise FeatureError('The geometry does not match the kind')
    coordinates = geometry.get('coordinates')
    if kind == 'point':
        return {'type': 'Point', 'coordinates': _position(coordinates)}
    if not isinstance(coordinates, list):
        raise FeatureError('Bad coordinates')
    if kind == 'route':
        line = [_position(p) for p in coordinates]
        if not 2 <= len(line) <= MAX_VERTICES:
            raise FeatureError('A route needs at least two points')
        return {'type': 'LineString', 'coordinates': line}
    if coordinates and not isinstance(coordinates[0], list):
        raise FeatureError('Bad coordinates')
    ring = [_position(p) for p in (coordinates[0] if coordinates else [])]
    if ring and ring[0][:2] != ring[-1][:2]:
        ring.append(ring[0])
    if not 4 <= len(ring) <= MAX_VERTICES:
        raise FeatureError('An area needs at least three points')
    return {'type': 'Polygon', 'coordinates': [ring]}


def clean_icon(icon: str) -> str:
    """The name of an icon as the page knows it (frontend/src/map/placeIcons.tsx); anything else is no icon."""
    return icon if re.fullmatch(r'[a-z0-9-]{1,40}', icon) else ''


def clean_route(route) -> dict | None:
    """What the hub computed for a route besides its line: the way to go, seconds, metres up. None for a drawn one."""
    try:
        if route['profile'] in ('foot', 'bike', 'car') and float(route['time_s']) > 0:
            kept = {'profile': route['profile'], 'time_s': round(float(route['time_s'])),
                    'ascend_m': round(float(route['ascend_m']))}
            # where it was asked to start and to lead: the line ends on the nearest road, maybe short of it
            for end in ('from', 'to'):
                if route.get(end):
                    lon, lat = (float(v) for v in route[end])
                    if abs(lon) <= 180 and abs(lat) <= 90:
                        kept[end] = [round(lon, 6), round(lat, 6)]
            return kept
    except (TypeError, KeyError, ValueError, OverflowError):
        pass
    return None


def _feature(row: sqlite3.Row) -> dict:
    return {'type': 'Feature', 'id': row['id'], 'geometry': json.loads(row['geometry']),
            'properties': {'id': row['id'], 'kind': row['kind'], 'name': row['name'], 'note': row['note'],
                           'color': row['color'], 'icon': row['icon'], 'address': row['address'],
                           'route': json.loads(row['route']) if row['route'] else None, 'created': row['created'], 'updated': row['updated']}}


def collection(ids: list[int] | None = None) -> dict:
    rows = db().execute('SELECT * FROM features ORDER BY id').fetchall()
    return {'type': 'FeatureCollection',
            'features': [_feature(r) for r in rows if ids is None or r['id'] in ids]}


def get(feature_id: int) -> dict | None:
    row = db().execute('SELECT * FROM features WHERE id = ?', (feature_id,)).fetchone()
    return _feature(row) if row else None


def existing(ids: set[int]) -> set[int]:
    if not ids:
        return set()
    marks = ','.join('?' * len(ids))
    return {row['id'] for row in db().execute(f'SELECT id FROM features WHERE id IN ({marks})', list(ids))}


# told when a point came or moved: search.py looks for its address
point_changed: Callable[[], None] = lambda: None


def without_address(guessed: bool = True) -> list[dict]:
    """The points whose address is not known for sure, the latest first: {id, geometry, at, created}.
    `guessed=False`: only those with no guess of the stored maps either."""
    rows = db().execute(f"""SELECT id, geometry, created FROM features WHERE kind = 'point' AND NOT located
                             {'' if guessed else 'AND address IS NULL'} ORDER BY id DESC""").fetchall()
    return [{**dict(r), 'at': json.loads(r['geometry'])['coordinates'][:2]} for r in rows]


def set_address(point: dict, address: str, located: bool) -> None:
    """Unless the point was moved in the meantime. It is not an edit of the user: `updated` stays."""
    db().execute('UPDATE features SET address = ?, located = ? WHERE id = ? AND geometry = ?',
                 (address, int(located), point['id'], point['geometry']))


INSERT = 'INSERT INTO features (kind, name, note, color, icon, route, geometry, created, updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'


def _text(value: str) -> str:
    """Without half characters: JSON may carry one (a broken emoji), the database refuses it."""
    return value.encode('utf-8', 'replace').decode()


def _row(kind: str, name: str, geometry: dict, note: str = '', color: str = '', icon: str = '', route: dict | None = None) -> tuple:
    geometry = clean_geometry(kind, geometry)
    now = time.time()
    route = clean_route(route) if kind == 'route' else None
    return (kind, _text(name).strip()[:80] or kind.capitalize(), _text(note).strip()[:2000], _text(color)[:20], clean_icon(icon),
            json.dumps(route) if route else '', json.dumps(geometry), now, now)


def create(kind: str, name: str, geometry: dict, note: str = '', color: str = '', icon: str = '',
           route: dict | None = None) -> dict:
    feature_id = db().execute(INSERT, _row(kind, name, geometry, note, color, icon, route)).lastrowid
    if kind == 'point':
        point_changed()
    return get(feature_id)


def update(feature_id: int, name: str | None = None, note: str | None = None, color: str | None = None,
           geometry: dict | None = None, icon: str | None = None) -> dict | None:
    current = get(feature_id)
    if not current:
        return None
    props = current['properties']
    if geometry is not None:
        geometry = clean_geometry(props['kind'], geometry)
    db().execute(
        'UPDATE features SET name = ?, note = ?, color = ?, icon = ?, route = ?, geometry = ?, updated = ? WHERE id = ?',
        ((name.strip()[:80] or props['name']) if name is not None else props['name'],
         note.strip()[:2000] if note is not None else props['note'],
         color[:20] if color is not None else props['color'],
         clean_icon(icon) if icon is not None else props['icon'],
         # another line: the figures were for the old one
         json.dumps(props['route']) if props['route'] and geometry is None else '',
         json.dumps(geometry if geometry is not None else current['geometry']), time.time(), feature_id))
    if props['kind'] == 'point' and geometry is not None and geometry != current['geometry']:
        db().execute('UPDATE features SET address = NULL, located = 0 WHERE id = ?', (feature_id,))
        point_changed()
    return get(feature_id)


def delete(feature_id: int) -> None:
    db().execute('DELETE FROM features WHERE id = ?', (feature_id,))


# export ---------------------------------------------------------------------------

def to_geojson(ids: list[int] | None = None) -> str:
    return json.dumps(collection(ids), indent=1)


def to_gpx(ids: list[int] | None = None) -> str:
    """Points as waypoints, routes as routes. GPX has no polygons: an area becomes a closed route."""
    def point(tag: str, position: list[float], name: str | None = None, note: str = '',
              icon: str = '') -> str:
        inner = f'<ele>{position[2]}</ele>' if len(position) > 2 else ''
        if name is not None:
            inner += f'<name>{escape(name)}</name>'
        if note:
            inner += f'<desc>{escape(note)}</desc>'
        if icon:
            inner += f'<sym>{escape(icon)}</sym>'
        return f'<{tag} lat="{position[1]:.7f}" lon="{position[0]:.7f}">{inner}</{tag}>'

    waypoints, routes = [], []
    for feature in collection(ids)['features']:
        props, geometry = feature['properties'], feature['geometry']
        if props['kind'] == 'point':
            waypoints.append('  ' + point('wpt', geometry['coordinates'], props['name'], props['note'], props['icon']))
            continue
        line = geometry['coordinates'] if props['kind'] == 'route' else geometry['coordinates'][0]
        desc = f'<desc>{escape(props["note"])}</desc>' if props['note'] else ''
        kind = '<type>area</type>' if props['kind'] == 'area' else ''
        routes.append('\n'.join([f'  <rte><name>{escape(props["name"])}</name>{desc}{kind}',
                                 *('    ' + point('rtept', p) for p in line), '  </rte>']))
    return '\n'.join([
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<gpx version="1.1" creator="uConsole Hub" xmlns="http://www.topografix.com/GPX/1/1">',
        *waypoints, *routes, '</gpx>', ''])


# import ---------------------------------------------------------------------------

def _local(tag: str) -> str:
    return tag.rsplit('}', 1)[-1]


def _child_text(element: ET.Element, name: str) -> str:
    for child in element:
        if _local(child.tag) == name and child.text:
            return child.text.strip()
    return ''


def _gpx_point(element: ET.Element) -> list[float]:
    position = [float(element.get('lon')), float(element.get('lat'))]
    ele = _child_text(element, 'ele')
    if ele:
        try:
            position.append(float(ele))
        except ValueError:
            pass
    return position


def _gpx_time(element: ET.Element) -> float | None:
    text = _child_text(element, 'time')
    if not text:
        return None
    try:
        from datetime import datetime
        return datetime.fromisoformat(text.replace('Z', '+00:00')).timestamp()
    except ValueError:
        return None


def _parse_gpx(root: ET.Element) -> tuple[list[dict], list[dict]]:
    items, tracks = [], []
    for element in root:
        tag = _local(element.tag)
        if tag == 'wpt':
            items.append({'kind': 'point', 'name': _child_text(element, 'name') or 'Point',
                          'note': _child_text(element, 'desc') or _child_text(element, 'cmt'),
                          'icon': _child_text(element, 'sym'),
                          'geometry': {'type': 'Point', 'coordinates': _gpx_point(element)}})
        elif tag == 'rte':
            line = [_gpx_point(p) for p in element if _local(p.tag) == 'rtept']
            closed = _child_text(element, 'type') == 'area' and len(line) >= 4 and line[0][:2] == line[-1][:2]
            if len(line) >= 2:
                items.append({
                    'kind': 'area' if closed else 'route', 'name': _child_text(element, 'name') or 'Route',
                    'note': _child_text(element, 'desc'),
                    'geometry': {'type': 'Polygon', 'coordinates': [line]} if closed
                    else {'type': 'LineString', 'coordinates': line}})
        elif tag == 'trk':
            points = []
            for segment in element:
                if _local(segment.tag) != 'trkseg':
                    continue
                for p in segment:
                    if _local(p.tag) == 'trkpt':
                        try:
                            position = _position(_gpx_point(p))
                        except (FeatureError, TypeError, ValueError):
                            continue    # one broken point does not cost the track
                        points.append({'lon': position[0], 'lat': position[1],
                                       'alt': position[2] if len(position) > 2 else None, 'time': _gpx_time(p)})
            if len(points) >= 2:
                tracks.append({'name': _child_text(element, 'name') or 'Imported track', 'points': points})
    return items, tracks


def _kml_coordinates(element: ET.Element) -> list[list[float]]:
    for node in element.iter():
        if _local(node.tag) == 'coordinates' and node.text:
            return [[float(v) for v in chunk.split(',')[:3]] for chunk in node.text.split()]
    return []


def _parse_kml(root: ET.Element) -> list[dict]:
    items = []
    for placemark in root.iter():
        if _local(placemark.tag) != 'Placemark':
            continue
        name, note = _child_text(placemark, 'name'), _child_text(placemark, 'description')
        for node in placemark.iter():
            tag = _local(node.tag)
            coordinates = _kml_coordinates(node) if tag in ('Point', 'LineString', 'Polygon') else []
            if tag == 'Point' and coordinates:
                items.append({'kind': 'point', 'name': name or 'Point', 'note': note,
                              'geometry': {'type': 'Point', 'coordinates': coordinates[0]}})
            elif tag == 'LineString' and len(coordinates) >= 2:
                items.append({'kind': 'route', 'name': name or 'Route', 'note': note,
                              'geometry': {'type': 'LineString', 'coordinates': coordinates}})
            elif tag == 'Polygon' and len(coordinates) >= 4:
                items.append({'kind': 'area', 'name': name or 'Area', 'note': note,
                              'geometry': {'type': 'Polygon', 'coordinates': [coordinates]}})
    return items


def _parse_geojson(data) -> list[dict]:
    if isinstance(data, dict) and data.get('type') == 'FeatureCollection':
        features = data.get('features') or []
    elif isinstance(data, dict) and data.get('type') == 'Feature':
        features = [data]
    elif isinstance(data, dict) and 'coordinates' in data:
        features = [{'type': 'Feature', 'geometry': data, 'properties': {}}]
    else:
        raise FeatureError('Not a GeoJSON file')
    items = []
    for feature in features:
        if not isinstance(feature, dict) or not isinstance(feature.get('geometry'), dict):
            continue  # a null feature, one without a shape
        geometry = feature['geometry']
        props = feature.get('properties') if isinstance(feature.get('properties'), dict) else {}
        name = str(props.get('name') or props.get('title') or '')
        note = str(props.get('note') or props.get('description') or props.get('desc') or '')
        color = str(props.get('color') or '')
        icon = str(props.get('icon') or '')
        kind, coordinates = geometry.get('type'), geometry.get('coordinates') or []
        # a multi-geometry becomes one thing per part
        if kind == 'Point':
            parts = [('point', 'Point', coordinates)]
        elif kind == 'LineString':
            parts = [('route', 'LineString', coordinates)]
        elif kind == 'Polygon':
            parts = [('area', 'Polygon', coordinates[:1])]
        elif kind == 'MultiPoint':
            parts = [('point', 'Point', c) for c in coordinates]
        elif kind == 'MultiLineString':
            parts = [('route', 'LineString', c) for c in coordinates]
        elif kind == 'MultiPolygon':
            parts = [('area', 'Polygon', c[:1]) for c in coordinates if isinstance(c, list)]
        else:
            parts = []
        for feature_kind, geometry_type, part in parts:
            items.append({'kind': feature_kind, 'name': name or feature_kind.capitalize(), 'note': note,
                          'color': color, 'icon': icon, 'route': props.get('route'), 'geometry': {'type': geometry_type, 'coordinates': part}})
    return items


def parse(data: bytes) -> tuple[list[dict], list[dict]]:
    """A GPX, KML or GeoJSON file: (things for the map, tracks). The format is told from the content."""
    if len(data) > MAX_IMPORT_BYTES:
        raise FeatureError('The file is too large')
    text = data.decode('utf-8-sig', errors='replace').lstrip()
    if not text:
        raise FeatureError('The file is empty')
    if text[0] in '{[':
        try:
            return _parse_geojson(json.loads(text)), []
        except (ValueError, TypeError, AttributeError):  # not JSON, or JSON of another shape
            raise FeatureError('Not a GeoJSON file')
    if '<!DOCTYPE' in text[:2000] or '<!ENTITY' in text[:2000]:
        raise FeatureError('Files with a DOCTYPE are not read')
    try:
        root = ET.fromstring(text)
    except ET.ParseError as e:
        raise FeatureError(f'Not a readable XML file: {e}')
    try:
        if _local(root.tag) == 'gpx':
            return _parse_gpx(root)
        if _local(root.tag) == 'kml':
            return _parse_kml(root), []
    except (TypeError, ValueError):
        raise FeatureError('Bad coordinates in the file')
    raise FeatureError('Only GPX, KML and GeoJSON files are read')


def import_items(items: list[dict]) -> dict:
    """Stores what could be read; counts what was skipped as broken."""
    counts = {'point': 0, 'route': 0, 'area': 0, 'skipped': 0}
    rows = []
    for item in items:
        try:
            rows.append(_row(item['kind'], item.get('name', ''), item['geometry'], item.get('note', ''), item.get('color', ''),
                             item.get('icon', ''), item.get('route')))
            counts[item['kind']] += 1
        except FeatureError:
            counts['skipped'] += 1
    if not rows:
        return counts
    db()    # the tables are there
    # its own connection: on the shared one a place saved meanwhile would land in this transaction, and be lost with it
    connection = _connect()
    try:
        connection.execute('BEGIN IMMEDIATE')
        try:
            connection.executemany(INSERT, rows)
            connection.execute('COMMIT')
        except Exception:
            connection.execute('ROLLBACK')
            raise
    finally:
        connection.close()
    if counts['point']:
        point_changed()
    return counts
