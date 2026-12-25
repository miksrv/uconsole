"""Sondes: weather balloons on the SDR dongle, every decoded frame into sondes.db.

rtl_tcp (1.92 Msps) -> this process -> a 48 kHz channel around one frequency -> the decoders of project RS
(github.com/rs1729/RS, built on the device) -> sondes.db. The only writer of sondes.db (hub.sondesdb).

What it listens to (sondes.json):
- the chosen frequencies, each for LIST_SECONDS in turn;
- with `scan` on, the whole 400-406 MHz band is looked through first (SWEEP_STEPS retunes, a fifth of a
  second each) and every narrow signal found gets PEAK_SECONDS. A signal that turned out to be no sonde is
  left alone for a while (the dongle's own carriers come back in every sweep).
A sonde transmits all the time, so once frames decode it stays there until the sonde is lost.
One chosen frequency and no search: it stays on it without a break.

What kind of sonde it is comes from the signal: the type detector (dft_detect) runs next to the decoder of
the model heard on that frequency before (RS41 the first time), and the decoder of what it names is started
too. The first decoder that gives a frame keeps the channel.

The decoders say nothing about the signal, so it is measured here: `level` is the channel's power in dB
below full scale, a second at a time; `noise` the level of the seconds without a sonde; `snr` the difference.

With `keepSamples` on the samples of every moment with a signal are kept in <state>/sondes-iq (the 48 kHz
channel, int16 I/Q), up to SAMPLES_MAX_BYTES: what a night that decoded nothing is looked into with.

The service holds the dongle while it runs (services.toml, `uses = ["rtlsdr"]`). One rtl_tcp for the whole
run, one connection, the frequency changed on it: the same rules as the Receiver, whose helpers are used.

Run: python -m hub.sondes_daemon
     python -m hub.sondes_daemon --replay <file> [Hz]   the same from a file of kept samples
     python -m hub.sondes_daemon --probe                one look through the band, printed (the dongle must be free)
"""

import collections
import json
import logging
import math
import os
import re
import shutil
import signal
import socket
import struct
import subprocess
import sys
import threading
import time

import numpy as np

from . import sondesdb
from .sdr_daemon import RTL_TCP, _recv_exact, _rtl_log, _stop_rtl
from .sdr_dsp import Decimator, lowpass, to_complex
from .scopefeed import Feed
from .sdr_scope import BitScope
from .sondes_status import SAMPLES_DIR, SCOPE_SOCKET, STATUS_FILE
from .state import write_json
from .survey_daemon import FFT, power_db

RTL_PORT = 14425            # the Receiver's rtl_tcp is on 14423, the survey's on 14424
RATE = 1_920_000            # 40 x the channel
FACTOR = 40
CHANNEL_RATE = RATE // FACTOR   # 48 kHz: what the decoders are fed
BLOCK = RATE // 10          # samples read at a time: a tenth of a second
OFFSET = 300_000            # tuned this far above the sonde: the dongle draws a spike in the very middle
SETTLE_SECONDS = 0.1        # thrown away after a retune
# The channel filter: flat to about 10 kHz each side (the widest sonde, M10 at 9600 baud, with the dongle's
# frequency error), nothing left from 24 kHz, where the output would fold back
TAPS = lowpass(480, 17_000 / RATE)

BAND = (sondesdb.MIN_FREQ, sondesdb.MAX_FREQ)
SWEEP_STEPS = 5             # 1.2 MHz each of the 1.92 the dongle gives
SWEEP_SHIFT = 5_000         # the steps' centres sit between the 10 kHz raster sondes use
MEASURE_SECONDS = 0.2
SCAN_DB = 6                 # a signal: this far over the step's noise, about a sonde wide...
PEAK_MIN_HZ, PEAK_MAX_HZ = 3_000, 50_000  # ...not a bare carrier and not a broadcast
MAX_PEAKS = 6               # listened to in a round, the strongest first
NEAR_HZ = 12_000            # two frequencies closer than this are one signal
MISS_SECONDS = (600, 1800, 7200)  # a signal that was no sonde is skipped this long: the 1st, 2nd, later time
IDLE_SECONDS = 4            # between two looks through an empty band

LIST_SECONDS = 10           # on a chosen frequency, a round
PEAK_SECONDS = 8            # on a signal found in the band
DETECT_SECONDS = 25         # a named model gets this long to give a frame
LOST_SECONDS = 120          # no frame for this long: back to the search
DETECTOR_SNR_DB = 2         # staying on one frequency, the detector runs only while something is there

