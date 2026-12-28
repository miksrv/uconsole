"""The CTP500 thermal printer (Core Innovations, Bluetooth name CorePrint-xxxx): what it is told and what it answers.

Classic Bluetooth serial port (RFCOMM, channel 1), an ESC/POS dialect. A strip is sent as one picture
384 dots wide (48 mm, 8 dots a mm). Measured on a real printer on 2026-12-27 (docs/notes/printing.md).
Only the standard library is used. `python -m hub.ctp500` checks the bytes without a printer.
"""

import errno
import re
import socket
import struct
import time

WIDTH = 384             # dots in a row
ROW_BYTES = WIDTH // 8
MAX_ROWS = 0xFFFF       # the height of one picture is a 16-bit number: 8 m of paper
CHANNEL = 1
CONNECT_SECONDS = 8     # a printer that is on and near answers in 2 to 4 s
SEND_SECONDS = 60       # for one write: the printer takes the rows as fast as it prints them
RETRY_SECONDS = 1.5
ROWS_A_SECOND = 70      # how fast the paper is taken to be printed, on the slow side (the real speed is not measured)
PAUSE = 0.5

STATUS = b'\x1e\x47\x03'
RESET = b'\x1b\x40'
# How dark the paper is burnt: `1d 49 f0 nn`, a larger number is darker. The three figures are the ones the
# vendor's application sends to a printer of this kind (docs/notes/printing.md); medium is what every strip gets.
DENSITY = {'light': 0x14, 'medium': 0x19, 'dark': 0x1e}
START = b'\x1d\x49\xf0' + bytes([DENSITY['medium']])
FEED = b'\x0a' * 4      # the last row leaves the cutter

LOW_PERCENT = 20

# the open-circuit voltage of one lithium cell to how full it is (the printer tells only the voltage)
_CURVE = ((3.30, 0), (3.50, 5), (3.60, 12), (3.70, 30), (3.75, 45), (3.80, 55), (3.90, 70), (4.00, 82), (4.10, 93), (4.18, 100))


class PrinterError(Exception):
    """`code`: 'no-answer' (off, far, taken by a phone), 'bluetooth' (the adapter is off) or 'failed'."""

    def __init__(self, code: str, detail: str = ''):
        super().__init__(detail or code)
        self.code = code


def percent(volts: float) -> int:
    """How full the battery is, to the nearest 5: it is an estimate from the voltage, not a count."""
    if volts <= _CURVE[0][0]:
        return 0
    for (v0, p0), (v1, p1) in zip(_CURVE, _CURVE[1:]):
        if volts <= v1:
            return round((p0 + (p1 - p0) * (volts - v0) / (v1 - v0)) / 5) * 5
    return 100


def parse_status(data: bytes) -> dict:
    """`HV=V1.0A,SV=V1.01,VOLT=4038mv,DPI=384,` -> {hardware, firmware, volts, percent, low, dots}.
    After a print the printer may answer with a lone 0x16 byte: {} (it answers, nothing more is known)."""
    fields = dict(re.findall(r'([A-Z]+)=([^,]+)', data.decode('ascii', 'replace')))
    out: dict = {}
    if 'HV' in fields:
        out['hardware'] = fields['HV']
    if 'SV' in fields:
        out['firmware'] = fields['SV']
    millivolts = re.match(r'\d+', fields.get('VOLT', ''))
    if millivolts and 2500 <= int(millivolts[0]) <= 5000:
        out['volts'] = int(millivolts[0]) / 1000
        out['percent'] = percent(out['volts'])
        out['low'] = out['percent'] <= LOW_PERCENT
    if fields.get('DPI', '').isdigit():
        out['dots'] = int(fields['DPI'])
    return out


def raster(bitmap: bytes) -> bytes:
    """One ESC/POS picture (GS v 0) of rows 48 bytes wide, a set bit is a black dot."""
    rows, rest = divmod(len(bitmap), ROW_BYTES)
    if rest or not 0 < rows <= MAX_ROWS:
        raise ValueError(f'A strip is whole rows of {ROW_BYTES} bytes, {MAX_ROWS} at most')
    return b'\x1d\x76\x30\x00' + struct.pack('<HH', ROW_BYTES, rows) + bitmap


def job(bitmap: bytes, density: str = 'medium') -> list[bytes | float]:
    """What a print is: bytes to send and seconds to wait, in order. The darkness is told with every job, so a
    dark label leaves nothing behind for the next strip."""
    return [RESET, PAUSE, START[:3] + bytes([DENSITY.get(density, DENSITY['medium'])]), PAUSE, raster(bitmap), FEED]


