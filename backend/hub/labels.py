"""Labels: the user's own strips for the printer, as the Labels page puts them together.

A label is a list of blocks (text, a picture, a QR code, a line, a space), a frame and how dark it is printed.
Saved labels live in `labels/` of the state dir, one JSON file each; their pictures in `labels/images/`, named by
their content. The hub is the one writer. It only keeps and checks them: the drawing is the print service's
(`hub/print_label.py`), which gets the pictures inside the label. Nothing of a label leaves the device.
"""

import os
import base64
import hashlib
import math
import re
import secrets
import time
from pathlib import Path

from .config import STATE_DIR
from .geo import EQUATOR_KM, KM_A_DEGREE, tile_xy
from .label_shape import WIDTH, placed, room
from .state import read_json, write_bytes, write_json

DIR = STATE_DIR / 'labels'
IMAGES = DIR / 'images'
MAX_LABELS = 200
MAX_BLOCKS = 40
MAX_CELL = 12               # blocks in one column
MAX_LEAVES = 60             # blocks in all, those inside columns counted: what a label costs to draw
MAX_MAPS = 4                # each may bring twenty tiles from the internet, and they travel inside the label
COLUMN_SPLITS = (50, 25, 33, 67, 75)    # the left column's share of the width, percent; the first is what new columns get
MAX_PICTURES = 6            # in one label: they travel to the print service inside it
IMAGE_BYTES = 450 * 1024    # the page sends a picture already made small
LOOSE_SECONDS = 24 * 3600   # a picture of no saved label is kept this long (a label being made)
FRAMES = ('none', 'thin', 'bold', 'double', 'round', 'dashed')
DENSITIES = ('light', 'medium', 'dark')
_ID = re.compile(r'[0-9a-f]{8}')
_IMAGE = re.compile(r'[0-9a-f]{16}')
# the faces of a label, as hub/print_render.py finds them on the device (fonts-dejavu-core)
_FONTS = Path('/usr/share/fonts/truetype/dejavu')
FONTS = {'sans': 'DejaVuSans.ttf', 'sans-bold': 'DejaVuSans-Bold.ttf', 'serif': 'DejaVuSerif.ttf', 'serif-bold': 'DejaVuSerif-Bold.ttf',
         'mono': 'DejaVuSansMono.ttf', 'mono-bold': 'DejaVuSansMono-Bold.ttf'}
_ICON = re.compile(r'[a-z0-9-]{1,32}')       # the name of an icon of map/placeIcons.tsx: kept for the page, not drawn from
MARK_CHARS = 12000                           # the icon as a picture (48 x 48 dots), in base64
# A map of a place no stored map holds is drawn from the picture tiles of this source, asked from the internet
# when the label is drawn (the user, 2026-12-28). It is the place typed into the label, never the device's own.
TILE_SOURCE = 'osm'
MAX_MAP_TILES = 20
MAP_WIDE = (2, 0.5, 1, 5, 10, 25, 100)     # km across the label; the first is what a new map gets
_KINDS = ((b'\xff\xd8\xff', 'image/jpeg'), (b'\x89PNG\r\n\x1a\n', 'image/png'), (b'RIFF', 'image/webp'))


class LabelError(ValueError):
    pass


def _one(value, allowed: tuple, default=None):
    """The allowed value that was given (itself, not a `true` or a `90.0` that equals it), else the first."""
    if not isinstance(value, bool):
        for one in allowed:
            if type(value) in (str, int, float) and one == value:
                return one
    return allowed[0] if default is None else default


def _number(value, low: int, high: int, default: int) -> int:
    try:
        return min(high, max(low, round(float(value))))
    except (TypeError, ValueError, OverflowError):
        return default


# The kinds of block. Each is a function here that lets through only what such a block has (None: not a block of
# this kind at all), a line in `_CLEAN`, and, when the print service needs more than the page sent, a function in
# `_ATTACH`. The drawing is `_DRAW` of hub/print_label.py, the page's side a plugin of pages/labels/blocks/.


def _align(block: dict) -> str:
    return _one(block.get('align'), ('center', 'left', 'right'))


