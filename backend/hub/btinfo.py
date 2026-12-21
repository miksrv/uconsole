"""What a Bluetooth device says about itself, for the scans a track records (since 2026-12-17).

`bluetoothctl scan on` prints addresses, names and signals; the rest of what a device advertises (address type,
manufacturer data, service UUIDs and data, icon, class, transmit power, paired) is read from BlueZ over D-Bus
right after the scan, while BlueZ still keeps the devices it saw (about 30 s). `read()` gives it compact, as it
is stored in a scan; `describe()` turns it into a maker and a kind of device. The stored form is raw on purpose:
a better `describe()` applies to old tracks too.

Stored form (keys only when known): type 'random' | 'public', mfr {company id: hex}, uuids [short uuid],
sdata {short uuid: hex}, icon, class, appearance, tx, paired.
"""

import asyncio
import logging

log = logging.getLogger('btinfo')

READ_TIMEOUT = 5
MAX_HEX = 62        # an advertisement carries 31 bytes at most
MAX_UUIDS = 8
_BASE = '-0000-1000-8000-00805f9b34fb'

# Bluetooth SIG company identifiers (the ones met here or worth naming)
COMPANIES = {
    0x0006: 'Microsoft', 0x000F: 'Broadcom', 0x004C: 'Apple', 0x0059: 'Nordic Semiconductor', 0x0075: 'Samsung',
    0x0087: 'Garmin', 0x009E: 'Bose', 0x00E0: 'Google', 0x012D: 'Sony', 0x012E: 'ASSA ABLOY', 0x0131: 'Cypress',
    0x0157: 'Huami (Amazfit)', 0x0171: 'Amazon', 0x02E5: 'Espressif', 0x038F: 'Xiaomi', 0x0499: 'Ruuvi',
}

# the first type found decides, in this order (Apple's "Continuity" messages; one advertisement can carry several)
APPLE_TYPES = (
    (0x12, 'Find My beacon'),       # an AirTag, or an Apple device away from its owner
    (0x07, 'AirPods or Beats'),
    (0x02, 'iBeacon'),
    (0x09, 'AirPlay receiver'),
    (0x05, 'AirDrop'),
    (0x0F, 'iPhone, iPad, Mac or Watch'),
    (0x10, 'iPhone, iPad, Mac or Watch'),
    (0x0C, 'iPhone, iPad, Mac or Watch'),
)

# 16-bit service UUIDs: (maker or None, what)
SERVICES = {
    'feed': ('Tile', 'Tile tracker'), 'feec': ('Tile', 'Tile tracker'),
    'fd5a': ('Samsung', 'SmartTag tracker'),
    'fe2c': ('Google', 'Fast Pair accessory'),
    'fd6f': (None, 'Exposure notification'),
    '180d': (None, 'heart rate sensor'),
    '1812': (None, 'keyboard, mouse or controller'),
    '110b': (None, 'audio receiver'),
}

ICONS = {
    'phone': 'phone', 'computer': 'computer', 'audio-headset': 'headset', 'audio-headphones': 'headphones',
    'audio-card': 'speaker or audio', 'input-keyboard': 'keyboard', 'input-mouse': 'mouse',
    'input-gaming': 'game controller', 'input-tablet': 'tablet', 'video-display': 'TV or display',
    'camera-photo': 'camera', 'camera-video': 'video camera', 'printer': 'printer', 'multimedia-player': 'media player',
}


def short_uuid(uuid: str) -> str:
    uuid = str(uuid).lower()
    return uuid[4:8] if uuid.startswith('0000') and uuid.endswith(_BASE) else uuid


def _hex(value) -> str:
    return bytes(value).hex()[:MAX_HEX] if isinstance(value, (bytes, bytearray, list)) else ''


def compact(props: dict) -> dict:
    """BlueZ Device1 properties (plain values) to the stored form."""
    out: dict = {}
    if props.get('AddressType') in ('random', 'public'):
        out['type'] = props['AddressType']
    mfr = {str(k): _hex(v) for k, v in (props.get('ManufacturerData') or {}).items()}
    if mfr:
        out['mfr'] = mfr
    uuids = [short_uuid(u) for u in props.get('UUIDs') or []][:MAX_UUIDS]
    if uuids:
        out['uuids'] = uuids
    sdata = {short_uuid(k): _hex(v) for k, v in (props.get('ServiceData') or {}).items()}
    if sdata:
        out['sdata'] = sdata
    for key, name in (('Icon', 'icon'), ('Class', 'class'), ('Appearance', 'appearance'), ('TxPower', 'tx')):
        if props.get(key) is not None:
            out[name] = props[key]
    if props.get('Paired') or props.get('Bonded'):
        out['paired'] = True
    return out


async def read() -> dict[str, tuple[str | None, dict]]:
    """Address -> (name, stored form) of every device BlueZ knows now. {} when D-Bus does not answer."""
    from dbus_fast import BusType, Message
    from dbus_fast.aio import MessageBus

    bus = None
    try:
        bus = await asyncio.wait_for(MessageBus(bus_type=BusType.SYSTEM).connect(), READ_TIMEOUT)
        reply = await asyncio.wait_for(bus.call(Message(destination='org.bluez', path='/', member='GetManagedObjects',
                                                        interface='org.freedesktop.DBus.ObjectManager')), READ_TIMEOUT)
        if not reply or not reply.body:
            return {}
        result = {}
        for interfaces in reply.body[0].values():
            dev = interfaces.get('org.bluez.Device1')
            if not dev or 'Address' not in dev:
                continue
            props = {k: _plain(v.value) for k, v in dev.items()}
            result[str(props['Address']).upper()] = (props.get('Name'), compact(props))
        return result
    finally:
        if bus is not None:
            bus.disconnect()


