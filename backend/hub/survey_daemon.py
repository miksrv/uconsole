"""Radio survey daemon: steps the dongle over the targets and measures each (see hub/survey.py).

Started by the hub while a track records with "Radio survey" chosen (service `survey`,
`uses = ["rtlsdr"]`: it holds the dongle like ADS-B or Sensors). The only writer of survey.db.

One rtl_tcp for the whole run, one connection, the frequency changed on it (command 0x01): the same
rules as the Receiver (hub/sdr_daemon.py), whose rtl_tcp helpers are used here. After a retune the
samples already on their way (and the tuner settling) are thrown away, then MEASURE_SECONDS are taken.

Run: python -m hub.survey_daemon            the service
     python -m hub.survey_daemon --probe    one round, printed (the dongle must be free)
"""

import logging
import signal
import socket
import struct
import subprocess
import sys
import threading
import time

import numpy as np

from . import survey
from .sdr_daemon import RTL_TCP, _recv_exact, _rtl_log, _stop_rtl
from .sdr_dsp import to_complex
from .state import write_json

RTL_PORT = 14424           # the Receiver's rtl_tcp is on 14423
RATE = survey.SAMPLE_RATE
FFT = 2048                 # 1 kHz a bin
SETTLE_SECONDS = 0.06      # thrown away after a retune
MEASURE_SECONDS = 0.08
SPECTRUM_POINTS = 64       # the coarse spectrum kept with each row
BUSY_DB = 6                # a bin this far above the noise counts as occupied

log = logging.getLogger('survey')

_WINDOW = np.hanning(FFT).astype(np.float32)
_WINDOW_GAIN = float(_WINDOW.sum())
_FREQS = np.fft.fftshift(np.fft.fftfreq(FFT, 1 / RATE))