def _clean_text(block: dict) -> dict:
    size = 'fit' if block.get('size') == 'fit' else _number(block.get('size'), 10, 96, 16)
    return {'type': 'text', 'text': str(block.get('text') or '')[:2000], 'size': size, 'bold': bool(block.get('bold')),
            'italic': bool(block.get('italic')), 'underline': bool(block.get('underline')), 'invert': bool(block.get('invert')),
            'align': _align(block), 'font': _one(block.get('font'), ('sans', 'serif', 'mono'))}


LIST_STYLES = ('disc', 'square', 'dash', 'check', 'number')


def _clean_list(block: dict) -> dict:
    """A list: every line of `text` is an item with a mark before it (a box to tick, for things to do);
    `indent`: dots of white at its left."""
    return {'type': 'list', 'text': str(block.get('text') or '')[:2000], 'style': _one(block.get('style'), LIST_STYLES),
            'indent': _number(block.get('indent'), 0, 96, 0), 'size': _number(block.get('size'), 10, 96, 20), 'bold': bool(block.get('bold')),
            'italic': bool(block.get('italic')), 'underline': bool(block.get('underline')), 'font': _one(block.get('font'), ('sans', 'serif', 'mono'))}


def _clean_image(block: dict) -> dict | None:
    if not isinstance(block.get('image'), str) or not _IMAGE.fullmatch(block['image']):
        return None
    return {'type': 'image', 'image': block['image'], 'mode': _one(block.get('mode'), ('photo', 'pattern', 'ink')),
            'brightness': _number(block.get('brightness'), -100, 100, 0), 'contrast': _number(block.get('contrast'), -100, 100, 0),
            'width': _number(block.get('width'), 10, 100, 100), 'rotate': _one(block.get('rotate'), (0, 90, 180, 270)),
            'invert': bool(block.get('invert')), 'align': _align(block)}


def _clean_qr(block: dict) -> dict:
    fields = block.get('fields') if isinstance(block.get('fields'), dict) else {}
    return {'type': 'qr', 'text': str(block.get('text') or '')[:1500],
            # what the page made the text of (a contact, a Wi-Fi network...): kept so that the label can be changed later
            'kind': str(block.get('kind') or 'text')[:16], 'fields': {str(k)[:24]: str(v)[:400] for k, v in list(fields.items())[:16]},
            'caption': str(block.get('caption') or '')[:300], 'side': _one(block.get('side'), ('below', 'beside')),
            'module': _one(block.get('module'), (0, 3, 4, 5, 6, 8)), 'align': _align(block)}


def _clean_map(block: dict) -> dict | None:
    try:
        lat, lon = float(block.get('lat')), float(block.get('lon'))
    except (TypeError, ValueError):
        return None
    if not (abs(lat) <= 90 and abs(lon) <= 180):    # also refuses a NaN
        return None
    icon = str(block.get('icon') or '')
    return {'type': 'map', 'lat': round(lat, 5), 'lon': round(lon, 5), 'wide': _one(block.get('wide'), MAP_WIDE),
            'height': _number(block.get('height'), 80, 480, 240), 'name': ' '.join(str(block.get('name') or '').split())[:60],
            'icon': icon if _ICON.fullmatch(icon) else '', 'mark': _mark(block.get('mark'))}


def _clean_line(block: dict) -> dict:
    return {'type': 'line', 'style': _one(block.get('style'), ('solid', 'bold', 'double', 'dashed', 'dotted'))}


def _clean_space(block: dict) -> dict:
    return {'type': 'space', 'height': _number(block.get('height'), 4, 400, 16)}


def _clean_columns(block: dict) -> dict:
    """Two columns side by side, blocks one under another in each (not columns again). `split`: the left one's
    share of the width, percent."""
    cell = lambda side: [b for b in map(_leaf, block[side][:MAX_CELL] if isinstance(block.get(side), list) else []) if b]
    return {'type': 'columns', 'split': _one(block.get('split'), COLUMN_SPLITS), 'valign': _one(block.get('valign'), ('top', 'middle', 'bottom')),
            'left': cell('left'), 'right': cell('right')}


_CLEAN = {'text': _clean_text, 'list': _clean_list, 'image': _clean_image, 'qr': _clean_qr, 'map': _clean_map, 'line': _clean_line, 'space': _clean_space}


def _leaf(block) -> dict | None:
    check = _CLEAN.get(block.get('type')) if isinstance(block, dict) and isinstance(block.get('type'), str) else None
    return check(block) if check else None