HEARTBEAT_SECONDS = 2       # the status file (RAM)
COMMIT_SECONDS = 5          # a frame a second for two hours: the SD card gets one write in five
QUIET_SECONDS = 10          # no frame for this long: the channel's level is the noise
NOISE_SECONDS = 3600        # the noise is the 10th percentile of this many quiet seconds: a sonde heard but not
                            # decoded raises the level for hours and must not become the noise at once
SAMPLES_OVER_DB = 3         # kept while the level is this much over the noise...
SAMPLES_HOLD_SECONDS = 10   # ...and this long after, and after a decoded frame
SAMPLES_MAX_BYTES = 3 * 1024 ** 3  # 192 kB a second: about four hours
SAMPLES_MIN_FREE = 1024 ** 3       # a new file is not started with less than this left on the card

BIN = '/usr/local/lib/uconsole-hub/sonde'  # the decoders, built by deploy/install.sh
STDBUF = ['/usr/bin/stdbuf', '-oL']        # a line at a time: their output is a pipe
_IQ = ['--IQ', '0.0', '--lpIQ', '--dc', '--json', '-', str(CHANNEL_RATE), '16']
# model (as dft_detect names it) -> its decoder. --IQ 0.0: the signal is in the middle of the samples;
# --lpIQ, --dc: a low-pass before the detector and the dongle's frequency error taken out
DECODERS = {
    'RS41': ['rs41mod', '--ecc2', '--ptu2', *_IQ],
    'DFM9': ['dfm09mod', '--ecc', '--ptu', '--dist', '--auto', *_IQ],
    'M10': ['m10m20mod', '--ptu', *_IQ],
    'M20': ['m10m20mod', '--ptu', *_IQ],
    'IMET5': ['imet54mod', *_IQ],
    'LMS6': ['lms6Xmod', '--vit', '--ecc', *_IQ],
    'MEISEI': ['meisei100mod', '--ecc', '--ptu', *_IQ],
    'MRZ': ['mp3h1mod', '--ptu', *_IQ],
    'MTS01': ['mts01mod', *_IQ],
    'IMET4': ['imet4iq', '--iq', '0.0', '--lpIQ', '--json', '-', str(CHANNEL_RATE), '16'],
    'IMET1RS': ['imet4iq', '--iq', '0.0', '--lpIQ', '--json', '-', str(CHANNEL_RATE), '16'],
}
# A second decoder of the same model, run next to the first (key: the model + '+'). The RS41 one without
# --dc: on the kept samples of the first real flight (2026-12-19, 3 to 12 dB over the noise) it gave 2759
# frames where the one with --dc gave 2341, every one of those among them. But it reads nothing once the
# signal is 1 kHz off the middle (the sonde's own error plus the dongle's), where --dc still reads at 3 kHz
# off: so both run, and a frame told twice is stored once (sondesdb.store).
TWINS = {
    'RS41': ['rs41mod', '--ecc2', '--ptu2', '--IQ', '0.0', '--lpIQ', '--json', '-', str(CHANNEL_RATE), '16'],
}
DETECTOR = ['dft_detect', '--iq', '--dc', '-c', '-', str(CHANNEL_RATE), '16']
DEFAULT_MODEL = 'RS41'      # the first guess on a frequency never heard: most sondes of the world
_DETECTED = re.compile(r'^(\w+): (-?\d+\.\d+)')

log = logging.getLogger('sondes')


def at_rate(command: list[str], rate: int) -> list[str]:
    """A decoder's command for a channel of another rate (the Receiver's Decode gives 64 kHz)."""
    return [str(rate) if part == str(CHANNEL_RATE) else part for part in command]


def to_s16(iq: np.ndarray) -> bytes:
    """The channel as the decoders read it: interleaved int16 I/Q. Full scale stays full scale."""
    return np.clip(iq.view(np.float32) * 32767, -32768, 32767).astype('<i2').tobytes()


def sweep_plan() -> list[int]:
    width = (BAND[1] - BAND[0]) / SWEEP_STEPS
    return [int(BAND[0] + (k + 0.5) * width) + SWEEP_SHIFT for k in range(SWEEP_STEPS)]


