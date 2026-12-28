"""What a track records besides the position (the "Record a track" settings).

Settings in track.json (kept across reboots); a start from anywhere (hub page, desktop widget) uses them:
- wifi, bluetooth: the hub scans while the track records and stores what it saw (tracks.db `samples`).
- radio: what the SDR dongle does meanwhile: 'off', 'sensors' (the Sensors service) or 'survey'
  (the Radio survey service over `targets`, hub/survey.py). The hub starts that service with the track
  and stops it with the track, by the usual dongle rules (ADS-B / SDR stop, NOAA pauses and resumes).
  A service that already ran before the track is left alone at its end; one the track pushed off the
  dongle (ADS-B, Sensors) is started again.
Always stored: the GPS quality (satellites, DOP, signal). Mesh packets and sensor transmissions are in
their own databases with their time; the place is joined from the track later.

What the track started itself is remembered in track-run.json: a hub restart or a reboot in the middle
of a track must still stop it at the end.
"""

import asyncio
import logging
import re
import time

from . import btinfo, cache, gps, hotspot, journal, power, proc, services, survey
from .config import STATE_DIR
from .state import fresh, read_json, write_json

SETTINGS_FILE = survey.SETTINGS_FILE
RUN_FILE = STATE_DIR / 'track-run.json'
RADIO = ('sensors', 'survey')
NMCLI = '/usr/bin/nmcli'
GPS_SECONDS = 10
WIFI_SECONDS = 15
BLUETOOTH_SECONDS = 20
BLUETOOTH_SCAN = 8
MAX_ROWS = 80  # networks or devices kept from one scan, strongest first

DEFAULTS = {
    'wifi': False, 'bluetooth': False, 'radio': 'off', 'gain': survey.DEFAULT_GAIN,
    'targets': [{k: p[k] for k in ('name', 'from', 'to')} for p in survey.PRESETS
                if p['name'] in ('NOAA weather', '433 MHz ISM', '915 MHz ISM')],
}

log = logging.getLogger('trackrec')
SERVICES = services.load_services()


def settings() -> dict:
    data = fresh(SETTINGS_FILE)
    data = data if isinstance(data, dict) else {}
    result = DEFAULTS | {k: v for k, v in data.items() if k in DEFAULTS}
    return result


def save_settings(patch: dict) -> dict:
    """ValueError says what is wrong with the patch."""
    result = dict(settings())
    for key in ('wifi', 'bluetooth'):
        if key in patch:
            result[key] = bool(patch[key])
    if 'radio' in patch:
        if patch['radio'] not in ('off', *RADIO):
            raise ValueError('radio: off, sensors or survey')
        result['radio'] = patch['radio']
    if 'targets' in patch:
        result['targets'] = survey.clean_targets(patch['targets'])
    if result['radio'] == 'survey' and not result['targets']:
        raise ValueError('Pick at least one thing to measure, or turn the radio survey off')
    write_json(SETTINGS_FILE, result, indent=1)
    return result


def _run_state() -> dict:
    data = read_json(RUN_FILE)
    return data if isinstance(data, dict) else {}


async def _running(service_id: str) -> bool:
    s = SERVICES[service_id]
    states = await services.unit_states(list(s.units))
    return services.in_use(s, states)


async def apply() -> list[str]:
    """Make the dongle service and Bluetooth match "a track records with these settings" (or "no track").
    Called after a start, a stop and a change of the settings. Returns what the user should know."""
    notes: list[str] = []
    async with services.control_lock:  # all of it: a stop may come while the start still waits for the service
        recording = gps.get().recording is not None
        s = settings()
        run = _run_state()
        want = s['radio'] if recording and s['radio'] in RADIO else None
        try:
            ours = run.get('service')
            if ours and ours != want:
                run['service'] = None
                if ours in SERVICES and await _running(ours):
                    await services.control(SERVICES, ours, 'stop')
                    journal.service_action(ours, SERVICES[ours].name, 'stop', 'The track recording ended.')
                # what the track pushed off the dongle comes back (NOAA resumes by itself: it is a fallback)
                for other in run.pop('pushed', []) if want is None else []:
                    if other in SERVICES and not await _running(other):
                        await services.control(SERVICES, other, 'start')
                        journal.service_action(other, SERVICES[other].name, 'start', 'The track recording ended: the SDR dongle is free again.')
                        break  # one dongle: only the first can have it
            if want and run.get('service') != want and not await _running(want):
                stopped = await services.control(SERVICES, want, 'start')
                run['service'] = want
                name = SERVICES[want].name
                journal.service_action(want, name, 'start', 'A track is recorded.')
                run['pushed'] = run.get('pushed', []) + [other for other in stopped if not SERVICES[other].fallback]
                for other in stopped:
                    journal.service_action(other, SERVICES[other].name, 'stop', f'To free the SDR dongle for {name}.')
                    notes.append(f'{SERVICES[other].name} {"paused" if SERVICES[other].fallback else "stopped"}: {name} has the SDR dongle.')
        except services.ResourceBusy as e:
            notes.append(f'{e} The track records without the radio.')
        except services.SystemctlError as e:
            notes.append(f'The radio did not start: {e}')
        finally:
            cache.drop('units')
        run['bluetooth'] = bool(_run_state().get('bluetooth'))   # the other half's, as it is now
        write_json(RUN_FILE, run)
    # Bluetooth: turned on for the scans if it was off, and off again after. Not while the printer prints (it
    # would be cut off), and not under control_lock: a long job must not hold the services' buttons.
    async with power.bluetooth_lock:
        recording, s = gps.get().recording is not None, settings()
        ours = None
        try:
            if recording and s['bluetooth']:
                if not _run_state().get('bluetooth') and await power.bluetooth_powered() is False:
                    await power.set_bluetooth(True)
                    ours = True
            elif _run_state().get('bluetooth'):
                ours = False
                await power.set_bluetooth(False)
        except RuntimeError as e:
            notes.append(f'Bluetooth: {e}')
        if ours is not None:
            _own_bluetooth(ours)
    return notes


