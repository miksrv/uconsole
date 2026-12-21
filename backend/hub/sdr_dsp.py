"""Receiver DSP for the hub's SDR page: raw IQ from the dongle in, a waterfall row and audio out.

numpy only (no scipy). Everything works on blocks of BLOCK_SECONDS and keeps its filter state
between blocks, so the output is continuous.

Chain:
  u8 IQ -> complex -> stage 1: shift to the tuned frequency + decimate (one polyphase FIR)
    narrow modes (NFM, AM, USB, LSB): -> 64 kHz -> channel filter, / 2 -> 32 kHz -> demodulator
    WFM:                              -> 256 kHz -> FM discriminator -> / 8 -> 32 kHz, de-emphasis
  audio: 32 kHz mono, int16.

Self-test and speed on this machine: python -m hub.sdr_dsp
"""

import math

import numpy as np
from numpy.lib.stride_tricks import sliding_window_view

from .sdr_config import AUDIO_RATE, DB_FLOOR, DB_STEP, MODES, SAMPLE_RATES, WATERFALL_BINS, WFM_RATE  # noqa: F401

NARROW_RATE = 64000
BLOCK_SECONDS = 0.05

FFT_SIZE = 2048


_U8 = ((np.arange(256) - 127.5) / 127.5).astype(np.float32)


def to_complex(raw: bytes | bytearray | memoryview) -> np.ndarray:
    """Interleaved unsigned 8-bit I/Q (what RTL dongles send) -> complex64 in -1..1."""
    return _U8.take(np.frombuffer(raw, dtype=np.uint8)).view(np.complex64)


def lowpass(taps: int, cutoff: float) -> np.ndarray:
    """Windowed-sinc low-pass. `cutoff` is the -6 dB point as a part of the sample rate (0..0.5)."""
    n = np.arange(taps) - (taps - 1) / 2
    h = 2 * cutoff * np.sinc(2 * cutoff * n) * np.hamming(taps)
    return h / h.sum()


def bandpass(taps: int, low: float, high: float) -> np.ndarray:
    """Complex band-pass from `low` to `high` (parts of the sample rate, may be negative)."""
    n = np.arange(taps) - (taps - 1) / 2
    return lowpass(taps, (high - low) / 2) * np.exp(2j * np.pi * (high + low) / 2 * n)


