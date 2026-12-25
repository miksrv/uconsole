"""Wi-Fi hotspot, manual only (never autoconnects).

The NetworkManager profile "uconsole-hotspot" is created by deploy/install.sh (autoconnect=no,
WPA2, 2.4 GHz, ipv4 shared: the device becomes 10.42.0.1 and hands out addresses).
wlan0 has one radio: turning the hotspot on drops the current Wi-Fi network; turning it off
lets NetworkManager reconnect to known networks.
The password is kept in /etc/uconsole-hub/hotspot.env (readable by the hub group).
"""

from pathlib import Path

from . import cache, proc

PROFILE = 'uconsole-hotspot'
ENV_FILE = Path('/etc/uconsole-hub/hotspot.env')
NMCLI = '/usr/bin/nmcli'
IW = '/usr/sbin/iw'


class HotspotError(RuntimeError):
    pass


def _config() -> dict:
    values = {}
    try:
        for line in ENV_FILE.read_text().splitlines():
            if '=' in line:
                key, value = line.split('=', 1)
                values[key.strip()] = value.strip()
    except OSError:
        pass
    return {'ssid': values.get('HOTSPOT_SSID'), 'password': values.get('HOTSPOT_PASSWORD')}


async def _nmcli(*args: str, timeout: float = 30) -> str:
    try:
        code, out, err = await proc.run(NMCLI, *args, timeout=timeout)
    except TimeoutError:
        raise HotspotError('nmcli timed out')
    if code != 0:
        raise HotspotError(err.strip() or 'nmcli failed')
    return out


async def _clients() -> int:
    """Devices joined to the hotspot (the leases of NetworkManager can be read by root only)."""
    try:
        _code, out, _err = await proc.run(IW, 'dev', 'wlan0', 'station', 'dump', timeout=5, stderr='drop')
    except (OSError, TimeoutError):
        return 0
    return sum(1 for line in out.splitlines() if line.startswith('Station '))


async def _active() -> bool:
    active = await _nmcli('-t', '-f', 'NAME', 'connection', 'show', '--active')
    return PROFILE in active.splitlines()


async def status() -> dict:
    on = await cache.cached('hotspot', 8, _active)
    config = _config()
    return {
        'available': config['ssid'] is not None,
        'on': on,
        'ssid': config['ssid'],
        'password': config['password'],
        'address': '10.42.0.1' if on else None,
        'clients': await cache.cached('hotspot-clients', 8, _clients) if on else 0,
    }


async def set_on(on: bool) -> dict:
    try:
        if on:
            await _nmcli('connection', 'up', PROFILE, timeout=45)
        else:
            await _nmcli('connection', 'down', PROFILE)
    finally:
        cache.drop('hotspot', 'network')
    return await status()
