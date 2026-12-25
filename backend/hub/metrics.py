"""Resource history for the dashboard charts.

One sampler reads /proc and /sys every SAMPLE_SECONDS (no subprocesses). Two tiers are kept in
memory: 5 s samples for the last hour and 1 min averages for the last 24 hours. The minute tier is
saved when the hub stops and loaded when it starts, so a deploy does not wipe the day.

Battery: `battery` is the hub's own percent (`gauge.py`), `chip` the AXP221's, `voltage` under load,
`watts` signed (> 0 charging, < 0 discharging; samples before 2026-12-15 are unsigned).
"""

import asyncio
import logging
import time
from collections import deque
from pathlib import Path

from . import power
from .config import STATE_DIR
from .state import read_json, write_json

SAMPLE_SECONDS = 5
FINE_KEEP = 720      # 1 h of 5 s samples
COARSE_SECONDS = 60
COARSE_KEEP = 1440   # 24 h of 1 min averages
STATE_FILE = STATE_DIR / 'metrics.json'
SAVE_SECONDS = 3600  # and when the hub stops

THERMAL = Path('/sys/class/thermal/thermal_zone0/temp')

# name -> (tier, seconds per point); every range returns at most ~180 points
RANGES = {'15m': ('fine', 5), '1h': ('fine', 20), '6h': ('coarse', 120), '24h': ('coarse', 480)}
RANGE_SECONDS = {'15m': 900, '1h': 3600, '6h': 21600, '24h': 86400}
FIELDS = ('cpu', 'memory', 'temperature', 'watts', 'battery', 'chip', 'voltage', 'rx', 'tx')

log = logging.getLogger('hub.metrics')


def _int(path: Path) -> int | None:
    try:
        return int(path.read_text().strip())
    except (OSError, ValueError):
        return None


def _cpu_times() -> tuple[int, int]:
    fields = [int(x) for x in Path('/proc/stat').read_text().split('\n', 1)[0].split()[1:]]
    return fields[3] + fields[4], sum(fields)


def _memory_percent() -> float:
    info = {}
    for line in Path('/proc/meminfo').read_text().splitlines():
        key, value = line.split(':', 1)
        info[key] = int(value.split()[0])
    return round(100 * (1 - info['MemAvailable'] / info['MemTotal']), 1)


def _net_bytes() -> tuple[int, int]:
    """Received and sent bytes over every interface but lo."""
    rx = tx = 0
    for line in Path('/proc/net/dev').read_text().splitlines()[2:]:
        name, data = line.split(':', 1)
        if name.strip() == 'lo':
            continue
        cols = data.split()
        rx += int(cols[0])
        tx += int(cols[8])
    return rx, tx


def _mean(values: list) -> float | None:
    known = [v for v in values if v is not None]
    return round(sum(known) / len(known), 2) if known else None


class Metrics:
    def __init__(self):
        self.fine: deque[dict] = deque(maxlen=FINE_KEEP)
        self.coarse: deque[dict] = deque(maxlen=COARSE_KEEP)
        self.latest: dict = {}
        self._cpu: tuple[int, int] | None = None
        self._net: tuple[float, int, int] | None = None
        self._minute: list[dict] = []

    def sample(self) -> dict:
        now = time.time()
        idle, total = _cpu_times()
        cpu = None
        if self._cpu and total > self._cpu[1]:
            cpu = round(100 * (1 - (idle - self._cpu[0]) / (total - self._cpu[1])), 1)
        self._cpu = (idle, total)

        rx, tx = _net_bytes()
        rx_rate = tx_rate = None
        if self._net and now > self._net[0]:
            elapsed = now - self._net[0]
            # a counter that went back (interface re-created) gives no rate for this sample
            if rx >= self._net[1] and tx >= self._net[2]:
                rx_rate, tx_rate = round((rx - self._net[1]) / elapsed), round((tx - self._net[2]) / elapsed)
        self._net = (now, rx, tx)

        # the power monitor's last sample (10 s): no second read of the battery's sysfs files here
        temp, battery = _int(THERMAL), power.monitor.last or power.reading()
        point = {
            't': round(now),
            'cpu': cpu,
            'memory': _memory_percent(),
            'temperature': round(temp / 1000, 1) if temp is not None else None,
            'watts': round(battery['watts'], 2) if battery else None,
            'battery': power.monitor.percent if battery else None,
            'chip': battery['chip'] if battery else None,
            'voltage': round(battery['volts'], 3) if battery else None,
            'rx': rx_rate,
            'tx': tx_rate,
        }
        self.latest = point
        self.fine.append(point)
        self._minute.append(point)
        if len(self._minute) >= COARSE_SECONDS // SAMPLE_SECONDS:
            self.coarse.append({'t': point['t'], **{f: _mean([p.get(f) for p in self._minute]) for f in FIELDS}})
            self._minute = []
        return point

    async def run(self):
        self.load()
        saved = time.monotonic()
        try:
            while True:
                try:
                    self.sample()
                except Exception:
                    log.exception('metrics sample failed')
                if time.monotonic() - saved >= SAVE_SECONDS:
                    saved = time.monotonic()
                    await asyncio.to_thread(self.save)  # a power cut loses an hour of the charts, not a day
                await asyncio.sleep(SAMPLE_SECONDS)
        finally:
            self.save()

    def history(self, name: str) -> dict:
        """Columns of equal length: t plus one list per field. Buckets are aligned to the clock."""
        tier, step = RANGES[name]
        since = time.time() - RANGE_SECONDS[name]
        buckets: dict[int, list[dict]] = {}
        for point in list(self.fine if tier == 'fine' else self.coarse):  # a copy: the sampler appends meanwhile
            if point['t'] >= since:
                buckets.setdefault(point['t'] // step, []).append(point)
        keys = sorted(buckets)
        columns = {'t': [k * step for k in keys]}
        for field in FIELDS:
            columns[field] = [_mean([p.get(field) for p in buckets[k]]) for k in keys]
        return {'range': name, 'step': step, 'seconds': RANGE_SECONDS[name], **columns}

    def save(self) -> None:
        try:
            # both tiers: a hub restart (a deploy) must not empty the 15 min and 1 h charts
            write_json(STATE_FILE, {'coarse': list(self.coarse), 'fine': list(self.fine)})
        except OSError as e:
            log.warning('cannot save metrics: %s', e)

    def load(self) -> None:
        saved = read_json(STATE_FILE)
        if saved is None:
            return
        if isinstance(saved, list):  # the file of an older hub: the minute tier only
            saved = {'coarse': saved}
        now = time.time()
        for tier, name, keep in ((self.coarse, 'coarse', COARSE_KEEP * COARSE_SECONDS), (self.fine, 'fine', FINE_KEEP * SAMPLE_SECONDS)):
            points = saved.get(name) if isinstance(saved, dict) else None
            if isinstance(points, list):
                tier.extend(p for p in points if isinstance(p, dict) and now - keep <= p.get('t', 0) <= now)


metrics = Metrics()
