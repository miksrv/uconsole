"""The maps of the printed strips: a pale street map under a track, a small map of earthquakes.

Runs in the print daemon (Pillow). A street map is drawn from a stored offline map (a PMTiles file of vector
tiles, the one the Map page shows): parks light, water darker, streets by their rank, then turned into dots of
black with a 4x4 pattern, as on the sample the user approved. The zoom follows the scale of the picture, so a long
track reads a few coarse tiles and a walk a few fine ones. Nothing here asks the network.
"""

import base64
import gzip
import io
import math
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFilter

from .geo import EQUATOR_KM, KM_A_DEGREE, tile_lat_lon, tile_xy
from .print_render import WIDTH, fit, font
from .search_index import BAD_TILE, EXTENT, _fields, _tile_xy, _value, _varints, layers, lines

MAX_RASTER = 24         # picture tiles of one map, at most
MAX_TILES = 48          # a map that would need more is drawn from a coarser zoom
PARKS = ('park', 'golf_course', 'cemetery', 'nature_reserve', 'forest', 'wood', 'national_park', 'protected_area')
# (kinds of road, grey, width): the lesser first, a highway is drawn over a street
ROADS = ((('minor_road',), 185, 1), (('major_road',), 105, 2), (('highway',), 110, 5))
BAYER = (0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5)


# A stored map ----------------------------------------------------------------------------------------------

def tile_id(z: int, x: int, y: int) -> int:
    """The number of a tile in a PMTiles file: the zooms below first, then along the Hilbert curve."""
    d, s = 0, (1 << z) >> 1
    while s:
        rx, ry = int(bool(x & s)), int(bool(y & s))
        d += s * s * ((3 * rx) ^ ry)
        x, y = x & (s - 1), y & (s - 1)
        if ry == 0:
            if rx == 1:
                x, y = s - 1 - x, s - 1 - y
            x, y = y, x
        s >>= 1
    return (4 ** z - 1) // 3 + d


class Tiles:
    """One tile of any zoom of a PMTiles v3 file (search_index.Archive walks the whole highest zoom instead)."""

    def __init__(self, path: Path):
        self.file = open(path, 'rb')
        head = self.file.read(127)
        if len(head) < 127 or head[:7] != b'PMTiles' or head[7] != 3:
            self.file.close()
            raise ValueError('not a PMTiles v3 file')
        number = lambda at: int.from_bytes(head[at:at + 8], 'little')
        self.root, self.leaves, self.data = (number(8), number(16)), number(40), number(56)
        self.packed, self.tile_packed = head[97] == 2, head[98] == 2
        self.min_zoom, self.max_zoom = head[100], head[101]
        self._dirs: dict[tuple[int, int], tuple] = {}

    def close(self) -> None:
        self.file.close()

    def _read(self, offset: int, length: int, packed: bool) -> bytes:
        self.file.seek(offset)
        data = self.file.read(length)
        return gzip.decompress(data) if packed else data

    def _dir(self, offset: int, length: int) -> tuple:
        if (offset, length) not in self._dirs:
            values = _varints(self._read(offset, length, self.packed))
            n = values[0]
            ids, runs, lengths, offsets = (values[1 + i * n:1 + (i + 1) * n] for i in range(4))
            tile = 0
            for i in range(n):
                tile += ids[i]
                ids[i] = tile
                offsets[i] = offsets[i - 1] + lengths[i - 1] if offsets[i] == 0 and i else offsets[i] - 1
            self._dirs[(offset, length)] = (ids, runs, lengths, offsets)
        return self._dirs[(offset, length)]

    def tile(self, z: int, x: int, y: int) -> bytes | None:
        wanted, where = tile_id(z, x, y), self.root
        for _ in range(4):
            ids, runs, lengths, offsets = self._dir(*where)
            low, high = 0, len(ids)
            while low < high:               # the last entry that starts at or before the tile
                middle = (low + high) // 2
                if ids[middle] <= wanted:
                    low = middle + 1
                else:
                    high = middle
            i = low - 1
            if i < 0:
                return None
            if runs[i] == 0:
                where = (self.leaves + offsets[i], lengths[i])
            else:
                return self._read(self.data + offsets[i], lengths[i], self.tile_packed) if wanted < ids[i] + runs[i] else None
        return None


