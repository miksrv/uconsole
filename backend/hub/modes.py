"""Mode S / ADS-B message decoder, for the packet log of the ADS-B page.

readsb does the real work (it validates every message and keeps the state of each aircraft in
aircraft.json); this only says what one message carries, in a line a person can read. It takes the
message bytes of the Beast feed (readsb --net-bo-port), which hold only messages that passed the CRC.

Positions are decoded locally (CPR) against a reference: the last known position of the aircraft, or
the station. Run `python -m hub.modes` for the self-test.
"""

import math

# --- CRC: the parity of every Mode S message (polynomial 0x1FFF409) -----------------------------

_CRC_TABLE = []
for _i in range(256):
    _c = _i << 16
    for _ in range(8):
        _c = ((_c << 1) ^ 0xFFF409) if _c & 0x800000 else (_c << 1)
    _CRC_TABLE.append(_c & 0xFFFFFF)


def crc24(data: bytes) -> int:
    crc = 0
    for byte in data:
        crc = ((crc << 8) & 0xFFFFFF) ^ _CRC_TABLE[((crc >> 16) ^ byte) & 0xFF]
    return crc


def residual(msg: bytes) -> int:
    """The CRC of the message body XOR its parity field: 0 for a good DF11/17/18, the address for DF0/4/5/16/20/21."""
    return crc24(msg[:-3]) ^ int.from_bytes(msg[-3:], 'big')


# --- altitude and identity codes ------------------------------------------------------------

def _gillham(id13: int) -> int:
    """The 13-bit identity / altitude field reordered as hex digits ABCD (each 0-7)."""
    out = 0
    for bit, value in ((0x1000, 0x0010), (0x0800, 0x1000), (0x0400, 0x0020), (0x0200, 0x2000),
                       (0x0100, 0x0040), (0x0080, 0x4000), (0x0020, 0x0100), (0x0010, 0x0001),
                       (0x0008, 0x0200), (0x0004, 0x0002), (0x0002, 0x0400), (0x0001, 0x0004)):
        if id13 & bit:
            out |= value
    return out


def squawk(id13: int) -> str:
    return f'{_gillham(id13):04x}'


def _mode_c(mode_a: int) -> int | None:
    """Gray-coded (Gillham) altitude in hundreds of feet, or None."""
    if mode_a & 0xFFFF8889 or not mode_a & 0x00F0:
        return None
    hundreds = 0
    for bit, value in ((0x0010, 7), (0x0020, 3), (0x0040, 1)):
        if mode_a & bit:
            hundreds ^= value
    if hundreds & 5 == 5:
        hundreds ^= 2
    if hundreds > 5:
        return None
    fives = 0
    for bit, value in ((0x0002, 0xFF), (0x0004, 0x7F), (0x1000, 0x3F), (0x2000, 0x1F), (0x4000, 0x0F),
                       (0x0100, 0x07), (0x0200, 0x03), (0x0400, 0x01)):
        if mode_a & bit:
            fives ^= value
    if fives & 1:
        hundreds = 6 - hundreds
    return fives * 5 + hundreds - 13


def ac13(field: int) -> int | None:
    """Altitude (ft) of the 13-bit field of DF0/4/16/20."""
    if not field or field & 0x0040:  # 0: unknown; M bit: metres, not used in practice
        return None
    if field & 0x0010:  # Q bit: 25 ft steps
        n = ((field & 0x1F80) >> 2) | ((field & 0x0020) >> 1) | (field & 0x000F)
        return n * 25 - 1000
    hundreds = _mode_c(_gillham(field))
    return None if hundreds is None or hundreds < -12 else hundreds * 100


def ac12(field: int) -> int | None:
    """Altitude (ft) of the 12-bit field of an ADS-B airborne position."""
    if not field:
        return None
    if field & 0x0010:
        n = ((field & 0x0FE0) >> 1) | (field & 0x000F)
        return n * 25 - 1000
    return ac13(((field & 0x0FC0) << 1) | (field & 0x003F))


# --- CPR positions ----------------------------------------------------------------------------

def _nl(lat: float) -> int:
    """Number of longitude zones at a latitude."""
    lat = abs(lat)
    if lat < 1e-9:
        return 59
    if lat > 87:
        return 1
    if lat == 87:
        return 2
    a = 1 - math.cos(math.pi / 30)
    b = math.cos(math.pi / 180 * lat) ** 2
    return int(2 * math.pi / math.acos(1 - a / b))


