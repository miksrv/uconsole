"""Shapes of the areas alerts name: US counties (a SAME code is a county) and NWS zones.

Counties: the Census Bureau's cartographic boundary file (1 : 5 000 000, public domain), downloaded once as a
shapefile, read here (no library) and kept as one JSON file per state in the state dir. With them an alert
heard on the weather radio is drawn on the map with no internet at all, and "which county am I in" is a lookup.

Zones: an alert from api.weather.gov names forecast zones ("Coastal Del Norte"), which are smaller than counties.
Their shapes are fetched one by one when an alert first names them, thinned and kept for good.

Geometry is GeoJSON (Polygon / MultiPolygon, lon lat). `python -m hub.areas` downloads the counties and prints
what it stored.
"""

import io
import logging
import math
import re
import struct
import time
import zipfile
from pathlib import Path

from . import state
from .config import STATE_DIR

DIR = STATE_DIR / 'areas'
COUNTIES_DIR = DIR / 'counties'
ZONES_DIR = DIR / 'zones'
INDEX = COUNTIES_DIR / 'index.json'
COUNTIES_URL = 'https://www2.census.gov/geo/tiger/GENZ2023/shp/cb_2023_us_county_5m.zip'
ZONE_URL_RE = re.compile(r'^https://api\.weather\.gov/zones/([a-z]+)/([A-Z]{3}\d{3})$')
ZONE_TOLERANCE = 0.002   # degrees, about 200 m: a zone is drawn at state scale
USER_AGENT = 'uconsole-hub/1.0'

log = logging.getLogger('hub.areas')


# geometry -------------------------------------------------------------------------------------

def _polygons(geometry: dict) -> list:
    if not geometry:
        return []
    if geometry['type'] == 'Polygon':
        return [geometry['coordinates']]
    if geometry['type'] == 'MultiPolygon':
        return geometry['coordinates']
    return []


def _in_ring(lon: float, lat: float, ring: list) -> bool:
    inside = False
    x1, y1 = ring[-1][0], ring[-1][1]
    for point in ring:
        x2, y2 = point[0], point[1]
        if (y1 > lat) != (y2 > lat) and lon < (x2 - x1) * (lat - y1) / (y2 - y1) + x1:
            inside = not inside
        x1, y1 = x2, y2
    return inside


def contains(geometry: dict, lon: float, lat: float) -> bool:
    """The point is inside the polygon(s), holes respected."""
    for polygon in _polygons(geometry):
        if polygon and _in_ring(lon, lat, polygon[0]) and not any(_in_ring(lon, lat, hole) for hole in polygon[1:]):
            return True
    return False


def bbox_of(geometry: dict) -> list[float] | None:
    xs = [p[0] for polygon in _polygons(geometry) for p in polygon[0]]
    ys = [p[1] for polygon in _polygons(geometry) for p in polygon[0]]
    return [min(xs), min(ys), max(xs), max(ys)] if xs else None


def merged(geometries: list[dict]) -> dict | None:
    """Several shapes as one MultiPolygon (side by side, not dissolved: the map draws them the same)."""
    polygons = [polygon for g in geometries for polygon in _polygons(g)]
    return {'type': 'MultiPolygon', 'coordinates': polygons} if polygons else None


def vertices(geometry: dict):
    for polygon in _polygons(geometry):
        yield from polygon[0]


def _thin_ring(ring: list, tolerance: float) -> list:
    """Douglas-Peucker on a closed ring (no recursion: a coast has tens of thousands of points)."""
    if len(ring) < 6:
        return ring
    keep = [False] * len(ring)
    keep[0] = keep[-1] = True
    # a closed ring has no chord between its ends: split it at the point farthest from the start
    far = max(range(len(ring)), key=lambda i: (ring[i][0] - ring[0][0]) ** 2 + (ring[i][1] - ring[0][1]) ** 2)
    keep[far] = True
    stack = [(0, far), (far, len(ring) - 1)]
    limit = tolerance * tolerance
    while stack:
        first, last = stack.pop()
        if last - first < 2:
            continue
        ax, ay = ring[first][0], ring[first][1]
        dx, dy = ring[last][0] - ax, ring[last][1] - ay
        length = dx * dx + dy * dy
        worst, index = 0.0, -1
        for i in range(first + 1, last):
            px, py = ring[i][0] - ax, ring[i][1] - ay
            if length:
                t = max(0.0, min(1.0, (px * dx + py * dy) / length))
                px, py = px - t * dx, py - t * dy
            d = px * px + py * py
            if d > worst:
                worst, index = d, i
        if worst > limit:
            keep[index] = True
            stack += [(first, index), (index, last)]
    out = [p for p, k in zip(ring, keep) if k]
    return out if len(out) >= 4 else ring


def thinned(geometry: dict, tolerance: float, digits: int = 4) -> dict:
    polygons = []
    for polygon in _polygons(geometry):
        rings = []
        for n, ring in enumerate(polygon):
            ring = _thin_ring([[round(p[0], digits), round(p[1], digits)] for p in ring], tolerance)
            if n == 0 or len(ring) >= 4:
                rings.append(ring)
        polygons.append(rings)
    return {'type': 'MultiPolygon', 'coordinates': polygons}


