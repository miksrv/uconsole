"""The Sensors page's API: what was heard (sensors.db, written by hub.sensors_daemon), the log of every
transmission, and the settings (frequencies). Plain `def` routes run in FastAPI's thread pool."""

import json
import sqlite3
import threading
import time
from contextlib import contextmanager

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel

from . import auth, sensorsdb, services
from .sqlutil import like
from .web import snapshot

router = APIRouter(prefix='/api/sensors', dependencies=[Depends(auth.require_auth)])

UNIT = 'uconsole-sensors.service'
MAX_POINTS = 1500  # a chart does not need more; longer ranges are thinned

_lock = threading.Lock()
_conn: sqlite3.Connection | None = None


@contextmanager
def _db():
    """One connection kept open (while Sensors is off the hub is the only one holding the WAL file)."""
    global _conn
    with _lock:
        if _conn is None:
            try:
                _conn = sensorsdb.connect()
            except sqlite3.Error as e:
                raise HTTPException(status_code=503, detail=f'Sensors database unavailable: {e}')
        try:
            yield _conn
        except BaseException:
            # a write that failed (the daemon held the file) would leave its transaction open: old data and
            # "database is locked" until the hub restarts
            _conn.rollback()
            raise


def _device(row: sqlite3.Row) -> dict:
    try:
        event = json.loads(row['data'] or '{}')
    except ValueError:
        event = {}
    return {
        'id': row['id'], 'model': row['model'], 'ident': row['ident'], 'channel': row['channel'],
        'protocol': row['protocol'], 'first': row['first'], 'last': row['last'], 'count': row['count'],
        'freq': row['freq'], 'rssi': row['rssi'], 'snr': row['snr'], 'name': row['name'],
        'values': sensorsdb.values(event), 'event': event, 'kind': sensorsdb.kind(row['model'], event),
        'places': row['places'] if 'places' in row.keys() else None,
    }


@router.get('/status')
def status():
    with _db() as db:
        state = sensorsdb.get_state(db, 'status')
        now = time.time()
        counts = db.execute(
            'SELECT COUNT(*) AS total, SUM(last > ?) AS recent, SUM(last > ?) AS hour FROM devices',
            (now - 600, now - 3600)).fetchone()
        # sensors heard since this run started, and the latest one (for "last heard" on the page)
        session = db.execute('SELECT COUNT(*) FROM devices WHERE last >= ?',
                             ((state or {}).get('since', now),)).fetchone()[0]
        latest = db.execute('SELECT id, model, name, last FROM devices ORDER BY last DESC LIMIT 1').fetchone()
    live = bool(state and not state.get('stopped') and now - state.get('heartbeat', 0) < sensorsdb.DAEMON_STALE_SECONDS)
    return {'now': now, 'live': live, 'status': state, 'devices': counts['total'] or 0,
            'recent': counts['recent'] or 0, 'hour': counts['hour'] or 0, 'session': session,
            'latest': dict(latest) if latest else None}


PLACES = '(SELECT COUNT(*) FROM places WHERE device = d.id) AS places'


@router.get('/devices-page')
def devices_page(offset: int = 0, limit: int = 100, hours: float = 0, q: str = '', kinds: str | None = None):
    """A page of the sensors, the latest heard first. `kinds`: comma-separated sensorsdb.KINDS to show (absent:
    all). Answers the page, how many match, and how many of each kind there are with the other filters."""
    limit = min(max(limit, 1), 500)
    where, args = ['d.last >= ?'], [time.time() - hours * 3600 if hours > 0 else 0]
    if q.strip():
        where.append("(d.model LIKE ? ESCAPE '\\' OR d.ident LIKE ? ESCAPE '\\' OR d.name LIKE ? ESCAPE '\\')")
        args += [like(q.strip())] * 3
    base = ' AND '.join(where)
    picked = [k for k in (kinds or '').split(',') if k in sensorsdb.KINDS] if kinds is not None else list(sensorsdb.KINDS)
    marks = ','.join('?' * len(picked)) or "''"
    with _db() as db:
        counts = dict(db.execute(f'SELECT sensor_kind(d.model, d.data) AS k, COUNT(*) FROM devices d WHERE {base} GROUP BY k',
                                 args).fetchall())
        rows = db.execute(f'SELECT d.*, {PLACES} FROM devices d WHERE {base} AND sensor_kind(d.model, d.data) IN ({marks}) '
                          'ORDER BY d.last DESC LIMIT ? OFFSET ?', (*args, *picked, limit, max(offset, 0))).fetchall()
    total = sum(counts.get(k, 0) for k in picked)
    return {'rows': [_device(r) for r in rows], 'total': total, 'kinds': {k: counts.get(k, 0) for k in sensorsdb.KINDS}}


def _one(db: sqlite3.Connection, device_id: int) -> sqlite3.Row:
    row = db.execute(f'SELECT d.*, {PLACES} FROM devices d WHERE d.id = ?', (device_id,)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail='No such sensor')
    return row