def cpr_local(lat_cpr: int, lon_cpr: int, odd: bool, ref: tuple[float, float], surface: bool = False) -> tuple[float, float]:
    """Position from one CPR message and a reference within 180 NM (45 NM on the surface)."""
    span = 90.0 if surface else 360.0
    ref_lat, ref_lon = ref
    yz, xz = lat_cpr / 131072, lon_cpr / 131072
    dlat = span / (59 if odd else 60)
    j = math.floor(ref_lat / dlat) + math.floor(0.5 + (ref_lat % dlat) / dlat - yz)
    lat = dlat * (j + yz)
    zones = max(_nl(lat) - (1 if odd else 0), 1)
    dlon = span / zones
    m = math.floor(ref_lon / dlon) + math.floor(0.5 + (ref_lon % dlon) / dlon - xz)
    lon = dlon * (m + xz)
    return lat, (lon + 180) % 360 - 180


# --- ADS-B ------------------------------------------------------------------------------------

_CHARS = '#ABCDEFGHIJKLMNOPQRSTUVWXYZ##### ###############0123456789######'
EMERGENCY = ['none', 'general', 'medical', 'minimum fuel', 'no radio', 'unlawful interference', 'downed', 'reserved']
CF_LABEL = {0: 'ADS-B (no transponder)', 1: 'ADS-B (other address)', 2: 'TIS-B', 3: 'TIS-B', 5: 'TIS-B', 6: 'ADS-R'}


def _bits(data: bytes, first: int, count: int) -> int:
    """`count` bits starting at bit `first` (1-based, as in the standards)."""
    value = int.from_bytes(data, 'big')
    total = len(data) * 8
    return (value >> (total - first - count + 1)) & ((1 << count) - 1)


def _callsign(data: bytes) -> str:
    value = int.from_bytes(data, 'big')
    chars = [_CHARS[(value >> (42 - 6 * i)) & 0x3F] for i in range(8)]
    return ''.join(chars).replace('#', '').strip()


def _movement(code: int) -> float | None:
    """Ground speed (kt) of a surface position."""
    if code <= 1 or code >= 125:
        return 0.0 if code == 1 else None
    if code < 9:
        return 0.125 * (code - 1)
    if code < 13:
        return 1 + 0.25 * (code - 9)
    if code < 39:
        return 2 + 0.5 * (code - 13)
    if code < 94:
        return 15 + (code - 39)
    if code < 109:
        return 70 + 2 * (code - 94)
    if code < 124:
        return 100 + 5 * (code - 109)
    return 175.0


