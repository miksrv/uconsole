"""Does the SDR dongle hear anything? A probe for the Health card.

Seen on 2026-12-16: the dongle "wedged". It stayed on USB, opened, reported its tuner and streamed samples,
but they were silence: RMS 1.25 around the middle (bytes 124..135) at any gain on any frequency. Every
service started without an error and received nothing (NOAA even read "clear": silence looks like a
quieted carrier). A reboot did not help, only a full shutdown and power on.

The probe: two short `rtl_sdr` captures (a quarter of a second each) on one quiet frequency, at the lowest and at the highest tuner gain.
A live tuner's own noise grows with the gain (measured alive, indoors: 0.46 -> 21.5 at 300 MHz, 0.45 -> 6.2
at 433 MHz); a wedged one gives the same figure at both. It needs the dongle for about 4 s, so the hub runs
it only when no service or desktop app uses it (an armed NOAA is paused for it, rarely).
The result is in RAM (`/run/uconsole-hub/dongle.json`): a cold start clears it, and a cold start is the cure.

`python -m hub.dongle` probes and prints (the dongle must be free).
"""

import asyncio
import logging
import signal
import time

from .config import RUN_DIR
from .state import fresh, write_json

log = logging.getLogger('dongle')

FILE = RUN_DIR / 'dongle.json'
RTL_SDR = '/usr/bin/rtl_sdr'  # the rtl-sdr package, like alerts.rtl_tool
FREQUENCY = 300_000_000       # no broadcast there; any signal only helps
RATE = 1_024_000
SAMPLES = 262_144
GAIN_LOW, GAIN_HIGH = 0.9, 49.6   # dB, the ends of the R820T's list
ALIVE_RATIO = 2.0   # noise at the high gain / at the low gain: alive from here
DEAF_RATIO = 1.3    # the same at both gains: nothing comes from the tuner


class Busy(Exception):
    """Something else holds the dongle: no verdict."""


def rms(data: bytes) -> float:
    """Spread of the samples around their middle, in ADC steps (I and Q bytes alike)."""
    if not data:
        return 0.0
    mean = sum(data) / len(data)
    return (sum((b - mean) ** 2 for b in data) / len(data)) ** 0.5


def verdict(low: float, high: float) -> str:
    """'ok', 'deaf' or 'unknown' from the noise at the two gains."""
    if low <= 0 or high <= 0:
        return 'unknown'
    ratio = high / low
    return 'ok' if ratio >= ALIVE_RATIO else 'deaf' if ratio < DEAF_RATIO else 'unknown'


async def leave(proc: asyncio.subprocess.Process, tries: int = 10) -> bool:
    """Wait for an rtl tool that was told to stop, telling it again. False: it hangs and is left alone, as a
    SIGKILL can wedge the dongle."""
    for _ in range(tries):
        try:
            await asyncio.wait_for(proc.wait(), 2)
            return True
        except TimeoutError:
            if proc.returncode is None:
                proc.send_signal(signal.SIGTERM)
    log.warning('an rtl tool (pid %s) does not exit', proc.pid)
    return False


async def _capture(gain: float) -> float:
    # this rtl_sdr ignores -n when it writes to a pipe (measured 2026-12-16: it never stops), so the samples are
    # counted here and it is stopped with SIGINT. Never SIGKILL a tool that streams from the dongle.
    proc = await asyncio.create_subprocess_exec(
        RTL_SDR, '-f', str(FREQUENCY), '-s', str(RATE), '-g', str(gain), '-',
        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
    out = b''
    try:
        out = await asyncio.wait_for(proc.stdout.readexactly(2 * SAMPLES), 8)
    except asyncio.IncompleteReadError as e:
        out = e.partial  # it left by itself: the dongle is taken or gone
    except TimeoutError:
        pass
    if proc.returncode is None:
        proc.send_signal(signal.SIGINT)
    try:
        _rest, err = await asyncio.wait_for(proc.communicate(), 5)
    except TimeoutError:
        if not await leave(proc):
            raise Busy('the tool that reads the dongle does not stop')
        err = b''
    if len(out) < 2 * SAMPLES:
        text = err.decode(errors='replace')
        raise Busy('in use' if 'usb_claim_interface' in text else (text.strip().splitlines() or ['no samples'])[-1])
    data = out[len(out) // 2:]  # the first part holds the tuner settling
    return await asyncio.to_thread(rms, data)


async def probe() -> dict:
    """Measure and remember. Raises Busy (nothing is written) when the dongle could not be read."""
    low = await _capture(GAIN_LOW)
    high = await _capture(GAIN_HIGH)
    result = {'time': time.time(), 'state': verdict(low, high), 'low': round(low, 2), 'high': round(high, 2)}
    write_json(FILE, result)
    return result


def last() -> dict | None:
    """The last probe of this power-on, or None."""
    data = fresh(FILE)
    return data if isinstance(data, dict) and 'state' in data else None


if __name__ == '__main__':
    # what the wedged dongle gave on 2026-12-16, and a live one
    assert verdict(1.25, 1.26) == 'deaf' and verdict(0.46, 21.53) == 'ok' and verdict(0.45, 6.24) == 'ok'
    assert verdict(0.44, 0.79) == 'unknown' and verdict(0, 3) == 'unknown'
    assert abs(rms(bytes([126, 128] * 100)) - 1.0) < 1e-9
    try:
        print(asyncio.run(probe()))
    except Busy as e:
        print('no verdict:', e)
