"""Drawing a paper strip: a column of blocks 384 dots wide, black and white.

Used by the print daemon only (Pillow lives in its process, not in the hub's). The look is the one of the two
samples the user approved on paper on 2026-12-27 (docs/PRINTING.md): a centred title, a subtitle and the period
under it, a black bar with white text over each part, bold 16 px for what matters, 14 for the rest, 12 for
notes, nothing under 10; a rule and a centred line at the foot. A strip is built top down and comes out as a
picture for the preview (`png`) or as the rows the printer takes (`bitmap`).
"""

import io
import math
from functools import lru_cache
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFont

WIDTH = 384
MARGIN = 3              # white at both edges: the head does not print to the very edge of the paper
INNER = WIDTH - 2 * MARGIN
MIN_SIZE = 10

# The samples were drawn on a Mac with Verdana, Arial Bold and Arial Black. On the device their closest
# relatives stand in: DejaVu Sans (grown from Verdana's free twin) and Liberation Sans (the metrics of Arial),
# both installed by install.sh. Latin and Cyrillic.
_LINUX, _MAC = Path('/usr/share/fonts/truetype'), Path('/System/Library/Fonts/Supplemental')
_FONTS = {
    'regular': (_LINUX / 'dejavu/DejaVuSans.ttf', _MAC / 'Verdana.ttf'),
    'bold': (_LINUX / 'dejavu/DejaVuSans-Bold.ttf', _MAC / 'Verdana Bold.ttf'),
    'head': (_LINUX / 'liberation2/LiberationSans-Bold.ttf', _LINUX / 'liberation/LiberationSans-Bold.ttf', _MAC / 'Arial Bold.ttf'),
    'title': (_LINUX / 'dejavu/DejaVuSans-Bold.ttf', _MAC / 'Arial Black.ttf'),
    # the two other faces a label can be set in (hub/print_label.py); fonts-dejavu-core has them
    'serif': (_LINUX / 'dejavu/DejaVuSerif.ttf', _MAC / 'Georgia.ttf'),
    'serif-bold': (_LINUX / 'dejavu/DejaVuSerif-Bold.ttf', _MAC / 'Georgia Bold.ttf'),
    'mono': (_LINUX / 'dejavu/DejaVuSansMono.ttf', _MAC / 'Courier New.ttf'),
    'mono-bold': (_LINUX / 'dejavu/DejaVuSansMono-Bold.ttf', _MAC / 'Courier New Bold.ttf'),
}


@lru_cache(maxsize=64)
def font(size: int, weight: str = 'regular') -> ImageFont.FreeTypeFont:
    size = max(MIN_SIZE, size)
    for path in _FONTS.get(weight) or _FONTS['regular']:
        if path.exists():
            return ImageFont.truetype(str(path), size)
    return ImageFont.load_default(size)     # a machine without the fonts (tests): the look differs, the layout works


_MONO = ImageDraw.Draw(Image.new('1', (1, 1)))


def length(face: ImageFont.FreeTypeFont, text: str) -> float:
    """How wide the text comes out on the strip. Measured as it is drawn, in black and white: there every glyph
    stands on whole dots, and a line is some dots wider than the font's own (fractional) measure says. A line
    that just fitted by that measure lost its last letter at the edge of the paper."""
    return _MONO.textlength(text, font=face)


def _step(face: ImageFont.FreeTypeFont, gap: int = 2) -> int:
    ascent, descent = face.getmetrics()
    return ascent + descent + gap


def _wrap(text: str, face: ImageFont.FreeTypeFont, width: float) -> list[str]:
    """Lines no wider than the room: broken at spaces, a word longer than a line is cut."""
    width = max(1, width)       # no room at all still takes a letter a line: the loop below must end
    lines = []
    for paragraph in text.split('\n'):
        line = ''
        for word in paragraph.split(' '):
            trial = f'{line} {word}' if line else word
            if length(face, trial) <= width:
                line = trial
                continue
            if line:
                lines.append(line)
            while len(word) > 1 and length(face, word) > width:
                cut = max(1, next((i for i in range(1, len(word) + 1) if length(face, word[:i]) > width), len(word)) - 1)
                lines.append(word[:cut])
                word = word[cut:]
            line = word
        lines.append(line)
    return lines


def fit(text: str, face: ImageFont.FreeTypeFont, width: float) -> str:
    """The text, cut with an ellipsis when it is wider than the room."""
    if length(face, text) <= width:
        return text
    while text and length(face, text + '…') > width:
        text = text[:-1]
    return text.rstrip() + '…'


def plain(text: str) -> str:
    """Without what the fonts cannot print (emoji and their joiners): a name from the mesh comes as it is."""
    return ' '.join(''.join(c for c in str(text) if not (0x2600 <= ord(c) <= 0x27BF or ord(c) >= 0x1F000 or ord(c) in (0x200D, 0xFE0F))).split())