def _plain(value):
    if isinstance(value, dict):
        return {k: _plain(getattr(v, 'value', v)) for k, v in value.items()}
    return value


def _apple(data: bytes) -> str | None:
    """The most telling of the Continuity messages in Apple's manufacturer data (type, length, body...)."""
    found, i = set(), 0
    while i + 1 < len(data):
        found.add(data[i])
        i += 2 + data[i + 1]
    return next((what for kind, what in APPLE_TYPES if kind in found), None)


def fixed(address: str, info: dict | None) -> bool:
    """A device that keeps its address: public, or random static (the two top bits set). Unknown without details."""
    if not isinstance(info, dict) or info.get('type') not in ('public', 'random'):
        return False
    if info['type'] == 'public':
        return True
    try:
        return int(address[:2], 16) >= 0xC0
    except ValueError:
        return False


def describe(info: dict | None, address: str | None = None) -> dict:
    """{maker, what, own, changing}: what can be said of a device from its stored form (empty dict when nothing).
    `changing`: a random address that is not static (needs the address to tell)."""
    if not isinstance(info, dict) or not info:
        return {}
    maker = what = None
    mfr = info.get('mfr') or {}
    for key, value in mfr.items():
        try:
            company, data = int(key), bytes.fromhex(value)
        except ValueError:
            continue
        if company == 0x012E:       # ASSA ABLOY next to an iBeacon: an HID Seos door reader
            maker, what = 'ASSA ABLOY', 'door access reader'
            break
        if company == 0x004C:
            maker, what = 'Apple', _apple(data)
        elif maker is None:
            maker = COMPANIES.get(company, f'company 0x{company:04x}')
    for uuid in [*(info.get('sdata') or {}), *(info.get('uuids') or [])]:
        if uuid == 'feaa':          # Eddystone; frames 0x40 / 0x41 are Google's Find My Device network
            frame = (info.get('sdata') or {}).get('feaa', '')[:2]
            m, w = ('Google', 'Find My Device tracker') if frame in ('40', '41') else (None, 'Eddystone beacon')
        elif uuid in SERVICES:
            m, w = SERVICES[uuid]
        else:
            continue
        if m:                       # a tracker's service says more than the chip maker's id
            maker, what = m, w
        elif what is None:
            what = w
        break
    if what is None and info.get('icon'):
        what = ICONS.get(info['icon'], str(info['icon']).replace('-', ' '))
    out = {'maker': maker, 'what': what, 'own': bool(info.get('paired')), 'changing': info.get('type') == 'random' and not (address and fixed(address, info))}
    return {k: v for k, v in out.items() if v}


def _selftest() -> None:
    cases = [
        ({'type': 'random', 'mfr': {'76': '1006171eb55b7c62'}}, {'maker': 'Apple', 'what': 'iPhone, iPad, Mac or Watch', 'changing': True}),
        ({'type': 'random', 'mfr': {'76': '0c0e00092a7d2a394a7b527e9565c9af1006451d94a22228'}},
         {'maker': 'Apple', 'what': 'iPhone, iPad, Mac or Watch', 'changing': True}),
        ({'mfr': {'76': '12020003'}}, {'maker': 'Apple', 'what': 'Find My beacon'}),
        ({'mfr': {'76': '160800020a97d69cafc4'}}, {'maker': 'Apple'}),
        ({'mfr': {'76': '02150000999900001000800000177a000002aaaabbbbce', '302': '1549d3b600b6'}, 'uuids': ['00009800-0000-1000-8000-00177a000002']},
         {'maker': 'ASSA ABLOY', 'what': 'door access reader'}),
        ({'type': 'public', 'icon': 'phone', 'paired': True}, {'what': 'phone', 'own': True}),
        ({'uuids': ['feed']}, {'maker': 'Tile', 'what': 'Tile tracker'}),
        ({'sdata': {'feaa': '41aabb'}}, {'maker': 'Google', 'what': 'Find My Device tracker'}),
        ({'mfr': {'117': '42'}, 'uuids': ['fd5a']}, {'maker': 'Samsung', 'what': 'SmartTag tracker'}),
        ({'mfr': {'6': '0109'}}, {'maker': 'Microsoft'}),
        ({}, {}),
    ]
    for info, want in cases:
        got = describe(info)
        assert got == want, (info, got, want)
    assert fixed('C8:00:00:00:00:01', {'type': 'random'}) and not fixed('7C:00:00:00:00:01', {'type': 'random'})
    assert fixed('7C:00:00:00:00:01', {'type': 'public'}) and not fixed('7C:00:00:00:00:01', None)
    assert describe({'type': 'random', 'icon': 'phone'}, 'C8:00:00:00:00:01') == {'what': 'phone'}
    props = {'Address': 'AA:BB', 'AddressType': 'random', 'UUIDs': ['0000feed' + _BASE, 'x'],
             'ManufacturerData': {76: b'\x10\x01'}, 'Paired': False, 'TxPower': 0}
    assert compact(props) == {'type': 'random', 'mfr': {'76': '1001'}, 'uuids': ['feed', 'x'], 'tx': 0}, compact(props)
    print('btinfo: ok')


if __name__ == '__main__':
    _selftest()
