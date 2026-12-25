"""The Receiver's settings: what is tuned, the bookmarks, and the commands that change them.

No numpy here: the hub itself uses this module to show and edit the settings while the receiver
is off (the daemon, hub.sdr_daemon, is the one that holds the dongle and does the DSP).
"""

import threading

from .config import SDR_DIR as STATE_DIR  # HUB_SDR_DIR, else the hub's state dir
from .state import read_json, write_json

CONFIG_FILE = STATE_DIR / 'sdr.json'
# R820T tuner range
MIN_FREQ, MAX_FREQ = 24_000_000, 1_766_000_000
MAX_GAIN = 49.6
MAX_BOOKMARKS = 1000

AUDIO_RATE = 32000
WFM_RATE = 256000
# what the dongle is asked for: each divides down to the rates above
SAMPLE_RATES = (256000, 1024000, 2048000)
WATERFALL_BINS = 1024  # sent to the browser: the larger of each pair of FFT bins
# a waterfall byte is 0.5 dB, 0 = -120 dBFS
DB_FLOOR = -120.0
DB_STEP = 0.5
MODES = {
    # passband edges around the tuned frequency (Hz) when the width is `bw`
    'nfm': {'bw': 12500, 'min': 5000, 'max': 20000},
    'am': {'bw': 10000, 'min': 3000, 'max': 20000},
    'usb': {'bw': 2700, 'min': 1500, 'max': 4000},
    'lsb': {'bw': 2700, 'min': 1500, 'max': 4000},
    'wfm': {'bw': 200000, 'min': 200000, 'max': 200000},
}

DEFAULTS = {
    'center': 162_300_000, 'rate': 1_024_000, 'freq': 162_425_000, 'mode': 'nfm', 'bw': 12500,
    'squelch': None, 'gain': None, 'bookmarks': [],
}


def load_config() -> dict:
    data = read_json(CONFIG_FILE)
    if not isinstance(data, dict):
        data = {}
    config = DEFAULTS | {k: v for k, v in data.items() if k in DEFAULTS}
    if config['rate'] not in SAMPLE_RATES or config['mode'] not in MODES:
        config = dict(DEFAULTS)
    return config


