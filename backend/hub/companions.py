"""Bluetooth devices that travel with the user, kept off the maps (since 2026-12-17).

Two ways a device counts as the user's own:
- "My devices": paired with the uConsole (BlueZ says so; the scans store it too), or added by the user from
  the suggestions. Kept in bt-mine.json. Only a device with a fixed address can be listed: most phones,
  watches and earbuds change theirs every 10-20 minutes (a resolvable private address).
- Moving with the user on one track (`moving`): an address heard over at least SPAN_M of the way, in at least
  MIN_SCANS scans and in at least MIN_SHARE of the scans between the first and the last one that heard it. A
  stationary device is not heard over 300 m by BLE; a passer-by is heard a scan or two. This catches the
  user's own devices whatever their address does, and fellow travellers on a bus, who do not belong to a
  place either. Measured on tracks 11-14: the user's devices 300 m to 4.7 km and 50-100 % of the scans,
  a Seos door reader 150 m, passers-by under 15 % or a few scans.

Hidden devices are left out of the heat map (hub/heard.py) and of a track's Bluetooth dots and popups
(hub/trackheard.py); the track lists them apart. Suggestions: a fixed address that moved with the user on
MIN_TRACKS tracks or more and is neither mine nor dismissed ("Not mine")."""

import json
import sqlite3
import time

from . import btinfo
from .config import STATE_DIR
from .geo import Placer, distance_m
from .state import fresh, write_json

MINE_FILE = STATE_DIR / 'bt-mine.json'
SPAN_M = 300
MIN_SCANS = 8
MIN_SHARE = 0.5
MIN_TRACKS = 2

_moving_cache: dict[int, tuple[float, dict]] = {}   # finished track -> (its end, moving devices)


# My devices ------------------------------------------------------------------------------------------

def _file() -> dict:
    data = fresh(MINE_FILE)
    data = data if isinstance(data, dict) else {}
    return {'mine': [d for d in data.get('mine') or [] if isinstance(d, dict) and d.get('address')],
            'notMine': [a for a in data.get('notMine') or [] if isinstance(a, str)]}


def mine_addresses() -> set[str]:
    return {d['address'] for d in _file()['mine']}


def signature() -> list[str]:
    """Changes when the list does: the heat map is built again then."""
    return sorted(mine_addresses())


def change(address: str, action: str, name: str | None = None) -> None:
    """action: 'add' (mine), 'remove' (not in my list any more), 'dismiss' (not mine: no more suggestions)."""
    address = address.upper()
    data = _file()
    data['mine'] = [d for d in data['mine'] if d['address'] != address]
    data['notMine'] = [a for a in data['notMine'] if a != address]
    if action == 'add':
        data['mine'].append({'address': address, 'name': name, 'added': time.time()})
    elif action == 'dismiss':
        data['notMine'].append(address)
    elif action != 'remove':
        raise ValueError(f'unknown action {action}')
    write_json(MINE_FILE, data, indent=1)


# Moving with the user ----------------------------------------------------------------------------------

def track_scans(db: sqlite3.Connection, track_id: int) -> list[tuple[float, tuple[float, float] | None, list]]:
    """(time, (lon, lat) or None, device rows) of every Bluetooth scan of a track, placed like trackheard does."""
    placer = None
    out = []
    for at, lat, lon, data in db.execute(
            "SELECT time, lat, lon, data FROM samples WHERE track_id = ? AND kind = 'bluetooth' ORDER BY time", (track_id,)).fetchall():
        try:
            devs = json.loads(data).get('devs') or []
        except (ValueError, AttributeError):
            continue
        if lat is not None:
            spot = (lon, lat)
        else:
            if placer is None:
                placer = Placer([tuple(r) for r in db.execute(
                    'SELECT time, lon, lat FROM points WHERE track_id = ? ORDER BY time', (track_id,)).fetchall()])
            spot = placer.at(at)
        out.append((at, spot, devs))
    return out


def moving(scans: list[tuple[float, tuple[float, float] | None, list]]) -> dict[str, dict]:
    """address -> {meters, seconds, scans, share} of the devices that moved with the user in these scans."""
    seen: dict[str, list[int]] = {}
    for i, (_at, _spot, devs) in enumerate(scans):
        for row in devs:
            if row and row[0]:
                seen.setdefault(str(row[0]), []).append(i)
    out = {}
    for address, idx in seen.items():
        if len(idx) < MIN_SCANS:
            continue
        share = len(idx) / (idx[-1] - idx[0] + 1)
        if share < MIN_SHARE:
            continue
        spots = [scans[i][1] for i in idx if scans[i][1]]
        if not spots:
            continue
        lon0, lat0 = spots[0]
        span = max(distance_m(lat0, lon0, lat, lon) for lon, lat in spots)
        if span >= SPAN_M:
            out[address] = {'meters': round(span), 'seconds': round(scans[idx[-1]][0] - scans[idx[0]][0]),
                            'scans': len(idx), 'share': round(share, 2)}
    return out


