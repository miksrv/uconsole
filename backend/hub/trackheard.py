"""What was heard along a track, placed on it by time: sensor transmissions (sensors.db), Bluetooth and Wi-Fi
scans (the track's own `samples`). Prototype for the map (2026-12-15): read only, nothing stored.
Bluetooth devices hub/companions.py keeps off the maps are left out of the scans and listed in `companions`.

A place comes from the fix stored with the sample, else from the track's points: interpolated between the
two points around that time when they are close enough, else the nearest point (geo.Placer).
Anything farther from a fix stays unplaced and is only counted."""

import json
import sqlite3

from fastapi import HTTPException

from . import btinfo, companions, gps, sensors_api, sensorsdb
from .geo import Placer

MARGIN = 30      # s: transmissions this long before the start / after the end still belong to the track


def _sensors(start: float, end: float, place: Placer) -> list[dict]:
    try:
        with sensors_api._db() as conn:  # the hub's one kept connection to sensors.db
            rows = conn.execute(
                'SELECT p.time, p.device, p.rssi, p.snr, p.data, d.model, d.ident, d.channel, d.name, d.count '
                'FROM packets p JOIN devices d ON d.id = p.device WHERE p.time BETWEEN ? AND ? ORDER BY p.time',
                (start - MARGIN, end + MARGIN)).fetchall()
    except HTTPException:
        return []
    out = []
    for r in rows:
        try:
            event = json.loads(r['data'] or '{}')
        except ValueError:
            event = {}
        at = place.at(r['time'])
        out.append({
            'time': r['time'], 'lon': at[0] if at else None, 'lat': at[1] if at else None,
            'device': r['device'], 'model': r['model'], 'ident': r['ident'], 'channel': r['channel'],
            'name': r['name'], 'type': event.get('type'), 'kind': sensorsdb.kind(r['model'], event), 'rssi': r['rssi'], 'snr': r['snr'],
            'values': sensorsdb.values(event), 'heardBefore': r['count'],
        })
    return out


def _described(item: list) -> list:
    """A stored Bluetooth row [address, name, dBm, details?] as [address, name, dBm, btinfo.describe(details)]."""
    return [*item[:3], btinfo.describe(item[3] if len(item) > 3 else None, str(item[0]))]


def _scans(db: sqlite3.Connection, track_id: int, kind: str, key: str, place: Placer, skip: dict | None = None) -> list[dict]:
    out = []
    for r in db.execute('SELECT time, lat, lon, data FROM samples WHERE track_id = ? AND kind = ? ORDER BY time',
                        (track_id, kind)):
        try:
            data = json.loads(r['data'])
        except ValueError:
            continue
        at = (r['lon'], r['lat']) if r['lat'] is not None else place.at(r['time'])
        items = data.get(key, [])
        n = data.get('n', 0)
        if kind == 'bluetooth':
            kept = [_described(i) for i in items if not (skip and i and i[0] in skip)]
            n, items = n - (len(items) - len(kept)), kept
        out.append({'time': r['time'], 'lon': at[0] if at else None, 'lat': at[1] if at else None, 'n': n, 'items': items})
    return out


def _companions(scans: list, moving: dict[str, dict], skip: dict[str, str]) -> list[dict]:
    """The devices kept off this track's map: why, how far and long they came along, what they are."""
    last: dict[str, list] = {}
    for _at, _spot, devs in scans:
        for row in devs:
            if row and row[0] in skip:
                last[row[0]] = row
    out = []
    for address, why in skip.items():
        row = last.get(address)
        if row is None:
            continue
        out.append({'address': address, 'name': row[1], 'why': why, **moving.get(address, {}),
                    **btinfo.describe(row[3] if len(row) > 3 else None, address)})
    out.sort(key=lambda c: (c['why'] == 'moving', -c.get('meters', 0)))
    return out


def heard(track_id: int) -> dict | None:
    follower = gps.get()
    track = follower.track(track_id)
    if not track:
        return None
    db = follower.db
    points = [(r['time'], r['lon'], r['lat']) for r in
              db.execute('SELECT time, lon, lat FROM points WHERE track_id = ? ORDER BY time', (track_id,))]
    place = Placer(points)
    end = track['ended'] or (points[-1][0] if points else track['started'])
    scans = companions.track_scans(db, track_id)
    moving = companions.track_moving(db, track_id, track['ended'], scans)
    skip = companions.hidden(scans, moving)
    return {
        'track': track_id,
        'sensors': _sensors(track['started'], end, place),
        'bluetooth': _scans(db, track_id, 'bluetooth', 'devs', place, skip),
        'companions': _companions(scans, moving, skip),
        'wifi': _scans(db, track_id, 'wifi', 'nets', place),
    }