def _shapes(layer, kinds: tuple[str, ...] | None):
    """(kind, type of geometry, parts in tile units) of the features of a layer; `kinds`: only these."""
    keys, values, raws, extent = layer
    if 'kind' not in keys:
        return
    kind_key, scale, known = keys.index('kind'), EXTENT / extent, {}
    for raw in raws:
        tags = shape = b''
        form = 0
        for field, value in _fields(raw):
            if field == 2:
                tags = value
            elif field == 3:
                form = value
            elif field == 4:
                shape = value
        numbers = _varints(tags)
        at = next((v for k, v in zip(numbers[::2], numbers[1::2]) if k == kind_key), None)
        if at is None:
            continue
        if at not in known:
            known[at] = _value(values[at])
        if kinds is None or known[at] in kinds:
            yield known[at], form, lines(shape, scale)


def _area(ring: list) -> float:
    return sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(ring, ring[1:] + ring[:1]))


# Drawing -----------------------------------------------------------------------------------------------

class View:
    """A flat picture of a small piece of the Earth: `scale` dots a kilometre around a centre."""

    def __init__(self, lat: float, lon: float, scale: float, width: int, height: int):
        self.lat, self.lon, self.scale, self.width, self.height = lat, lon, scale, width, height
        self.k = math.cos(math.radians(lat))

    def xy(self, lat: float, lon: float) -> tuple[float, float]:
        return ((lon - self.lon) * KM_A_DEGREE * self.k * self.scale + self.width / 2,
                (self.lat - lat) * KM_A_DEGREE * self.scale + self.height / 2)

    def box(self) -> tuple[float, float, float, float]:
        """west, south, east, north"""
        dx, dy = self.width / 2 / self.scale / KM_A_DEGREE / self.k, self.height / 2 / self.scale / KM_A_DEGREE
        return self.lon - dx, self.lat - dy, self.lon + dx, self.lat + dy


def fitted(points: list, width: int, low: int, high: int, edge: int = 22) -> View:
    """A view that holds every (lat, lon) with `edge` dots around; as tall as they ask, within low..high."""
    lats, lons = [p[0] for p in points], [p[1] for p in points]
    lat, lon = (min(lats) + max(lats)) / 2, (min(lons) + max(lons)) / 2
    k = math.cos(math.radians(lat))
    wide, tall = max(0.2, (max(lons) - min(lons)) * KM_A_DEGREE * k), max(0.2, (max(lats) - min(lats)) * KM_A_DEGREE)
    height = int(min(high, max(low, tall / wide * (width - 2 * edge) + 2 * edge)))
    return View(lat, lon, min((width - 2 * edge) / wide, (height - 2 * edge) / tall), width, height)


def streets(path: Path, view: View) -> Image.Image:
    """The grey picture of the streets, parks and water of a view. White where the map has nothing."""
    grey = Image.new('L', (view.width, view.height), 255)
    draw = ImageDraw.Draw(grey)
    tiles = Tiles(path)
    try:
        # a tile of the zoom that fits is about 150 dots wide on the paper: finer than a screen shows it, as the sample was
        z = round(math.log2(EQUATOR_KM * view.k * view.scale / 150))
        z = max(tiles.min_zoom, min(tiles.max_zoom, z))
        west, south, east, north = view.box()
        while True:
            x0, y0 = (int(v) for v in tile_xy(north, west, z))
            x1, y1 = (int(v) for v in tile_xy(south, east, z))
            if (x1 - x0 + 1) * (y1 - y0 + 1) <= MAX_TILES or z <= tiles.min_zoom:
                break
            z -= 1

        def place(tx: int, ty: int):
            return lambda point: view.xy(*tile_lat_lon(tx + point[0] / EXTENT, ty + point[1] / EXTENT, z))

        found = []
        for tx in range(x0, x1 + 1):
            for ty in range(y0, y1 + 1):
                try:
                    raw = tiles.tile(z, tx, ty)
                    if raw:
                        found.append((place(tx, ty), layers(raw, ('landuse', 'water', 'roads'))))
                except BAD_TILE:
                    continue        # a damaged tile is a white square, not a failed strip
        for name, shade, kinds in (('landuse', 232, PARKS), ('water', 190, None)):
            for xy, tile in found:
                for _kind, form, parts in _shapes(tile[name], kinds) if name in tile else ():
                    if form != 3:
                        continue
                    for ring in parts:
                        if len(ring) >= 3:      # a hole (an island, a clearing) is white again
                            draw.polygon([xy(p) for p in ring], fill=shade if _area(ring) > 0 else 255)
        for kinds, shade, width in ROADS:
            for xy, tile in found:
                for _kind, form, parts in _shapes(tile['roads'], kinds) if 'roads' in tile else ():
                    if form == 2:
                        for part in parts:
                            if len(part) >= 2:
                                draw.line([xy(p) for p in part], fill=shade, width=width)
    finally:
        tiles.close()
    return grey


