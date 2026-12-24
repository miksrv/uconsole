"""What the Receiver's decoder sees, for the Decoder view of the page: nothing here is made up.

Sent to the pages that asked for it ({"scope": true}) as binary messages, b"S" + a kind:
  1  a sonde's channel: u16 baud (0: the bits of this model are not cut), u16 wave samples, u16 bits,
     i16 where in these bits a frame header ended (-1: none), then the wave (int8: the frequency of the
     signal, sample by sample, as the decoders get it) and the bits (a byte each, 0 or 1)
  2  the sensors' span: u16 count, then its strength a millisecond at a time (uint8: half dB below full scale)

The wave tells noise (fuzz over the whole height) from a digital signal (two flat levels). The bits are that
wave cut at the model's own speed with a clock that follows its edges; a frame header found in them (the
model's own pattern, a few wrong bits let through) is where a frame starts. Only RS41 for now: its speed and
header are taken from its decoder's source (rs41mod.c: 4800 baud, `rs41_header`).
"""

import struct

import numpy as np

WAVE = 512            # samples of the wave sent with a block: 8 ms of the Receiver's 64 kHz channel, 11 of the service's 48
WAVE_FULL = 0.5       # radians a sample that fill the height (an RS41 swings about 0.24 at 64 kHz, 0.31 at 48)
HEADER_ERRORS = 4     # wrong bits a frame header may have
ENVELOPE_BINS = 50    # of a block of a twentieth of a second: a millisecond each

# model -> (baud, the frame header as it is on the air)
FRAMES = {
    'RS41': (4800, '0000100001101101010100111000100001000100011010010100100000011111'),
}


class BitScope:
    """The wave and the bits of one channel, block after block."""

    def __init__(self, rate: int, model: str | None):
        self.baud, header = FRAMES.get(model or '', (0, ''))
        self.header = np.array([1.0 if c == '1' else -1.0 for c in header], dtype=np.float32)
        self.sps = rate / self.baud if self.baud else 0.0
        self.model = model
        self._last = 0j           # the sample before this block
        self._dc: float | None = None  # a signal off the tuned frequency sits off zero
        self._edge = 0.0          # where the next bit starts, in samples from the start of the block
        self._tail = np.zeros(0, dtype=np.float32)  # the last bits, for a header across two blocks
        smooth = max(2, round(rate / 9600))  # samples averaged before the wave is cut into bits: half a bit of an RS41
        self._kernel = np.ones(smooth, dtype=np.float32) / smooth

    def feed(self, iq: np.ndarray) -> bytes:
        if not len(iq):
            return b''
        x = np.concatenate((np.array([self._last], dtype=iq.dtype), iq))
        self._last = iq[-1]
        wave = np.angle(x[1:] * np.conj(x[:-1])).astype(np.float32)
        wave = np.convolve(wave, self._kernel, 'same')
        mean = float(wave.mean())
        # the first block gives it whole: a dongle 10 kHz off would give a second of wrong bits otherwise
        self._dc = mean if self._dc is None else self._dc + 0.1 * (mean - self._dc)
        wave -= self._dc
        shown = np.clip(wave[:WAVE] / WAVE_FULL * 127, -127, 127).astype(np.int8)
        bits = np.zeros(0, dtype=np.uint8)
        sync = -1
        if self.baud:
            bits, sync = self._cut(wave)
        return b'S\x01' + struct.pack('<HHHh', self.baud, len(shown), len(bits), sync) + shown.tobytes() + bits.tobytes()

    def _cut(self, wave: np.ndarray) -> tuple[np.ndarray, int]:
        n, sps = len(wave), self.sps
        high = wave > 0
        edges = np.nonzero(high[1:] != high[:-1])[0] + 1
        if len(edges):
            # where the edges fall inside a bit, as an angle: its mean is how far the clock is off
            phase = np.exp(2j * np.pi * ((edges - self._edge) % sps) / sps).mean()
            if abs(phase) > 0.1:  # noise has edges everywhere: nothing to follow
                self._edge += 0.2 * float(np.angle(phase)) / (2 * np.pi) * sps
        count = max(0, int(np.ceil((n - self._edge - sps / 2) / sps)))
        centres = (self._edge + sps / 2 + sps * np.arange(count)).astype(np.int64)
        centres = centres[(centres >= 0) & (centres < n)]
        bits = high[centres].astype(np.uint8)
        self._edge = self._edge + count * sps - n
        sync = -1
        if len(self.header):
            signed = np.concatenate((self._tail, bits.astype(np.float32) * 2 - 1))
            if len(signed) >= len(self.header):
                # either way up: which level is a one depends on the side the signal is looked at from
                match = np.abs(np.correlate(signed, self.header, 'valid'))
                hit = int(match.argmax())
                if match[hit] >= len(self.header) - 2 * HEADER_ERRORS:
                    sync = hit + len(self.header) - len(self._tail)
            self._tail = signed[-(len(self.header) - 1):]
        return bits, sync