def peaks(power: np.ndarray, center: int) -> list[tuple[int, float]]:
    """(Hz, dB over the noise) of every sonde-like signal in one step's spectrum (survey_daemon.power_db:
    dB per bin, lowest frequency first): a rise over the step's noise between PEAK_MIN_HZ and PEAK_MAX_HZ wide."""
    bin_hz = RATE / FFT
    linear = 10 ** (power / 10)
    half = int((BAND[1] - BAND[0]) / SWEEP_STEPS / 2 / bin_hz) + 16  # the step's own part, a little over
    lo, hi = FFT // 2 - half, FFT // 2 + half
    noise = float(np.median(linear[lo:hi]))
    width = 9  # about 8 kHz: a sonde's signal as one hump
    smooth = np.convolve(linear, np.ones(width) / width, mode='same')
    over = smooth > noise * 10 ** (SCAN_DB / 10)
    found = []
    i = lo
    while i < hi:
        if not over[i]:
            i += 1
            continue
        j = i
        while j < hi and over[j]:
            j += 1
        # the bins that are loud by themselves: smoothing makes a bare carrier look 8 kHz wide
        loud = int((linear[i:j] > noise * 2).sum()) * bin_hz
        if PEAK_MIN_HZ <= loud <= PEAK_MAX_HZ:
            weights = linear[i:j] - noise
            offset = float((np.arange(i, j) * weights).sum() / weights.sum()) - FFT / 2
            freq = int(round((center + offset * bin_hz) / 1000)) * 1000
            if BAND[0] <= freq <= BAND[1]:
                found.append((freq, round(10 * math.log10(float(smooth[i:j].max()) / noise), 1)))
        i = j
    return found


def merge(found: list[tuple[int, float]]) -> list[tuple[int, float]]:
    """The strongest first, one per signal (two steps overlap and see the same one)."""
    kept: list[tuple[int, float]] = []
    for freq, db in sorted(found, key=lambda p: -p[1]):
        if all(abs(freq - other) >= NEAR_HZ for other, _ in kept):
            kept.append((freq, db))
    return kept[:MAX_PEAKS]