class Settings:
    """The settings and their commands. The daemon's Receiver adds the dongle to it; alone it is the
    receiver while it is off: everything can be set and saved, nothing is heard."""

    live = False  # True in the daemon: scanning and recording need the dongle

    def __init__(self):
        self.config = load_config()
        self.lock = threading.Lock()
        self.seq = 0
        self.streaming = False
        self.error: str | None = None
        self.error_at = 0.0  # the same error again is news too
        self.load: dict | None = None  # {'cpu': % of one core, 'samples': % of the samples that arrived}
        self.recording: dict | None = None
        self._pending: list[tuple[int, int]] = []  # rtl_tcp commands
        self._rebuild = True  # the channel must be made again (frequency, mode, width)
        self._skip = 0  # blocks to drop after a retune (old samples still in the pipe)
        self.scan: dict | None = None  # {'id': bookmark being heard, 'holding': something is on it}
        self._scan_wait = 0
        self._scan_hold = 0

    def _start_recording(self, kind: str) -> None:
        pass

    def _stop_recording(self) -> None:
        pass

    def _set_decode(self, on: bool) -> None:
        pass

    def _decode_state(self) -> dict | None:
        """None: Decode is off; else {'kind', 'count', 'dropped', 'error', 'sonde'} (hub/sdr_decode.py)."""
        return None

    # settings (called from the asyncio thread) ------------------------------------------

    def state(self) -> dict:
        c = self.config
        return {
            'off': not self.live,
            'center': c['center'], 'rate': c['rate'], 'freq': c['freq'], 'mode': c['mode'], 'bw': c['bw'],
            'squelch': c['squelch'], 'gain': c['gain'], 'bookmarks': c['bookmarks'], 'seq': self.seq,
            'streaming': self.streaming, 'error': self.error, 'errorAt': self.error_at, 'load': self.load, 'recording': self.recording, 'scan': self.scan,
            'decode': self._decode_state(),
            'modes': MODES, 'rates': list(SAMPLE_RATES), 'bins': WATERFALL_BINS,
            'audioRate': AUDIO_RATE, 'dbFloor': DB_FLOOR, 'dbStep': DB_STEP,
            'minFreq': MIN_FREQ, 'maxFreq': MAX_FREQ, 'maxGain': MAX_GAIN,
        }

    def _visible(self, freq: int, mode: str | None = None) -> bool:
        """Can the channel at `freq` be cut out of the current span, away from its edges?"""
        c = self.config
        half = MODES[mode or c['mode']]['max'] / 2 if (mode or c['mode']) == 'wfm' else 10000
        return abs(freq - c['center']) <= c['rate'] / 2 * 0.92 - half

    def _set_center(self, center: int) -> None:
        c = self.config
        center = int(min(max(center, MIN_FREQ), MAX_FREQ))
        if center == c['center']:
            return
        c['center'] = center
        self.seq += 1
        self._pending.append((0x01, center))
        self._skip = max(self._skip, 2)  # a rate change just before asked for more
        self._rebuild = True

    def _place(self, freq: int) -> None:
        """Put the span so that `freq` is in it, off the centre (the dongle has a spike there)."""
        c = self.config
        if c['mode'] == 'wfm' and c['rate'] == WFM_RATE:
            self._set_center(freq)  # the whole span is the channel
        elif not self._visible(freq):
            self._set_center(freq - c['rate'] // 8)

    def apply(self, command: dict) -> None:
        """One command from a page. Unknown keys and bad values are ignored."""
        c = self.config
        with self.lock:
            if self.scan and any(k in command for k in ('tune', 'center', 'mode')):
                self.scan = None  # the listener took over
            if 'scan' in command:
                if command['scan'] and self.live and len(c['bookmarks']) >= 2:
                    self.scan = {'id': None, 'holding': False}
                    self._scan_wait = self._scan_hold = 0
                else:
                    self.scan = None
            if 'tune' in command:
                freq = int(min(max(float(command['tune']), MIN_FREQ), MAX_FREQ))
                c['freq'] = freq
                self._place(freq)
                self._rebuild = True
            if 'center' in command:
                self._set_center(int(float(command['center'])))
                if not self._visible(c['freq']):
                    # the span left the tuned frequency behind: listen inside the new one
                    c['freq'] = c['center'] + c['rate'] // 8
                    if not self._visible(c['freq']):
                        c['freq'] = c['center']  # WFM in the narrowest span
                self._rebuild = True
            if command.get('mode') in MODES and command['mode'] != c['mode']:
                c['mode'] = command['mode']
                c['bw'] = MODES[c['mode']]['bw']
                self._place(c['freq'])
                self._rebuild = True
            if 'bw' in command:
                limits = MODES[c['mode']]
                c['bw'] = int(min(max(float(command['bw']), limits['min']), limits['max']))
                self._rebuild = True
            if 'squelch' in command:
                value = command['squelch']
                c['squelch'] = None if value is None else float(min(max(float(value), -120), 0))
            if 'gain' in command:
                value = command['gain']
                c['gain'] = None if value is None else float(min(max(float(value), 0), MAX_GAIN))
                self._pending += self._gain_commands()
            # an IQ recording has one sample rate (SigMF): the span stays while it runs
            iq = bool(self.recording and self.recording['kind'] == 'iq')
            if command.get('rate') in SAMPLE_RATES and command['rate'] != c['rate'] and not iq:
                c['rate'] = command['rate']
                self.seq += 1
                self._pending.append((0x02, c['rate']))
                self._skip = 6
                self._rebuild = True
                self._place(c['freq'])
            if 'bookmark' in command:
                data = command['bookmark']
                known = next((b for b in c['bookmarks'] if b['id'] == data.get('id')), None)
                mark = self._bookmark(data, known or c)
                if mark and known:
                    known.update(mark)
                elif mark and len(c['bookmarks']) < MAX_BOOKMARKS:
                    mark['id'] = max((b['id'] for b in c['bookmarks']), default=0) + 1
                    c['bookmarks'].append(mark)
            if 'bookmarks' in command:
                marks = [self._bookmark(data, c) for data in list(command['bookmarks'])[:MAX_BOOKMARKS]]
                c['bookmarks'] = [mark | {'id': i + 1} for i, mark in enumerate(m for m in marks if m)]
                self.scan = None
            if 'unbookmark' in command:
                c['bookmarks'] = [b for b in c['bookmarks'] if b['id'] != command['unbookmark']]
            if 'decode' in command:
                self._set_decode(bool(command['decode']) and self.live)
            if 'record' in command:
                # true: the audio (WAV); 'iq': the raw samples of the whole span (SigMF); false: stop
                if command['record'] and self.live:
                    self._start_recording('iq' if command['record'] == 'iq' else 'audio')
                else:
                    self._stop_recording()

    @staticmethod
    def _bookmark(data: dict, base: dict) -> dict | None:
        """A bookmark from what a page sent; what it leaves out comes from `base` (the receiver or the old bookmark)."""
        name = str(data.get('name', base.get('name', ''))).strip()[:40]
        mode = data.get('mode', base['mode'])
        freq = int(float(data.get('freq', base['freq'])))
        if not name or mode not in MODES or not MIN_FREQ <= freq <= MAX_FREQ:
            return None
        limits = MODES[mode]
        bw = int(min(max(float(data.get('bw', base['bw'] if mode == base['mode'] else limits['bw'])), limits['min']), limits['max']))
        return {'name': name, 'freq': freq, 'mode': mode, 'bw': bw}

    def _gain_commands(self) -> list[tuple[int, int]]:
        gain = self.config['gain']
        if gain is None:
            return [(0x03, 0)]  # tuner AGC
        return [(0x03, 1), (0x04, int(round(gain * 10)))]

    def save(self) -> None:
        with self.lock:
            config = dict(self.config)
        write_json(CONFIG_FILE, config)