def _block(block) -> dict | None:
    return _clean_columns(block) if isinstance(block, dict) and block.get('type') == 'columns' else _leaf(block)


def leaves(blocks: list):
    """Every block that is drawn by itself, those inside columns too, in the order of the paper."""
    for block in blocks:
        if isinstance(block, dict) and block.get('type') == 'columns':
            yield from (b for side in ('left', 'right') for b in block.get(side) or [] if isinstance(b, dict))
        elif isinstance(block, dict):
            yield block


def _mark(value) -> str:
    """The icon of a map's place as the page drew it: a small PNG in base64, or nothing."""
    if not isinstance(value, str) or not 0 < len(value) <= MARK_CHARS:
        return ''
    try:
        return value if base64.b64decode(value, validate=True)[:8] == b'\x89PNG\r\n\x1a\n' else ''
    except ValueError:
        return ''


def clean(label) -> dict:
    """The label with nothing in it but what a label has: whatever a page sends, the print service gets this."""
    if not isinstance(label, dict):
        raise LabelError('Not a label')
    blocks = [b for b in map(_block, (label.get('blocks') or [])[:MAX_BLOCKS] if isinstance(label.get('blocks'), list) else []) if b]
    kinds = [b['type'] for b in leaves(blocks)]
    if len(kinds) > MAX_LEAVES:
        raise LabelError(f'A label holds {MAX_LEAVES} blocks at most')
    if kinds.count('image') > MAX_PICTURES:
        raise LabelError(f'A label holds {MAX_PICTURES} pictures at most')
    if kinds.count('map') > MAX_MAPS:
        raise LabelError(f'A label holds {MAX_MAPS} maps at most')
    return {'name': ' '.join(str(label.get('name') or '').split())[:60], 'frame': _one(label.get('frame'), FRAMES),
            'density': _one(label.get('density'), DENSITIES, 'medium'), 'blocks': blocks}


# pictures -----------------------------------------------------------------


def _mime(data: bytes) -> str | None:
    return next((mime for magic, mime in _KINDS if data.startswith(magic)), None)


def add_image(data: bytes) -> str:
    if not data or len(data) > IMAGE_BYTES:
        raise LabelError('The picture is too large')
    if not _mime(data):
        raise LabelError('Not a picture the printer service can read (JPEG, PNG or WebP)')
    ident = hashlib.sha256(data).hexdigest()[:16]
    IMAGES.mkdir(parents=True, exist_ok=True)
    path = IMAGES / ident
    if path.exists():
        os.utime(path)      # chosen again: as new for the sweep, which goes by the file's age
    else:
        write_bytes(path, data)
    _sweep()
    return ident


def image(ident: str) -> tuple[bytes, str] | None:
    if not _IMAGE.fullmatch(ident):
        return None
    try:
        data = (IMAGES / ident).read_bytes()
    except OSError:
        return None
    return data, _mime(data) or 'application/octet-stream'


def font(name: str) -> bytes | None:
    try:
        return (_FONTS / FONTS[name]).read_bytes() if name in FONTS else None
    except OSError:
        return None


def _sweep() -> None:
    """Pictures of no saved label go a day after they came: a label that was tried and never saved."""
    try:
        files = [p for p in IMAGES.iterdir() if _IMAGE.fullmatch(p.name)]
    except OSError:
        return
    used = {b['image'] for label in _all() for b in leaves(label.get('blocks') or []) if b.get('type') == 'image'}
    for path in files:
        try:
            if path.name not in used and time.time() - path.stat().st_mtime > LOOSE_SECONDS:
                path.unlink()
        except OSError:
            pass


# saved labels -------------------------------------------------------------


def _all() -> list[dict]:
    try:
        paths = [p for p in DIR.glob('*.json') if _ID.fullmatch(p.stem)]
    except OSError:
        return []
    return [label for label in (read_json(p) for p in paths) if isinstance(label, dict) and label.get('id')]


def listing() -> list[dict]:
    labels = sorted(_all(), key=lambda label: -label.get('updated', 0))
    return [{'id': label['id'], 'name': label.get('name') or 'Label', 'updated': label.get('updated', 0), 'blocks': len(label.get('blocks') or [])}
            for label in labels]


