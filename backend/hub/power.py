"""Battery estimate, power saver and low-battery shutdown.

- Charge: the hub's own count (`gauge.py`), not the AXP221 percent, which stays at 100 for hours.
  Time left: counted energy / smoothed battery power.
- Power saver: CPU governor powersave (uconsole-powersave.service, root oneshot), Bluetooth off,
  screen off. Turning it off restores what was on before.
- Low battery: warn at WARN_PERCENT or under WARN_VOLTS; at SHUTDOWN_PERCENT or under
  SHUTDOWN_VOLTS while discharging (two readings in a row) the hub powers the device off cleanly,
  so the SD card is not cut mid-write. The voltage limit does not depend on any percent: the AXP
  itself cuts the power at 3.3 V (V_OFF, register 0x31), without a clean shutdown.
"""

import asyncio
import logging
from pathlib import Path

from . import cache, display, journal, proc
from .config import STATE_DIR
from .state import read_json, write_json
from .gauge import Gauge

BATTERY = Path('/sys/class/power_supply/axp20x-battery')
AC = Path('/sys/class/power_supply/axp22x-ac')
STATE_FILE = STATE_DIR / 'power.json'
SYSTEMCTL = '/usr/bin/systemctl'
BLUETOOTHCTL = '/usr/bin/bluetoothctl'
POWERSAVE_UNIT = 'uconsole-powersave.service'
GOVERNOR = Path('/sys/devices/system/cpu/cpufreq/policy0/scaling_governor')

WARN_PERCENT = 15
SHUTDOWN_PERCENT = 5
WARN_VOLTS = 3.55      # under load
SHUTDOWN_VOLTS = 3.42  # under load; the AXP cuts the power at 3.3 V
SAMPLE_SECONDS = 10
EMA_ALPHA = 0.1  # smoothing of the power reading (~ last few minutes)

log = logging.getLogger('hub.power')


def _num(name: str) -> int | None:
    try:
        return int((BATTERY / name).read_text().strip())
    except (OSError, ValueError):
        return None


def reading() -> dict | None:
    """Raw battery figures; amps and watts are signed: > 0 charging, < 0 discharging."""
    if not BATTERY.exists():
        return None
    try:
        status = (BATTERY / 'status').read_text().strip()
    except OSError:
        return None
    volts = (_num('voltage_now') or 0) / 1e6
    amps = abs(_num('current_now') or 0) / 1e6
    if status == 'Discharging':
        amps = -amps
    elif status != 'Charging':
        amps = 0.0
    ac = False
    try:
        ac = (AC / 'online').read_text().strip() == '1'
    except OSError:
        pass
    return {'status': status, 'volts': volts, 'amps': amps, 'watts': volts * amps, 'ac': ac, 'chip': _num('capacity')}


