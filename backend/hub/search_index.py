"""What the search on the map finds in a stored map: cities, streets, named things and houses.

`python -m hub.search_index <map.pmtiles> <index.db>` reads the most detailed tiles of an offline map (Protomaps,
maps.py) into a SQLite file that `search.py` asks. It is a process of its own, at a low priority: minutes of pure
Python must not hold the hub's event loop.

The map has the number of a house and its place, never its street. Every house gets the three streets nearest to
it (`house.s1..s3`): the search knows the street that was typed, so the second or the third may be the right one.
A street belongs to the city nearest to it, a large city reaching further: the map has no borders of cities.
"""

import gzip
import math
import os
import sqlite3
import struct
import sys
import time
import zlib
from pathlib import Path

# a damaged tile is left out, it does not cost the whole map its search
BAD_TILE = (ValueError, IndexError, EOFError, zlib.error, struct.error, gzip.BadGzipFile)

VERSION = 2                      # another layout or other rules: every index is built again
CELLS = 8                        # a tile is cut into 8x8 cells to look for the streets around a house (120 m at zoom 15)
EXTENT = 4096
CITY_KINDS = ('city', 'town', 'village')
# a house is on one of these; trails, railways and ferries have names too
HOUSE_ROADS = ('highway', 'major_road', 'minor_road', 'other')
NUMBERED = ('highway', 'major_road')
NO_STREETS = ('rail', 'ferry', 'aerialway', 'aeroway')
NO_PLACES = ('administrative', 'bus_stop', 'stop', 'stop_position', 'platform')   # noise: the city itself, a stop at every corner
MAX_LIST = 100                   # "4302;4304;...": one building with many numbers

SCHEMA = """
CREATE TABLE meta (key TEXT PRIMARY KEY, value);
-- kind: city, street, place (a shop, a park, a peak), water. lon / lat in 1e-5 degrees, as everywhere here
CREATE TABLE place (
    id INTEGER PRIMARY KEY, kind TEXT NOT NULL, sub TEXT NOT NULL, name TEXT NOT NULL, city TEXT NOT NULL,
    near TEXT NOT NULL, lon INT NOT NULL, lat INT NOT NULL, w INT, s INT, e INT, n INT, size INT NOT NULL DEFAULT 0
);
CREATE VIRTUAL TABLE names USING fts5(name, near, content='place', content_rowid='id', prefix='2 3', detail=column,
                                      tokenize='unicode61 remove_diacritics 2');
CREATE TABLE house (num, lon INT, lat INT, s1 INT, s2 INT, s3 INT, PRIMARY KEY (num, lon, lat)) WITHOUT ROWID;
"""


# The PMTiles file ---------------------------------------------------------------------------------------

def _varints(data: bytes) -> list[int]:
    if not data or max(data) < 128:
        return list(data)
    out, value, shift = [], 0, 0
    for b in data:
        value |= (b & 127) << shift
        if b < 128:
            out.append(value)
            value = shift = 0
        else:
            shift += 7
    return out