def _own_bluetooth(ours: bool) -> None:
    """Whether Bluetooth is on because of the track (so the track's end turns it off). Read and written in one
    go, with no await between: the other half of `apply` writes the same file."""
    run = _run_state()
    run['bluetooth'] = ours
    write_json(RUN_FILE, run)


def bluetooth_left_on() -> None:
    """The printer turned Bluetooth on for a job and leaves it on, because a track that scans began meanwhile:
    from here it is the track's to turn off."""
    _own_bluetooth(True)


async def settings_saved(before: dict, after: dict) -> list[str]:
    """New settings while a track records take effect at once."""
    notes = await apply()
    if after['radio'] == 'survey' and (before['targets'] != after['targets']):
        async with services.control_lock:
            await services.restart_if_active(*SERVICES['survey'].units, service_id='survey')
    return notes


# The scans ----------------------------------------------------------------------------------

def _sky() -> dict | None:
    follower = gps.get()
    sky = follower.sky
    if not sky or time.time() - sky['received'] > 30:
        return None
    sats = sky.get('satellites') or []
    used = [x for x in sats if x.get('used')]
    levels = [x['ss'] for x in used if x.get('ss')]
    fix = follower.fix if follower.fix and time.time() - follower.fix['received'] < 10 else None
    return {
        'n': len(used), 'seen': len(sats), 'hdop': sky.get('hdop'), 'pdop': sky.get('pdop'),
        'snr': round(sum(levels) / len(levels), 1) if levels else None,
        'mode': follower.mode, 'accuracy': fix.get('accuracy') if fix else None,
    }


class Paused(Exception):
    """No scan now, and that is fine (said on the track card, not logged)."""


async def _wifi() -> dict:
    """Every network in range: BSSID, name, channel, signal (NetworkManager's 0..100), security.

    A scan while connected is the same background scan NetworkManager runs by itself every few minutes:
    the radio leaves the channel for a moment per channel, the connection stays. Never while the hotspot
    is on: there the uConsole is the access point, and leaving the channel would drop its clients."""
    try:
        if await cache.cached('hotspot', 8, hotspot._active):
            raise Paused('paused while the hotspot is on')
    except hotspot.HotspotError:
        pass
    code, out, err = await proc.run(NMCLI, '-t', '-f', 'BSSID,SSID,CHAN,SIGNAL,SECURITY', 'dev', 'wifi', 'list',
                                    '--rescan', 'yes', timeout=25)
    if code != 0:
        raise RuntimeError(err.strip() or 'nmcli failed')
    nets = []
    for line in out.splitlines():
        # terse output: fields split by ":", a colon inside a value is "\:"
        parts = [p.replace('\\:', ':').replace('\\\\', '\\') for p in re.split(r'(?<!\\):', line)]
        if len(parts) < 5 or not parts[3].isdigit():
            continue
        nets.append([parts[0], parts[1], int(parts[2]) if parts[2].isdigit() else None, int(parts[3]), parts[4]])
    nets.sort(key=lambda n: -n[3])
    return {'n': len(nets), 'nets': nets[:MAX_ROWS]}


_ANSI = re.compile(r'\x1b\[[0-9;]*m|[\x01\x02]')
_BT_LINE = re.compile(r'\[(NEW|CHG)\]\s+Device\s+([0-9A-F:]{17})\s*(.*)')