class PowerMonitor:
    def __init__(self):
        self.ema_watts: float | None = None
        self.low_readings = 0
        self.shutting_down = False
        self.gauge = Gauge()
        self.last: dict | None = None
        self._was_low = False

    @property
    def percent(self) -> int | None:
        """The hub's battery percent (the AXP's until the first sample)."""
        if self.gauge.percent is not None and self.last is not None:
            return self.gauge.percent
        r = self.last or reading()
        return r['chip'] if r else None

    # battery ------------------------------------------------------------------

    def battery(self) -> dict | None:
        r = reading()
        if r is None:
            return None
        status, percent = r['status'], self.percent
        watts = abs(r['watts'])
        smoothed = abs(self.ema_watts) if self.ema_watts else watts
        energy, capacity = self.gauge.energy_wh, self.gauge.capacity_wh

        hours_left = hours_to_full = None
        if status == 'Discharging' and smoothed > 0.05 and energy is not None:
            hours_left = energy / smoothed
        elif status == 'Charging' and smoothed > 0.05 and energy is not None:
            hours_to_full = max(0.0, (capacity - energy) / smoothed)
        low = status == 'Discharging' and (
            (percent is not None and percent <= WARN_PERCENT) or 0 < r['volts'] < WARN_VOLTS)
        return {
            'percent': percent,
            'chipPercent': r['chip'],
            'status': status,
            'acOnline': r['ac'],
            'voltage': round(r['volts'], 3),
            'current': round(r['amps'], 3),
            'watts': round(watts, 2),
            'wattsAverage': round(smoothed, 2),
            'energyWh': round(energy, 1) if energy is not None else None,
            'capacityWh': round(capacity, 1),
            'hoursLeft': round(hours_left, 1) if hours_left is not None else None,
            'hoursToFull': round(hours_to_full, 1) if hours_to_full is not None else None,
            'warning': low,
            'warnPercent': WARN_PERCENT,
            'shutdownPercent': SHUTDOWN_PERCENT,
            'warnVolts': WARN_VOLTS,
            'shutdownVolts': SHUTDOWN_VOLTS,
            'shuttingDown': self.shutting_down,
        }

    # background loop ----------------------------------------------------------

    async def run(self):
        try:
            await self._loop()
        finally:
            self.gauge.save()

    async def _loop(self):
        while True:
            try:
                await self.sample()
            except Exception:
                log.exception('power sample failed')
            try:
                # the screen's idle timer waits for the receiver page or a desktop program to end
                if display.idle_waiting():
                    await asyncio.to_thread(display.idle_check)
            except Exception:
                log.exception('screen idle check failed')
            await asyncio.sleep(SAMPLE_SECONDS)

    async def sample(self):
        r = reading()
        if r is None:
            return
        self.gauge.update(r['volts'], r['amps'], r['status'], r['ac'])
        previous, self.last = self.last, r
        self._journal(previous, r)
        watts = r['watts']
        self.ema_watts = watts if self.ema_watts is None or watts * self.ema_watts < 0 \
            else EMA_ALPHA * watts + (1 - EMA_ALPHA) * self.ema_watts
        percent = self.percent
        if r['status'] != 'Discharging':
            self.low_readings = 0
            return
        if (percent is not None and percent <= SHUTDOWN_PERCENT) or 0 < r['volts'] < SHUTDOWN_VOLTS:
            self.low_readings += 1
            log.warning('battery at %s%% / %.2f V (chip %s%%), low reading %d',
                        percent, r['volts'], r['chip'], self.low_readings)
            if self.low_readings >= 2 and not self.shutting_down:
                self.shutting_down = True
                log.warning('battery critical: powering off')
                journal.add('power', 'alert', 'Shutting down: battery empty',
                            f'{percent}% / {r["volts"]:.2f} V. The hub turned the uConsole off cleanly.', '#/power')
                try:
                    await run(SYSTEMCTL, 'poweroff')
                except Exception:
                    self.shutting_down = False  # try again at the next sample
                    raise
        else:
            self.low_readings = 0

    def _journal(self, previous: dict | None, r: dict) -> None:
        """Changes worth a line in the journal: the charger, a full battery, the low-battery warning."""
        percent = self.percent
        text = f'{percent}% / {r["volts"]:.2f} V' if percent is not None else f'{r["volts"]:.2f} V'
        if previous is not None:
            if previous['ac'] and not r['ac']:
                journal.add('power', 'info', 'On battery', f'The charger was disconnected. {text}.', '#/power')
            elif r['ac'] and not previous['ac']:
                journal.add('power', 'info', 'Charger connected', f'{text}.', '#/power')
            if r['status'] == 'Full' and previous['status'] == 'Charging':
                journal.add('power', 'info', 'Battery charged', None, '#/power')
        low = r['status'] == 'Discharging' and (
            (percent is not None and percent <= WARN_PERCENT) or 0 < r['volts'] < WARN_VOLTS)
        if low and not self._was_low:
            journal.add('power', 'warning', f'Battery low: {percent}%', f'{r["volts"]:.2f} V. The uConsole turns itself off at '
                        f'{SHUTDOWN_PERCENT}% or {SHUTDOWN_VOLTS} V.', '#/power')
        # cleared only by the charger, so a voltage that wobbles around the limit is one warning
        if low or r['status'] != 'Discharging':
            self._was_low = low

    # power saver --------------------------------------------------------------

    async def saver_status(self) -> dict:
        state = _load_state()
        governor = GOVERNOR.read_text().strip()
        return {
            'on': bool(state.get('saver')),
            'governor': governor,
            'bluetooth': await cache.cached('bluetooth', 30, bluetooth_powered),
            'screen': display.get()['on'],
            # the widget starts the idle timer of the desktop session from this
            'screenOffAfter': display.idle_minutes(),
            'lockAfter': display.lock_minutes(),
        }

    async def set_saver(self, on: bool) -> dict:
        state = _load_state()
        if on and not state.get('saver'):
            # remember what to restore
            # a screen the idle timer turned off counts as on: it comes back with the saver off
            state['restore'] = {'bluetooth': await bluetooth_powered(), 'screen': display.get()['on'] or display.idle_dark()}
            await run(SYSTEMCTL, '--no-ask-password', 'start', POWERSAVE_UNIT)
            # on from here, whatever the next two steps do: a saver half on must still be one that can be turned off
            state['saver'] = True
            _save_state(state)
            await _try(run(BLUETOOTHCTL, 'power', 'off'))
            await _try(asyncio.to_thread(display.set_power, False))
        elif not on and state.get('saver'):
            restore = state.get('restore', {})
            await run(SYSTEMCTL, '--no-ask-password', 'stop', POWERSAVE_UNIT)
            state['saver'] = False
            _save_state(state)
            if restore.get('bluetooth', True):
                await _try(run(BLUETOOTHCTL, 'power', 'on'))
            if restore.get('screen', True):
                await _try(asyncio.to_thread(display.set_power, True))
        _save_state(state)
        cache.drop('bluetooth')
        return await self.saver_status()