def _tile_xy(d: int, zoom: int) -> tuple[int, int]:
    """Column and row of the d-th tile of a zoom (Hilbert order)."""
    x = y = 0
    s = 1
    while s < 1 << zoom:
        rx = 1 & (d // 2)
        ry = 1 & (d ^ rx)
        if ry == 0:
            if rx == 1:
                x, y = s - 1 - x, s - 1 - y
            x, y = y, x
        x += s * rx
        y += s * ry
        d //= 4
        s *= 2
    return x, y


class Archive:
    """The tiles of the highest zoom of a PMTiles v3 file."""

    def __init__(self, path: Path):
        self.file = open(path, 'rb')
        head = self.file.read(127)
        if head[:7] != b'PMTiles' or head[7] != 3:
            raise ValueError('not a PMTiles v3 file')

        def number(at: int) -> int:
            return int.from_bytes(head[at:at + 8], 'little')

        self.root, self.leaves, self.data = (number(8), number(16)), number(40), number(56)
        self.packed, self.tile_packed, self.zoom = head[97] == 2, head[98] == 2, head[101]
        self.first = (4 ** self.zoom - 1) // 3      # the ids of the zooms below come first

    def _read(self, offset: int, length: int, packed: bool) -> bytes:
        self.file.seek(offset)
        data = self.file.read(length)
        return gzip.decompress(data) if packed else data

    def _entries(self, offset: int, length: int):
        values = _varints(self._read(offset, length, self.packed))
        n = values[0]
        ids, runs, lengths, offsets = (values[1 + i * n:1 + (i + 1) * n] for i in range(4))
        tile, place = 0, 0
        for i in range(n):
            tile += ids[i]
            place = place + lengths[i - 1] if offsets[i] == 0 and i else offsets[i] - 1
            if runs[i] == 0:
                # a directory below; skipped when everything in it is of a lower zoom
                if i + 1 == n or tile + ids[i + 1] > self.first:
                    yield from self._entries(self.leaves + place, lengths[i])
            else:
                for t in range(max(tile, self.first), tile + runs[i]):
                    yield t - self.first, place, lengths[i]

    def columns(self) -> dict[int, dict[int, tuple[int, int]]]:
        """{x: {y: where the tile is}}"""
        found: dict[int, dict[int, tuple[int, int]]] = {}
        for d, offset, length in self._entries(*self.root):
            x, y = _tile_xy(d, self.zoom)
            found.setdefault(x, {})[y] = (offset, length)
        return found

    def tile(self, where: tuple[int, int]) -> bytes:
        return self._read(self.data + where[0], where[1], self.tile_packed)


# A vector tile -------------------------------------------------------------------------------------------

def _fields(data: bytes):
    """(field, value) of a protobuf message: an int or the bytes."""
    at, end = 0, len(data)
    while at < end:
        key = shift = 0
        while True:
            b = data[at]
            at += 1
            key |= (b & 127) << shift
            if b < 128:
                break
            shift += 7
        wire = key & 7
        if wire in (0, 2):
            value = shift = 0
            while True:
                b = data[at]
                at += 1
                value |= (b & 127) << shift
                if b < 128:
                    break
                shift += 7
            if wire == 2:
                yield key >> 3, data[at:at + value]
                at += value
            else:
                yield key >> 3, value
        elif wire in (1, 5):
            size = 8 if wire == 1 else 4
            yield key >> 3, data[at:at + size]
            at += size
        else:
            raise ValueError('bad tile')


def _value(data: bytes):
    for field, value in _fields(data):
        if field == 1:
            return value.decode(errors='replace')
        if field in (4, 5):
            return value
        if field == 6:
            return (value >> 1) ^ -(value & 1)
        if field in (2, 3):
            return struct.unpack('<f' if field == 2 else '<d', value)[0]
    return None


def layers(tile: bytes, wanted: tuple[str, ...]) -> dict[str, tuple[list[str], list[bytes], list[bytes], int]]:
    """{layer: (keys, raw values, raw features, extent)}"""
    found = {}
    for field, raw in _fields(tile):
        if field != 3:
            continue
        name, keys, values, features, extent = '', [], [], [], EXTENT
        for f, v in _fields(raw):
            if f == 2:
                features.append(v)
            elif f == 1:
                name = v.decode()
                if name not in wanted:
                    break
            elif f == 3:
                keys.append(v.decode())
            elif f == 4:
                values.append(v)
            elif f == 5:
                extent = v
        if name in wanted:
            found[name] = (keys, values, features, extent)
    return found


def features(layer, must: str, keep: tuple[str, ...] = ()):
    """(properties, geometry as raw numbers) of the features that have the property `must`."""
    keys, values, raws, extent = layer
    if must not in keys:
        return
    first = keys.index(must)
    names = {i: k for i, k in enumerate(keys) if k == must or k in keep}
    for raw in raws:
        tags = shape = b''
        for field, value in _fields(raw):
            if field == 2:
                tags = value
            elif field == 4:
                shape = value
        numbers = _varints(tags)
        if first in numbers[::2]:
            yield {names[k]: _value(values[v]) for k, v in zip(numbers[::2], numbers[1::2]) if k in names}, shape


def lines(shape: bytes, scale: float = 1.0) -> list[list[tuple[float, float]]]:
    """The points of a geometry, a list for each part."""
    numbers = _varints(shape)
    parts: list[list[tuple[float, float]]] = []
    x = y = at = 0
    while at < len(numbers):
        command, count = numbers[at] & 7, numbers[at] >> 3
        at += 1
        if command == 7:
            continue
        for _ in range(count):
            dx, dy = numbers[at], numbers[at + 1]
            at += 2
            x += (dx >> 1) ^ -(dx & 1)
            y += (dy >> 1) ^ -(dy & 1)
            if command == 1:
                parts.append([])
            parts[-1].append((x * scale, y * scale))
    return parts


# The index -------------------------------------------------------------------------------------------------

class Builder:
    def __init__(self, archive: Archive, db: sqlite3.Connection):
        self.archive, self.db = archive, db
        self.columns = archive.columns()
        self.world = EXTENT << archive.zoom
        self.cities: list[tuple] = []              # x, y, reach, name
        self.streets: dict[tuple[str, str], list] = {}
        self.names: list[str] = ['']               # of a street by its id
        self.seen: set = set()
        self.bad = 0
        self.grid: dict[int, dict[tuple[int, int], list]] = {}
        self.around: dict[tuple[int, int], tuple[str, str]] = {}

    def degrees(self, x: float, y: float) -> tuple[int, int]:
        lon = x / self.world * 360 - 180
        lat = math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * y / self.world))))
        return round(lon * 1e5), round(lat * 1e5)

    def city(self, x: float, y: float) -> tuple[str, str]:
        """The city of a spot, and the three it may belong to as text to search in."""
        cell = (int(x) >> 10, int(y) >> 10)
        if cell not in self.around:
            best = sorted((math.hypot(x - c[0], y - c[1]) / c[2], c[3]) for c in self.cities)[:3]
            self.around[cell] = (best[0][1], ' '.join(b[1] for b in best)) if best else ('', '')
        return self.around[cell]

    def add(self, kind: str, sub: str, name: str, x: float, y: float, city: tuple[str, str], size: int = 0) -> None:
        lon, lat = self.degrees(x, y)
        self.db.execute('INSERT INTO place (kind, sub, name, city, near, lon, lat, size) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
                        (kind, sub, name, city[0], city[1], lon, lat, size))

    def read_cities(self) -> None:
        """First of all: everything else is told by its city."""
        found = {}
        for tx, column in self.columns.items():
            for ty, where in column.items():
                try:
                    layer = layers(self.archive.tile(where), ('places',)).get('places')
                    named = list(features(layer, 'name', ('kind', 'kind_detail', 'population'))) if layer else []
                except BAD_TILE:
                    continue            # counted when its streets are read
                for props, shape in named:
                    point = lines(shape, EXTENT / layer[3])[0][0]
                    x, y = tx * EXTENT + point[0], ty * EXTENT + point[1]
                    detail = props.get('kind_detail') or props.get('kind') or ''
                    people = props.get('population')
                    # once for a tile and its neighbours: a point near an edge is in both
                    found[(props['name'], detail, round(x / 64), round(y / 64))] = (x, y, int(people) if isinstance(people, (int, float)) else 0)
        metre = self.world / 40075016
        done = []
        for (name, detail, _, _), (x, y, people) in found.items():
            if any(n == name and d == detail and math.hypot(x - a, y - b) < 128 for n, d, a, b in done):
                continue
            done.append((name, detail, x, y))
            if detail in CITY_KINDS:
                # the radius of a city of so many people, at 2000 to a square kilometre
                self.cities.append((x, y, (math.sqrt(max(people, 500) / 2000 / math.pi) + 0.5) * 1000 * metre, name))
        for name, detail, x, y in done:
            people = found.get((name, detail, round(x / 64), round(y / 64)), (0, 0, 0))[2]
            own = detail in CITY_KINDS
            self.add('city', detail, name, x, y, ('', '') if own else self.city(x, y), people)

    def street(self, name: str, x: float, y: float, points: list[tuple[float, float]]) -> int:
        city = self.city(x, y)
        entry = self.streets.get((name, city[0]))
        if entry is None:
            self.names.append(name)
            entry = self.streets[(name, city[0])] = [len(self.names) - 1, city[1], *self.world_box(), x, y, 0.0]
        long = 0.0
        for i, (px, py) in enumerate(points):
            entry[2], entry[3] = min(entry[2], px), min(entry[3], py)
            entry[4], entry[5] = max(entry[4], px), max(entry[5], py)
            if i:
                long += math.hypot(px - points[i - 1][0], py - points[i - 1][1])
        if long > entry[8]:    # its longest piece in one tile: where the street is shown
            entry[6], entry[7] = points[len(points) // 2]
            entry[8] = long
        return entry[0]

    def world_box(self) -> tuple[int, int, int, int]:
        return self.world, self.world, 0, 0

    def read_column(self, tx: int) -> list[tuple]:
        """Its streets go to the grid, its named things to the database; its houses are the answer."""
        houses: list[tuple] = []
        for ty, where in self.columns.get(tx, {}).items():
            try:
                self.read_tile(tx, ty, where, houses)
            except BAD_TILE:
                self.bad += 1
        return houses

    def read_tile(self, tx: int, ty: int, where: tuple[int, int], houses: list[tuple]) -> None:
        cell = EXTENT / CELLS
        left, top = tx * EXTENT, ty * EXTENT
        found = layers(self.archive.tile(where), ('roads', 'pois', 'buildings', 'water', 'earth'))
        if 'roads' in found:
            for props, shape in features(found['roads'], 'name', ('kind',)):
                if props.get('kind') in NO_STREETS:
                    continue
                for part in lines(shape, EXTENT / found['roads'][3]):
                    points = [(left + x, top + y) for x, y in part]
                    middle = points[len(points) // 2]
                    street = self.street(props['name'], *middle, points)
                    if props.get('kind') not in HOUSE_ROADS:
                        continue
                    for (ax, ay), (bx, by) in zip(points, points[1:]):
                        dx, dy = bx - ax, by - ay
                        seg = (ax, ay, dx, dy, dx * dx + dy * dy, street)
                        steps = int(max(abs(bx - ax), abs(by - ay)) / cell * 2) + 1
                        for at in {(int((ax + (bx - ax) * i / steps) // cell), int((ay + (by - ay) * i / steps) // cell))
                                   for i in range(steps + 1)}:
                            self.grid.setdefault(at[0] // CELLS, {}).setdefault(at, []).append(seg)
            # the number of a highway, "I 580": some have no name at all
            for props, shape in features(found['roads'], 'ref', ('kind',)):
                if props.get('kind') in NUMBERED:
                    for part in lines(shape, EXTENT / found['roads'][3]):
                        points = [(left + x, top + y) for x, y in part]
                        for ref in str(props['ref']).split(';'):
                            if ref.strip():
                                self.street(ref.strip(), *points[len(points) // 2], points)
        for name in ('pois', 'water', 'earth'):
            if name in found:
                for props, shape in features(found[name], 'name', ('kind',)):
                    parts = lines(shape, EXTENT / found[name][3])
                    if not parts or name == 'pois' and props.get('kind') in NO_PLACES:
                        continue
                    x, y = parts[0][len(parts[0]) // 2]
                    x, y = left + x, top + y
                    city = self.city(x, y)
                    # water comes in pieces, a tile each: one entry a city. A shop is one of a chain: by its place
                    key = (props['name'], city[0]) if name != 'pois' else (props['name'], round(x / 200), round(y / 200))
                    if key not in self.seen:
                        self.seen.add(key)
                        self.add('place' if name != 'water' else 'water', props.get('kind') or '', props['name'], x, y, city)
        if 'buildings' in found:
            scale = EXTENT / found['buildings'][3]
            for props, shape in features(found['buildings'], 'addr_housenumber'):
                x, y = lines(shape, scale)[0][0]
                if 0 <= x < EXTENT and 0 <= y < EXTENT:   # one in the margin is a house of the next tile
                    houses.append((str(props['addr_housenumber']), left + x, top + y))

    def nearest(self, x: float, y: float) -> list[int]:
        cell = EXTENT / CELLS
        cx, cy = int(x // cell), int(y // cell)
        best: dict[int, float] = {}
        for i in (cx - 1, cx, cx + 1):
            column = self.grid.get(i // CELLS)
            if not column:
                continue
            for j in (cy - 1, cy, cy + 1):
                # how far the house is from each piece of a street, squared: tens of millions of times, so no function
                for ax, ay, dx, dy, long, street in column.get((i, j), ()):
                    px, py = x - ax, y - ay
                    t = px * dx + py * dy
                    if t > 0:
                        t = t / long if t < long else 1.0
                        px -= t * dx
                        py -= t * dy
                    off = px * px + py * py
                    if off < best.get(street, 1e18):
                        best[street] = off
        ids, names = [], set()
        for street in sorted(best, key=best.get):
            if self.names[street] not in names:   # the same street over the border of a city is one
                names.add(self.names[street])
                ids.append(street)
                if len(ids) == 3:
                    break
        return ids

    def run(self) -> None:
        self.read_cities()
        waiting: dict[int, list] = {}
        for tx in sorted(self.columns):
            for x in (tx - 1, tx, tx + 1):
                if x not in waiting:
                    waiting[x] = self.read_column(x)
            for old in [x for x in waiting if x < tx - 1]:
                del waiting[old]
                self.grid.pop(old, None)
            rows = []
            for number, x, y in waiting[tx]:
                near = self.nearest(x, y)
                if not near:
                    continue
                near += [0] * (3 - len(near))
                spot = self.degrees(x, y)
                for num in number.split(';')[:MAX_LIST]:
                    num = num.strip().lower()
                    if num:
                        # digits only (not "½"): a number, so that the houses around it can be found
                        rows.append((int(num) if num.isascii() and num.isdigit() and len(num) < 10 else num, *spot, *near))
            self.db.executemany('INSERT OR IGNORE INTO house VALUES (?, ?, ?, ?, ?, ?)', rows)
        if self.bad > sum(map(len, self.columns.values())) / 10:
            raise ValueError(f'{self.bad} tiles cannot be read')
        # the ids of the streets start after those given to the rest
        base = self.db.execute('SELECT coalesce(max(id), 0) FROM place').fetchone()[0]
        for (name, city), (street, near, w, n, e, s, x, y, long) in self.streets.items():
            lon, lat = self.degrees(x, y)
            west, north = self.degrees(w, n)
            east, south = self.degrees(e, s)
            self.db.execute('INSERT INTO place VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
                            (base + street, 'street', '', name, city, near, lon, lat, west, south, east, north, 0))
        self.db.execute('INSERT INTO meta VALUES (?, ?)', ('streets', base))
        self.db.execute("INSERT INTO names(names) VALUES ('rebuild')")
        self.db.execute('CREATE INDEX house_street ON house (s1, num)')


def stamp(path: Path) -> str:
    """Which file an index was made from."""
    st = path.stat()
    return f'{VERSION}:{st.st_size}:{st.st_mtime_ns}'


def build(source: Path, target: Path) -> None:
    part = target.with_name(target.name + '.part')
    part.unlink(missing_ok=True)
    mark = stamp(source)
    db = sqlite3.connect(part, isolation_level=None)
    try:
        # nothing to protect: a build that was cut short is thrown away
        db.executescript('PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF; PRAGMA cache_size=-32000;' + SCHEMA)
        db.execute('BEGIN')
        Builder(Archive(source), db).run()
        db.execute('INSERT INTO meta VALUES (?, ?)', ('source', mark))
        db.execute('COMMIT')
    finally:
        db.close()
    with open(part, 'rb') as f:
        os.fsync(f.fileno())
    os.replace(part, target)


if __name__ == '__main__':
    started = time.monotonic()
    build(Path(sys.argv[1]), Path(sys.argv[2]))
    print(f'{Path(sys.argv[2]).stat().st_size / 1e6:.1f} MB in {time.monotonic() - started:.0f} s')
