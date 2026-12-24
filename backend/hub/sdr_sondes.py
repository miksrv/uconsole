"""The Receiver's sonde decoder: the decoders of the Sondes service fed with the samples the Receiver has.

Inside 400-406 MHz the Receiver's Decode is this instead of rtl_433 (hub/sdr_decode.py picks by the tuned
frequency). A sonde is one narrow channel, so unlike the sensors only the tuned frequency is decoded: its
channel is cut out of the span (64 kHz, a whole part of every rate the Receiver has; the decoders are told
the rate) and goes through the same `Session` as in the service: the decoder of the model heard there before,
the type detector next to it, the decoder of what it names. Frames are stored by the same code into the same
sondes.db, so they show on the Sondes page like any other. The Sondes service cannot run meanwhile (one
dongle), so the database still has one writer at a time.

The work is done in a thread of its own: the receiver thread, which also carries the sound, only hands the
blocks over.
"""

import logging
import queue
import threading
import time

from . import sondesdb
from .sdr_dsp import Decimator, lowpass, to_complex
from .sdr_scope import BitScope

CHANNEL_RATE = 64_000   # 256 k / 4, 1.024 M / 16, 2.048 M / 32
CHANNEL_HZ = 17_000     # as the service's channel filter
SETTLE_SECONDS = 0.6    # the frequency must stay this long before the decoders start on it
QUEUE_BLOCKS = 60       # 3 s of samples may wait; more is dropped

log = logging.getLogger('sdr.sondes')


def in_band(freq: int | None) -> bool:
    return freq is not None and sondesdb.MIN_FREQ <= freq <= sondesdb.MAX_FREQ


def channel_for(rate: int, offset: int) -> Decimator:
    """The filter that cuts the channel `offset` Hz from the centre out of a span of `rate`."""
    factor = rate // CHANNEL_RATE
    return Decimator(lowpass(12 * factor, CHANNEL_HZ / rate), factor, shift=offset / rate)


_NOTHING = {'freq': None, 'model': None, 'level': None, 'snr': None, 'serial': None}


