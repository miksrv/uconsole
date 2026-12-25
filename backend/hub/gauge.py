"""The hub's own battery charge, instead of the AXP221's.

The AXP221 percent (`capacity` in sysfs) stays at 100 for a long time: on 2026-12-15 the device
gave about 5 Wh (a fifth of the pack) over 80 minutes in a backpack and the chip still said 100.
Its coulomb counter (registers 0xE2/0xE3) can stand above the pack's capacity (0xE0/0xE1), and the
percent is capped at 100 until it falls below it (docs/notes/hub.md).

Here the charge is counted as energy: battery voltage x current, integrated over time, from a known
point. Known points:
- full: on AC, and the charger stopped (status Full) or charges under FULL_AMPS at the top voltage;
- the voltage curve: open-circuit voltage = measured voltage corrected by the current through
  PACK_OHMS, looked up in OCV_CURVE. It pulls the count toward itself slowly (it is noisy and
  depends on the load), faster near empty, where it matters for a clean shutdown. While the pack
  charges the voltage says little and is not used.

The count is saved now and then; after a gap (device off, hub stopped long) it starts again from the
voltage curve. Self-test: python -m hub.gauge
"""

import logging
import time
from pathlib import Path

from .config import STATE_DIR
from .state import read_json, write_json

STATE_FILE = STATE_DIR / 'gauge.json'

DESIGN_WH = 24.79          # 2 x 3350 mAh x 3.7 V, as the AXP is set up (energy_full_design)
PACK_OHMS = 0.10           # cells + holders + wiring, measured: 4.24 V at 0.70 A vs 4.18 V OCV
FULL_VOLTS = 4.15
FULL_AMPS = 0.12
CHARGE_EFFICIENCY = 0.97
RESEED_SECONDS = 600       # a longer gap: the count is no longer known
SAVE_SECONDS = 120
PULL_PER_HOUR = 0.3        # how fast the voltage curve corrects the count (share of the gap per hour)
PULL_PER_HOUR_LOW = 3.0    # below LOW_PERCENT by voltage
LOW_PERCENT = 15

# open-circuit voltage -> percent, a usual 18650 (NMC) curve
OCV_CURVE = (
    (3.00, 0), (3.30, 2), (3.45, 5), (3.55, 9), (3.62, 14), (3.67, 20), (3.71, 27), (3.74, 34),
    (3.77, 42), (3.80, 50), (3.84, 58), (3.88, 66), (3.93, 74), (3.98, 81), (4.04, 88), (4.10, 94),
    (4.15, 98), (4.19, 100),
)

log = logging.getLogger('hub.gauge')


def percent_from_ocv(volts: float) -> float:
    if volts <= OCV_CURVE[0][0]:
        return 0.0
    for (v0, p0), (v1, p1) in zip(OCV_CURVE, OCV_CURVE[1:]):
        if volts <= v1:
            return p0 + (p1 - p0) * (volts - v0) / (v1 - v0)
    return 100.0


def ocv(volts: float, amps: float) -> float:
    """Open-circuit voltage from a reading under load; amps > 0 while charging."""
    return volts - amps * PACK_OHMS


SWAPPED_PERCENT = 35  # a saved count this far from the voltage is of other cells