class Link:
    """One connection to the printer, open for one job. Blocking: the daemon runs it in a thread."""

    def __init__(self, address: str):
        self.address = address
        self.sock: socket.socket | None = None

    def __enter__(self) -> 'Link':
        deadline = time.monotonic() + CONNECT_SECONDS
        while True:
            try:
                sock = socket.socket(socket.AF_BLUETOOTH, socket.SOCK_STREAM, socket.BTPROTO_RFCOMM)
            except (AttributeError, OSError) as e:
                raise PrinterError('failed', f'No Bluetooth on this system: {e}')
            try:
                sock.settimeout(max(1.0, deadline - time.monotonic()))
                sock.connect((self.address, CHANNEL))
                self.sock = sock
                return self
            except OSError as e:
                sock.close()
                if e.errno in (errno.ENETDOWN, errno.ENODEV) and not isinstance(e, TimeoutError):
                    raise PrinterError('bluetooth', str(e))
                # A printer that has just ended a job refuses at once and takes the next call a moment later:
                # tried again until the time is out. Off, out of range or connected to a phone look the same from here.
                if isinstance(e, TimeoutError) or time.monotonic() + RETRY_SECONDS > deadline:
                    raise PrinterError('no-answer', str(e))
                time.sleep(RETRY_SECONDS)

    def __exit__(self, *_exc) -> None:
        if self.sock is not None:
            self.sock.close()
            self.sock = None

    def _read(self, seconds: float) -> bytes:
        """What comes within the time; an answer ends when nothing more comes for a moment."""
        data = b''
        self.sock.settimeout(seconds)
        try:
            while len(data) < 256:
                chunk = self.sock.recv(256)
                if not chunk:
                    break
                data += chunk
                self.sock.settimeout(0.3)
        except TimeoutError:
            pass
        except OSError as e:
            raise PrinterError('failed', f'The connection was lost: {e}')
        return data

    def status(self) -> dict:
        try:
            self.sock.settimeout(5)
            self.sock.sendall(STATUS)
        except OSError as e:
            raise PrinterError('failed', f'The connection was lost: {e}')
        return parse_status(self._read(2))

    def print(self, bitmap: bytes, density: str = 'medium') -> None:
        steps = job(bitmap, density)
        started = time.monotonic()
        try:
            for step in steps:
                if isinstance(step, bytes):
                    # the time is for the whole write, and a full printer takes rows only as fast as it prints them
                    self.sock.settimeout(max(SEND_SECONDS, 2 * len(step) / ROW_BYTES / ROWS_A_SECOND))
                    self.sock.sendall(step)
                else:
                    time.sleep(step)
        except OSError as e:
            raise PrinterError('failed', f'The connection was lost while printing: {e}')
        # The printer takes the rows faster than it prints them and says nothing when it is done: the connection
        # is held for as long as the paper needs, since closing at once may cut the strip off.
        hold = started + max(3.0, len(bitmap) / ROW_BYTES / ROWS_A_SECOND + 2)
        while (left := hold - time.monotonic()) > 0:
            self._read(left)
            time.sleep(0.05)


def _selftest() -> None:
    status = parse_status(b'HV=V1.0A,SV=V1.01,VOLT=4038mv,DPI=384,')
    assert status == {'hardware': 'V1.0A', 'firmware': 'V1.01', 'volts': 4.038, 'percent': 85, 'low': False, 'dots': 384}, status
    assert parse_status(b'\x16') == {}
    assert parse_status(b'') == {}
    assert parse_status(b'VOLT=99999mv,') == {}
    assert parse_status(b'VOLT=3550mv,')['low']
    assert [percent(v) for v in (3.0, 3.3, 3.7, 4.18, 4.3)] == [0, 0, 30, 100, 100]
    assert all(percent(a / 100) <= percent((a + 1) / 100) for a in range(300, 430))

    two_rows = bytes(ROW_BYTES) + b'\xff' * ROW_BYTES
    assert raster(two_rows) == b'\x1d\x76\x30\x00\x30\x00\x02\x00' + two_rows
    steps = job(two_rows)
    assert steps[0] == RESET and steps[2] == START and steps[-1] == FEED
    assert b''.join(s for s in steps if isinstance(s, bytes)).count(two_rows) == 1
    assert job(two_rows, 'dark')[2] == b'\x1d\x49\xf0\x1e' and job(two_rows, 'no such')[2] == START == b'\x1d\x49\xf0\x19'
    for bad in (b'', bytes(ROW_BYTES + 1), bytes(ROW_BYTES * (MAX_ROWS + 1))):
        try:
            raster(bad)
        except ValueError:
            continue
        raise AssertionError('a bad strip was accepted')
    print('ctp500: ok')


if __name__ == '__main__':
    _selftest()