class Decimator:
    """FIR filter and decimation by `factor` in one pass, state kept between blocks.

    The filter runs only for the samples that are kept. With a large factor the input is cut into
    rows of `factor` samples and the output is a few rows x taps products (BLAS), about
    taps / factor multiplications per input sample.

    `shift` (part of the input sample rate) moves that frequency to zero first. It is folded into
    the taps, so the oscillator runs at the output rate, not the input rate.
    """

    def __init__(self, taps: np.ndarray, factor: int, shift: float = 0.0, real: bool = False):
        self.factor = factor
        self.real = real
        dtype = np.float32 if real else np.complex64
        length = -(-len(taps) // factor) * factor
        h = np.zeros(length, dtype=np.complex128)
        h[:len(taps)] = taps
        if shift:
            h = h * np.exp(2j * np.pi * shift * np.arange(length))
        # time-reversed, so that out[m] = sum(reversed[i] * buffer[m * factor + i])
        self.taps = np.ascontiguousarray(h[::-1].real if real else h[::-1], dtype=dtype)
        self.rows = length // factor
        self.history = np.zeros(length - factor, dtype=dtype)
        self.step = -2 * np.pi * shift * factor  # oscillator phase per output sample
        self.phase = 0.0

    def process(self, x: np.ndarray) -> np.ndarray:
        buffer = np.concatenate((self.history, x))
        self.history = buffer[len(buffer) - len(self.history):]
        count = len(x) // self.factor
        if self.rows > 16:
            # long filter, small factor: one product over overlapping windows beats many short ones
            out = sliding_window_view(buffer, len(self.taps))[::self.factor] @ self.taps
        else:
            frames = buffer.reshape(-1, self.factor)
            taps = self.taps.reshape(self.rows, self.factor)
            out = frames[:count] @ taps[0]
            for k in range(1, self.rows):
                out += frames[k:k + count] @ taps[k]
        if self.step:
            out = out * np.exp(1j * (self.phase + self.step * np.arange(count))).astype(np.complex64)
            self.phase = math.fmod(self.phase + self.step * count, 2 * np.pi)
        return out


class Smooth:
    """A value that follows its target from block to block; inside a block it moves in a straight line."""

    def __init__(self, value: float = 0.0):
        self.value = value

    def ramp(self, target: float, count: int, rate: float) -> np.ndarray:
        new = self.value + (target - self.value) * rate
        out = np.linspace(self.value, new, count, endpoint=False, dtype=np.float32)
        self.value = new
        return out


def _deemphasis(seconds: float) -> np.ndarray:
    """One-pole low-pass (time constant in seconds at the audio rate) as a short FIR."""
    a = 1 - math.exp(-1 / (AUDIO_RATE * seconds))
    n = np.arange(int(AUDIO_RATE * seconds * 6) + 1)
    h = a * (1 - a) ** n
    return h / h.sum()


class Channel:
    """One tuned frequency inside the received span: IQ blocks in, audio blocks out."""

    def __init__(self, sample_rate: int, offset: float, mode: str, bw: int):
        self.mode = mode
        self.level = -120.0  # dBFS in the passband, the S-meter
        self.prev = np.complex64(0)
        if mode == 'wfm':
            factor = sample_rate // WFM_RATE
            # at 256 kHz the whole span is the channel
            taps = lowpass(12 * factor + 1 if factor > 1 else 33, 115000 / sample_rate)
            self.stage1 = Decimator(taps, factor, offset / sample_rate)
            self.stage2 = None
            self.audio = Decimator(lowpass(128, 13500 / WFM_RATE), WFM_RATE // AUDIO_RATE, real=True)
            self.post = _deemphasis(75e-6)
            self.gain = WFM_RATE / (2 * np.pi * 75000)
        else:
            factor = sample_rate // NARROW_RATE
            self.stage1 = Decimator(lowpass(8 * factor, 20000 / sample_rate), factor, offset / sample_rate)
            if mode == 'usb':
                low, high, taps = 100, 100 + bw, 385
            elif mode == 'lsb':
                low, high, taps = -100 - bw, -100, 385
            else:
                low, high, taps = -bw / 2, bw / 2, 129
            self.stage2 = Decimator(bandpass(taps, low / NARROW_RATE, high / NARROW_RATE), NARROW_RATE // AUDIO_RATE)
            self.gain = AUDIO_RATE / (2 * np.pi * 5000)  # NFM: +-5 kHz deviation is full scale
            if mode == 'nfm':
                # speech band, without sub-audible tones, and a mild de-emphasis
                speech = bandpass(129, 250 / AUDIO_RATE, 3500 / AUDIO_RATE).real * 2
                self.post = np.convolve(speech, _deemphasis(300e-6))
            elif mode == 'am':
                self.post = lowpass(65, min(bw / 2, 6000) / AUDIO_RATE)
            else:
                self.post = None
        self.post_history = np.zeros(len(self.post) - 1, dtype=np.float32) if self.post is not None else None
        self.carrier = Smooth(0.0)  # AM carrier level
        self.agc = Smooth(1.0)  # SSB gain

    def process(self, iq: np.ndarray) -> np.ndarray:
        x = self.stage1.process(iq)
        if self.stage2:
            x = self.stage2.process(x)
        power = float(np.mean(x.real ** 2 + x.imag ** 2))
        self.level = 10 * math.log10(power) if power > 1e-12 else -120.0

        if self.mode in ('nfm', 'wfm'):
            shifted = np.concatenate(([self.prev], x[:-1]))
            self.prev = x[-1]
            audio = np.angle(x * np.conj(shifted)).astype(np.float32) * np.float32(self.gain)
            if self.mode == 'wfm':
                audio = self.audio.process(audio)
        elif self.mode == 'am':
            envelope = np.abs(x)
            mean = float(envelope.mean())
            if self.carrier.value == 0.0:
                self.carrier.value = mean
            carrier = self.carrier.ramp(mean, len(envelope), 0.5)
            audio = (envelope - carrier) / np.maximum(carrier, 1e-6)
        else:  # usb, lsb: the filter kept one sideband, the tuned frequency is at zero
            audio = x.real.astype(np.float32)
            peak = float(np.abs(audio).max())
            target = 0.3 / max(peak, 1e-5)
            # fast down when a strong signal arrives, slow up after it
            audio = audio * self.agc.ramp(min(target, 1e4), len(audio), 0.8 if target < self.agc.value else 0.05)

        if self.post is not None:
            buffer = np.concatenate((self.post_history, audio.astype(np.float32)))
            self.post_history = buffer[len(buffer) - len(self.post_history):]
            audio = np.convolve(buffer, self.post, 'valid')
        return audio


def to_pcm(audio: np.ndarray, volume: float = 0.7) -> bytes:
    return (np.clip(audio * volume, -1, 1) * 32767).astype('<i2').tobytes()


_WINDOW = np.hanning(FFT_SIZE).astype(np.float32)
_WINDOW_GAIN = float(_WINDOW.sum())


def spectrum(iq: np.ndarray, frames: int = 4) -> np.ndarray:
    """Power spectrum of a block: WATERFALL_BINS bytes, lowest frequency first (see DB_FLOOR, DB_STEP)."""
    frames = max(1, min(frames, len(iq) // FFT_SIZE))
    # frames spread evenly over the block
    step = (len(iq) - FFT_SIZE) // max(frames - 1, 1) if frames > 1 else 0
    data = np.stack([iq[i * step:i * step + FFT_SIZE] for i in range(frames)]) * _WINDOW
    spec = np.fft.fft(data, axis=1)
    power = (spec.real ** 2 + spec.imag ** 2).mean(axis=0) / (_WINDOW_GAIN ** 2)
    power = np.fft.fftshift(power).reshape(WATERFALL_BINS, FFT_SIZE // WATERFALL_BINS).max(axis=1)
    db = 10 * np.log10(np.maximum(power, 1e-13))
    return np.clip((db - DB_FLOOR) / DB_STEP, 0, 255).astype(np.uint8)


# Self-test ---------------------------------------------------------------------------------

def _synth(sample_rate: int, seconds: float, offset: float, mode: str, tone: float = 1000.0) -> bytes:
    """A test signal as the dongle would send it: a carrier at `offset` modulated with a tone, plus noise."""
    t = np.arange(int(sample_rate * seconds)) / sample_rate
    message = np.sin(2 * np.pi * tone * t)
    if mode in ('nfm', 'wfm'):
        deviation = 3000 if mode == 'nfm' else 50000
        signal = np.exp(1j * (2 * np.pi * offset * t - deviation / tone * np.cos(2 * np.pi * tone * t)))
    elif mode == 'am':
        signal = (1 + 0.5 * message) * np.exp(2j * np.pi * offset * t)
    else:
        sign = 1 if mode == 'usb' else -1
        signal = np.exp(2j * np.pi * (offset + sign * tone) * t)
    rng = np.random.default_rng(1)
    signal = 0.3 * signal + 0.01 * (rng.standard_normal(len(t)) + 1j * rng.standard_normal(len(t)))
    iq = np.empty(2 * len(t), dtype=np.float64)
    iq[0::2], iq[1::2] = signal.real, signal.imag
    return np.clip(np.round(iq * 127.5 + 127.5), 0, 255).astype(np.uint8).tobytes()


def _selftest() -> bool:
    import time

    ok = True
    for sample_rate in SAMPLE_RATES:
        block = int(sample_rate * BLOCK_SECONDS)
        for mode in MODES:
            offset = 0.0 if sample_rate == WFM_RATE and mode == 'wfm' else sample_rate / 8 + 1234
            raw = _synth(sample_rate, 2.0, offset, mode)
            channel = Channel(sample_rate, offset, mode, MODES[mode]['bw'])
            out = []
            spent = 0.0
            for start in range(0, len(raw), 2 * block):
                chunk = raw[start:start + 2 * block]
                started = time.perf_counter()
                iq = to_complex(chunk)
                row = spectrum(iq)
                out.append(channel.process(iq))
                to_pcm(out[-1])
                spent += time.perf_counter() - started
            audio = np.concatenate(out)[AUDIO_RATE // 2:]  # after the filters settle
            # the tone must come out at 1 kHz and stand well above everything else
            spec = np.abs(np.fft.rfft(audio * np.hanning(len(audio))))
            peak = int(spec.argmax())
            found = peak * AUDIO_RATE / len(audio)
            rest = np.delete(spec, range(max(peak - 8, 0), peak + 9))
            snr = 20 * math.log10(spec[peak] / max(rest.max(), 1e-12))
            # and the strongest waterfall bin must be where the signal is
            seen = (int(row.argmax()) / WATERFALL_BINS - 0.5) * sample_rate
            good = (len(audio) == int(1.5 * AUDIO_RATE) and abs(found - 1000) < 5 and snr > 25
                    and abs(seen - offset) <= (80000 if mode == 'wfm' else 5000))
            ok &= good
            print(f'{sample_rate / 1e6:5.3f} Msps {mode:4s} tone {found:7.1f} Hz, {snr:5.1f} dB above the rest, '
                  f'level {channel.level:6.1f} dBFS, peak {float(np.abs(audio).max()):.2f}, '
                  f'CPU {spent / 2.0 * 100:5.1f} % of one core  {"ok" if good else "FAILED"}')
    return ok


if __name__ == '__main__':
    raise SystemExit(0 if _selftest() else 1)