# counties ---------------------------------------------------------------------------------------

def counties_ready() -> bool:
    return INDEX.exists()


def _index() -> dict:
    data = state.fresh(INDEX)
    return data if isinstance(data, dict) else {}


def _state(fips: str) -> dict:
    data = state.fresh(COUNTIES_DIR / f'{fips}.json')
    return data if isinstance(data, dict) else {}


def county(fips: str) -> dict | None:
    """{name, bbox, geometry} of a county by its 5-digit FIPS code (state + county)."""
    return _state(fips[:2]).get(fips) if re.fullmatch(r'\d{5}', fips) else None


def shores(box: tuple[float, float, float, float], tolerance: float) -> list[list]:
    """The outer rings of the counties that touch a box (west, south, east, north), thinned: land for a small map."""
    west, south, east, north = box
    touches = lambda b: b[0] <= east and b[2] >= west and b[1] <= north and b[3] >= south
    rings = []
    for fips, state_box in _index().get('states', {}).items():
        if touches(state_box):
            for found in _state(fips).values():
                if touches(found['bbox']):
                    rings += [polygon[0] for polygon in _polygons(thinned(found['geometry'], tolerance))]
    return rings


def state_bbox(fips: str) -> list[float] | None:
    return _index().get('states', {}).get(fips)


def same_geometry(code: str) -> dict | None:
    """The shape of a SAME area code (PSSCCC): the county, or every county of the state for CCC = 000.
    A part of a county (P) is drawn as the whole county."""
    if not re.fullmatch(r'\d{6}', code):
        return None
    if code[3:] == '000':
        return merged([c['geometry'] for c in _state(code[1:3]).values()])
    found = county(code[1:])
    return found['geometry'] if found else None


SHORE_KM = 10  # a point outside every county, but this close to one, counts as in it
_located: dict[tuple[float, float], str | None] = {}


def locate(lat: float, lon: float) -> str | None:
    """The 5-digit FIPS code of the county a point is in, None outside the US (or before the download)."""
    key = (round(lat, 3), round(lon, 3))
    if key in _located:
        return _located[key]
    found = None
    for fips, box in _index().get('states', {}).items():
        if not (box[0] <= lon <= box[2] and box[1] <= lat <= box[3]):
            continue
        for code, c in _state(fips).items():
            b = c['bbox']
            if b[0] <= lon <= b[2] and b[1] <= lat <= b[3] and contains(c['geometry'], lon, lat):
                found = code
                break
        if found:
            break
    found = found or _nearest(lat, lon)
    if len(_located) > 200:
        _located.clear()
    if counties_ready():
        _located[key] = found
    return found


def _edge_km(geometry: dict, lon: float, lat: float) -> float:
    """From a point to the nearest edge of the shape, flat: for a few kilometres."""
    kx, ky = 111.32 * math.cos(math.radians(lat)), 110.57
    best = math.inf
    for polygon in _polygons(geometry):
        for ring in polygon:
            points = [((x - lon) * kx, (y - lat) * ky) for x, y in ring]
            for (ax, ay), (bx, by) in zip(points, points[1:]):
                dx, dy = bx - ax, by - ay
                length = dx * dx + dy * dy
                t = max(0.0, min(1.0, -(ax * dx + ay * dy) / length)) if length else 0.0
                best = min(best, math.hypot(ax + t * dx, ay + t * dy))
    return best


def _nearest(lat: float, lon: float) -> str | None:
    """The county whose edge is close: the simplified shapes leave out piers, bays and strips of the coast."""
    pad, best = 0.15, (SHORE_KM, None)
    for fips, box in _index().get('states', {}).items():
        if not (box[0] - pad <= lon <= box[2] + pad and box[1] - pad <= lat <= box[3] + pad):
            continue
        for code, c in _state(fips).items():
            b = c['bbox']
            if b[0] - pad <= lon <= b[2] + pad and b[1] - pad <= lat <= b[3] + pad:
                best = min(best, (_edge_km(c['geometry'], lon, lat), code), key=lambda x: x[0])
    return best[1]


def _read_dbf(raw: bytes) -> list[dict]:
    count, header, size = struct.unpack('<IHH', raw[4:12])
    fields, at = [], 32
    while raw[at] != 0x0D:
        fields.append((raw[at:at + 11].split(b'\0')[0].decode(), raw[at + 16]))
        at += 32
    rows = []
    for n in range(count):
        record = raw[header + n * size:header + (n + 1) * size]
        row, pos = {}, 1
        for name, length in fields:
            row[name] = record[pos:pos + length].decode('utf-8', 'replace').strip()
            pos += length
        rows.append(row)
    return rows


def _ring_area(ring: list) -> float:
    return sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(ring, ring[1:])) / 2