def dots(grey: Image.Image) -> Image.Image:
    """Grey to black dots in a fixed 4x4 pattern: even tones, no worms, as the printer likes."""
    cell = Image.new('L', (4, 4))
    cell.putdata([b * 16 + 8 for b in BAYER])
    levels = Image.new('L', grey.size)
    for y in range(0, grey.height, 4):
        for x in range(0, grey.width, 4):
            levels.paste(cell, (x, y))
    return ImageChops.subtract(grey, levels).point(lambda v: 255 if v else 0).convert('1')


def _label(draw: ImageDraw.ImageDraw, x: float, y: float, text: str, face, anchor: str = 'lm', pad: int = 3) -> None:
    box = draw.textbbox((x, y), text, font=face, anchor=anchor)
    draw.rectangle((box[0] - pad, box[1] - pad + 1, box[2] + pad, box[3] + pad - 1), fill=1)
    draw.text((x, y), text, font=face, fill=0, anchor=anchor)


def _scale_bar(draw: ImageDraw.ImageDraw, view: View, room: float = 120) -> None:
    km = next((v for v in (50, 20, 10, 5, 2, 1, 0.5, 0.2, 0.1) if v * view.scale <= room), 0.1)
    y, long = view.height - 10, km * view.scale
    draw.line((8, y, 8 + long, y), fill=1, width=8)
    draw.line((8, y, 8 + long, y), fill=0, width=3)
    _label(draw, 12, y - 12, f'{km:g} km' if km >= 1 else f'{km * 1000:g} m', font(12))


def track_map(path: str | None, line: list, marks: list) -> Image.Image:
    """The map of a track: `line` is [lat, lon] in order, `marks` [lat, lon, text] the distance marks on it."""
    view = fitted(line, WIDTH, 200, 440)
    picture = _ground(path, view)   # no map of this ground: the track on white paper
    draw = ImageDraw.Draw(picture)
    draw.fontmode = '1'
    points = [view.xy(lat, lon) for lat, lon in line]
    for width, shade in ((9, 1), (4, 0)):       # a thick line with a white edge keeps apart from the streets
        draw.line(points, fill=shade, width=width, joint='curve')
        for x, y in points[::3]:
            draw.ellipse((x - width / 2, y - width / 2, x + width / 2, y + width / 2), fill=shade)
    small = font(10, 'bold')
    for lat, lon, text in marks:
        x, y = view.xy(lat, lon)
        r = 8 if len(str(text)) < 3 else 11
        draw.ellipse((x - r, y - 8, x + r, y + 8), fill=1, outline=0, width=2)
        draw.text((x + 1, y), str(text), font=small, fill=0, anchor='mm')
    ends = [(points[0], 'Start'), (points[-1], 'Finish')]
    apart = math.dist(points[0], points[-1]) > 40
    for (x, y), text in ends if apart else ends[:1]:
        draw.ellipse((x - 7, y - 7, x + 7, y + 7), fill=0)
        draw.ellipse((x - 3, y - 3, x + 3, y + 3), fill=1)
        _label(draw, min(max(x, 34), view.width - 34), y + 20 if y < view.height - 34 else y - 20,
               text if apart else 'Start, finish', font(12, 'bold'), 'mm')
    _scale_bar(draw, view)
    draw.rectangle((0, 0, view.width - 1, view.height - 1), outline=0, width=2)
    return picture


