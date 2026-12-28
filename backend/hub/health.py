"""System health: a short checklist of what must work, each line ok / warn / fail (or off, unknown).

Not the figures the Overview already shows (battery, CPU, memory, temperature, free space, services): only
"is it working". Every check reads a file (sysfs, /run, the hub's own state); the one exception, the
firmware's throttling flags, is passed in by the API from the shared `throttled` cache (vcgencmd).
The SDR dongle line also reads the last probe of `dongle.py` (the hub runs that one, not this module).
The journal watcher runs `collect()` every minute without it and writes a line when a check goes bad
and when it is fine again.
"""

import time
from pathlib import Path

from . import journal, meshdb, services

RTL_SDR_IDS = {('0bda', '2838'), ('0bda', '2832')}
LORA_SPI = Path('/dev/spidev1.0')   # exists only with dtoverlay=spi1-1cs in config.txt
GPS_PORT = Path('/dev/ttyS0')
TIMESYNC = Path('/run/systemd/timesync/synchronized')
GPS_SILENT_SECONDS = 15
BOOT_GRACE_SECONDS = 180  # after a boot the hub brings Mesh back and NTP syncs within about a minute

_mesh = None


def _check(id_: str, label: str, state: str, text: str, link: str | None = None) -> dict:
    return {'id': id_, 'label': label, 'state': state, 'text': text, 'link': link}


def _hwmon(name: str) -> Path | None:
    for h in Path('/sys/class/hwmon').glob('hwmon*'):
        try:
            if (h / 'name').read_text().strip() == name:
                return h
        except OSError:
            continue
    return None


def power(throttled: list[str] | None) -> dict:
    volt = _hwmon('rpi_volt')
    low_now = False
    if volt:
        try:
            low_now = (volt / 'in0_lcrit_alarm').read_text().strip() == '1'
        except OSError:
            pass
    flags = set(throttled or [])
    if low_now or 'under-voltage' in flags:
        return _check('power', 'Power supply', 'fail', 'Under-voltage now: use a stronger charger or cable', '#/power')
    if 'under-voltage occurred' in flags:
        return _check('power', 'Power supply', 'warn', 'Under-voltage since boot', '#/power')
    if flags & {'throttling occurred', 'soft temperature limit occurred', 'throttled', 'soft temperature limit'}:
        return _check('power', 'Power supply', 'warn', 'Slowed down by heat since boot', '#/power')
    return _check('power', 'Power supply', 'ok', 'Steady', '#/power')


def _root_read_only() -> bool:
    """The real root mount, from PID 1's table: inside the hub's unit (ProtectSystem=strict) `/` is always read-only."""
    try:
        for line in Path('/proc/1/mounts').read_text().splitlines():
            parts = line.split()
            if len(parts) > 3 and parts[1] == '/':
                return 'ro' in parts[3].split(',')
    except OSError:
        pass
    return False


def sd_card() -> dict:
    if _root_read_only():
        return _check('sd', 'SD card', 'fail', 'Read-only: the card may be failing. Back up the data.')
    errors = 0
    for f in Path('/sys/fs/ext4').glob('*/errors_count'):
        try:
            errors += int(f.read_text().strip() or 0)
        except (OSError, ValueError):
            pass
    if errors:
        return _check('sd', 'SD card', 'fail', f'{errors} file system error{"s" if errors > 1 else ""}: the card may be failing')
    return _check('sd', 'SD card', 'ok', 'No file system errors')


def clock() -> dict:
    if TIMESYNC.exists():
        return _check('clock', 'Clock', 'ok', 'Synced')
    return _check('clock', 'Clock', 'warn', 'Not synced since boot (no internet): it may drift')


def lora() -> dict:
    if not services.wanted().get('meshtastic', True):
        return _check('lora', 'LoRa radio', 'off', 'Meshtastic is off', '#/mesh')
    if not LORA_SPI.exists():
        return _check('lora', 'LoRa radio', 'fail', 'No /dev/spidev1.0: dtoverlay=spi1-1cs is missing in config.txt', '#/mesh')
    global _mesh
    try:
        if _mesh is None:
            _mesh = meshdb.connect()
        heartbeat = meshdb.get_state(_mesh, 'heartbeat', 0)
        connected = meshdb.get_state(_mesh, 'connected', False)
    except Exception:
        return _check('lora', 'LoRa radio', 'unknown', 'Mesh database unavailable', '#/mesh')
    if time.time() - heartbeat > meshdb.DAEMON_STALE_SECONDS:
        return _check('lora', 'LoRa radio', 'fail', 'Mesh daemon is not running', '#/mesh')
    if not connected:
        return _check('lora', 'LoRa radio', 'fail', 'No link to the node (meshtasticd)', '#/mesh')
    return _check('lora', 'LoRa radio', 'ok', 'Node connected', '#/mesh')


def _dongle_hears() -> dict:
    """On USB is not enough: a wedged dongle opens and streams silence (see dongle.py). The hub probes it now and then."""
    from . import dongle
    probe = dongle.last()
    if not probe:
        return _check('sdr', 'SDR dongle', 'ok', 'On USB', '#/sdr')
    when = time.strftime('%H:%M', time.localtime(probe['time']))
    if probe['state'] == 'deaf':
        return _check('sdr', 'SDR dongle', 'fail', f'No signal at any gain (checked {when}): power the uConsole off fully and on again', '#/sdr')
    if probe['state'] == 'ok':
        return _check('sdr', 'SDR dongle', 'ok', f'Receiving (checked {when})', '#/sdr')
    return _check('sdr', 'SDR dongle', 'ok', 'On USB', '#/sdr')


