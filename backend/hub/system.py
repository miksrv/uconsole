"""Device health read from /proc, /sys and a few CLI tools. No root needed."""

import json
import os
import platform
import socket
import time
from pathlib import Path

from . import cache, power, proc
from .config import STATE_DIR
from .metrics import metrics

THERMAL = Path('/sys/class/thermal/thermal_zone0/temp')

# Raspberry Pi firmware throttling flags (vcgencmd get_throttled)
THROTTLE_FLAGS = {
    0: 'under-voltage', 1: 'frequency capped', 2: 'throttled', 3: 'soft temperature limit',
    16: 'under-voltage occurred', 17: 'frequency cap occurred', 18: 'throttling occurred',
    19: 'soft temperature limit occurred',
}

STARTED = time.time()


def _read(path: Path, default: str = '') -> str:
    try:
        return path.read_text().strip()
    except OSError:
        return default


def _memory() -> dict:
    info = {}
    for line in Path('/proc/meminfo').read_text().splitlines():
        key, value = line.split(':', 1)
        info[key] = int(value.split()[0]) * 1024
    return {'total': info['MemTotal'], 'available': info['MemAvailable']}


def _disk(path: str = '/') -> dict:
    st = os.statvfs(path)
    return {'total': st.f_blocks * st.f_frsize, 'free': st.f_bavail * st.f_frsize}


def _battery() -> dict | None:
    r = power.monitor.last or power.reading()
    if r is None:
        return None
    return {
        'percent': power.monitor.percent,  # the hub's own count, not the AXP's
        'status': r['status'],
        'voltage': r['volts'],
        'current': r['amps'],
        'acOnline': r['ac'],
    }


async def _run(*cmd: str) -> str:
    try:
        return (await proc.run(*cmd, timeout=5, stderr='drop'))[1]
    except (OSError, TimeoutError):
        return ''


async def _throttled() -> list[str] | None:
    out = await _run('/usr/bin/vcgencmd', 'get_throttled')
    if '=' not in out:
        return None
    value = int(out.split('=')[1], 16)
    return [name for bit, name in THROTTLE_FLAGS.items() if value & (1 << bit)]


async def _network() -> dict:
    interfaces = []
    raw = await _run('/usr/bin/ip', '-j', 'addr')
    for iface in json.loads(raw or '[]'):
        if iface['ifname'] == 'lo':
            continue
        addrs = [a['local'] for a in iface.get('addr_info', [])
                 if a['family'] == 'inet' or (a['family'] == 'inet6' and a.get('scope') == 'global')]
        interfaces.append({'name': iface['ifname'], 'up': iface.get('operstate') == 'UP', 'addresses': addrs})

    wifi = None
    # terse output: "yes:My SSID" (colons inside the SSID are escaped as "\:")
    listing = await _run('/usr/bin/nmcli', '-t', '-f', 'ACTIVE,SSID', 'dev', 'wifi', 'list', '--rescan', 'no')
    for line in listing.splitlines():
        if line.startswith('yes:'):
            wifi = {'ssid': line[4:].replace('\\:', ':')}
            break
    if wifi is not None:
        # /proc/net/wireless: "wlan0: 0000   70.  -40.  -256 ..." -> level in dBm
        for line in _read(Path('/proc/net/wireless')).splitlines():
            if line.strip().startswith('wlan0:'):
                wifi['signal'] = int(float(line.split()[3]))
    return {'interfaces': interfaces, 'wifi': wifi}


async def snapshot() -> dict:
    uptime = float(_read(Path('/proc/uptime'), '0').split()[0])
    temp = _read(THERMAL)
    throttled = await cache.cached('throttled', 30, _throttled)
    network = await cache.cached('network', 10, _network)
    return {
        'hostname': socket.gethostname(),
        'time': time.time(),
        'uptime': uptime,
        'load': [float(x) for x in _read(Path('/proc/loadavg')).split()[:3]],
        # measured by the metrics sampler (one reader, so clients do not shorten each other's window)
        'cpu': metrics.latest.get('cpu'),
        'cores': os.cpu_count(),
        'temperature': int(temp) / 1000 if temp else None,
        'throttled': throttled,
        'memory': _memory(),
        'disk': _disk(),
        'battery': _battery(),
        'network': {**network, 'rx': metrics.latest.get('rx'), 'tx': metrics.latest.get('tx')},
    }


# what the hub keeps, by the section it belongs to (a database counts with its -wal / -shm)
STORAGE = [
    ('Maps and places', ('maps', 'tiles', 'features.db')),
    ('ADS-B', ('adsb', 'adsb.db', 'adsb-online.db', 'aircraft.db', 'airports.db')),
    ('Mesh', ('mesh.db',)),
    ('Tracks and GPS logs', ('tracks.db', 'gps-debug')),
    ('SDR recordings', ('sdr-recordings',)),
    ('Sensors', ('sensors.db',)),
    ('Sondes', ('sondes.db', 'sondes-iq')),
    ('Journal and alerts', ('journal.db', 'alerts.db')),
    ('Hazards and area shapes', ('hazards', 'areas', 'hazards.json')),
]


def _size(path: Path) -> int:
    try:
        if path.is_dir():
            return sum(_size(child) for child in path.iterdir())
        return path.stat().st_blocks * 512
    except OSError:
        return 0


def storage() -> dict:
    """What the hub's own data takes on the card, largest first."""
    sizes: dict[str, int] = {}
    try:
        entries = list(STATE_DIR.iterdir())
    except OSError:
        entries = []
    for entry in entries:
        base = entry.name.removesuffix('-wal').removesuffix('-shm')
        group = next((name for name, members in STORAGE if base in members), 'Settings and the rest')
        sizes[group] = sizes.get(group, 0) + _size(entry)
    items = sorted(({'name': name, 'bytes': size} for name, size in sizes.items()), key=lambda i: -i['bytes'])
    return {**_disk(), 'hub': sum(sizes.values()), 'items': items}


def about() -> dict:
    """Facts that do not change while the hub runs (Settings > About)."""
    os_name = ''
    for line in _read(Path('/etc/os-release')).splitlines():
        if line.startswith('PRETTY_NAME='):
            os_name = line.split('=', 1)[1].strip('"')
    return {
        'hostname': socket.gethostname(),
        'model': _read(Path('/proc/device-tree/model')).rstrip('\x00'),
        'os': os_name,
        'kernel': os.uname().release,
        'python': platform.python_version(),
        'cores': os.cpu_count(),
        'hubStarted': STARTED,
        'storage': storage(),
    }