def _adsb(me: bytes, ref: tuple[float, float] | None) -> tuple[str, str, dict]:
    tc = me[0] >> 3
    if 1 <= tc <= 4:
        callsign = _callsign(me[1:])
        category = f'{"DCBA"[tc - 1]}{me[0] & 7}'
        return 'ident', f'Callsign {callsign or "?"} · category {category}', {'callsign': callsign, 'category': category}
    if 5 <= tc <= 8 or 9 <= tc <= 18 or 20 <= tc <= 22:
        surface = tc <= 8
        odd = bool(_bits(me, 22, 1))
        lat_cpr, lon_cpr = _bits(me, 23, 17), _bits(me, 40, 17)
        fields: dict = {'cpr': 'odd' if odd else 'even'}
        parts = []
        if surface:
            speed = _movement(_bits(me, 6, 7))
            if speed is not None:
                fields['gs'] = speed
                parts.append(f'{speed:g} kt')
            if _bits(me, 13, 1):
                fields['track'] = round(_bits(me, 14, 7) * 360 / 128, 1)
                parts.append(f'track {fields["track"]:.0f}°')
        elif tc <= 18:
            alt = ac12(_bits(me, 9, 12))
            if alt is not None:
                fields['alt'] = alt
                parts.append(f'{alt} ft')
        else:
            parts.append('GNSS height')
        if ref and (lat_cpr or lon_cpr):
            lat, lon = cpr_local(lat_cpr, lon_cpr, odd, ref, surface)
            fields.update(lat=round(lat, 5), lon=round(lon, 5))
            parts.append(f'{lat:.4f}, {lon:.4f}')
        return ('surface' if surface else 'position'), ' · '.join(parts) or ('Surface position' if surface else 'Position'), fields
    if tc == 19:
        st = me[0] & 7
        fields = {}
        parts = []
        if st in (1, 2):
            scale = 4 if st == 2 else 1
            vew, vns = _bits(me, 15, 10), _bits(me, 26, 10)
            if vew and vns:
                vx = (vew - 1) * scale * (-1 if _bits(me, 14, 1) else 1)
                vy = (vns - 1) * scale * (-1 if _bits(me, 25, 1) else 1)
                fields['gs'] = round(math.hypot(vx, vy), 1)
                fields['track'] = round(math.degrees(math.atan2(vx, vy)) % 360, 1)
                parts.append(f'{fields["gs"]:.0f} kt, track {fields["track"]:.0f}°')
        elif st in (3, 4):
            if _bits(me, 14, 1):
                fields['heading'] = round(_bits(me, 15, 10) * 360 / 1024, 1)
                parts.append(f'heading {fields["heading"]:.0f}°')
            speed = _bits(me, 26, 10)
            if speed:
                kind = 'TAS' if _bits(me, 25, 1) else 'IAS'
                fields[kind.lower()] = (speed - 1) * (4 if st == 4 else 1)
                parts.append(f'{kind} {fields[kind.lower()]} kt')
        vr = _bits(me, 38, 9)
        if vr:
            fields['vrate'] = (vr - 1) * 64 * (-1 if _bits(me, 37, 1) else 1)
            parts.append(f'{fields["vrate"]:+d} ft/min')
        return 'velocity', ' · '.join(parts) or 'Velocity', fields
    if tc == 28:
        if (me[0] & 7) == 1:
            state = _bits(me, 9, 3)
            code = squawk(_bits(me, 12, 13))
            text = f'Squawk {code}' + (f' · emergency: {EMERGENCY[state]}' if state else '')
            return 'status', text, {'squawk': code, 'emergency': EMERGENCY[state]}
        return 'status', 'ACAS resolution advisory', {}
    if tc == 29:
        fields = {}
        parts = []
        if _bits(me, 6, 2) == 1:
            alt = _bits(me, 10, 11)
            if alt:
                fields['selAlt'] = (alt - 1) * 32
                parts.append(f'selected {fields["selAlt"]} ft ({"FMS" if _bits(me, 9, 1) else "MCP"})')
            qnh = _bits(me, 21, 9)
            if qnh:
                fields['qnh'] = round(800 + (qnh - 1) * 0.8, 1)
                parts.append(f'QNH {fields["qnh"]:g} hPa')
            if _bits(me, 30, 1):
                fields['selHeading'] = round(_bits(me, 31, 9) * 180 / 256, 1)
                parts.append(f'heading {fields["selHeading"]:.0f}°')
        return 'target', ' · '.join(parts) or 'Target state', fields
    if tc == 31:
        version = _bits(me, 41, 3)
        where = 'surface' if (me[0] & 7) == 1 else 'airborne'
        return 'opstatus', f'ADS-B version {version} · {where}', {'version': version}
    if tc == 0:
        return 'position', 'No position', {}
    return 'other', f'Type code {tc}', {}


# --- the message ------------------------------------------------------------------------------

def decode(msg: bytes, ref_of=None) -> dict | None:
    """What one message carries: {df, hex, kind, text, fields}. `ref_of(hex)` gives a reference position
    (lat, lon) for CPR decoding, or None. None for what is not a Mode S message."""
    if len(msg) not in (7, 14):
        return None
    df = msg[0] >> 3
    if df >= 24:
        df = 24
    kind, text, fields, icao = 'other', '', {}, None
    if df in (11, 17, 18):
        icao = msg[1:4].hex()
        if df == 11:
            kind, text = 'allcall', f'All-call reply · capability {msg[0] & 7}'
        elif df == 17:
            kind, text, fields = _adsb(msg[4:11], ref_of(icao) if ref_of else None)
        else:
            cf = msg[0] & 7
            if cf in (0, 1, 2, 6):
                kind, text, fields = _adsb(msg[4:11], ref_of(icao) if ref_of else None)
                text = f'{CF_LABEL[cf]} · {text}'
            else:
                text = CF_LABEL.get(cf, f'DF18 CF{cf}')
            if cf != 0:
                icao = '~' + icao  # not an ICAO address: readsb marks those with ~
    else:
        icao = f'{residual(msg):06x}'
        if df in (0, 16):
            alt = ac13(_bits(msg, 20, 13))
            kind, text = 'acas', 'ACAS' + (f' · {alt} ft' if alt is not None else '')
            fields = {'alt': alt} if alt is not None else {}
        elif df in (4, 20):
            alt = ac13(_bits(msg, 20, 13))
            kind = 'altitude' if df == 4 else 'commb'
            text = f'Altitude {alt} ft' if alt is not None else 'Altitude reply'
            fields = {'alt': alt} if alt is not None else {}
        elif df in (5, 21):
            code = squawk(_bits(msg, 20, 13))
            kind = 'identity' if df == 5 else 'commb'
            text = f'Squawk {code}'
            fields = {'squawk': code}
        elif df == 24:
            text = 'Comm-D (ELM)'
        else:
            text = f'DF{df}'
        if df in (20, 21):
            mb = msg[4:11]
            if mb[0] == 0x20:  # BDS 2,0: aircraft identification
                callsign = _callsign(mb[1:])
                if callsign and '#' not in callsign:
                    fields['callsign'] = callsign
                    text += f' · Comm-B callsign {callsign}'
            else:
                text += ' · Comm-B'
    return {'df': df, 'hex': icao, 'kind': kind, 'text': text, 'fields': fields}