def dongle_present() -> bool:
    for d in Path('/sys/bus/usb/devices').iterdir():
        try:
            if ((d / 'idVendor').read_text().strip(), (d / 'idProduct').read_text().strip()) in RTL_SDR_IDS:
                return True
        except OSError:
            continue
    return False


def dongle_problem() -> str | None:
    """Why nothing can be received with the dongle now, or None: for the pages of the services that use it."""
    check = sdr_dongle()
    return check['text'] if check['state'] == 'fail' else None


def sdr_dongle() -> dict:
    if dongle_present():
        return _dongle_hears()
    return _check('sdr', 'SDR dongle', 'fail', 'Not on USB: power the uConsole off fully and on again', '#/sdr')


def gps_receiver() -> dict:
    from . import gps
    if not GPS_PORT.exists():
        return _check('gps', 'GPS receiver', 'fail', 'No serial port /dev/ttyS0')
    f = gps.get()
    now = time.time()
    started = f.connected_at
    if f.connected and started and now - started > GPS_SILENT_SECONDS and (f.last_nmea or 0) < started:
        return _check('gps', 'GPS receiver', 'fail', 'Silent: gpsd gets nothing from it', '#/gps')
    if f.error:  # of the last try: what it sent hours ago says nothing about now
        return _check('gps', 'GPS receiver', 'fail', f.error, '#/gps')
    if f.last_nmea:
        minutes = (now - f.last_nmea) / 60
        when = 'now' if minutes < 1 else time.strftime('at %H:%M', time.localtime(f.last_nmea))
        return _check('gps', 'GPS receiver', 'ok', f'Sent data {when}', '#/gps')
    return _check('gps', 'GPS receiver', 'unknown', 'Not asked since the hub started', '#/gps')


def last_shutdown() -> dict:
    with journal._lock:
        row = journal._conn().execute("SELECT time FROM events WHERE key LIKE 'lost:%' AND time > ? ORDER BY time DESC LIMIT 1",
                                      (time.time() - 86400,)).fetchone()
    if row:
        return _check('shutdown', 'Last shutdown', 'warn',
                      time.strftime('Power cut or hang around %H:%M', time.localtime(row['time'])), '#/journal/system')
    return _check('shutdown', 'Last shutdown', 'ok', 'Clean', '#/journal/system')


def teletype_state() -> dict | None:
    """Not a check but a state the user wants before the eyes (2026-12-28): the one thing that prints by itself.
    A line only while there is a printer turned on; on is a green tick, off the grey mark of a thing that is off."""
    from . import printer, teletype
    if not printer.visible():
        return None
    now = teletype.settings()
    if not now['on']:
        return _check('teletype', 'Teletype', 'off', 'Off', '#/settings/printer')
    kinds = sum(bool(now[kind]) for kind in teletype.KINDS)
    return _check('teletype', 'Teletype', 'ok', f'On: prints {kinds} kind{"" if kinds == 1 else "s"} of events by itself', '#/settings/printer')


def collect(throttled: list[str] | None = None) -> list[dict]:
    checks = []
    for step in (lambda: power(throttled), sd_card, clock, lora, sdr_dongle, gps_receiver, last_shutdown, teletype_state):
        try:
            checks.append(step())
        except Exception as e:  # one broken check must not hide the others
            checks.append(_check(getattr(step, '__name__', 'check'), 'Check', 'unknown', str(e)))
    return [check for check in checks if check]


def summary(checks: list[dict]) -> str:
    states = {c['state'] for c in checks}
    return 'fail' if 'fail' in states else 'warn' if 'warn' in states else 'ok'


def _uptime() -> float:
    try:
        return float(Path('/proc/uptime').read_text().split()[0])
    except (OSError, ValueError, IndexError):
        return BOOT_GRACE_SECONDS


def journal_changes(checks: list[dict]) -> None:
    """Called by the journal watcher: a line when a check goes bad, and when it is fine again.

    Right after a boot a check that is bad is not told yet: the first run came before the hub restored Mesh
    and before NTP synced, and every boot gave a "LoRa radio: problem" alert and a "Clock: problem" fixed a
    minute later. The check keeps its old state until the grace is over; still bad then, it is told."""
    before = journal.get_state('health', {})
    now = {c['id']: c['state'] for c in checks}
    booting = _uptime() < BOOT_GRACE_SECONDS
    for c in checks:
        if c['id'] == 'shutdown':
            continue  # the journal has the power loss itself
        was = before.get(c['id'])
        if booting and c['state'] in ('warn', 'fail'):
            now[c['id']] = was
            continue
        if c['state'] in ('warn', 'fail') and was != c['state']:
            journal.add('system', 'alert' if c['state'] == 'fail' else 'warning', f"{c['label']}: problem", c['text'], c['link'] or '#/')
        elif c['state'] == 'ok' and was in ('warn', 'fail'):
            journal.add('system', 'info', f"{c['label']}: fine again", c['text'], c['link'] or '#/')
    if now != before:
        journal.set_state('health', now)