def after_boot() -> None:
    """The saver does not survive a reboot (the CPU, Bluetooth and the screen are normal again): nor does its switch."""
    state = _load_state()
    try:
        governor = GOVERNOR.read_text().strip()
    except OSError:
        return
    if state.get('saver') and governor != 'powersave':
        _save_state({**state, 'saver': False})


def _load_state() -> dict:
    state = read_json(STATE_FILE)
    return state if isinstance(state, dict) else {}


def _save_state(state: dict) -> None:
    write_json(STATE_FILE, state)


async def _try(step) -> None:
    """A step of the power saver that may fail (no Bluetooth adapter, no backlight) without undoing the rest."""
    try:
        await step
    except Exception as e:
        log.warning('power saver: %s', e)


async def run(*cmd: str, timeout: float = 20) -> str:
    try:
        code, out, err = await proc.run(*cmd, timeout=timeout)
    except TimeoutError:
        raise RuntimeError(f'{cmd[0]} timed out')
    if code != 0:
        raise RuntimeError(err.strip() or f'{" ".join(cmd)} failed')
    return out


# Bluetooth does one thing at a time: a scan of a track (trackrec.py) or a job of the printer (printer.py)
bluetooth_lock = asyncio.Lock()


async def set_bluetooth(on: bool) -> bool | None:
    """Bluetooth by hand (Power page). Until the next boot: BlueZ turns the adapter on when it starts."""
    try:
        await run(BLUETOOTHCTL, 'power', 'on' if on else 'off')
    finally:
        cache.drop('bluetooth')
    return await bluetooth_powered()


async def bluetooth_powered() -> bool | None:
    try:
        out = await run(BLUETOOTHCTL, 'show', timeout=5)
    except RuntimeError:
        return None
    return 'Powered: yes' in out


async def shutdown(reboot: bool = False) -> None:
    # small delay so the HTTP response gets out first
    await asyncio.sleep(1)
    await run(SYSTEMCTL, 'reboot' if reboot else 'poweroff')


monitor = PowerMonitor()