def plan(targets: list[dict]) -> list[tuple[int, int]]:
    """(target index, centre Hz) of every step of a round."""
    result = []
    for i, t in enumerate(targets):
        width = t['to'] - t['from']
        n = survey.steps(t)
        if n == 1:
            # a narrow target sits a little off the centre: the dongle draws a spike in the very middle
            offset = 300_000 if width < 400_000 else 0
            result.append((i, (t['from'] + t['to']) // 2 + offset))
        else:
            # the steps are spread evenly and overlap a little
            for k in range(n):
                result.append((i, int(t['from'] + (k + 0.5) * width / n)))
    return result


def power_db(raw: bytearray) -> np.ndarray:
    """Mean power of every FFT bin over the block, dB below the dongle's full scale, lowest frequency first."""
    iq = to_complex(raw)
    frames = len(iq) // FFT
    data = iq[:frames * FFT].reshape(frames, FFT) * _WINDOW
    spec = np.fft.fft(data, axis=1)
    power = (spec.real ** 2 + spec.imag ** 2).mean(axis=0) / (_WINDOW_GAIN ** 2)
    power = np.fft.fftshift(power)
    # the spike in the middle (the dongle's own): the bins around it take its place
    mid = FFT // 2
    power[mid - 2:mid + 3] = np.median(np.concatenate([power[mid - 12:mid - 2], power[mid + 3:mid + 13]]))
    return 10 * np.log10(np.maximum(power, 1e-14))


class Target:
    """What was measured of one target since the last row."""

    def __init__(self, spec: dict):
        self.spec = spec
        self.edges = np.linspace(spec['from'], spec['to'], min(SPECTRUM_POINTS, max(1, (spec['to'] - spec['from']) // 1000)) + 1)
        self.reset()

    def reset(self) -> None:
        self.passes = 0
        self.noise: list[float] = []
        self.level: list[float] = []
        self.busy: list[float] = []
        self.peak = -200.0
        self.peak_hz = 0
        self.spectrum = np.full(len(self.edges) - 1, -200.0)
        self._bins: list[np.ndarray] = []   # the bins of the round being taken

    def add_step(self, center: int, db: np.ndarray) -> None:
        freqs = _FREQS + center
        inside = (freqs >= self.spec['from']) & (freqs <= self.spec['to']) & (np.abs(_FREQS) <= survey.SPAN_HZ / 2 + 1000)
        if not inside.any():
            return
        bins = db[inside]
        self._bins.append(bins)
        top = int(bins.argmax())
        if bins[top] > self.peak:
            self.peak, self.peak_hz = float(bins[top]), int(freqs[inside][top])
        # the coarse spectrum holds the strongest value seen in each of its points
        index = np.clip(np.searchsorted(self.edges, freqs[inside], side='right') - 1, 0, len(self.spectrum) - 1)
        np.maximum.at(self.spectrum, index, bins)
        # the noise of a narrow target is that of the whole step around it: the target itself may be one signal
        self._around = db[np.abs(_FREQS) <= survey.SPAN_HZ / 2]

    def end_round(self) -> None:
        if not self._bins:
            return
        bins = np.concatenate(self._bins)
        self._bins = []
        wide = self.spec['to'] - self.spec['from'] >= 400_000
        noise = float(np.percentile(bins if wide else self._around, 25))
        self.noise.append(noise)
        self.level.append(float(10 * np.log10(np.mean(10 ** (bins / 10)))))
        self.busy.append(float((bins > noise + BUSY_DB).mean()))
        self.passes += 1

    def row(self) -> dict | None:
        if not self.passes:
            return None
        noise = sum(self.noise) / len(self.noise)
        return {
            'n': self.passes,
            'noise': round(noise, 1),                       # the floor, per 1 kHz
            'peak': round(self.peak, 1),                    # the strongest bin seen
            'peakHz': self.peak_hz,
            'snr': round(self.peak - noise, 1),
            'level': round(sum(self.level) / len(self.level), 1),   # mean power over the target
            'busy': round(sum(self.busy) / len(self.busy), 3),      # share of the target above the noise
            'spectrum': [round(float(v)) for v in self.spectrum],
        }


class Survey:
    def __init__(self, settings: dict, store: bool = True):
        self.settings = settings
        self.targets = [Target(t) for t in settings['targets']]
        self.plan = plan(settings['targets'])
        self.stopping = False
        self.db = survey.connect() if store else None
        self.since = time.time()
        self.rows = 0
        self.round_seconds = 0.0
        self.last: dict[str, dict] = {}
        self.error: str | None = None

    def write_status(self) -> None:
        write_json(survey.STATUS_FILE, {
            'since': self.since, 'heartbeat': time.time(), 'rows': self.rows, 'round': round(self.round_seconds, 2),
            'gain': self.settings['gain'], 'error': self.error,
            'targets': [{**t.spec, **{k: v for k, v in self.last.get(t.spec['name'], {}).items() if k != 'spectrum'}}
                        for t in self.targets],
        })

    def flush(self) -> None:
        now = time.time()
        for t in self.targets:
            row = t.row()
            t.reset()
            if row is None:
                continue
            self.last[t.spec['name']] = row
            if self.db:
                self.db.execute('INSERT INTO samples VALUES (?, ?, ?, ?, ?)',
                                (now, t.spec['name'], t.spec['from'], t.spec['to'], survey.dumps(row)))
                self.rows += 1
        if self.db:
            self.write_status()

    def run(self, rounds: int | None = None) -> None:
        """Until stopped (or for `rounds` rounds). Raises RuntimeError / OSError when the dongle does not stream."""
        first = self.plan[0][1]
        rtl = subprocess.Popen([RTL_TCP, '-a', '127.0.0.1', '-p', str(RTL_PORT), '-f', str(first), '-s', str(RATE)],
                               stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True)
        threading.Thread(target=_rtl_log, args=(rtl,), daemon=True).start()
        conn = None
        try:
            deadline = time.monotonic() + 10
            while conn is None:
                if rtl.poll() is not None or time.monotonic() > deadline:
                    raise RuntimeError('The SDR dongle does not answer: unplugged, or used by another program')
                try:
                    conn = socket.create_connection(('127.0.0.1', RTL_PORT), timeout=5)
                except OSError:
                    time.sleep(0.2)
            conn.settimeout(5)
            _recv_exact(conn, bytearray(12))  # "RTL0", tuner type, gain count
            conn.sendall(struct.pack('>BI', 0x03, 1) + struct.pack('>BI', 0x04, int(round(self.settings['gain'] * 10))))
            settle = bytearray(2 * int(RATE * SETTLE_SECONDS))
            block = bytearray(2 * FFT * int(RATE * MEASURE_SECONDS / FFT))
            _recv_exact(conn, bytearray(2 * RATE // 2))  # the first half second: the tuner and the gain settle
            written = time.monotonic()
            done = 0
            while not self.stopping and (rounds is None or done < rounds):
                started = time.monotonic()
                for index, center in self.plan:
                    if self.stopping:
                        break
                    conn.sendall(struct.pack('>BI', 0x01, center))
                    _recv_exact(conn, settle)
                    _recv_exact(conn, block)
                    self.targets[index].add_step(center, power_db(block))
                for t in self.targets:
                    t.end_round()
                done += 1
                self.round_seconds = time.monotonic() - started
                if time.monotonic() - written >= survey.WRITE_SECONDS or rounds is not None and done == rounds:
                    written = time.monotonic()
                    self.flush()
        finally:
            if conn:
                conn.close()
            _stop_rtl(rtl)


def probe() -> None:
    settings = survey.settings()
    if not settings['targets']:
        settings['targets'] = survey.clean_targets([{k: p[k] for k in ('name', 'from', 'to')} for p in survey.PRESETS])
    job = Survey(settings, store=False)
    job.run(rounds=3)
    print(f"round {job.round_seconds:.2f} s, {len(job.plan)} steps, estimate {survey.round_seconds(settings['targets'])} s, gain {settings['gain']} dB")
    for name, row in job.last.items():
        print(f"{name:16} noise {row['noise']:6.1f}  peak {row['peak']:6.1f} at {row['peakHz'] / 1e6:9.3f} MHz  "
              f"snr {row['snr']:5.1f}  level {row['level']:6.1f}  busy {row['busy'] * 100:5.1f} %")


def main() -> None:
    logging.basicConfig(level=logging.INFO, format='%(levelname)s %(name)s: %(message)s')
    if '--probe' in sys.argv:
        probe()
        return
    settings = survey.settings()
    job = Survey(settings)

    def stop(*_):
        job.stopping = True

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    if not settings['targets']:
        # nothing to measure: stay up (the hub started it), say why
        job.error = 'No targets chosen in the track settings'
        log.warning('%s', job.error)
        while not job.stopping:
            job.write_status()
            time.sleep(5)
        return
    log.info('survey of %d targets, %d steps a round, gain %s dB', len(settings['targets']), len(job.plan), settings['gain'])
    job.write_status()
    try:
        job.run()
    except (OSError, RuntimeError) as e:
        if job.stopping:
            # systemd signals rtl_tcp together with this process: its stream ends under us, as asked
            survey.STATUS_FILE.unlink(missing_ok=True)
            return
        job.error = str(e) if isinstance(e, RuntimeError) else f'No samples from the dongle: {e}'
        log.warning('%s', job.error)
        job.write_status()
        raise SystemExit(1)  # systemd starts it again (Restart=on-failure)
    survey.STATUS_FILE.unlink(missing_ok=True)


if __name__ == '__main__':
    main()
