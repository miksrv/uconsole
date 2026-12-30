"""A label of the user's own: text, pictures, QR codes and lines one under another, a frame around them.

Drawn by the print service (Pillow lives there). The hub sends the label as it was put together on the Labels
page, already checked (`hub/labels.py`), with its pictures inside as base64. Unlike the hub's own strips a label
has no fixed look: sizes, faces and the frame are the user's. `python -m hub.print_label` checks the drawing.
"""

import base64
import io
from functools import lru_cache

from PIL import Image, ImageChops, ImageDraw, ImageEnhance, ImageOps

from .label_shape import BETWEEN, GAP, INSET, WIDTH, column_widths, room as label_room
from .print_render import MARGIN, Strip, _step, _wrap, font, length, plain

MAX_PICTURE_ROWS = 2400     # 30 cm of paper for one picture
FIT_SIZES = (10, 160)
EMPTY_ROWS = 48
EMPTY_COLUMNS = 16      # rows of columns with nothing in them
MAX_ROWS = 6000         # 75 cm of paper for a whole label: what the printer takes in the time a job is given
MAX_PICTURE_DOTS = 16_000_000   # a picture of more dots is not opened: a small file can hold a huge one
SLANT = 0.2            # how far an italic line leans: a fifth of its height
# how far the content stands from the edge of the paper, by the frame around it
assert INSET['none'] == MARGIN
# an 8x8 ordered pattern (Bayer): a picture printed with it looks like a newspaper halftone
_BAYER = (0, 32, 8, 40, 2, 34, 10, 42, 48, 16, 56, 24, 50, 18, 58, 26, 12, 44, 4, 36, 14, 46, 6, 38, 60, 28, 52, 20, 62, 30, 54, 22,
          3, 35, 11, 43, 1, 33, 9, 41, 51, 19, 59, 27, 49, 17, 57, 25, 15, 47, 7, 39, 13, 45, 5, 37, 63, 31, 55, 23, 61, 29, 53, 21)


TOO_LONG = f'The label is too long: {MAX_ROWS // 80} cm of paper at most'


def _sheet(width: int, height: int) -> tuple[Image.Image, ImageDraw.ImageDraw]:
    if height > MAX_ROWS:       # before the memory is taken: a text of two thousand lines is megabytes of dots
        raise ValueError(TOO_LONG)
    image = Image.new('L', (width, max(1, height)), 255)
    draw = ImageDraw.Draw(image)
    draw.fontmode = '1'     # a dot or nothing, as the head prints
    return image, draw


def _face(block: dict, size: int):
    family = block.get('font')
    weight = ('bold' if block.get('bold') else 'regular') if family not in ('serif', 'mono') else f"{family}{'-bold' if block.get('bold') else ''}"
    return font(size, weight)


def _printable(text: str) -> str:
    """Without what the fonts cannot print (emoji and their joiners); the line breaks stay."""
    return ''.join(c for c in text if not (0x2600 <= ord(c) <= 0x27BF and ord(c) != 0x2702 or ord(c) >= 0x1F000 or ord(c) in (0x200D, 0xFE0F)))