async def bluetooth_scan() -> dict:
    """Every device that advertised during the scan: [address, name, signal in dBm when BlueZ told it, details]
    (a device seen for the first time comes without a signal figure; the next scan has it). Details: what the
    device advertises, read from BlueZ after the scan (`btinfo`, stored form); left out when there are none."""
    code, out, _err = await proc.run(power.BLUETOOTHCTL, '--timeout', str(BLUETOOTH_SCAN), 'scan', 'on',
                                     timeout=BLUETOOTH_SCAN + 10, stderr='merge')
    text = _ANSI.sub('', out)
    if 'Discovery started' not in text:
        raise RuntimeError('Bluetooth is off' if 'NotReady' in text or 'No default controller' in text
                           else (text.strip().splitlines() or ['bluetoothctl failed'])[-1])
    devices: dict[str, list] = {}
    for line in text.splitlines():
        m = _BT_LINE.search(line)
        if not m:
            continue
        kind, mac, rest = m.groups()
        dev = devices.setdefault(mac, [mac, None, None])
        if kind == 'NEW':
            if rest and rest.replace('-', ':') != mac:
                dev[1] = rest[:40]
        elif rest.startswith('RSSI:'):
            numbers = re.findall(r'-?\d+', rest.split('(')[-1])
            if numbers:
                dev[2] = int(numbers[0])
    try:
        known = await btinfo.read()
    except Exception as e:  # the scan is still worth keeping without the details
        log.warning('Bluetooth details from BlueZ: %s', e)
        known = {}
    for mac, dev in devices.items():
        name, info = known.get(mac, (None, {}))
        if dev[1] is None and name and name.replace('-', ':') != mac:
            dev[1] = str(name)[:40]
        if info:
            dev.append(info)
    rows = sorted(devices.values(), key=lambda d: -(d[2] if d[2] is not None else -200))
    return {'n': len(rows), 'devs': rows[:MAX_ROWS]}


class Collectors:
    """The hub's own scans while a track records. `status` is what each did last (for the track card)."""

    def __init__(self):
        self.status: dict[str, dict] = {}

    async def run(self) -> None:
        async def sky():
            return _sky()

        async def bluetooth():
            async with power.bluetooth_lock:    # not while the printer prints
                return await bluetooth_scan()
        await asyncio.gather(self._loop('gps', GPS_SECONDS, sky), self._loop('wifi', WIFI_SECONDS, _wifi),
                             self._loop('bluetooth', BLUETOOTH_SECONDS, bluetooth))

    async def _loop(self, kind: str, interval: float, scan) -> None:
        while True:
            started = time.monotonic()
            follower = gps.get()
            if follower.recording is None or not (kind == 'gps' or settings()[kind]):
                self.status.pop(kind, None)
                await asyncio.sleep(2)
                continue
            try:
                data = await scan()
                if data is not None:
                    follower.add_sample(kind, data)
                    self.status[kind] = {'time': time.time(), 'count': data['n']}
            except asyncio.CancelledError:
                raise
            except Paused as e:
                self.status[kind] = {'time': time.time(), 'paused': str(e)}
            except Exception as e:  # a failed scan must not end the loop: the next one may work
                if self.status.get(kind, {}).get('error') != str(e):
                    log.warning('%s scan: %s', kind, e)
                self.status[kind] = {'time': time.time(), 'error': str(e) or type(e).__name__}
            await asyncio.sleep(max(1.0, interval - (time.monotonic() - started)))


collectors = Collectors()


def layers(track: dict) -> dict:
    """What the track being recorded gets besides positions, for the track card and the widget."""
    s = settings()
    counts = gps.get().sample_counts(track['id'])
    result: dict = {}
    for kind in ('gps', 'wifi', 'bluetooth'):
        if kind == 'gps' or s[kind]:
            result[kind] = {'samples': counts.get(kind, 0), **{k: v for k, v in collectors.status.get(kind, {}).items() if k != 'time'}}
    if s['radio'] == 'survey':
        st = survey.status()
        result['radio'] = {'mode': 'survey', 'running': st is not None, 'error': st.get('error') if st else None,
                           'samples': st['rows'] if st else 0, 'round': st['round'] if st else None,
                           'targets': [t['name'] for t in s['targets']]}
    elif s['radio'] == 'sensors':
        result['radio'] = {'mode': 'sensors'}
    return result


def describe() -> dict:
    """The settings window: the settings, what can be measured and what a round costs."""
    s = settings()
    return {
        'settings': s,
        'presets': [{**p, 'seconds': survey.round_seconds([p])} for p in survey.PRESETS],
        'stepSeconds': survey.STEP_SECONDS, 'spanHz': survey.SPAN_HZ, 'writeSeconds': survey.WRITE_SECONDS,
        'minHz': survey.MIN_HZ, 'maxHz': survey.MAX_HZ, 'maxWidthHz': survey.MAX_WIDTH_HZ, 'maxTargets': survey.MAX_TARGETS,
        'recording': gps.get().recording is not None,
        'intervals': {'gps': GPS_SECONDS, 'wifi': WIFI_SECONDS, 'bluetooth': BLUETOOTH_SECONDS},
    }