def _shade(draw: ImageDraw.ImageDraw, box: tuple[int, int, int, int]) -> None:
    """A grey of every second dot with a black edge: a filled bar, as on the approved samples."""
    x0, y0, x1, y1 = box
    for y in range(y0, y1 + 1):
        for x in range(x0 + (x0 + y) % 2, x1 + 1, 2):
            draw.point((x, y), fill=0)
    draw.rectangle(box, outline=0)


class Strip:
    """Blocks one under another. Each call adds a block and returns the strip, so a layout reads top down."""

    def __init__(self):
        self._blocks: list[tuple[int, object]] = []    # (height, paint(draw, image, y))

    def _add(self, height: int, paint) -> 'Strip':
        self._blocks.append((height, paint))
        return self

    def gap(self, height: int = 8) -> 'Strip':
        return self._add(height, None)

    def rule(self) -> 'Strip':
        return self._add(8, lambda draw, _image, y: draw.line((0, y + 1, WIDTH, y + 1), fill=0, width=2))

    # the head of a strip ------------------------------------------------------

    def _centred(self, text: str, size: int, weight: str, gap: int) -> 'Strip':
        face = font(size, weight)
        while size > 16 and length(face, text) > INNER:   # a long title gets smaller, never cut
            size -= 2
            face = font(size, weight)
        text = fit(text, face, INNER)
        x = round((WIDTH - length(face, text)) / 2)
        return self._add(_step(face, gap), lambda draw, _image, y: draw.text((x, y), text, font=face, fill=0))

    def title(self, text: str, size: int = 36) -> 'Strip':
        return self.gap(4)._centred(text, size, 'title', 0)

    def subtitle(self, text: str, size: int = 26) -> 'Strip':
        return self._centred(text, size, 'head', 4)

    def period(self, text: str) -> 'Strip':
        """The time a strip covers, or when it was made: always told, under the title."""
        return self._centred(text, 16, 'regular', 2)

    def head(self, text: str) -> 'Strip':
        """The name of a part: white on a black bar across the strip."""
        face = font(20, 'head')

        def paint(draw, _image, y):
            draw.rectangle((0, y + 8, WIDTH, y + 35), fill=0)
            draw.text((8, y + 22), fit(text, face, WIDTH - 16), font=face, fill=255, anchor='lm')
        return self._add(44, paint)

    def foot(self, text: str) -> 'Strip':
        return self.gap(6).rule()._centred(text, 12, 'regular', 6)

    # text ---------------------------------------------------------------------

    def text(self, text: str, size: int = 14, bold: bool = False, align: str = 'left', gap: int = 2) -> 'Strip':
        face = font(size, 'bold' if bold else 'regular')
        for line in _wrap(str(text), face, INNER):
            x = {'left': MARGIN, 'center': (WIDTH - length(face, line)) / 2, 'right': WIDTH - MARGIN - length(face, line)}[align]
            self._add(_step(face, gap), lambda draw, _image, y, x=x, line=line: draw.text((round(x), y), line, font=face, fill=0))
        return self

    def lead(self, text: str) -> 'Strip':
        """What matters most in a part: one bold line."""
        return self.text(text, 16, bold=True)

    def note(self, text: str) -> 'Strip':
        return self.text(text, 12)

    def pair(self, name: str, value: str, size: int = 14, bold: bool = False, clip: bool = False) -> 'Strip':
        """A name at the left and its value at the right, on one line. When they do not fit: the value goes
        under the name, or (`clip`, for names of things) the name is cut with an ellipsis."""
        face = font(size, 'bold' if bold else 'regular')
        if length(face, name) + length(face, value) + size > INNER:
            if not clip:
                return self.text(name, size, bold).text(value, size, bold, 'right')
            name = fit(name, face, INNER - length(face, value) - size)

        def paint(draw, _image, y):
            draw.text((MARGIN, y), name, font=face, fill=0)
            draw.text((WIDTH - MARGIN, y), value, font=face, fill=0, anchor='ra')
        return self._add(_step(face), paint)

    # figures ------------------------------------------------------------------

    def meter(self, name: str, part: float, words: str) -> 'Strip':
        """How full a thing is: its name and the figure on a line, a bar under them."""
        self.pair(name, words)
        filled = MARGIN + round((INNER - 1) * min(1.0, max(0.0, part)))

        def paint(draw, _image, y):
            draw.rectangle((MARGIN, y + 1, WIDTH - MARGIN - 1, y + 12), outline=0)
            if filled > MARGIN + 1:
                draw.rectangle((MARGIN, y + 1, filled, y + 12), fill=0)
        return self._add(20, paint)

    def bars(self, rows: list[tuple[str, float, str]], size: int = 12) -> 'Strip':
        """A bar chart lying on its side: (name, value, the value in words) a row, the longest bar is the largest value."""
        if not rows:
            return self
        face = font(size)
        names = min(150, max(math.ceil(length(face, name)) for name, _, _ in rows))
        figures = max(math.ceil(length(face, words)) for _, _, words in rows)
        left, room = MARGIN + names + 6, INNER - names - figures - 12
        largest = max(value for _, value, _ in rows) or 1
        step = _step(face, 4)
        for name, value, words in rows:
            def paint(draw, _image, y, name=fit(name, face, names), value=value, words=words):
                draw.text((MARGIN, y), name, font=face, fill=0)
                _shade(draw, (left, y + 2, left + max(1, round(room * value / largest)), y + step - 5))
                draw.text((WIDTH - MARGIN, y), words, font=face, fill=0, anchor='ra')
            self._add(step, paint)
        return self.gap(2)

    def columns(self, values: list[tuple[str, float]], height: int = 80, figures: bool = True) -> 'Strip':
        """A bar chart standing up: (the label under a column, its value). With few columns each carries its figure."""
        if not values:
            return self
        width = INNER // len(values)
        largest = max(value for _, value in values) or 1
        small = font(11)
        figures = figures and width >= 30
        top = 16 if figures else 2

        def paint(draw, _image, y):
            base = y + height + top
            for i, (label, value) in enumerate(values):
                x, tall = MARGIN + i * width, round(height * value / largest)
                if value:
                    _shade(draw, (x + 1, base - max(1, tall), x + width - 3, base))
                    if figures:
                        draw.text((x + width // 2 - 1, base - tall - 8), f'{round(value)}', font=small, fill=0, anchor='mm')
                if label:
                    draw.text((x + width // 2 - 1, base + 10), label, font=small, fill=0, anchor='mm')
            draw.line((MARGIN, base, WIDTH - MARGIN, base), fill=0)
        return self._add(height + top + 22, paint)

    def figures(self, items: list[tuple[str, str]]) -> 'Strip':
        """The few figures a strip is about, two in a row: each one large, with what it is under it."""
        large, small = font(24, 'head'), font(12)

        def paint(draw, _image, y):
            for i, (value, name) in enumerate(items):
                x, top = MARGIN + 1 + (i % 2) * WIDTH // 2, y + (i // 2) * 46
                draw.text((x, top), fit(value, large, WIDTH // 2 - 8), font=large, fill=0)
                draw.text((x, top + 27), name, font=small, fill=0)
        return self._add((len(items) + 1) // 2 * 46 + 4, paint)

    def profile(self, points: list, unit: str, height: int = 80) -> 'Strip':
        """A line over a hatched ground: `points` are (how far along, how high), `unit` names the way along."""
        far = points[-1][0] or 1
        step = next((s for s in (1, 2, 5, 10, 20, 50, 100, 200, 500, 1000) if (max(v for _, v in points) - min(v for _, v in points)) / s <= 3), 2000)
        low = math.floor(min(v for _, v in points) / step) * step
        top = max(low + step, math.ceil(max(v for _, v in points) / step) * step)
        small, x0, x1 = font(11), 38, WIDTH - 8
        ticks = next((s for s in (1, 2, 5, 10, 20, 50, 100) if far / s <= 8), 200)

        def paint(draw, _image, y):
            y += 6
            at = lambda v: y + height - (v - low) * height / (top - low)
            for value in range(low, top + 1, step):
                draw.text((x0 - 5, at(value)), f'{value}', font=small, fill=0, anchor='rm')
                for x in range(x0, x1, 5):
                    draw.point((x, at(value)), fill=0)
            line = [(x0 + along / far * (x1 - x0), at(value)) for along, value in points]
            for x, edge in {int(x): edge for x, edge in line}.items():
                for q in range(int(edge) + 2, y + height):
                    if (x + q) % 4 == 0 and (x - q) % 4 == 0:
                        draw.point((x, q), fill=0)
            draw.line(line, fill=0, width=3)
            draw.line((x0, y, x0, y + height, x1, y + height), fill=0, width=2)
            for n in range(0, int(far / ticks) + 1):
                x = x0 + n * ticks / far * (x1 - x0)
                draw.line((x, y + height, x, y + height + 4), fill=0)
                draw.text((x, y + height + 13), f'{n * ticks:g}' if n else f'0 {unit}', font=small, fill=0, anchor='mm' if n else 'lm')
        return self._add(height + 30, paint)

    def qr(self, text: str, caption: str = '', module: int = 5, full: bool = False) -> 'Strip':
        """A QR code in the middle of the strip, `module` dots a square (5 is read by any phone), a line under it.
        `full`: as wide as the strip allows (the paper is wider than the print, its edges are the white around the code)."""
        import qrcode   # only a strip with a code needs it
        code = qrcode.QRCode(border=0, error_correction=qrcode.constants.ERROR_CORRECT_M)
        code.add_data(text)
        code.make(fit=True)
        rows = code.get_matrix()
        if full:
            module = max(1, INNER // len(rows))
        while not full and module > 3 and len(rows) * module > INNER - 40:
            module -= 1
        side = len(rows) * module
        # white above and below: four modules, as the standard asks, where the modules are large
        white = max(10, 4 * module) if full else 10

        def paint(draw, _image, y):
            left = (WIDTH - side) // 2
            for r, row in enumerate(rows):
                for c, dark in enumerate(row):
                    if dark:
                        draw.rectangle((left + c * module, y + white + r * module, left + (c + 1) * module - 1, y + white + (r + 1) * module - 1), fill=0)
        self._add(side + 2 * white, paint)
        return self.text(caption, 12, align='center') if caption else self

    def picture(self, picture: Image.Image) -> 'Strip':
        """A picture across the strip, already black and white (the caller chose how it is dithered)."""
        return self._add(picture.height, lambda _draw, image, y: image.paste(picture, ((WIDTH - picture.width) // 2, y)))

    # the result ---------------------------------------------------------------

    def image(self) -> Image.Image:
        height = max(1, sum(h for h, _ in self._blocks)) + 4
        image = Image.new('L', (WIDTH, height), 255)
        draw = ImageDraw.Draw(image)
        draw.fontmode = '1'     # no grey edges: a thermal head prints a dot or nothing
        y = 0
        for block_height, paint in self._blocks:
            if paint:
                paint(draw, image, y)
            y += block_height
        return image.point(lambda v: 255 if v >= 128 else 0).convert('1')

    def png(self) -> bytes:
        out = io.BytesIO()
        self.image().save(out, 'PNG', optimize=True)
        return out.getvalue()

    def bitmap(self) -> bytes:
        """The rows as the printer takes them: 48 bytes each, a set bit is a black dot."""
        return ImageChops.invert(self.image()).tobytes()


def test_strip(name: str, battery: dict, when: str) -> Strip:
    """The shortest strip that shows the printer works: the look of every strip in small."""
    strip = Strip().title('uConsole Hub').subtitle('The printer works').period(when).head('Printer').lead(name)
    if battery.get('percent') is not None:
        strip.pair('Battery', f"{battery['percent']} %")
    return strip.text('Абв Xyz 0123456789', 12).foot('uConsole Hub')


def _selftest() -> None:
    strip = test_strip('CorePrint-0000', {'percent': 85}, '2026-01-01 12:00')
    image = strip.image()
    assert image.size[0] == WIDTH and image.mode == '1' and 100 < image.height < 320, image.size
    bitmap = strip.bitmap()
    assert len(bitmap) == image.height * WIDTH // 8
    black = sum(bin(b).count('1') for b in bitmap)
    assert 0.02 < black / (image.height * WIDTH) < 0.4, black      # something is drawn, and it is not a black sheet
    assert strip.png()[:8] == b'\x89PNG\r\n\x1a\n'
    assert all(length(font(12), line) <= INNER for line in _wrap('word ' * 40 + 'x' * 200, font(12), INNER))
    assert plain('Node \U0001F680\ufe0f Тест') == 'Node Тест' and fit('abcdefghij' * 10, font(12), 60).endswith('…')
    assert fit('0', font(12), math.ceil(length(font(12), '0'))) == '0'
    # a long title gets smaller instead of being cut, and the strip grows with what is put on it
    assert Strip().title('A title far too long for the strip to hold').image().height < Strip().title('Short').image().height
    charts = Strip().head('Hops').bars([('0', 13, '13'), ('a long name of a kind of packet', 1719, '1 719')])
    charts.figures([('5.2 km', 'distance'), ('1 h 13 min', 'time'), ('4.3 km/h', 'average speed')]).profile([(0, 12.0), (2.5, 80.4), (5.2, 31.0)], 'km')
    charts.meter('Storage', 0.21, '26 of 125 GB').columns([(f'{h:02d}', h * 10) for h in range(24)], figures=False).columns([('a', 3), ('b', 0)])
    assert charts.image().height > 450
    long_value = Strip().pair('A name that is long enough', 'and a value that does not fit beside it', 16)
    assert long_value.image().height > Strip().pair('a', 'b', 16).image().height
    try:
        assert Strip().qr('geo:10.00000,20.00000', 'Open in the maps of a phone').image().height > 120
        wide = ImageChops.invert(Strip().qr('https://example.org/' + 'x' * 90, full=True).image().convert('L')).getbbox()
        assert WIDTH * 0.85 < wide[2] - wide[0] <= INNER, wide
    except ImportError:
        pass    # a machine without the qrcode package: the code is checked where the service runs
    print('print_render: ok')


if __name__ == '__main__':
    _selftest()