def read(ident: str) -> dict | None:
    label = read_json(DIR / f'{ident}.json') if _ID.fullmatch(ident) else None
    return label if isinstance(label, dict) else None


def save(label: dict) -> dict:
    ident = label.get('id') if isinstance(label, dict) else None
    kept = clean(label)
    if not (isinstance(ident, str) and _ID.fullmatch(ident) and (DIR / f'{ident}.json').exists()):
        if len(_all()) >= MAX_LABELS:
            raise LabelError(f'{MAX_LABELS} labels are saved already: delete one first')
        ident = secrets.token_hex(4)
    kept = {'id': ident, **kept, 'name': kept['name'] or 'Label', 'updated': round(time.time())}
    DIR.mkdir(parents=True, exist_ok=True)
    write_json(DIR / f'{ident}.json', kept)
    return kept


def remove(ident: str) -> None:
    if _ID.fullmatch(ident):
        (DIR / f'{ident}.json').unlink(missing_ok=True)
        _sweep()


# to the print service -----------------------------------------------------


def strip(label: dict, width: int | None = None) -> dict:
    """What the print service draws: the checked label with its pictures inside, and how dark to print it.
    `width`: the blocks are drawn this many dots wide (the page asks for one block as wide as its place)."""
    kept = clean(label)
    data = {'frame': kept['frame'], 'blocks': [_attach(block) for block in kept['blocks']]}
    if width:
        data['width'] = width
    return {'kind': 'label', 'data': data, 'density': kept['density']}


def _attach(block: dict) -> dict:
    return _ATTACH[block['type']](block) if block['type'] in _ATTACH else block


def _attach_columns(block: dict) -> dict:
    return {**block, 'left': [_attach(b) for b in block['left']], 'right': [_attach(b) for b in block['right']]}


def _attach_image(block: dict) -> dict:
    found = image(block['image'])
    if not found:
        raise LabelError('A picture of this label is gone: add it again')
    return {**block, 'data': base64.b64encode(found[0]).decode()}


def _attach_qr(block: dict) -> dict:
    return {k: v for k, v in block.items() if k not in ('kind', 'fields')}    # the service draws the text only


def _attach_map(block: dict) -> dict:
    from . import print_data    # the stored offline map that holds the point, if there is one
    return {**block, 'map': print_data.map_at(block['lat'], block['lon'])}


# what the print service needs of a block beyond what the page sent
_ATTACH = {'image': _attach_image, 'qr': _attach_qr, 'map': _attach_map, 'columns': _attach_columns}


def tile_span(lat: float, lon: float, wide: float, height: int, maxzoom: int = 19, dots: int = WIDTH) -> tuple[int, int, int, int, int]:
    """z, x, y, cols, rows: the picture tiles under a map `wide` km across its `dots` of paper and `height` dots tall, at the
    zoom whose dots are no larger than the paper's (a zoom lower while that takes too many tiles)."""
    k = max(0.05, math.cos(math.radians(lat)))
    scale = max(1, dots) / wide                                                # dots a kilometre
    dx, dy = wide / 2 / KM_A_DEGREE / k, height / 2 / scale / KM_A_DEGREE   # half of the map, degrees
    z = max(1, min(maxzoom, math.ceil(math.log2(EQUATOR_KM * k * scale / 256))))
    while True:
        n = 1 << z
        (xa, ya), (xb, yb) = tile_xy(lat + dy, lon - dx, z), tile_xy(lat - dy, lon + dx, z)
        x, y = max(0, int(xa)), max(0, int(ya))
        cols, rows = min(n - 1, int(xb)) - x + 1, min(n - 1, int(yb)) - y + 1
        if cols * rows <= MAX_MAP_TILES or z == 1:
            return z, x, y, cols, rows
        z -= 1