@router.get('/devices/{device_id}')
def device(request: Request, device_id: int, hours: float = 24):
    """One sensor and its readings over the last `hours`: {t: [...], series: {field: [...]}}."""
    since = time.time() - min(max(hours, 1), 24 * 365) * 3600
    with _db() as db:
        row = _one(db, device_id)
        readings = db.execute('SELECT time, data FROM readings WHERE device = ? AND time >= ? ORDER BY time',
                              (device_id, since)).fetchall()
        # the best guess of where it is: the place heard strongest (ties: the most precise, then the latest)
        place = db.execute('SELECT time, lat, lon, accuracy, rssi, snr, source FROM places WHERE device = ? '
                           'ORDER BY rssi IS NULL, rssi DESC, accuracy IS NULL, accuracy, time DESC LIMIT 1',
                           (device_id,)).fetchone()
    step = max(1, -(-len(readings) // MAX_POINTS))
    t: list[float] = []
    series: dict[str, list] = {}
    for i, r in enumerate(readings[::step]):
        values = json.loads(r['data'])
        t.append(r['time'])
        for key in values.keys() - series.keys():
            series[key] = [None] * i
        for key, column in series.items():
            column.append(values.get(key))
    return snapshot(request, {**_device(row), 'place': dict(place) if place else None, 'readings': {'t': t, 'series': series, 'step': sensorsdb.READING_SECONDS * step}})


@router.get('/devices/{device_id}/places')
def places(device_id: int):
    """Everywhere this sensor was heard, oldest first: {time, lat, lon, accuracy, rssi, snr, source}."""
    with _db() as db:
        _one(db, device_id)
        rows = db.execute('SELECT time, lat, lon, accuracy, rssi, snr, source FROM places WHERE device = ? ORDER BY time',
                          (device_id,)).fetchall()
    return [dict(r) for r in rows]


class DeviceBody(BaseModel):
    name: str | None = None


@router.post('/devices/{device_id}')
def rename(device_id: int, body: DeviceBody):
    name = (body.name or '').strip()[:40] or None
    with _db() as db:
        _one(db, device_id)
        db.execute('UPDATE devices SET name = ? WHERE id = ?', (name, device_id))
        db.commit()
    return {'ok': True}


@router.delete('/devices/{device_id}')
def forget(device_id: int):
    """The sensor, its readings, its transmissions in the log and its places. It comes back if heard again."""
    with _db() as db:
        _one(db, device_id)
        db.execute('DELETE FROM readings WHERE device = ?', (device_id,))
        db.execute('DELETE FROM packets WHERE device = ?', (device_id,))
        db.execute('DELETE FROM places WHERE device = ?', (device_id,))
        db.execute('DELETE FROM devices WHERE id = ?', (device_id,))
        db.commit()
    return {'ok': True}


@router.get('/log')
def packet_log(before: int | None = None, after: int | None = None, device: int | None = None, limit: int = 200,
               q: str = '', kinds: str | None = None):
    """Every transmission, newest first, a page at a time: `before` = older than that id, `after` = what came
    after it (the live log). `q` searches model, id and name; `kinds` as in devices-page."""
    limit = min(max(limit, 1), 1000)
    where, args = [], []
    if before:
        where.append('p.id < ?')
        args.append(before)
    if after:
        where.append('p.id > ?')
        args.append(after)
    if device:
        where.append('p.device = ?')
        args.append(device)
    if q.strip():
        where.append("(d.model LIKE ? ESCAPE '\\' OR d.ident LIKE ? ESCAPE '\\' OR d.name LIKE ? ESCAPE '\\')")
        args += [like(q.strip())] * 3
    if kinds is not None:
        picked = [k for k in kinds.split(',') if k in sensorsdb.KINDS]
        marks = ','.join('?' * len(picked)) or "''"
        where.append(f'sensor_kind(d.model, d.data) IN ({marks})')
        args += picked
    sql = ('SELECT p.id, p.time, p.device, p.freq, p.rssi, p.snr, p.data, d.name, d.model FROM packets p '
           'LEFT JOIN devices d ON d.id = p.device'
           + (' WHERE ' + ' AND '.join(where) if where else '') + ' ORDER BY p.id DESC LIMIT ?')
    with _db() as db:
        rows = db.execute(sql, (*args, limit)).fetchall()
    out = []
    for r in rows:
        event = json.loads(r['data'])
        out.append({'id': r['id'], 'time': r['time'], 'device': r['device'], 'freq': r['freq'], 'rssi': r['rssi'],
                    'snr': r['snr'], 'name': r['name'], 'event': event,
                    'kind': sensorsdb.kind(r['model'] or str(event.get('model', '')), event)})
    return out


# settings -------------------------------------------------------------------------------------

class SettingsBody(BaseModel):
    frequencies: list[float] | None = None
    hop: int | None = None
    keepDays: int | None = None


def _settings_answer() -> dict:
    return {'settings': sensorsdb.settings(), 'presets': sensorsdb.PRESETS,
            'minFreq': sensorsdb.MIN_FREQ, 'maxFreq': sensorsdb.MAX_FREQ}


@router.get('/settings')
def get_settings():
    return _settings_answer()


@router.post('/settings')
async def set_settings(body: SettingsBody):
    before = sensorsdb.settings()
    try:
        saved = sensorsdb.save_settings(body.model_dump(exclude_none=True))
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    restarted = False
    if (saved['frequencies'], saved['hop']) != (before['frequencies'], before['hop']):
        # rtl_433 takes its frequencies only when it starts
        async with services.control_lock:
            restarted = await services.restart_if_active(UNIT, service_id='sensors')
    return {**_settings_answer(), 'restarted': restarted}