def raster(tiles: dict, view: View) -> Image.Image:
    """The ground from the picture tiles of a street map (OpenStreetMap's own look): {z, x, y, cols, rows, data},
    `data` the files row by row in base64, None for one that could not be had. Blocks of houses, water and parks
    come out as light dots, the main roads (yellow to red there) dark, the small ones stay white between the blocks."""
    z, x0, y0, cols, rows = (int(tiles[k]) for k in ('z', 'x', 'y', 'cols', 'rows'))
    if not (0 < cols * rows <= MAX_RASTER and len(tiles['data']) == cols * rows):
        raise ValueError('tiles')
    mosaic = Image.new('RGB', (cols * 256, rows * 256), 'white')
    for n, data in enumerate(tiles['data']):
        if data:
            tile = Image.open(io.BytesIO(base64.b64decode(data))).convert('RGB')
            mosaic.paste(tile if tile.size == (256, 256) else tile.resize((256, 256)), (n % cols * 256, n // cols * 256))
    west, south, east, north = view.box()
    (xa, ya), (xb, yb) = tile_xy(north, west, z), tile_xy(south, east, z)
    piece = mosaic.transform((view.width, view.height), Image.EXTENT,
                             ((xa - x0) * 256, (ya - y0) * 256, (xb - x0) * 256, (yb - y0) * 256), Image.BICUBIC, fillcolor='white')
    hue, saturation, value = piece.convert('HSV').split()
    # what is neither land nor a road, stretched and then made a third lighter: the paper is not to go grey
    grey = piece.convert('L').point(lambda v: 255 - (255 - max(0, min(255, (v - 150) * 255 // 92))) * 2 // 3)
    warm = ImageChops.multiply(ImageChops.multiply(saturation.point(lambda v: 255 if v > 60 else 0), value.point(lambda v: 255 if v > 200 else 0)),
                               hue.point(lambda v: 255 if v < 45 or v > 235 else 0))
    return dots(ImageChops.subtract(grey, warm.point(lambda v: 215 if v else 0)))


def _ground(path: str | None, view: View, tiles: dict | None = None) -> Image.Image:
    if path:
        try:
            return dots(streets(Path(path), view))
        except (OSError, *BAD_TILE):    # the file is gone or broken: the paper stays white
            pass
    if tiles:
        try:
            return raster(tiles, view)
        except (OSError, ValueError, KeyError, TypeError):
            pass
    return Image.new('1', (view.width, view.height), 1)


def _me(draw: ImageDraw.ImageDraw, view: View, place) -> None:
    """The station: a cross with "me" next to it."""
    x, y = view.xy(*place)
    draw.line((x - 7, y, x + 7, y), fill=0, width=3)
    draw.line((x, y - 7, x, y + 7), fill=0, width=3)
    _label(draw, x - 11, y, 'me', font(12, 'bold'), 'rm', pad=2)


MARK_DOTS = 512 * 512


def _mark(draw: ImageDraw.ImageDraw, picture: Image.Image, x: float, y: float, mark: bytes | None) -> int:
    """The mark of the place: the user's icon in a white disc, else a ring. How far it reaches from its middle."""
    glyph = None
    if mark:
        try:
            given = Image.open(io.BytesIO(mark))
            if given.width * given.height > MARK_DOTS:      # an icon, not a picture: a small file can hold a huge one
                raise ValueError('too large')
            given = given.convert('RGBA')
            white = Image.new('RGBA', given.size, 'white')
            glyph = Image.alpha_composite(white, given).convert('L').resize((28, 28), Image.LANCZOS).point(lambda v: 0 if v < 150 else 255).convert('1')
        except (OSError, ValueError):
            glyph = None
    if glyph is None:
        draw.ellipse((x - 13, y - 13, x + 13, y + 13), fill=1)
        draw.ellipse((x - 10, y - 10, x + 10, y + 10), fill=0)
        draw.ellipse((x - 4, y - 4, x + 4, y + 4), fill=1)
        return 13
    draw.ellipse((x - 22, y - 22, x + 22, y + 22), fill=1)
    draw.ellipse((x - 20, y - 20, x + 20, y + 20), fill=1, outline=0, width=3)
    picture.paste(glyph, (round(x) - 14, round(y) - 14))
    return 22


def spot_map(path: str | None, lat: float, lon: float, wide_km: float = 1.6, height: int = 240, width: int = WIDTH,
             tiles: dict | None = None, mark: bytes | None = None, caption: str = '') -> Image.Image:
    """The streets around one place, with a mark on it: a ring, or the icon given as a picture (`mark`), and a word
    under it. The ground comes from the stored map at `path`, failing that from picture `tiles`, failing that it is white."""
    view = View(lat, lon, width / wide_km, width, height)
    picture = _ground(path, view, tiles)
    draw = ImageDraw.Draw(picture)
    draw.fontmode = '1'
    x, y = view.width / 2, view.height / 2
    reach = _mark(draw, picture, x, y, mark)
    if caption:
        face = font(14, 'bold')
        caption = fit(caption, face, view.width - 24)
        _label(draw, x, y + reach + 13 if y + reach + 26 < view.height else y - reach - 13, caption, face, 'mm')
    _scale_bar(draw, view)
    draw.rectangle((0, 0, view.width - 1, view.height - 1), outline=0, width=2)
    return picture


def path_map(path: str | None, line: list, station: list | None, target: list | None = None, word: str = '') -> Image.Image:
    """The way of an aircraft or a balloon over the ground, an arrow head where it was last, a cross for the station,
    a ring with a word for a place it is going to (`target`)."""
    view = fitted(line + ([station] if station else []) + ([target] if target else []), WIDTH, 200, 360, 30)
    picture = _ground(path, view)
    draw = ImageDraw.Draw(picture)
    draw.fontmode = '1'
    points = [view.xy(lat, lon) for lat, lon in line]
    for width, shade in ((8, 1), (3, 0)):
        draw.line(points, fill=shade, width=width, joint='curve')
    (x, y), before = points[-1], next((p for p in reversed(points[:-1]) if math.dist(p, points[-1]) > 6), points[0])
    turn = math.atan2(y - before[1], x - before[0])
    head = [(x + 13 * math.cos(turn + a), y + 13 * math.sin(turn + a)) for a in (0, 2.5, -2.5)]
    draw.polygon(head, fill=0, outline=1)
    if target:
        x, y = view.xy(*target)
        draw.ellipse((x - 11, y - 11, x + 11, y + 11), fill=1, outline=0, width=3)
        draw.ellipse((x - 3, y - 3, x + 3, y + 3), fill=0)
        if word:
            _label(draw, min(max(x, 40), view.width - 40), y + 22 if y < view.height - 40 else y - 22, word, font(12, 'bold'), 'mm')
    if station:
        _me(draw, view, station)
    _scale_bar(draw, view)
    draw.rectangle((0, 0, view.width - 1, view.height - 1), outline=0, width=2)
    return picture


def quake_map(me: list | None, quakes: list, land: list, cities: list, height: int = 210) -> Image.Image:
    """Earthquakes around the device: land white with its shore, water hatched, a ring for each quake (larger =
    stronger), a cross for the device. `land`: rings of [lon, lat]; `cities`: [name, lat, lon], the largest first."""
    spots = [(q['lat'], q['lon']) for q in quakes] + ([tuple(me)] if me else [])
    lat = (min(s[0] for s in spots) + max(s[0] for s in spots)) / 2
    lon = (min(s[1] for s in spots) + max(s[1] for s in spots)) / 2
    k = math.cos(math.radians(lat))
    wide = max(64.0, (max(s[1] for s in spots) - min(s[1] for s in spots)) * KM_A_DEGREE * k * 1.3,
               (max(s[0] for s in spots) - min(s[0] for s in spots)) * KM_A_DEGREE * 1.3 * WIDTH / height)
    view = View(lat, lon, WIDTH / wide, WIDTH, height)
    picture = Image.new('1', (WIDTH, height), 1)
    if land:
        ground = Image.new('L', (WIDTH, height), 0)
        fill = ImageDraw.Draw(ground)
        for ring in land:
            fill.polygon([view.xy(p[1], p[0]) for p in ring], fill=255)
        hatch = Image.new('1', (WIDTH, height), 1)
        hatch.putdata([0 if (x + y) % 4 == 0 and (x - y) % 4 == 0 else 255 for y in range(height) for x in range(WIDTH)])
        picture.paste(hatch, mask=ImageChops.invert(ground))
        shore = ImageChops.subtract(ground, ground.filter(ImageFilter.MinFilter(3)))
        picture.paste(0, mask=shore)
    draw = ImageDraw.Draw(picture)
    draw.fontmode = '1'
    small, taken = font(11), []
    if me:      # a town's name keeps off the cross of the device and its word
        x, y = view.xy(*me)
        taken.append((x - 40, y - 10, x + 10, y + 10))
    for name, city_lat, city_lon in cities:
        x, y = view.xy(city_lat, city_lon)
        box = draw.textbbox((x + 6, y), name, font=small, anchor='lm')
        if not (4 < x and box[2] < WIDTH - 4 and 8 < y < height - 8) or any(
                box[0] < t[2] + 6 and t[0] < box[2] + 6 and box[1] < t[3] + 4 and t[1] < box[3] + 4 for t in taken):
            continue
        taken.append(box)
        draw.rectangle((x - 1, y - 1, x + 1, y + 1), fill=0)
        _label(draw, x + 6, y, name, small, pad=2)
        if len(taken) == 5 + bool(me):
            break
    for quake in quakes:
        x, y = view.xy(quake['lat'], quake['lon'])
        r = 6 + quake['mag'] * 4
        draw.ellipse((x - r, y - r, x + r, y + r), outline=0, width=2)
    if me:
        _me(draw, view, me)
    _scale_bar(draw, view, 80)
    draw.rectangle((0, 0, WIDTH - 1, height - 1), outline=0)
    return picture


def _selftest() -> None:
    for z in (0, 1, 5, 12, 15):
        first = (4 ** z - 1) // 3
        for d in (0, 1, 7, 4 ** z // 3, 4 ** z - 1):
            if d < 4 ** z:
                assert tile_id(z, *_tile_xy(d, z)) == first + d, (z, d)
    view = fitted([(10.0, 20.0), (10.02, 20.05)], WIDTH, 200, 440)
    for lat, lon in ((10.0, 20.0), (10.02, 20.05)):
        x, y = view.xy(lat, lon)
        assert 20 <= x <= WIDTH - 20 and 20 <= y <= view.height - 20, (x, y)
    west, south, east, north = view.box()
    assert west < 20.0 < 20.05 < east and south < 10.0 < 10.02 < north
    grey = Image.new('L', (64, 64), 255)
    ImageDraw.Draw(grey).rectangle((0, 0, 31, 63), fill=128)
    black = dots(grey).crop((0, 0, 32, 64)).histogram()[0]
    assert dots(grey).crop((32, 0, 64, 64)).histogram()[0] == 0 and 900 < black < 1150, black     # white stays white, grey is half
    line = [(10.0 + i * 0.0004, 20.0 + i * 0.001) for i in range(50)]
    track = track_map(None, line, [(10.008, 20.02, '1'), (10.016, 20.04, '2')])
    assert track.mode == '1' and track.width == WIDTH and 200 <= track.height <= 440
    assert track_map('/nonexistent.pmtiles', line, []).size == track.size
    quakes = quake_map((10.0, 20.0), [{'lat': 10.1, 'lon': 20.1, 'mag': 2.5}],
                       [[[19.8, 9.8], [20.3, 9.8], [20.3, 10.4], [19.8, 10.4]]], [('A town', 10.05, 19.95), ('Far away', 30.0, 30.0)])
    assert quakes.size == (WIDTH, 210) and 0 < quakes.histogram()[0] < WIDTH * 210 / 2
    assert quake_map(None, [{'lat': 10.1, 'lon': 20.1, 'mag': 2.5}], [], []).size == (WIDTH, 210)
    def png(colour) -> str:
        out = io.BytesIO()
        Image.new('RGB', (256, 256), colour).save(out, 'PNG')
        return base64.b64encode(out.getvalue()).decode()
    span = {'z': 15, 'x': int(tile_xy(10.0, 20.0, 15)[0]), 'y': int(tile_xy(10.0, 20.0, 15)[1]), 'cols': 1, 'rows': 1}
    black = lambda colour: spot_map(None, 10.0, 20.0, 0.2, tiles={**span, 'data': [png(colour)]}).histogram()[0]
    land, block, road = black('#f2efe9'), black('#d9d0c9'), black('#fcd6a4')
    assert land < block < road and road > WIDTH * 240 // 3, (land, block, road)     # land white, houses light, a main road dark
    assert spot_map(None, 10.0, 20.0, tiles={**span, 'data': []}).histogram()[0] == spot_map(None, 10.0, 20.0).histogram()[0]   # bad tiles: white
    glyph = io.BytesIO()
    Image.new('RGBA', (48, 48), (0, 0, 0, 255)).save(glyph, 'PNG')
    marked = spot_map(None, 10.0, 20.0, mark=glyph.getvalue(), caption='A place ' * 20)
    assert marked.size == (WIDTH, 240) and marked.histogram()[0] > spot_map(None, 10.0, 20.0).histogram()[0]
    assert spot_map(None, 10.0, 20.0, mark=b'not a picture').histogram()[0] == spot_map(None, 10.0, 20.0).histogram()[0]
    assert spot_map(None, 10.0, 20.0).size == (WIDTH, 240) and 200 <= path_map(None, line, (10.01, 20.0)).height <= 360
    print('print_map: ok')


if __name__ == '__main__':
    _selftest()