def _read_shp(raw: bytes) -> list[dict | None]:
    """Polygon records as MultiPolygons. In a shapefile an outer ring runs clockwise and its holes follow it."""
    shapes, at = [], 100
    while at + 8 <= len(raw):
        words = struct.unpack('>I', raw[at + 4:at + 8])[0]
        body = raw[at + 8:at + 8 + words * 2]
        at += 8 + words * 2
        if struct.unpack('<i', body[:4])[0] != 5:
            shapes.append(None)
            continue
        parts, points = struct.unpack('<ii', body[36:44])
        starts = list(struct.unpack(f'<{parts}i', body[44:44 + 4 * parts])) + [points]
        flat = struct.unpack(f'<{points * 2}d', body[44 + 4 * parts:44 + 4 * parts + 16 * points])
        polygons: list[list] = []
        for first, last in zip(starts, starts[1:]):
            ring = [[round(flat[2 * i], 4), round(flat[2 * i + 1], 4)] for i in range(first, last)]
            ring = [p for i, p in enumerate(ring) if i == 0 or p != ring[i - 1]]
            if len(ring) < 4:
                continue
            if _ring_area(ring) < 0 or not polygons:   # clockwise: an outer ring
                polygons.append([ring])
            else:
                polygons[-1].append(ring)
        shapes.append({'type': 'MultiPolygon', 'coordinates': polygons})
    return shapes


def store_counties(archive: bytes) -> dict:
    """Turn the Census shapefile (the zip as downloaded) into the per-state files. Returns the index."""
    with zipfile.ZipFile(io.BytesIO(archive)) as z:
        names = {Path(n).suffix.lower(): n for n in z.namelist()}
        shapes = _read_shp(z.read(names['.shp']))
        rows = _read_dbf(z.read(names['.dbf']))
    states: dict[str, dict] = {}
    for row, geometry in zip(rows, shapes):
        box = bbox_of(geometry) if geometry else None
        if not box:
            continue
        fips = row['STATEFP'] + row['COUNTYFP']
        states.setdefault(row['STATEFP'], {})[fips] = {'name': row.get('NAMELSAD') or row.get('NAME'), 'bbox': box,
                                                      'geometry': geometry}
    COUNTIES_DIR.mkdir(parents=True, exist_ok=True)
    index = {'time': time.time(), 'source': COUNTIES_URL, 'counties': sum(len(s) for s in states.values()), 'states': {}}
    for fips, counties in states.items():
        state.write_json(COUNTIES_DIR / f'{fips}.json', counties, separators=(',', ':'))
        boxes = [c['bbox'] for c in counties.values()]
        index['states'][fips] = [min(b[0] for b in boxes), min(b[1] for b in boxes), max(b[2] for b in boxes), max(b[3] for b in boxes)]
    state.write_json(INDEX, index)   # last: its presence says the rest is there
    _located.clear()
    return index


async def download_counties(client) -> dict:
    import asyncio
    response = await client.get(COUNTIES_URL, timeout=120)
    response.raise_for_status()
    return await asyncio.to_thread(store_counties, response.content)


# NWS zones ----------------------------------------------------------------------------------------

def zone_id(url: str) -> str | None:
    """`forecast-CAZ101` for a zone's address: forecast, fire and county zones are numbered apart."""
    match = ZONE_URL_RE.match(url or '')
    return f'{match[1]}-{match[2]}' if match else None


def zone(zone: str) -> dict | None:
    """{name, bbox, geometry} of a stored zone."""
    data = state.fresh(ZONES_DIR / f'{zone}.json')
    return data if isinstance(data, dict) else None


async def fetch_zone(client, url: str) -> dict | None:
    """Fetch a zone's shape and keep it. A zone without a shape is kept too (empty), so it is not asked again."""
    import asyncio
    name = zone_id(url)
    if not name:
        return None
    response = await client.get(url, timeout=30)
    if response.status_code == 404:
        found = {'name': name, 'bbox': None, 'geometry': None}
    else:
        response.raise_for_status()
        data = response.json()
        geometry = data.get('geometry')
        # a GeometryCollection (some zones are islands and a coast): only its polygons
        if geometry and geometry.get('type') == 'GeometryCollection':
            geometry = merged(geometry.get('geometries', []))
        geometry = await asyncio.to_thread(thinned, geometry, ZONE_TOLERANCE) if _polygons(geometry) else None
        found = {'name': (data.get('properties') or {}).get('name') or name, 'bbox': bbox_of(geometry) if geometry else None,
                 'geometry': geometry}
    ZONES_DIR.mkdir(parents=True, exist_ok=True)
    state.write_json(ZONES_DIR / f'{name}.json', found, separators=(',', ':'))
    return found


if __name__ == '__main__':
    import asyncio

    import httpx

    async def main():
        async with httpx.AsyncClient(headers={'User-Agent': USER_AGENT}, follow_redirects=True) as client:
            index = await download_counties(client)
        print(f"{index['counties']} counties of {len(index['states'])} states in {COUNTIES_DIR}")

    asyncio.run(main())