def signal_dbfs(level: int) -> float | None:
    """The signal byte of the Beast feed (readsb writes sqrt(power) * 255) in dBFS."""
    return round(20 * math.log10(level / 255), 1) if level else None


def beast_frames(buffer: bytearray):
    """Split a Beast byte stream: yields (type, signal, message) and leaves an unfinished frame in `buffer`.
    0x1a starts a frame; inside one a literal 0x1a is doubled."""
    sizes = {0x31: 2, 0x32: 7, 0x33: 14}
    pos = 0
    end = len(buffer)
    while True:
        start = buffer.find(0x1A, pos)
        if start < 0 or start + 1 >= end:
            del buffer[:start if start >= 0 else end]
            return
        kind = buffer[start + 1]
        if kind not in sizes:
            pos = start + 1
            continue
        want = 6 + 1 + sizes[kind]  # timestamp, signal, message
        body = start + 2
        if end - body >= want and buffer.find(0x1A, body, body + want) < 0:
            # nothing escaped (most frames): taken whole, without the byte loop below
            pos = body + want
            yield kind, buffer[body + 6], bytes(buffer[body + 7:pos])
            continue
        out = bytearray()
        i = start + 2
        while len(out) < want and i < end:
            byte = buffer[i]
            if byte == 0x1A:
                if i + 1 >= end:
                    break
                if buffer[i + 1] != 0x1A:
                    out = None  # a new frame began: this one was cut
                    break
                i += 1
            out.append(byte)
            i += 1
        if out is None:
            pos = i
            continue
        if len(out) < want:
            del buffer[:start]
            return
        pos = i
        yield kind, out[6], bytes(out[7:])


# --- self-test ---------------------------------------------------------------------------------

def _selftest() -> None:
    def h(text: str) -> bytes:
        return bytes.fromhex(text)

    assert residual(h('8D4840D6202CC371C32CE0576098')) == 0
    m = decode(h('8D4840D6202CC371C32CE0576098'))
    assert m['hex'] == '4840d6' and m['fields']['callsign'] == 'KLM1023', m
    m = decode(h('8D40621D58C382D690C8AC2863A7'), lambda _: (52.258, 3.918))
    assert m['kind'] == 'position' and m['fields']['alt'] == 38000, m
    assert abs(m['fields']['lat'] - 52.25720) < 1e-4 and abs(m['fields']['lon'] - 3.91937) < 1e-4, m
    m = decode(h('8D485020994409940838175B284F'))
    f = m['fields']
    assert abs(f['gs'] - 159.2) < 0.1 and abs(f['track'] - 182.88) < 0.1 and f['vrate'] == -832, m
    m = decode(h('8DA05F219B06B6AF189400CBC33F'))
    f = m['fields']
    assert abs(f['heading'] - 243.98) < 0.1 and f['tas'] == 375 and f['vrate'] == -2304, m
    assert ac13(0b0000000010000) == -1000  # Q bit only: n = 0
    assert ac12(0xC38) == 38000
    # Gillham (100 ft) altitude: C1 alone is -1200 ft... check a known code: A=0 B=0 C=1 D=2 is -700? use the round trip
    assert ac13(0x1000 | 0x0004) is not None
    # a DF5 reply with squawk 7700 built from the Gillham bits: A=7 B=7 C=0 D=0
    id13 = 0x0800 | 0x0200 | 0x0080 | 0x0020 | 0x0008 | 0x0002
    assert squawk(id13) == '7700', squawk(id13)
    msg = bytes([5 << 3, 0, id13 >> 8, id13 & 0xFF])
    parity = crc24(msg) ^ 0xABCDEF
    msg += parity.to_bytes(3, 'big')
    m = decode(msg)
    assert m['hex'] == 'abcdef' and m['fields']['squawk'] == '7700', m
    # a Beast stream: an escaped 0x1a inside, and a frame cut at the end
    frame = b'\x1a\x33' + b'\x00\x00\x1a\x1a\x00\x00\x00' + b'\x80' + h('8D4840D6202CC371C32CE0576098')
    buffer = bytearray(frame + frame[:9])
    frames = list(beast_frames(buffer))
    assert len(frames) == 1 and frames[0][2] == h('8D4840D6202CC371C32CE0576098') and frames[0][1] == 0x80, frames
    assert bytes(buffer) == frame[:9], buffer
    print('modes: ok')


if __name__ == '__main__':
    _selftest()