class Level:
    """How strong one channel is, from the samples that pass through."""

    def __init__(self, rate: int = CHANNEL_RATE):
        self.rate = rate                  # of the channel fed to it
        self.level: float | None = None   # the last full second, dB below full scale
        self.noise: float | None = None
        self._sum = 0.0
        self._count = 0
        self._quiet: collections.deque[float] = collections.deque(maxlen=NOISE_SECONDS)

    def feed(self, iq: np.ndarray, heard_ago: float) -> None:
        self._sum += float(np.vdot(iq, iq).real)
        self._count += len(iq)
        if self._count >= self.rate:
            power = self._sum / self._count
            self._sum, self._count = 0.0, 0
            self.level = round(10 * math.log10(max(power, 1e-12)), 1)
            if heard_ago >= QUIET_SECONDS:
                self._quiet.append(self.level)
                self.noise = sorted(self._quiet)[len(self._quiet) // 10]

    def snr(self) -> float | None:
        if self.level is None or self.noise is None:
            return None
        return round(self.level - self.noise, 1)


class Samples:
    """Keeps the channel's samples of the moments with a signal (`keepSamples`), a file per frequency listened to."""

    def __init__(self):
        self.file = None
        self.freq = 0
        self.written = 0
        self.until = 0.0
        self.full = False

    def feed(self, pcm: bytes, freq: int, wanted: bool) -> None:
        if self.full:
            return
        now = time.monotonic()
        if freq != self.freq:
            self.close()
            self.freq, self.until = freq, 0.0
        if wanted:
            self.until = now + SAMPLES_HOLD_SECONDS
        if now >= self.until:
            return
        try:
            if self.file and not os.fstat(self.file.fileno()).st_nlink:
                self.close()  # deleted on the page between two signals
            if self.file is None:
                SAMPLES_DIR.mkdir(exist_ok=True)
                if shutil.disk_usage(SAMPLES_DIR).free < SAMPLES_MIN_FREE:
                    raise OSError('the card is nearly full')
                path = SAMPLES_DIR / f"{time.strftime('%Y%m%d-%H%M%S', time.gmtime())}-{freq}-{CHANNEL_RATE}-s16.raw"
                self.file = open(path, 'wb')
                log.info('keeping samples in %s', path)
            self.file.write(pcm)
        except OSError as e:
            log.warning('samples not kept: %s', e)
            self.full = True
            return
        self.written += len(pcm)
        if self.written >= SAMPLES_MAX_BYTES:
            log.info('samples: the limit is reached, no more are kept')
            self.full = True
            self.close()

    def close(self) -> None:
        if self.file:
            self.file.close()
            self.file = None


class Process:
    """A decoder or the detector: the channel on its stdin, its lines to `on_line` from a thread of its own."""

    def __init__(self, name: str, command: list[str], on_line):
        self.name = name
        self.started = time.monotonic()
        self.proc = subprocess.Popen([*STDBUF, f'{BIN}/{command[0]}', *command[1:]], stdin=subprocess.PIPE,
                                     stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        self.alive = True

        def read():
            for raw in self.proc.stdout:
                try:
                    on_line(name, raw.decode(errors='replace'))
                except Exception:  # one bad line must not end the night's log
                    log.exception('%s: line not taken: %s', name, raw[:300])

        self.thread = threading.Thread(target=read, daemon=True, name=name)
        self.thread.start()

    def write(self, pcm: bytes) -> None:
        if not self.alive:
            return
        try:
            self.proc.stdin.write(pcm)
            self.proc.stdin.flush()
        except (BrokenPipeError, ValueError):
            self.alive = False
            log.warning('%s went away', self.name)

    def close(self) -> None:
        # it ends at the end of its input, with what it still had to say
        try:
            self.proc.stdin.close()
            self.proc.wait(timeout=3)
        except (OSError, subprocess.TimeoutExpired):
            self.proc.terminate()
            self.proc.wait()
        self.thread.join(timeout=2)
        self.alive = False


class Logger:
    """Stores what the decoders say. Its lock: the decoders' threads store frames, the main loop commits."""

    def __init__(self, settings: dict):
        self.conn = sondesdb.connect()
        self.lock = threading.Lock()
        self.models: dict[str, str] = sondesdb.get_state(self.conn, 'models') or {}  # frequency -> model heard there
        self.freq = 0
        self.level: Level | None = None
        self.heard = 0.0        # time.monotonic() of the last frame stored
        self.winner: str | None = None  # the decoder that gave it
        self.committed = time.monotonic()
        self.dirty = False
        self.session = time.strftime('%Y%m%d-%H%M%S', time.gmtime())
        self.status = {
            'since': time.time(), 'frequencies': settings['frequencies'], 'scan': settings['scan'], 'gain': settings['gain'],
            'mode': 'start', 'freq': None, 'frames': 0, 'last': None, 'sonde': None, 'level': None, 'noise': None,
            'peaks': [], 'swept': None, 'detected': None, 'heartbeat': time.time(), 'error': None,
        }

    def heard_ago(self) -> float:
        return time.monotonic() - self.heard if self.heard else math.inf

    def write_status(self) -> None:
        with self.lock:
            level = self.level
            self.status.update(heartbeat=time.time(), level=level.level if level else None, noise=level.noise if level else None)
            write_json(STATUS_FILE, self.status)

    def tick(self, now: bool = False) -> None:
        """From the main loop, every block. `now`: nothing more is coming for a while, commit at once."""
        if self.dirty and (now or time.monotonic() - self.committed >= COMMIT_SECONDS):
            with self.lock:
                self.conn.commit()
                self.dirty = False
                self.committed = time.monotonic()

    def remember(self, freq: int, model: str) -> None:
        with self.lock:
            if self.models.get(str(freq)) != model:
                self.models[str(freq)] = model
                sondesdb.set_state(self.conn, 'models', self.models)
                self.conn.commit()

    def line(self, model: str, text: str) -> int | None:
        """A line of a decoder (its thread). The row id of the sonde whose frame was stored, None: nothing was."""
        try:
            event = json.loads(text)
        except ValueError:
            return None
        if not isinstance(event, dict):
            return None
        if event.get('id') == 'iMet':
            # this model sends no serial: one flight is one run of this service on one frequency
            event['id'] = f'IMET-{self.session}-{self.freq // 1000}'
        if not sondesdb.valid(event):
            return None
        with self.lock:
            now = time.time()
            level = self.level
            row = sondesdb.store(self.conn, event, now, self.freq, level.level if level else None, level.snr() if level else None)
            if row is None:
                return None
            current = self.status['sonde']
            if not current or current['serial'] != event['id']:
                log.info('sonde %s (%s) on %.3f MHz at %.0f m', event['id'], event.get('subtype') or event.get('type'),
                         self.freq / 1e6, event['alt'])
            self.heard = time.monotonic()
            self.winner = model
            self.dirty = True
            self.status['frames'] += 1
            self.status['last'] = now
            self.status['sonde'] = {'serial': event['id'], 'type': event.get('subtype') or event.get('type'), 'freq': self.freq,
                                    'lat': event['lat'], 'lon': event['lon'], 'alt': event['alt'],
                                    'vel_v': event.get('vel_v'), 'frame': event['frame'],
                                    'temp': event.get('temp'), 'humidity': event.get('humidity')}
            return row

    def close(self, error: str | None) -> None:
        with self.lock:
            self.conn.commit()
        if error:
            self.status.update(error=error, stopped=time.time(), mode='stopped')
            self.write_status()
        else:
            STATUS_FILE.unlink(missing_ok=True)


class Session:
    """One stay on one frequency: the decoders and the detector fed with its channel, and what came of it."""

    def __init__(self, logger: Logger, freq: int, level: Level, samples: Samples | None, always_detect: bool, keep_all: bool,
                 rate: int = CHANNEL_RATE):
        self.logger = logger
        self.rate = rate
        self.freq = freq
        self.level = level
        self.samples = samples
        self.always_detect = always_detect  # a short stay: the detector runs from the first sample
        self.keep_all = keep_all            # a signal found in the band: its samples are kept whatever the level
        self.tracking = False
        self.named: set[str] = set()        # what the detector named here
        self._hits: list[tuple[str, float]] = []
        self.detector: Process | None = None
        self.decoders: dict[str, Process] = {}
        logger.freq, logger.level, logger.winner = freq, level, None
        guess = logger.models.get(str(freq), DEFAULT_MODEL)
        self.guess = guess if guess in DECODERS else DEFAULT_MODEL
        self._start(self.guess)

    def _start(self, model: str) -> bool:
        """False: its decoder runs already."""
        if any(DECODERS[m] == DECODERS[model] for m in self.decoders if m in DECODERS):
            return False  # M10 and M20 share one decoder
        self.decoders[model] = Process(model, at_rate(DECODERS[model], self.rate), self.logger.line)
        if model in TWINS:
            # under the model's name: whichever of the two gives the frame, the model keeps the channel
            self.decoders[model + '+'] = Process(model, at_rate(TWINS[model], self.rate), self.logger.line)
        return True

    def _detected(self, _name: str, text: str) -> None:
        match = _DETECTED.match(text)
        if match:
            self._hits.append((match.group(1), abs(float(match.group(2)))))

    def feed(self, iq: np.ndarray) -> float | None:
        """A block of the channel. Returns for how many more seconds the stay is worth (a model was just
        named and its decoder started), None otherwise."""
        logger = self.logger
        pcm = to_s16(iq)
        heard_ago = logger.heard_ago()
        self.level.feed(iq, heard_ago)
        snr = self.level.snr()
        if self.samples:
            self.samples.feed(pcm, self.freq, self.keep_all or heard_ago < 1 or (snr is not None and snr >= SAMPLES_OVER_DB))
        for decoder in self.decoders.values():
            decoder.write(pcm)
        if not self.tracking and logger.winner:
            # frames: this decoder keeps the channel, the rest and the detector are not needed
            self.tracking = True
            winner = logger.winner
            for model in [m for m in self.decoders if m.rstrip('+') != winner]:
                self.decoders.pop(model).close()
            if self.detector:
                self.detector.close()
                self.detector = None
            logger.remember(self.freq, winner)
            logger.status['mode'] = 'track'
            return None
        if self.tracking:
            return None
        wanted = self.always_detect or (snr is not None and snr >= DETECTOR_SNR_DB)
        if wanted and not self.detector:
            self.detector = Process('detector', at_rate(DETECTOR, self.rate), self._detected)
        elif not wanted and self.detector and time.monotonic() - self.detector.started > DETECT_SECONDS:
            self.detector.close()
            self.detector = None
        if self.detector:
            self.detector.write(pcm)
        more = None
        while self._hits:
            model, score = self._hits.pop(0)
            if model not in self.named:
                self.named.add(model)
                log.info('%.3f MHz: the detector names %s (%.2f)%s', self.freq / 1e6, model, score,
                         '' if model in DECODERS else ', no decoder for it')
            logger.status['detected'] = {'model': model, 'freq': self.freq, 'time': time.time(), 'decoder': model in DECODERS}
            if model in DECODERS and model not in self.decoders and self._start(model):
                more = DETECT_SECONDS
        # a decoder the detector asked for that gave nothing leaves; the first guess stays
        for model in [m for m, d in self.decoders.items()
                      if m.rstrip('+') != self.guess and time.monotonic() - d.started > 2 * DETECT_SECONDS]:
            self.decoders.pop(model).close()
            self.named.discard(model.rstrip('+'))
        return more

    def lost(self) -> None:
        """The sonde is not heard any more and the stay goes on (one frequency, no search). Its decoder is
        kept with what it learned: an RS41 tells its calibration over 51 frames, and a decoder started anew
        gives no temperature until it has them all again (the first real flight was lost three times on
        a weak signal: 26 frames without it). The detector may look again."""
        self.guess = self.logger.winner or self.guess
        self.tracking = False
        self.logger.winner = None
        self.logger.status.update(mode='listen', sonde=None)

    def close(self) -> None:
        for decoder in self.decoders.values():
            decoder.close()
        if self.detector:
            self.detector.close()
        self.decoders, self.detector = {}, None
        self.logger.status['sonde'] = None if self.logger.heard_ago() > LOST_SECONDS else self.logger.status['sonde']


class Radio:
    """rtl_tcp and its one connection."""

    def __init__(self, gain: float):
        self.gain = gain
        self.rtl: subprocess.Popen | None = None
        self.conn: socket.socket | None = None
        self.center = 0
        self._settle = bytearray(2 * int(RATE * SETTLE_SECONDS))

    def start(self, center: int) -> None:
        self.rtl = subprocess.Popen([RTL_TCP, '-a', '127.0.0.1', '-p', str(RTL_PORT), '-f', str(center), '-s', str(RATE)],
                                    stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True)
        threading.Thread(target=_rtl_log, args=(self.rtl,), daemon=True).start()
        deadline = time.monotonic() + 10
        while self.conn is None:
            if self.rtl.poll() is not None or time.monotonic() > deadline:
                raise RuntimeError('The SDR dongle does not answer: unplugged, or used by another program')
            try:
                self.conn = socket.create_connection(('127.0.0.1', RTL_PORT), timeout=5)
            except OSError:
                time.sleep(0.2)
        self.conn.settimeout(5)
        _recv_exact(self.conn, bytearray(12))  # "RTL0", tuner type, gain count
        self.conn.sendall(struct.pack('>BI', 0x03, 1) + struct.pack('>BI', 0x04, int(round(self.gain * 10))))
        _recv_exact(self.conn, bytearray(RATE))  # the first half second: the tuner and the gain settle
        self.center = center

    def tune(self, center: int) -> None:
        if center != self.center:
            self.conn.sendall(struct.pack('>BI', 0x01, center))
            self.center = center
            _recv_exact(self.conn, self._settle)

    def read(self, buffer: bytearray) -> None:
        _recv_exact(self.conn, buffer)

    def close(self) -> None:
        if self.conn:
            self.conn.close()
        if self.rtl:
            _stop_rtl(self.rtl)


class Daemon:
    def __init__(self, settings: dict, store: bool = True):
        self.settings = settings
        self.stopping = False
        self.logger = Logger(settings) if store else None
        self.radio = Radio(settings['gain'])
        self.levels: dict[int, Level] = {}
        self.samples = Samples() if settings['keepSamples'] and store else None
        self.missed: dict[int, tuple[int, float]] = {}  # frequency -> (times it was no sonde, skipped until)
        self._raw = bytearray(2 * BLOCK)
        self._measure = bytearray(2 * FFT * int(RATE * MEASURE_SECONDS / FFT))
        self._beat = 0.0
        self.feed = Feed(SCOPE_SOCKET) if store else None  # the Decoder window of the page

    def beat(self, force: bool = False) -> None:
        self.logger.tick()
        if force or time.monotonic() - self._beat >= HEARTBEAT_SECONDS:
            self._beat = time.monotonic()
            self.logger.write_status()

    def sweep(self) -> list[tuple[int, float]]:
        """One look through the band: the sonde-like signals, the strongest first."""
        found = []
        for center in sweep_plan():
            if self.stopping:
                break
            self.radio.tune(center)
            self.radio.read(self._measure)
            found += peaks(power_db(self._measure), center)
        return merge(found)

    def idle(self, seconds: float) -> None:
        """Nothing to listen to: the stream is read and dropped (rtl_tcp must not fill up)."""
        until = time.monotonic() + seconds
        while not self.stopping and time.monotonic() < until:
            self.radio.read(self._raw)
            self.beat()

    def listen(self, freq: int, seconds: float | None, found: bool = False) -> bool:
        """Stay on a frequency for `seconds` (None: without an end), longer while a sonde is heard.
        Answers 'frames' when one was decoded, 'named' when the detector named a model and no frame came
        (a model without a decoder, a sonde too weak, a false hit), else None."""
        logger = self.logger
        self.radio.tune(freq + OFFSET)
        channel = Decimator(TAPS, FACTOR, shift=-OFFSET / RATE)
        level = self.levels.setdefault(freq, Level())
        session = Session(logger, freq, level, self.samples, always_detect=seconds is not None, keep_all=found)
        logger.status.update(mode='listen', freq=freq)
        self.beat(force=True)
        deadline = None if seconds is None else time.monotonic() + seconds
        scope = None
        try:
            while not self.stopping:
                self.radio.read(self._raw)
                iq = channel.process(to_complex(self._raw))
                more = session.feed(iq)
                if self.feed and self.feed.wanted:
                    model = logger.winner or session.guess
                    if scope is None or scope.model != model:
                        scope = BitScope(CHANNEL_RATE, model)
                    self.feed.send(scope.feed(iq))
                else:
                    scope = None
                self.beat()
                now = time.monotonic()
                if session.tracking:
                    if logger.heard_ago() > LOST_SECONDS:
                        log.info('%.3f MHz: the sonde is lost', freq / 1e6)
                        if seconds is not None:
                            break
                        session.lost()  # nowhere else to go: the same stay, the same decoder
                    continue
                if more and deadline is not None:
                    deadline = max(deadline, now + more)
                if deadline is not None and now > deadline:
                    break
        finally:
            session.close()
        return 'frames' if session.tracking else 'named' if session.named else None

    def known(self, freq: int) -> int:
        """A frequency of the search as it was listened to before: the same signal within NEAR_HZ."""
        return min((f for f in self.levels if abs(f - freq) < NEAR_HZ), key=lambda f: abs(f - freq), default=freq)

    def run(self) -> None:
        logger = self.logger
        chosen = self.settings['frequencies']
        scan = self.settings['scan']
        self.radio.start((chosen[0] + OFFSET) if chosen else sweep_plan()[0])
        if len(chosen) == 1 and not scan:
            log.info('listening for sondes on %.3f MHz', chosen[0] / 1e6)
            while not self.stopping:
                self.listen(chosen[0], None)
            return
        log.info('listening for sondes: %s%s', ', '.join(f'{f / 1e6:.3f}' for f in chosen) or 'no chosen frequency',
                 ', and the band is searched' if scan else '')
        while not self.stopping:
            targets = [(f, LIST_SECONDS, False) for f in chosen]
            if scan:
                logger.status.update(mode='search', freq=None)
                self.beat(force=True)
                found = self.sweep()
                now = time.monotonic()
                # a signal's centre moves a kHz between two looks: it is the frequency it was listened on before
                found = [(self.known(f), db) for f, db in found]
                logger.status.update(swept=time.time(), peaks=[
                    {'freq': f, 'db': db, 'skipped': self.missed.get(f, (0, 0))[1] > now} for f, db in found])
                targets += [(f, PEAK_SECONDS, True) for f, _ in found
                            if all(abs(f - c) >= NEAR_HZ for c in chosen) and self.missed.get(f, (0, 0))[1] <= now]
            if not targets:
                self.idle(IDLE_SECONDS)
                continue
            for freq, seconds, found_here in targets:
                if self.stopping:
                    break
                heard = self.listen(freq, seconds, found_here)
                if heard == 'frames':
                    self.missed.pop(freq, None)
                    break  # after a sonde the band is looked through anew
                # named and not decoded is no sonde to stay with: the other frequencies get their turn
                if found_here and not heard:
                    times = self.missed.get(freq, (0, 0))[0] + 1
                    self.missed[freq] = (times, time.monotonic() + MISS_SECONDS[min(times, len(MISS_SECONDS)) - 1])

    def close(self, error: str | None = None) -> None:
        if self.samples:
            self.samples.close()
        self.radio.close()
        if self.feed:
            self.feed.close()
        if self.logger:
            self.logger.close(error)


def replay(path: str, freq: int) -> None:
    """A file of kept samples through the same decoders, into the database."""
    logger = Logger(sondesdb.settings())
    session = Session(logger, freq, Level(), None, always_detect=True, keep_all=False)
    with open(path, 'rb') as source:
        while block := source.read(4 * CHANNEL_RATE // 10):
            iq = (np.frombuffer(block[:len(block) // 4 * 4], dtype='<i2').astype(np.float32) / 32767).view(np.complex64)
            session.feed(iq)
            logger.tick()
    session.close()
    with logger.lock:  # not Logger.close: that one takes the running service's status file away
        logger.conn.commit()
        logger.conn.close()
    print(f"{logger.status['frames']} frames stored, the detector named: {', '.join(sorted(session.named)) or 'nothing'}")


def probe() -> None:
    daemon = Daemon(sondesdb.settings(), store=False)
    try:
        daemon.radio.start(sweep_plan()[0])
        started = time.monotonic()
        found = daemon.sweep()
        print(f'{time.monotonic() - started:.2f} s for {SWEEP_STEPS} steps, gain {daemon.settings["gain"]} dB')
        for freq, db in found:
            print(f'{freq / 1e6:8.3f} MHz  {db:5.1f} dB over the noise')
        if not found:
            print('no sonde-like signal in the band')
    finally:
        daemon.close()


def main() -> None:
    logging.basicConfig(level=logging.INFO, format='%(levelname)s %(name)s: %(message)s')
    if '--probe' in sys.argv:
        probe()
        return
    if len(sys.argv) >= 3 and sys.argv[1] == '--replay':
        replay(sys.argv[2], int(sys.argv[3]) if len(sys.argv) > 3 else 404_000_000)
        return
    daemon = Daemon(sondesdb.settings())

    def stop(*_):
        daemon.stopping = True

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    error = None
    try:
        daemon.run()
    except (OSError, RuntimeError) as e:
        # systemd signals rtl_tcp together with this process: its stream may end before the signal is seen here
        time.sleep(0.5)
        if not daemon.stopping:
            error = str(e) if isinstance(e, RuntimeError) else f'No samples from the dongle: {e}'
            log.warning('%s', error)
    except Exception as e:  # the page must say why it stopped
        error = f'{type(e).__name__}: {e}'
        log.exception('the sondes logger failed')
    finally:
        daemon.close(error)
    if error:
        raise SystemExit(1)  # systemd starts it again (Restart=on-failure)


def _selftest() -> None:
    # the channel: a tone 3 kHz above a sonde's frequency comes out 3 kHz above zero, at its own strength
    n = RATE // 2
    tone = (0.5 * np.exp(2j * np.pi * (-OFFSET + 3000) / RATE * np.arange(n))).astype(np.complex64)
    channel = Decimator(TAPS, FACTOR, shift=-OFFSET / RATE)
    out = np.concatenate([channel.process(tone[i:i + BLOCK]) for i in range(0, n, BLOCK)])[1000:]
    spectrum = np.abs(np.fft.fft(out[:4800]))
    assert abs(np.fft.fftfreq(4800, 1 / CHANNEL_RATE)[int(spectrum.argmax())] - 3000) < 11, 'the tone moved'
    assert abs(float(np.abs(out).mean()) - 0.5) < 0.01, float(np.abs(out).mean())
    # ...and one 30 kHz away is gone (it would fold back into the channel)
    far = (0.5 * np.exp(2j * np.pi * (-OFFSET + 30000) / RATE * np.arange(n))).astype(np.complex64)
    channel = Decimator(TAPS, FACTOR, shift=-OFFSET / RATE)
    assert float(np.abs(channel.process(far)[1000:]).mean()) < 0.5 / 300, 'the filter leaks'
    pcm = np.frombuffer(to_s16(out[:10]), dtype='<i2')
    assert len(pcm) == 20 and abs(int(np.abs(pcm.astype(np.int32)).max()) - 16383) < 400

    # the search: a sonde-wide hump is found where it is, a bare carrier and a wide broadcast are not
    rng = np.random.default_rng(1)
    center = sweep_plan()[3]
    t = np.arange(FFT * 180) / RATE

    def spectrum_of(parts):
        iq = (rng.standard_normal(len(t)) + 1j * rng.standard_normal(len(t))) * 0.01
        for offset, width, amplitude in parts:
            if width:
                # frequency-shift keying, 4800 baud: as wide as a sonde's signal
                bits = rng.integers(0, 2, len(t) // 400 + 1).repeat(400)[:len(t)] * 2 - 1
                phase = 2 * np.pi * np.cumsum(offset + bits * width / 2) / RATE
            else:
                phase = 2 * np.pi * offset * t
            iq = iq + amplitude * np.exp(1j * phase)
        raw = np.clip(iq.view(np.float64).reshape(-1) * 127.5 + 127.5, 0, 255).astype(np.uint8)
        return power_db(bytearray(raw.tobytes()))

    found = peaks(spectrum_of([(200_000, 4800, 0.02), (-300_000, 0, 0.05)]), center)
    assert len(found) == 1 and abs(found[0][0] - (center + 200_000)) <= 2000 and found[0][1] > SCAN_DB, found
    assert peaks(spectrum_of([]), center) == []
    assert merge([(404_000_000, 10.0), (404_003_000, 14.0), (402_000_000, 8.0)]) == [(404_003_000, 14.0), (402_000_000, 8.0)]
    plan = sweep_plan()
    assert len(plan) == SWEEP_STEPS and plan[0] - 600_000 <= BAND[0] + SWEEP_SHIFT and plan[-1] + 600_000 >= BAND[1]
    assert all(c % 10_000 for c in plan), 'a step centred on the raster hides a sonde in its spike'

    level = Level()
    for _ in range(12):
        level.feed(np.full(CHANNEL_RATE, 0.01 + 0j, dtype=np.complex64), math.inf)
    level.feed(np.full(CHANNEL_RATE, 0.1 + 0j, dtype=np.complex64), 0.0)
    assert level.noise == -40.0 and level.level == -20.0 and level.snr() == 20.0, (level.noise, level.level)
    print('sondes_daemon: ok')


if __name__ == '__main__':
    if '--selftest' in sys.argv:
        _selftest()
    else:
        main()