async def with_tiles(made: dict) -> dict:
    """The strip of `strip()` with the ground of every map no stored map holds: picture tiles from the hub's
    cache, else from the internet (kept in the cache as when the map is browsed). Without internet the map
    stays what it was, the mark on white."""
    import asyncio

    from . import tiles
    data = made['data']
    # a map in a column is as many kilometres across in fewer dots: more ground from top to bottom
    for block, dots in placed(data['blocks'], room(data.get('frame'), data.get('width'))):
        if block['type'] != 'map' or block.get('map'):
            continue
        try:
            most = tiles.source(TILE_SOURCE)['maxzoom']
        except tiles.TileError:
            break
        z, x, y, cols, rows = tile_span(block['lat'], block['lon'], block['wide'], block['height'], most, dots)
        got = await asyncio.gather(*(tiles.tile(TILE_SOURCE, z, x + n % cols, y + n // cols) for n in range(cols * rows)))
        if any(got):
            block['tiles'] = {'z': z, 'x': x, 'y': y, 'cols': cols, 'rows': rows,
                              'data': [base64.b64encode(data).decode() if data else None for data in got]}
    return made


def _selftest() -> None:
    import tempfile
    global DIR, IMAGES
    with tempfile.TemporaryDirectory() as tmp:
        DIR, IMAGES = Path(tmp) / 'labels', Path(tmp) / 'labels' / 'images'
        png = b'\x89PNG\r\n\x1a\n' + bytes(40)
        ident = add_image(png)
        assert image(ident) == (png, 'image/png') and image('../../etc/passwd') is None and add_image(png) == ident
        for bad in (b'', b'GIF89a', bytes(IMAGE_BYTES + 1)):
            try:
                add_image(bad)
                raise AssertionError('a bad picture was kept')
            except LabelError:
                pass
        sent = {'name': '  My   label ', 'frame': 'neon', 'density': 'black', 'secret': 1, 'blocks': [
            {'type': 'text', 'text': 'Hi', 'size': 500, 'align': 'middle', 'colour': 'red'}, {'type': 'text', 'text': 'Big', 'size': 'fit'},
            {'type': 'image', 'image': ident, 'rotate': 45, 'width': 3}, {'type': 'image', 'image': '../x'}, {'type': 'video'}, 'text',
            {'type': 'qr', 'text': 'WIFI:S:x;;', 'kind': 'wifi', 'fields': {'ssid': 'x'}, 'module': 7}, {'type': 'line', 'style': 'wavy'}, {'type': 'space', 'height': 'tall'}]}
        kept = clean(sent)
        assert kept['name'] == 'My label' and kept['frame'] == 'none' and kept['density'] == 'medium' and 'secret' not in kept
        assert [b['type'] for b in kept['blocks']] == ['text', 'text', 'image', 'qr', 'line', 'space']
        assert kept['blocks'][0] == {'type': 'text', 'text': 'Hi', 'size': 96, 'bold': False, 'italic': False, 'underline': False, 'invert': False, 'align': 'center', 'font': 'sans'}
        assert kept['blocks'][1]['size'] == 'fit' and kept['blocks'][2]['rotate'] == 0 and kept['blocks'][2]['width'] == 10
        assert kept['blocks'][3]['module'] == 0 and kept['blocks'][4]['style'] == 'solid' and kept['blocks'][5]['height'] == 16
        spots = clean({'blocks': [{'type': 'map', 'lat': '10.1234567', 'lon': 20, 'wide': 3}, {'type': 'map', 'lat': 100, 'lon': 0},
                                  {'type': 'map', 'lat': float('nan'), 'lon': 0}, {'type': 'map'}]})['blocks']
        assert spots == [{'type': 'map', 'lat': 10.12346, 'lon': 20.0, 'wide': 2, 'height': 240, 'name': '', 'icon': '', 'mark': ''}], spots
        png64 = base64.b64encode(png).decode()
        iconed = clean({'blocks': [{'type': 'map', 'lat': 1, 'lon': 2, 'icon': 'tent-tree', 'mark': png64, 'name': ' My\n camp '},
                                   {'type': 'map', 'lat': 1, 'lon': 2, 'icon': '../x', 'mark': 'AAAA'}]})['blocks']
        assert (iconed[0]['icon'], iconed[0]['mark'], iconed[0]['name']) == ('tent-tree', png64, 'My camp')
        assert (iconed[1]['icon'], iconed[1]['mark']) == ('', '')
        z, x, y, cols, rows = tile_span(51.77, 55.1, 2, 240)
        assert z == 15 and 1 <= cols * rows <= MAX_MAP_TILES and x <= 21398 < x + cols and y <= 10857 < y + rows, (z, x, y, cols, rows)
        assert tile_span(51.77, 55.1, 100, 480)[0] < 12 and tile_span(0, 179.99, 100, 480)[3] >= 1 and tile_span(89.9, 0, 0.5, 80)[4] >= 1
        assert font('../../etc/passwd') is None and font('nothing') is None
        try:
            clean({'blocks': [{'type': 'image', 'image': ident}] * (MAX_PICTURES + 1)})
            raise AssertionError('too many pictures')
        except LabelError:
            pass
        saved = save(sent)
        assert read(saved['id'])['blocks'] == kept['blocks'] and listing()[0]['id'] == saved['id'] and listing()[0]['blocks'] == 6
        again = save({**saved, 'name': 'Renamed'})
        assert again['id'] == saved['id'] and len(listing()) == 1 and listing()[0]['name'] == 'Renamed'
        assert save({**sent, 'id': '../../x'})['id'] != '../../x' and read('../../x') is None
        both = clean({'blocks': [{'type': 'columns', 'split': 25, 'valign': 'middle', 'left': [{'type': 'image', 'image': ident}, {'type': 'columns'}],
                                  'right': [{'type': 'text', 'text': 'Name'}, 'x']}, {'type': 'columns', 'split': 40, 'left': 'x'}]})['blocks']
        assert [b['type'] for b in both[0]['left']] == ['image'] and [b['type'] for b in both[0]['right']] == ['text'] and both[0]['split'] == 25
        assert both[1] == {'type': 'columns', 'split': 50, 'valign': 'top', 'left': [], 'right': []}
        assert [b['type'] for b in leaves(both)] == ['image', 'text']
        inside = strip({'blocks': both}, 300)
        assert base64.b64decode(inside['data']['blocks'][0]['left'][0]['data']) == png and inside['data']['width'] == 300
        try:
            clean({'blocks': [{'type': 'columns', 'left': [{'type': 'image', 'image': ident}] * 4, 'right': [{'type': 'image', 'image': ident}] * 4}]})
            raise AssertionError('too many pictures in columns')
        except LabelError:
            pass
        assert clean({'blocks': [{'type': 'text', 'size': 1e999}, {'type': 'space', 'height': 'inf'}, {'type': 'image', 'image': ident, 'rotate': True},
                                 {'type': 'map', 'lat': 1, 'lon': 1, 'wide': 2.0}]})['blocks'][2]['rotate'] == 0
        assert type(clean({'blocks': [{'type': 'map', 'lat': 1, 'lon': 1, 'wide': 2.0}]})['blocks'][0]['wide']) is int
        for many in ([{'type': 'columns', 'left': [{'type': 'line'}] * 12, 'right': [{'type': 'line'}] * 12}] * 3, [{'type': 'map', 'lat': 1, 'lon': 1}] * 5):
            try:
                clean({'blocks': many})
                raise AssertionError('too many blocks')
            except LabelError:
                pass
        # a map in a narrow column covers more ground from top to bottom than one across the paper
        narrow, across = tile_span(51.77, 55.1, 2, 240, 19, 90), tile_span(51.77, 55.1, 2, 240)
        assert narrow[0] < across[0] and narrow[3] * narrow[4] <= MAX_MAP_TILES
        todo = clean({'blocks': [{'type': 'list', 'text': 'Tent\nStove', 'style': 'check', 'indent': 500, 'size': 'fit'}, {'type': 'list', 'style': 'stars'}]})['blocks']
        assert todo[0]['style'] == 'check' and todo[0]['indent'] == 96 and todo[0]['size'] == 20 and todo[1]['style'] == 'disc' and todo[1]['text'] == ''
        out = strip(sent)
        assert out['kind'] == 'label' and out['density'] == 'medium' and base64.b64decode(out['data']['blocks'][2]['data']) == png
        assert 'fields' not in out['data']['blocks'][3] and 'image' in out['data']['blocks'][2]
        for label in listing():
            remove(label['id'])
        assert listing() == [] and image(ident)     # a fresh picture outlives its label for a day
        try:
            strip({'blocks': [{'type': 'image', 'image': '0' * 16}]})
            raise AssertionError('a label with a lost picture')
        except LabelError:
            pass
    print('labels: ok')


if __name__ == '__main__':
    _selftest()