def envelope(raw: bytes | bytearray) -> bytes:
    """The strength of the whole span over a block of the dongle's samples (uint8 I/Q), a millisecond a value."""
    v = np.frombuffer(raw, dtype=np.uint8).astype(np.float32) - 127.5
    power = v[0::2] ** 2 + v[1::2] ** 2
    per = len(power) // ENVELOPE_BINS
    if not per:
        return b''
    mean = power[:per * ENVELOPE_BINS].reshape(ENVELOPE_BINS, per).mean(axis=1) / (2 * 127.5 ** 2)
    levels = np.clip(-20 * np.log10(np.maximum(mean, 1e-12)), 0, 255).astype(np.uint8)  # half dB a step
    return b'S\x02' + struct.pack('<H', len(levels)) + levels.tobytes()


def _selftest_bits(rate: int, baud: int, header: str, at: int = 5000, off: int = 700) -> None:
    rng = np.random.default_rng(3)
    data = rng.integers(0, 2, 4800 * 3)
    data[at:at + 64] = [int(c) for c in header]
    # a 2-level FSK as a sonde sends it, a little off the tuned frequency, with noise, in blocks of 50 ms
    sps = rate / baud
    block = rate // 20
    symbols = data[(np.arange(int(len(data) * sps)) / sps).astype(int)] * 2.0 - 1
    for flip in (1, -1):
        phase = np.cumsum(2 * np.pi * (flip * 2400 * symbols + off) / rate)
        iq = (0.3 * np.exp(1j * phase) + 0.03 * (rng.standard_normal(len(phase)) + 1j * rng.standard_normal(len(phase)))).astype(np.complex64)
        scope = BitScope(rate, 'RS41')
        got, found = [], []
        for i in range(0, len(iq) - block + 1, block):
            message = scope.feed(iq[i:i + block])
            assert message[:2] == b'S\x01'
            b, n_wave, n_bits, sync = struct.unpack('<HHHh', message[2:10])
            assert (b, n_wave) == (4800, WAVE) and len(message) == 10 + n_wave + n_bits
            bits = np.frombuffer(message[10 + n_wave:], dtype=np.uint8)
            if sync >= 0:
                found.append(len(got) + sync)
            got.extend(bits.tolist())
        got = np.array(got)
        assert abs(len(got) - len(data)) <= 2, (len(got), len(data))
        # after the clock settled the bits are the ones sent (or all turned over), give or take one bit of delay
        want = data if flip == 1 else 1 - data
        best = max(float((got[2000 + s:12000 + s] == want[2000:12000]).mean()) for s in (-1, 0, 1))
        assert best > 0.999, best
        assert len(found) == 1 and abs(found[0] - (at + 64)) <= 1, found


def _selftest() -> None:
    baud, header = FRAMES['RS41']
    for rate in (64_000, 48_000):  # the Receiver's channel and the Sondes service's
        _selftest_bits(rate, baud, header)
    # a header that ends on the edge of a block, or a bit either side of it, is seen once and in its place;
    # a signal far off the tuned frequency is read from its first block on
    _selftest_bits(64_000, baud, header, at=4800 - 64, off=9000)
    _selftest_bits(64_000, baud, header, at=4800 - 63, off=-9000)
    _selftest_bits(48_000, baud, header, at=4800 - 65)
    rate = 64_000
    rng = np.random.default_rng(3)
    # noise: no header is seen
    scope = BitScope(rate, 'RS41')
    noise = (rng.standard_normal(64000) + 1j * rng.standard_normal(64000)).astype(np.complex64)
    syncs = [struct.unpack('<HHHh', scope.feed(noise[i:i + 3200])[2:10])[3] for i in range(0, 64000, 3200)]
    assert all(s == -1 for s in syncs), syncs
    assert BitScope(rate, 'DFM').feed(noise[:3200])[2:10] == struct.pack('<HHHh', 0, WAVE, 0, -1)
    # the span: silence is far down, a burst over a few milliseconds stands out there and only there
    quiet = np.full(2 * 51200, 127, dtype=np.uint8)
    quiet[::7] = 128
    loud = quiet.copy()
    loud[2 * 10240:2 * 12288] = 200
    levels = np.frombuffer(envelope(loud.tobytes())[4:], dtype=np.uint8)
    assert len(levels) == ENVELOPE_BINS and levels[10] < 20 and levels[11] < 20 and levels[5] > 80 and levels[30] > 80, levels
    print('sdr_scope: ok')


if __name__ == '__main__':
    _selftest()