def _text(block: dict, width: int) -> Image.Image:
    text = _printable(str(block.get('text') or '')).strip('\n')
    invert, pad = bool(block.get('invert')), 8 if block.get('invert') else 0
    room = max(8, width - 2 * pad)
    size = block.get('size')
    if size == 'fit' and not text.strip():
        size = 36       # nothing to fit yet: a line to type into
    if size == 'fit':
        # the largest size at which the longest line still fits: one word across the whole label
        lines = text.split('\n')
        low, high = FIT_SIZES
        while low < high:
            middle = (low + high + 1) // 2
            if max(length(_face(block, middle), line) for line in lines) <= room:
                low = middle
            else:
                high = middle - 1
        face = _face(block, low)
        lines = [line for one in lines for line in _wrap(one, face, room)]     # a line too long even at the smallest size
    else:
        face = _face(block, int(size or 16))
        lines = _wrap(text, face, room)
    step = _step(face, max(2, face.size // 8))
    image, draw = _sheet(width, step * len(lines) + 2 * pad + 2)
    ink, ground = (255, 0) if invert else (0, 255)
    if invert:
        draw.rectangle((0, 0, width, image.height), fill=0)
    ascent = face.getmetrics()[0]
    for n, line in enumerate(lines):
        wide = length(face, line)
        x = round({'left': pad, 'right': width - pad - wide}.get(block.get('align'), (width - wide) / 2))
        row = Image.new('L', (width, step), ground)
        pen = ImageDraw.Draw(row)
        pen.fontmode = '1'
        pen.text((x, 0), line, font=face, fill=ink)
        if block.get('underline') and line.strip():
            thick = max(1, face.size // 14)
            pen.rectangle((x, ascent + 2, x + wide, ascent + 1 + thick), fill=ink)
        if block.get('italic'):
            # the faces on the device have no italic of their own: the line is leant, as a browser does it
            row = row.transform(row.size, Image.AFFINE, (1, SLANT, -SLANT * ascent, 0, 1, 0), Image.NEAREST, fillcolor=ground)
        image.paste(row, (0, pad + n * step))
    image.info['text'] = {'size': face.size, 'step': step, 'pad': pad}     # for the page: where to type
    return image


def _list(block: dict, width: int) -> Image.Image:
    """A list: every line of the text an item, a mark before it (a disc, a square, a dash, a box to tick or its
    number), the lines of an item one under another at the right of the mark."""
    items = [item.strip() for item in _printable(str(block.get('text') or '')).split('\n') if item.strip()] or ['']
    try:
        size, indent = min(96, max(10, int(block.get('size') or 20))), min(96, max(0, int(block.get('indent') or 0)))
    except (TypeError, ValueError):
        size, indent = 20, 0
    style = block.get('style')
    face = _face(block, size)
    ascent = face.getmetrics()[0]
    box = max(8, round(size * 0.72))                # the box to tick: the height of a capital
    dot = max(2, round(size * 0.16))                # half of a disc or a square
    # the room of the mark: the widest number, the box, or a disc with air around it
    mark = round(length(face, f'{len(items)}.')) if style == 'number' else box if style == 'check' else max(4 * dot, round(size * 0.6))
    gap = max(4, size // 3)
    indent = max(0, min(indent, width - mark - gap - 24))     # a narrow column: the words keep some room
    x = indent + mark + gap
    between = max(2, size // 5)
    parts = [_text({**block, 'text': item, 'size': size, 'align': 'left', 'invert': False}, max(8, width - x)) for item in items]
    image, draw = _sheet(width, sum(part.height for part in parts) + between * (len(parts) - 1))
    y = 0
    for n, part in enumerate(parts):
        image.paste(part, (x, y))
        middle = y + ascent - round(size * 0.3)     # the middle of a small letter of the first line
        centre = indent + mark // 2
        if style == 'number':
            words = f'{n + 1}.'
            draw.text((indent + mark - round(length(face, words)), y), words, font=face, fill=0)
        elif style == 'check':
            thick = max(1, size // 12)
            draw.rectangle((indent, y + ascent - box, indent + box - 1, y + ascent - 1), outline=0, width=thick)
        elif style == 'dash':
            thick = max(1, size // 10)
            draw.rectangle((indent, middle - thick // 2, indent + mark - 1, middle - thick // 2 + thick - 1), fill=0)
        elif style == 'square':
            draw.rectangle((centre - dot, middle - dot, centre + dot, middle + dot), fill=0)
        else:
            draw.ellipse((centre - dot, middle - dot, centre + dot, middle + dot), fill=0)
        y += part.height + between
    return image


@lru_cache(maxsize=12)
def _picture(data: str, width: int, mode: str, brightness: int, contrast: int, rotate: int, invert: bool) -> Image.Image:
    """The picture in black and white at its size on the paper. Kept for the next preview: only the block the
    user is changing is drawn again."""
    try:
        opened = Image.open(io.BytesIO(base64.b64decode(data)))
        if opened.width * opened.height > MAX_PICTURE_DOTS:
            raise ValueError('it is too large')
        picture = ImageOps.exif_transpose(opened)
        picture.load()
    except Exception as e:
        raise ValueError(f'The picture cannot be read: {e}')
    if picture.mode in ('RGBA', 'LA', 'P'):
        picture = picture.convert('RGBA')
        white = Image.new('RGBA', picture.size, 'white')
        picture = Image.alpha_composite(white, picture)
    picture = picture.convert('L')
    if rotate:
        picture = picture.rotate(-rotate, expand=True)
    height = max(1, round(picture.height * width / picture.width))
    if height > MAX_PICTURE_ROWS:
        width, height = max(1, round(width * MAX_PICTURE_ROWS / height)), MAX_PICTURE_ROWS
    picture = picture.resize((width, height), Image.LANCZOS)
    if mode == 'photo':
        picture = ImageOps.autocontrast(picture, cutoff=1)
    if brightness:
        picture = ImageEnhance.Brightness(picture).enhance(1 + brightness / 100)
    if contrast:
        picture = ImageEnhance.Contrast(picture).enhance(1 + contrast / 100)
    if invert:
        picture = ImageOps.invert(picture)
    if mode == 'ink':           # a drawing, a logo, a screenshot of text: black or white, nothing between
        return picture.point(lambda v: 255 if v >= 128 else 0)
    if mode == 'pattern':
        tile = Image.new('L', (8, 8))
        tile.putdata([round((v + 0.5) * 4) for v in _BAYER])
        levels = Image.new('L', picture.size)
        for y in range(0, height, 8):
            for x in range(0, width, 8):
                levels.paste(tile, (x, y))
        return ImageChops.subtract(picture, levels).point(lambda v: 255 if v > 0 else 0)
    return picture.convert('1').convert('L')    # 'photo': Floyd-Steinberg, the finest a thermal head can do


def _image(block: dict, width: int) -> Image.Image:
    wide = max(16, round(width * min(100, max(10, int(block.get('width') or 100))) / 100))
    picture = _picture(str(block.get('data') or ''), wide, str(block.get('mode') or 'photo'), int(block.get('brightness') or 0),
                       int(block.get('contrast') or 0), int(block.get('rotate') or 0), bool(block.get('invert')))
    image, _ = _sheet(width, picture.height)
    image.paste(picture, ({'left': 0, 'right': width - picture.width}.get(block.get('align'), (width - picture.width) // 2), 0))
    return image


def _qr(block: dict, width: int) -> Image.Image:
    import qrcode   # only a label with a code needs it
    from qrcode.exceptions import DataOverflowError
    code = qrcode.QRCode(border=0, error_correction=qrcode.constants.ERROR_CORRECT_M)
    code.add_data(str(block.get('text') or ' '))
    try:
        code.make(fit=True)
    except (DataOverflowError, ValueError):
        raise ValueError('That is too much for one QR code')
    rows = code.get_matrix()
    caption = _printable(str(block.get('caption') or '')).strip()
    beside = bool(caption) and block.get('side') == 'beside'
    module = int(block.get('module') or 0)
    room = width - (130 if beside else 0)
    if len(rows) * 2 + 8 > room:
        # two dots a module is the least a phone reads: cut at the sides the code would read nowhere
        raise ValueError('The QR code does not fit here: put less into it or give it a wider place')
    largest = max(2, (room - 8) // len(rows))
    module = min(module, largest) if module else min(5 if beside else 6, largest)
    side = len(rows) * module
    quiet = 2 * module      # white around the code: a frame or a black bar next to it must not touch it

    plate, draw = _sheet(side + 2 * quiet, side + 2 * quiet)
    for r, row in enumerate(rows):
        for c, dark in enumerate(row):
            if dark and block.get('text'):
                draw.rectangle((quiet + c * module, quiet + r * module, quiet + (c + 1) * module - 1, quiet + (r + 1) * module - 1), fill=0)

    if not block.get('text'):
        # nothing to put into it yet: an empty square, not a code that reads as nothing
        draw.rectangle((quiet, quiet, quiet + side - 1, quiet + side - 1), outline=0, width=2)

    if beside and width - plate.width >= 100:
        # the code at the left and the words next to it: the first line is the name, the rest is smaller; an empty line
        # after the name is a small gap
        first, _, rest = caption.partition('\n')
        words = [_text({'text': first, 'size': 18, 'bold': True, 'align': 'left'}, width - plate.width - 4)]
        if rest.strip():
            words.append(_text({'text': rest, 'size': 14, 'align': 'left'}, width - plate.width - 4))
        gap = 8 if len(words) > 1 and rest.startswith('\n') else 0
        tall = sum(w.height for w in words) + gap
        image, _ = _sheet(width, max(plate.height, tall))
        image.paste(plate, (0, (image.height - plate.height) // 2))
        y = (image.height - tall) // 2
        for part in words:
            image.paste(part, (plate.width + 4, y))
            y += part.height + gap
            gap = 0
        return image
    under = _text({'text': caption, 'size': 14, 'align': 'center'}, width) if caption else None
    image, _ = _sheet(width, plate.height + (under.height if under else 0))
    image.paste(plate, ({'left': 0, 'right': width - plate.width}.get(block.get('align'), (width - plate.width) // 2), 0))
    if under:
        image.paste(under, (0, plate.height))
    return image


def _dashes(draw: ImageDraw.ImageDraw, x0: int, y0: int, x1: int, y1: int, on: int, off: int, width: int) -> None:
    """A broken line, across or down."""
    across, at, end = y0 == y1, x0 if y0 == y1 else y0, x1 if y0 == y1 else y1
    while at < end:
        to = min(end, at + on)
        draw.line((at, y0, to, y1) if across else (x0, at, x1, to), fill=0, width=width)
        at += on + off


def _line(block: dict, width: int) -> Image.Image:
    style = block.get('style')
    image, draw = _sheet(width, 14)
    if style == 'bold':
        draw.rectangle((0, 4, width, 9), fill=0)
    elif style == 'double':
        draw.rectangle((0, 3, width, 5), fill=0)
        draw.line((0, 9, width, 9), fill=0)
    elif style == 'dashed':
        _dashes(draw, 0, 7, width, 7, 12, 8, 2)
    elif style == 'dotted':
        _dashes(draw, 0, 7, width, 7, 3, 5, 3)
    else:
        draw.line((0, 7, width, 7), fill=0, width=2)
    return image


def _map(block: dict, width: int) -> Image.Image:
    """The streets around a point: from the stored map the hub found for it, else from the picture tiles it sent,
    else the mark on white. The mark is a ring or the user's icon (`mark`, a small PNG), `name` a word under it."""
    from . import print_map
    wide = min(200.0, max(0.2, float(block.get('wide') or 2)))
    try:
        mark = base64.b64decode(block['mark']) if block.get('mark') else None
    except (ValueError, TypeError):
        mark = None
    return print_map.spot_map(block.get('map'), float(block.get('lat') or 0), float(block.get('lon') or 0), wide,
                              min(600, max(80, int(block.get('height') or 240))), width, block.get('tiles'), mark,
                              plain(str(block.get('name') or ''))[:60]).convert('L')


def _space(block: dict, width: int) -> Image.Image:
    return _sheet(width, min(800, max(1, int(block.get('height') or 16))))[0]


_LEAF = {'text': _text, 'list': _list, 'image': _image, 'qr': _qr, 'line': _line, 'space': _space, 'map': _map}


def _stack(blocks, width: int) -> Image.Image | None:
    """Blocks one under another, as on the label itself: `BETWEEN` dots apart."""
    parts, rows = [], 0
    for b in blocks or []:
        if isinstance(b, dict) and b.get('type') in _LEAF:
            parts.append(_LEAF[b['type']](b, width))
            rows += parts[-1].height + BETWEEN
            if rows > MAX_ROWS:     # not after all of them are drawn: twelve long texts are a lot of memory
                raise ValueError(TOO_LONG)
    if not parts:
        return None
    image, _ = _sheet(width, sum(part.height for part in parts) + BETWEEN * (len(parts) - 1))
    y = 0
    for part in parts:
        image.paste(part, (0, y))
        y += part.height + BETWEEN
    return image


def _columns(block: dict, width: int) -> Image.Image:
    """Two columns side by side, each a stack of blocks; the shorter one stands at the top or in the middle."""
    try:
        split = int(block.get('split') or 50)
    except (TypeError, ValueError):
        split = 50
    left, right = column_widths(width, split)
    cells = [(_stack(block.get('left'), left), 0), (_stack(block.get('right'), right), left + GAP)]
    image, _ = _sheet(width, max((cell.height for cell, _ in cells if cell), default=EMPTY_COLUMNS))
    for cell, x in cells:
        if cell:
            spare = image.height - cell.height
            image.paste(cell, (x, {'middle': spare // 2, 'bottom': spare}.get(block.get('valign'), 0)))
    return image


_DRAW = {**_LEAF, 'columns': _columns}


def _frame(draw: ImageDraw.ImageDraw, frame: str, height: int) -> None:
    box = (1, 1, WIDTH - 2, height - 2)
    if frame == 'thin':
        draw.rectangle(box, outline=0, width=2)
    elif frame == 'bold':
        draw.rectangle(box, outline=0, width=6)
    elif frame == 'double':
        draw.rectangle(box, outline=0, width=4)
        draw.rectangle((9, 9, WIDTH - 10, height - 10), outline=0, width=1)
    elif frame == 'round':
        draw.rounded_rectangle(box, radius=22, outline=0, width=4)
    elif frame == 'dashed':     # where to cut
        for y in (2, height - 3):
            _dashes(draw, 2, y, WIDTH - 2, y, 10, 7, 2)
        for x in (2, WIDTH - 3):
            _dashes(draw, x, 2, x, height - 2, 10, 7, 2)


class Label(Strip):
    """A label as a strip: the print service asks it for `png` and `bitmap` like any other."""

    def __init__(self, data: dict):
        super().__init__()
        self.data = data
        # where each block of the label came out, in its order (None: not drawn): the page selects and types by it
        self.layout: list[dict | None] = []

    def image(self) -> Image.Image:
        frame = self.data.get('frame') if self.data.get('frame') in INSET else 'none'
        inset = INSET[frame]
        # narrower when asked: the page shows a block of a column as wide as its column
        width = label_room(frame, self.data.get('width'))
        parts, rows = [], 0
        for block in self.data.get('blocks') or []:
            draw = _DRAW.get(block.get('type')) if isinstance(block, dict) else None
            parts.append(draw(block, width) if draw else None)
            rows += parts[-1].height if parts[-1] else 0
            if rows > MAX_ROWS:
                raise ValueError(TOO_LONG)
        top = inset if frame != 'none' else 2
        height = sum(part.height + BETWEEN for part in parts if part) + 2 * top if any(parts) else EMPTY_ROWS
        image, draw = _sheet(WIDTH, height)
        y, self.layout = top + 2, []
        for part in parts:
            if not part:
                self.layout.append(None)
                continue
            image.paste(part, (inset, y))
            self.layout.append({'x': inset, 'y': y, 'w': part.width, 'h': part.height, **part.info.get('text', {})})
            y += part.height + BETWEEN
        _frame(draw, frame, height)
        return image.point(lambda v: 255 if v >= 128 else 0).convert('1')


def build(data: dict) -> Label:
    return Label(data)


def _selftest() -> None:
    assert build({}).image().size == (WIDTH, EMPTY_ROWS)
    plain = build({'blocks': [{'type': 'text', 'text': 'Hello\nПривет', 'size': 20}]}).image()
    framed = build({'frame': 'double', 'blocks': [{'type': 'text', 'text': 'Hello\nПривет', 'size': 20}]}).image()
    assert framed.height > plain.height and framed.getpixel((2, framed.height // 2)) == 0 and plain.getpixel((2, plain.height // 2)) == 255
    # a word set to fit takes the whole width and no more
    fit = _text({'text': 'WIFI', 'size': 'fit', 'bold': True}, 300)
    box = ImageOps.invert(fit).getbbox()
    assert 260 <= box[2] - box[0] <= 300, box
    assert _text({'text': 'white on black', 'size': 16, 'invert': True}, 200).getpixel((1, 1)) == 0
    assert _text({'text': 'x ' * 200, 'size': 14, 'font': 'mono'}, 200).height > 100      # wrapped
    straight, leant, lined = (_text({'text': 'HHHH', 'size': 40, 'align': 'left', **more}, 300) for more in ({}, {'italic': True}, {'underline': True}))
    assert straight.size == leant.size == lined.size and lined.histogram()[0] > straight.histogram()[0]
    top = lambda picture: ImageOps.invert(picture.crop((0, 0, 300, 14))).getbbox()[0]
    assert top(leant) > top(straight) and abs(leant.histogram()[0] - straight.histogram()[0]) < straight.histogram()[0] * 0.1    # leant, not lost

    grey = Image.new('L', (64, 32))
    grey.putdata([x * 4 for _ in range(32) for x in range(64)])
    raw = io.BytesIO()
    grey.save(raw, 'PNG')
    data = base64.b64encode(raw.getvalue()).decode()
    for mode in ('photo', 'pattern', 'ink'):
        picture = _image({'data': data, 'mode': mode, 'width': 50}, 320)
        assert picture.size == (320, 80), picture.size
        colours = picture.getcolors()
        assert {c for _, c in colours} == {0, 255}, mode
        dark = picture.crop((80, 0, 240, 80))
        assert dark.crop((0, 0, 40, 80)).histogram()[0] > dark.crop((120, 0, 160, 80)).histogram()[0], mode    # dark at the left
    assert _image({'data': data, 'rotate': 90, 'width': 100}, 100).size == (100, 200)
    try:
        _image({'data': 'bm90IGEgcGljdHVyZQ=='}, 100)
        raise AssertionError('a bad picture was drawn')
    except ValueError:
        pass
    try:
        code = _qr({'text': 'https://example.org/', 'caption': 'example.org'}, 320)
        beside = _qr({'text': 'https://example.org/', 'caption': 'A name\nand a line', 'side': 'beside'}, 320)
        assert code.height > beside.height > 100
        try:
            _qr({'text': 'x' * 4000}, 320)
            raise AssertionError('a code too large was drawn')
        except ValueError:
            pass
    except ImportError:
        pass    # a machine without the qrcode package
    whole = build({'frame': 'round', 'blocks': [{'type': 'text', 'text': 'Title', 'size': 'fit'}, {'type': 'line', 'style': 'dashed'},
                                                {'type': 'image', 'data': data}, {'type': 'space', 'height': 24}, {'type': 'nothing'}]})
    assert [bool(place) for place in whole.layout] == [] and whole.image() and [bool(place) for place in whole.layout] == [True] * 4 + [False]
    assert whole.layout[0]['size'] > 60 and whole.layout[0]['x'] == INSET['round'] and whole.layout[1]['y'] > whole.layout[0]['y'] + whole.layout[0]['h']
    assert _text({'text': '', 'size': 'fit'}, 300).height < 60
    one = _text({'text': 'Stove', 'size': 20, 'align': 'left'}, 300)
    for style in ('disc', 'square', 'dash', 'check', 'number', None):
        made = _list({'text': 'Tent\n\nStove\nA line long enough to go on to the next one, and then on', 'style': style, 'size': 20, 'indent': 16}, 300)
        assert made.width == 300 and made.height > 4 * one.height, style        # three items, the last of two lines or more
        assert made.crop((0, 0, 16, made.height)).getextrema() == (255, 255), style     # the indent stays white
        assert ImageOps.invert(made.crop((16, 0, 40, one.height))).getbbox(), style     # the mark of the first item
    beside = [_qr({'text': 'geo:1,2', 'side': 'beside', 'module': 2, 'caption': c}, 300).height for c in ('Name\n1\n2\n3\n4', 'Name\n\n1\n2\n3\n4')]
    empty = _qr({'text': '', 'module': 6}, 300).convert('L')
    assert empty.getpixel((150, empty.height // 2)) == 255 and 0 in empty.getdata(), 'an empty square'
    assert beside[1] == beside[0] + 8, beside      # the gap after the name
    ticked = _list({'text': 'Tent', 'style': 'check', 'size': 40}, 300)
    assert ticked.getpixel((14, ticked.height // 2)) == 255     # a box is empty inside: it is ticked with a pen
    assert _list({}, 300).height > 0 and _list({'text': 'In a narrow column', 'indent': 96, 'size': 96}, 32).height > 0
    assert column_widths(378, 25) == (93, 277) and column_widths(348, 50) == (170, 170)
    # no room at all: an inverted text in the narrowest column is still drawn, a letter a line
    assert _columns({'left': [{'type': 'text', 'text': 'Hi there', 'invert': True}], 'right': []}, 32).height > 0
    assert _text({'text': 'Wide words', 'size': 40}, 1).height > 0
    for long in ({'blocks': [{'type': 'space', 'height': 800}] * 8}, {'blocks': [{'type': 'text', 'text': 'a\n' * 900, 'size': 96}]}):
        try:
            build(long).image()
            raise AssertionError('a label of metres')
        except ValueError as e:
            assert 'too long' in str(e)
    huge = io.BytesIO()
    Image.new('P', (5000, 4000)).save(huge, 'PNG')
    try:
        _picture(base64.b64encode(huge.getvalue()).decode(), 100, 'photo', 0, 0, 0, False)
        raise AssertionError('a huge picture')
    except ValueError as e:
        assert 'too large' in str(e)
    side = _columns({'split': 25, 'valign': 'middle', 'left': [{'type': 'image', 'data': data}], 'right': [
        {'type': 'text', 'text': 'Name', 'size': 26, 'bold': True}, {'type': 'text', 'text': 'A line under it', 'size': 14}, {'type': 'columns'}]}, 378)
    logo, words = _image({'data': data}, 92), _stack([{'type': 'text', 'text': 'Name', 'size': 26, 'bold': True}, {'type': 'text', 'text': 'A line under it', 'size': 14}], 278)
    assert side.size == (378, max(logo.height, words.height)) and side.crop((92, 0, 100, side.height)).getextrema() == (255, 255)    # the gap stays white
    assert ImageOps.invert(side.crop((0, 0, 92, side.height))).getbbox() and ImageOps.invert(side.crop((100, 0, 378, side.height))).getbbox()
    low = _columns({'valign': 'bottom', 'left': [{'type': 'space', 'height': 60}], 'right': [{'type': 'line'}]}, 300)
    assert low.height == 60 and low.crop((0, 0, 300, 30)).getextrema() == (255, 255) and ImageOps.invert(low).getbbox()
    assert _columns({}, 300).size == (300, EMPTY_COLUMNS) and _columns({'left': [{'type': 'space', 'height': 40}]}, 300).height == 40
    narrow = build({'width': 120, 'blocks': [{'type': 'line'}]})
    assert narrow.image().width == WIDTH and narrow.layout[0]['w'] == 120
    spot = _map({'lat': 10.0, 'lon': 20.0, 'wide': 2, 'height': 160}, 300)
    assert spot.size == (300, 160) and spot.getpixel((150, 80)) == 255 and spot.getpixel((150, 72)) == 0     # the mark in the middle
    assert whole.png()[:8] == b'\x89PNG\r\n\x1a\n' and len(whole.bitmap()) == whole.image().height * WIDTH // 8
    print('print_label: ok')


if __name__ == '__main__':
    _selftest()