class Gauge:
    def __init__(self, capacity_wh: float = DESIGN_WH, state_file: Path | None = STATE_FILE):
        self.capacity_wh = capacity_wh
        self.state_file = state_file
        self.energy_wh: float | None = None
        self.t: float | None = None
        self.saved_at = 0.0
        self.source = ''   # what the count started from: full, voltage, saved
        self._load()
        self._unchecked = self.energy_wh is not None

    @property
    def percent(self) -> int | None:
        if self.energy_wh is None:
            return None
        return round(100 * self.energy_wh / self.capacity_wh)

    def update(self, volts: float, amps: float, status: str, ac: bool, now: float | None = None) -> int:
        """One reading: volts, amps (> 0 charging, < 0 discharging), the charger status."""
        now = time.time() if now is None else now
        cap = self.capacity_wh
        full = ac and (status in ('Full', 'Not charging') or (status == 'Charging' and volts >= FULL_VOLTS and 0 <= amps < FULL_AMPS))

        if self._unchecked:
            self._unchecked = False
            by_voltage = percent_from_ocv(ocv(volts, amps))
            if not ac and abs(by_voltage - self.percent) > SWAPPED_PERCENT:
                self.energy_wh = None  # other cells were put in while it was off
        if self.energy_wh is None or self.t is None or not 0 <= now - self.t <= RESEED_SECONDS:
            self.energy_wh = cap if full else cap * percent_from_ocv(ocv(volts, amps)) / 100
            self.source = 'full' if full else 'voltage'
            log.info('battery count starts at %d%% (%s)', self.percent, self.source)
        else:
            hours = (now - self.t) / 3600
            watts = volts * amps
            self.energy_wh += watts * hours * (CHARGE_EFFICIENCY if watts > 0 else 1)
            if full:
                if self.energy_wh < cap * 0.99:
                    log.info('battery full: count was %d%%', self.percent)
                self.energy_wh = cap
            elif amps <= 0.05:
                # discharging or resting: the voltage curve corrects the count
                by_voltage = cap * percent_from_ocv(ocv(volts, amps)) / 100
                rate = PULL_PER_HOUR_LOW if by_voltage < cap * LOW_PERCENT / 100 else PULL_PER_HOUR
                self.energy_wh += (by_voltage - self.energy_wh) * min(1.0, rate * hours)
            if status == 'Charging' and not full:
                self.energy_wh = min(self.energy_wh, cap * 0.99)  # 100 % only when the charger says so
            self.energy_wh = max(0.0, min(cap, self.energy_wh))
        self.t = now
        if now - self.saved_at >= SAVE_SECONDS:
            self.save()
        return self.percent

    def save(self) -> None:
        self.saved_at = self.t or time.time()
        if not self.state_file or self.energy_wh is None:
            return
        try:
            write_json(self.state_file, {'energyWh': round(self.energy_wh, 4), 't': self.t})
        except OSError as e:
            log.warning('cannot save the battery count: %s', e)

    def _load(self) -> None:
        if not self.state_file:
            return
        try:
            saved = read_json(self.state_file)
            self.energy_wh, self.t = float(saved['energyWh']), float(saved['t'])
            self.source = 'saved'
        except (ValueError, KeyError, TypeError):
            pass


def _selftest() -> None:
    assert percent_from_ocv(4.25) == 100 and percent_from_ocv(2.9) == 0
    assert 49 < percent_from_ocv(3.80) <= 50
    g = Gauge(state_file=None)
    t = 0.0
    assert g.update(4.20, 0.05, 'Charging', True, t) == 100  # starts full
    # the 2026-12-15 walk: 3.75 W for 80 minutes, voltage sagging under 0.9 A
    for i in range(80 * 6):
        t += 10
        volts = 4.10 - 0.20 * i / 480  # 100 % -> about 80 %, 0.1 V lower under load
        g.update(volts, -3.75 / volts, 'Discharging', False, t)
    assert 75 <= g.percent <= 82, g.percent
    # charging never shows 100 until the charger says so
    for _ in range(60 * 6):
        t += 10
        g.update(4.24, 1.2, 'Charging', True, t)
    assert g.percent == 99, g.percent
    g.update(4.20, 0.08, 'Charging', True, t + 10)
    assert g.percent == 100
    # a long gap starts again from the voltage
    assert 45 <= g.update(3.75, -0.5, 'Discharging', False, t + 7200) <= 50
    # near empty the voltage wins quickly over an optimistic count
    g.energy_wh = DESIGN_WH * 0.4
    t += 7200
    for _ in range(30 * 6):
        t += 10
        g.update(3.40, -1.0, 'Discharging', False, t)
    assert g.percent <= 12, g.percent
    # charged cells put in while it was off: the saved count is of the old ones
    g = Gauge(state_file=None)
    g.energy_wh, g.t, g._unchecked = DESIGN_WH * 0.05, 0.0, True
    assert g.update(4.05, -0.8, 'Discharging', False, 120) > 80
    print('gauge ok')


if __name__ == '__main__':
    _selftest()