class SondeDecoder:
    """`feed` is called by the receiver thread with every block; `on_frame` gets each stored frame."""

    def __init__(self, on_frame, on_scope, scope_wanted):
        self.on_frame = on_frame
        self.on_scope = on_scope          # the wave and the bits of the channel, for the page's Decoder view...
        self.scope_wanted = scope_wanted  # ...only while a page shows it
        self.count = 0
        self.dropped = 0
        self.error: str | None = None
        self._view: dict = dict(_NOTHING)
        self._queue: queue.Queue = queue.Queue(maxsize=QUEUE_BLOCKS)
        self._closed = False
        self._thread = threading.Thread(target=self._run, daemon=True, name='decode-sondes')
        self._thread.start()

    def feed(self, raw: bytearray, center: int, rate: int, freq: int) -> None:
        if self._closed:
            return
        try:
            self._queue.put_nowait((bytes(raw), center, rate, freq))
        except queue.Full:
            self.dropped += 1

    def state(self) -> dict:
        return dict(self._view)

    def close(self) -> None:
        self._closed = True
        try:
            self._queue.put_nowait(None)
        except queue.Full:
            pass  # it is busy: it sees `_closed` at the next block
        self._thread.join(timeout=10)

    def _run(self) -> None:
        try:
            self._work()
        except Exception as e:  # the service's code did not load, the database did not open
            self.error = f'The sonde decoders did not start: {e}'
            log.exception('sonde decoding ended')
        finally:
            self._closed = True

    def _work(self) -> None:
        # here, not on top: the service's module loads the Receiver's (for its rtl_tcp helpers)
        from . import sondes_daemon as service
        decoder = self

        class Logger(service.Logger):
            def line(self, model: str, text: str) -> int | None:
                row = super().line(model, text)
                if row is None:
                    return None
                with self.lock:
                    sonde = dict(self.status['sonde'])
                    snr = self.level.snr() if self.level else None
                decoder.count += 1
                decoder.on_frame({
                    'packet': -decoder.count,  # the page tells rows apart by it; sensors have the ids of their database
                    'time': time.time(), 'sonde': row, 'serial': sonde['serial'], 'model': sonde['type'] or model,
                    'frame': sonde['frame'], 'alt': sonde['alt'], 'velV': sonde['vel_v'], 'freq': sonde['freq'], 'snr': snr,
                    'lat': sonde['lat'], 'lon': sonde['lon'], 'temp': sonde.get('temp'), 'humidity': sonde.get('humidity'),
                })
                return row

        logger = session = channel = scope = None
        tuned = want = None
        want_since = 0.0
        levels: dict[int, service.Level] = {}  # a frequency's noise is learned once, not at every return to it
        try:
            while True:
                try:
                    item = self._queue.get(timeout=1)
                except queue.Empty:
                    # no blocks (a scan, the page left): what was decoded must not wait in an open transaction
                    if logger:
                        logger.tick(now=True)
                    if self._closed:
                        break
                    continue
                if item is None or self._closed:
                    break
                try:
                    raw, center, rate, freq = item
                    key = (center, rate, freq)
                    now = time.monotonic()
                    if key != want:
                        want, want_since = key, now
                    if key != tuned:
                        if session:
                            session.close()
                            session = None
                        tuned = None
                        self._view = dict(_NOTHING, freq=freq)
                        if now - want_since < SETTLE_SECONDS:
                            continue
                        tuned = key
                        if rate % CHANNEL_RATE:
                            self.error = f'no channel filter for {rate / 1e6:g} Msps'
                            continue
                        try:
                            if logger is None:
                                logger = Logger(sondesdb.settings())
                            channel = channel_for(rate, freq - center)
                            session = service.Session(logger, freq, levels.setdefault(freq, service.Level(CHANNEL_RATE)), None,
                                                      always_detect=True, keep_all=False, rate=CHANNEL_RATE)
                        except Exception as e:  # a decoder that is not built, a database that does not open
                            self.error = f'The sonde decoders did not start: {e}'
                            log.exception('no sonde decoders on %.3f MHz', freq / 1e6)
                            continue
                        self.error = None
                        log.info('decoding sondes on %.3f MHz', freq / 1e6)
                    if session is None:
                        continue
                    iq = channel.process(to_complex(raw))
                    session.feed(iq)
                    if self.scope_wanted():
                        model = logger.winner or session.guess
                        if scope is None or scope.model != model:
                            scope = BitScope(CHANNEL_RATE, model)
                        self.on_scope(scope.feed(iq))
                    else:
                        scope = None
                    logger.tick()
                    named = logger.status['detected']
                    heard = logger.status['sonde'] if logger.heard_ago() < service.LOST_SECONDS else None
                    if heard and heard['freq'] != freq:
                        heard = None  # the sonde of the frequency left a moment ago
                    self._view = {'freq': freq, 'level': session.level.level, 'snr': session.level.snr(),
                                  'model': (heard or {}).get('type') or (named['model'] if named and named['freq'] == freq else None),
                                  'serial': (heard or {}).get('serial')}
                except Exception:  # one bad block must not end the decoding
                    log.exception('block not decoded')
        finally:
            if session:
                session.close()
            if logger:
                # not Logger.close: that one takes the service's status file away
                with logger.lock:
                    logger.conn.commit()
                    logger.conn.close()


def _selftest() -> None:
    import numpy as np
    # a tone 3 kHz above the tuned frequency comes out 3 kHz above zero at its own strength, at every rate
    for rate, offset in ((256_000, 40_000), (1_024_000, -300_000), (2_048_000, 700_000)):
        n = rate
        block = int(rate * 0.05)
        tone = (0.5 * np.exp(2j * np.pi * (offset + 3000) / rate * np.arange(n))).astype(np.complex64)
        channel = channel_for(rate, offset)
        out = np.concatenate([channel.process(tone[i:i + block]) for i in range(0, n, block)])[2000:]
        assert len(out) == CHANNEL_RATE - 2000, len(out)
        spectrum = np.abs(np.fft.fft(out[:6400]))
        assert abs(np.fft.fftfreq(6400, 1 / CHANNEL_RATE)[int(spectrum.argmax())] - 3000) < 11, (rate, 'the tone moved')
        assert abs(float(np.abs(out).mean()) - 0.5) < 0.01, (rate, float(np.abs(out).mean()))
        far = (0.5 * np.exp(2j * np.pi * (offset + 40_000) / rate * np.arange(n))).astype(np.complex64)
        assert float(np.abs(channel_for(rate, offset).process(far)[2000:]).mean()) < 0.5 / 100, (rate, 'the filter leaks')
    assert in_band(404_000_000) and not in_band(433_920_000) and not in_band(None)
    print('sdr_sondes: ok')


if __name__ == '__main__':
    _selftest()