def track_moving(db: sqlite3.Connection, track_id: int, ended: float | None,
                 scans: list | None = None) -> dict[str, dict]:
    """`moving` of one track; a finished track is worked out once."""
    if ended is not None:
        hit = _moving_cache.get(track_id)
        if hit and hit[0] == ended:
            return hit[1]
    result = moving(scans if scans is not None else track_scans(db, track_id))
    if ended is not None:
        _moving_cache[track_id] = (ended, result)
    return result


def hidden(scans: list, moving_now: dict[str, dict]) -> dict[str, str]:
    """address -> why it is kept off the maps ('mine', 'paired', 'moving') for the devices of these scans."""
    mine = mine_addresses()
    out: dict[str, str] = {a: 'moving' for a in moving_now}
    for _at, _spot, devs in scans:
        for row in devs:
            address = str(row[0]) if row and row[0] else ''
            if not address or out.get(address) in ('mine', 'paired'):
                continue
            if address in mine:
                out[address] = 'mine'
            elif len(row) > 3 and isinstance(row[3], dict) and row[3].get('paired'):
                out[address] = 'paired'
    return out


# The settings window ------------------------------------------------------------------------------------

def overview(db: sqlite3.Connection, paired: dict[str, tuple[str | None, dict]]) -> dict:
    """My devices (paired ones from BlueZ, then the added ones), suggestions, and what moved with the user
    on the last track. `paired`: btinfo.read() filtered to paired devices."""
    data = _file()
    listed = {d['address'] for d in data['mine']}
    devices = [{'address': a, 'name': name, **btinfo.describe(info, a), 'paired': True} for a, (name, info) in paired.items()
               if a not in listed]
    devices += [{'address': d['address'], 'name': d.get('name'), 'added': d.get('added'), **_last_known(db, d['address'])}
                for d in data['mine']]
    known = {d['address'] for d in devices} | set(data['notMine'])

    counts: dict[str, dict] = {}
    last_track = None
    for track_id, ended in db.execute(
            "SELECT id, ended FROM tracks WHERE ended IS NOT NULL AND id IN (SELECT DISTINCT track_id FROM samples WHERE kind = 'bluetooth') "
            'ORDER BY started').fetchall():
        scans = None
        if _moving_cache.get(track_id, (None,))[0] != ended:
            scans = track_scans(db, track_id)
        found = track_moving(db, track_id, ended, scans)
        last_track = {'id': track_id, 'moving': len(found)}
        for address in found:
            if address in known:
                continue
            c = counts.setdefault(address, {'tracks': 0, 'last': ended})
            c['tracks'] += 1
            c['last'] = max(c['last'], ended)
    suggested = []
    for address, c in counts.items():
        if c['tracks'] < MIN_TRACKS:
            continue
        info = _last_known(db, address)
        if info.pop('fixed', False):
            suggested.append({'address': address, 'tracks': c['tracks'], 'last': c['last'], **info})
    suggested.sort(key=lambda s: (-s['tracks'], -s['last']))
    return {'devices': devices, 'suggested': suggested[:20], 'lastTrack': last_track,
            'rule': {'meters': SPAN_M, 'scans': MIN_SCANS, 'share': MIN_SHARE, 'tracks': MIN_TRACKS}}


def _last_known(db: sqlite3.Connection, address: str) -> dict:
    """Name, description and whether the address is fixed, from the newest scan that has the device."""
    for (data,) in db.execute("SELECT data FROM samples WHERE kind = 'bluetooth' AND data LIKE ? ORDER BY time DESC LIMIT 1",
                              (f'%"{address}"%',)).fetchall():
        for row in json.loads(data).get('devs') or []:
            if row and row[0] == address:
                info = row[3] if len(row) > 3 and isinstance(row[3], dict) else None
                return {'name': row[1], **btinfo.describe(info, address), 'fixed': btinfo.fixed(address, info)}
    return {}


def _selftest() -> None:
    walk = [(i * 20.0, (0.0, i * 0.0001), []) for i in range(60)]   # about 11 m a scan, 660 m in all
    for i, (_t, _s, devs) in enumerate(walk):
        devs.append(['MINE', None, -60])                             # every scan: moves with us
        if 10 <= i < 40 and i % 3:
            devs.append(['WATCH', None, -70])                        # 2 of 3 scans over 330 m
        if 20 <= i < 26:
            devs.append(['DOOR', None, -80])                         # a stationary thing heard for 66 m
        if i in (5, 50):
            devs.append(['TWICE', None, -90])                        # far apart, but twice
    got = moving(walk)
    assert set(got) == {'MINE', 'WATCH'}, got
    assert got['MINE']['meters'] > 600 and got['WATCH']['share'] >= 0.6, got
    walk[3][2].append(['PAIRED', None, -50, {'paired': True}])
    assert hidden(walk, got) == {'MINE': 'moving', 'WATCH': 'moving', 'PAIRED': 'paired'}, hidden(walk, got)
    print('companions: ok')


if __name__ == '__main__':
    _selftest()
