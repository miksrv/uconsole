"""The Sondes page's API: the flights heard (sondes.db, written by hub.sondes_daemon), the log of every frame,
what is in the air now (for the maps), and the settings. Plain `def` routes run in FastAPI's thread pool."""

import asyncio
import calendar
import re
import sqlite3
import struct
import threading
import time
from contextlib import contextmanager

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

from . import auth, location, services, sondesdb
from .sondes_status import SAMPLES_DIR, STATUS_FILE
from .sqlutil import like
from .state import read_json
from .web import snapshot

router = APIRouter(prefix='/api/sondes', dependencies=[Depends(auth.require_auth)])

USER_AGENT = 'uconsole-hub/1.0'  # neutral: nothing about the user or the device
UNIT = 'uconsole-sondes.service'
MAX_POINTS = 1500   # a chart or a path on the map does not need more; longer flights are thinned
TRAIL_POINTS = 300  # the path of a sonde in the air on the main map
PAST_POINTS = 150   # the path of an old flight among the others
STATUS_STALE_SECONDS = 15  # the daemon writes its status every 2 s

_lock = threading.Lock()
_conn: sqlite3.Connection | None = None

# what a frame's columns are called in the answers
_SERIES = ('time', 'lat', 'lon', 'alt', 'temp', 'humidity', 'pressure', 'vel_h', 'heading', 'vel_v', 'snr', 'level',
           'dist', 'bearing', 'elevation', 'batt', 'sats')


@contextmanager
def _db():
    """One connection kept open (while Sondes is off the hub is the only one holding the WAL file)."""
    global _conn
    with _lock:
        if _conn is None:
            try:
                _conn = sondesdb.connect()
            except sqlite3.Error as e:
                raise HTTPException(status_code=503, detail=f'Sondes database unavailable: {e}')
        try:
            yield _conn
        except BaseException:
            # a write that failed (the daemon held the file) would leave its transaction open: old data and
            # "database is locked" until the hub restarts
            _conn.rollback()
            raise


def _daemon_status() -> dict | None:
    """The daemon's last report, None when it does not run."""
    data = read_json(STATUS_FILE)
    if not isinstance(data, dict):
        return None
    if data.get('stopped'):
        return data  # it ended with an error: the page says which
    return data if time.time() - data.get('heartbeat', 0) < STATUS_STALE_SECONDS else None


def _flight(row: sqlite3.Row, now: float | None = None) -> dict:
    kind = row['type'] or ''
    return {
        'id': row['id'], 'serial': row['serial'], 'type': kind, 'subtype': row['subtype'],
        'model': sondesdb.MODELS.get(kind.upper(), kind) if not row['subtype'] else row['subtype'],
        'freq': row['freq'], 'first': row['first'], 'last': row['last'], 'frames': row['frames'],
        'maxAlt': row['max_alt'], 'maxAltTime': row['max_alt_time'],
        'firstPlace': None if row['first_lat'] is None else {'lat': row['first_lat'], 'lon': row['first_lon'], 'alt': row['first_alt']},
        'lastPlace': None if row['last_lat'] is None else {'lat': row['last_lat'], 'lon': row['last_lon'], 'alt': row['last_alt']},
        'phase': sondesdb.phase(row, now), 'site': sondesdb.launch_site(row),
    }


def _thin(rows: list, limit: int) -> list:
    """Every n-th row, the last one always."""
    step = max(1, -(-len(rows) // limit))
    thinned = rows[::step]
    if rows and thinned[-1] is not rows[-1]:
        thinned.append(rows[-1])
    return thinned


@router.get('/status')
def status():
    state = _daemon_status()
    now = time.time()
    with _db() as db:
        counts = db.execute('SELECT COUNT(*) AS total, SUM(last > ?) AS air FROM sondes', (now - sondesdb.AIR_SECONDS,)).fetchone()
        frames = db.execute('SELECT SUM(frames) FROM sondes').fetchone()[0]
        latest = db.execute('SELECT * FROM sondes ORDER BY last DESC LIMIT 1').fetchone()
    live = bool(state and not state.get('stopped'))
    return {'now': now, 'live': live, 'status': state, 'flights': counts['total'] or 0, 'air': counts['air'] or 0,
            'frames': frames or 0, 'latest': _flight(latest, now) if latest else None}


@router.get('/flights-page')
def flights_page(offset: int = 0, limit: int = 100, q: str = ''):
    """A page of the flights, the latest heard first. `q` searches the serial number and the model."""
    limit = min(max(limit, 1), 500)
    where, args = '', []
    if q.strip():
        where = " WHERE serial LIKE ? ESCAPE '\\' OR type LIKE ? ESCAPE '\\' OR subtype LIKE ? ESCAPE '\\'"
        args = [like(q.strip())] * 3
    now = time.time()
    with _db() as db:
        total = db.execute(f'SELECT COUNT(*) FROM sondes{where}', args).fetchone()[0]
        rows = db.execute(f'SELECT * FROM sondes{where} ORDER BY last DESC LIMIT ? OFFSET ?', (*args, limit, max(offset, 0))).fetchall()
    return {'rows': [_flight(r, now) for r in rows], 'total': total}


def _one(db: sqlite3.Connection, sonde: int) -> sqlite3.Row:
    row = db.execute('SELECT * FROM sondes WHERE id = ?', (sonde,)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail='No such flight')
    return row


@router.get('/flights/{sonde}')
def flight(request: Request, sonde: int):
    """One flight: its frames as columns (thinned to MAX_POINTS), where it was last seen from here, and the
    landing forecast."""
    with _db() as db:
        row = _one(db, sonde)
        frames = db.execute(f"SELECT {', '.join(_SERIES)} FROM frames WHERE sonde = ? ORDER BY time", (sonde,)).fetchall()
    answer = _flight(row)
    answer['forecast'] = sondesdb.forecast(frames, answer['site'])
    answer['burst'] = sondesdb.burst(frames)
    answer['samples'] = [s for s in _samples() if _of_flight(s, row)]
    thinned = _thin(frames, MAX_POINTS)
    answer['series'] = {key: [f[key] for f in thinned] for key in _SERIES}
    answer['seen'] = None
    if frames and frames[-1]['dist'] is not None:
        last = frames[-1]
        answer['seen'] = {'dist': last['dist'], 'bearing': last['bearing'], 'elevation': last['elevation'],
                          'snr': last['snr'], 'level': last['level']}
    far = max((f for f in frames if f['dist'] is not None), key=lambda f: f['dist'], default=None)
    answer['farthest'] = None if far is None else {'dist': far['dist'], 'alt': far['alt'], 'elevation': far['elevation'], 'time': far['time']}
    return snapshot(request, answer)


@router.delete('/flights/{sonde}')
def forget(sonde: int):
    """The flight and its frames. It comes back if the sonde is heard again."""
    with _db() as db:
        _one(db, sonde)
        sondesdb.forget(db, sonde)
        db.commit()
    return {'ok': True}


@router.get('/air')
def air(request: Request):
    """The sondes heard in the last AIR_SECONDS, for the maps: where each is, its path so far, where it lands."""
    now = time.time()
    out = []
    with _db() as db:
        rows = db.execute('SELECT * FROM sondes WHERE last > ? ORDER BY last DESC', (now - sondesdb.AIR_SECONDS,)).fetchall()
        for row in rows:
            frames = db.execute('SELECT time, lat, lon, alt, vel_h, heading, vel_v, temp, humidity FROM frames WHERE sonde = ? ORDER BY time',
                                (row['id'],)).fetchall()
            if not frames:
                continue
            item = _flight(row, now)
            last = frames[-1]
            item.update(lat=last['lat'], lon=last['lon'], alt=last['alt'], velH=last['vel_h'], heading=last['heading'],
                        velV=last['vel_v'], temp=last['temp'], humidity=last['humidity'],
                        path=[[f['lon'], f['lat'], f['alt']] for f in _thin(frames, TRAIL_POINTS)],
                        forecast=sondesdb.forecast(frames, item['site']))
            out.append(item)
    # no clock in it: an answer that did not change is told as such (ETag), and the map is not drawn again
    return snapshot(request, {'station': location.load(), 'sondes': out})


@router.get('/paths')
def paths(request: Request, limit: int = 30):
    """The paths of the latest flights (thinned), for the page's map: where they usually go. Each with what
    the list tells of a flight: a click on a path says whose it is."""
    limit = min(max(limit, 1), 200)
    out = []
    with _db() as db:
        rows = db.execute('SELECT * FROM sondes WHERE frames > 1 ORDER BY last DESC LIMIT ?', (limit,)).fetchall()
        for row in rows:
            frames = db.execute('SELECT lon, lat, alt FROM frames WHERE sonde = ? ORDER BY time', (row['id'],)).fetchall()
            # the phase is left out: it changes with the clock alone, and an answer that did not change is told as such
            out.append({**{k: v for k, v in _flight(row).items() if k != 'phase'},
                        'path': [[f['lon'], f['lat'], f['alt']] for f in _thin(frames, PAST_POINTS)]})
    return snapshot(request, out)


@router.get('/log')
def frame_log(before: int | None = None, after: int | None = None, sonde: int | None = None, limit: int = 200, q: str = ''):
    """Every frame, newest first, a page at a time: `before` = older than that id, `after` = what came after
    it (the live log). `q` searches the serial number."""
    limit = min(max(limit, 1), 1000)
    where, args = [], []
    if before:
        where.append('f.id < ?')
        args.append(before)
    if after:
        where.append('f.id > ?')
        args.append(after)
    if sonde:
        where.append('f.sonde = ?')
        args.append(sonde)
    if q.strip():
        where.append("s.serial LIKE ? ESCAPE '\\'")
        args.append(like(q.strip()))
    sql = ('SELECT f.*, s.serial, s.type, s.subtype, s.freq FROM frames f LEFT JOIN sondes s ON s.id = f.sonde'
           + (' WHERE ' + ' AND '.join(where) if where else '') + ' ORDER BY f.id DESC LIMIT ?')
    with _db() as db:
        rows = db.execute(sql, (*args, limit)).fetchall()
    out = []
    for r in rows:
        item = {k: r[k] for k in ('id', 'sonde', 'time', 'frame', 'lat', 'lon', 'alt', 'vel_h', 'heading', 'vel_v', 'temp',
                                  'humidity', 'pressure', 'batt', 'sats', 'level', 'snr', 'dist', 'bearing', 'elevation',
                                  'serial', 'freq')}
        item['model'] = r['subtype'] or r['type']
        item['sondeTime'] = r['sonde_time']
        out.append(item)
    return out


# the raw signal ---------------------------------------------------------------------------------

_SAMPLES_NAME = re.compile(r'^(\d{8}-\d{6})-(\d{9})-(\d{4,6})-s16\.raw$')
SAMPLES_WRITING_SECONDS = 15  # written to within this: the daemon still has the file open


def _samples() -> list[dict]:
    """The files of raw signal kept by the daemon (`keepSamples`), the newest first."""
    out = []
    try:
        files = sorted(SAMPLES_DIR.iterdir(), reverse=True)
    except OSError:
        return out
    now = time.time()
    for path in files:
        match = _SAMPLES_NAME.match(path.name)
        if not match:
            continue
        try:
            stat = path.stat()
        except OSError:
            continue  # deleted meanwhile
        rate = int(match[3])
        out.append({'name': path.name, 'start': calendar.timegm(time.strptime(match[1], '%Y%m%d-%H%M%S')), 'end': stat.st_mtime,
                    'freq': int(match[2]), 'rate': rate, 'size': stat.st_size, 'seconds': stat.st_size / 4 / rate,
                    'writing': now - stat.st_mtime < SAMPLES_WRITING_SECONDS})
    return out


def _of_flight(sample: dict, row: sqlite3.Row) -> bool:
    """Kept on the flight's frequency while the sonde was heard."""
    return sample['freq'] == row['freq'] and sample['start'] <= row['last'] and sample['end'] >= row['first']


def _sample(name: str):
    if not _SAMPLES_NAME.match(name):
        raise HTTPException(status_code=404, detail='No such file')
    return SAMPLES_DIR / name


@router.get('/samples')
def samples():
    """Every file of raw signal, each with the flights heard while it was kept."""
    files = _samples()
    if files:
        with _db() as db:
            rows = db.execute('SELECT id, serial, freq, first, last FROM sondes WHERE last >= ? AND first <= ?',
                              (min(f['start'] for f in files), max(f['end'] for f in files))).fetchall()
        for f in files:
            f['flights'] = [{'id': r['id'], 'serial': r['serial']} for r in rows if _of_flight(f, r)]
    return files


@router.get('/samples/{name}')
def sample(name: str):
    """A file as a two-channel WAV (I left, Q right): what SDR programs and the decoders of project RS open
    as it is. The header is put in front while it is sent, nothing is copied."""
    path = _sample(name)
    try:
        size = path.stat().st_size // 4 * 4
    except OSError:
        raise HTTPException(status_code=404, detail='No such file')
    rate = int(_SAMPLES_NAME.match(name)[3])
    header = (b'RIFF' + struct.pack('<I', 36 + size) + b'WAVEfmt ' + struct.pack('<IHHIIHH', 16, 1, 2, rate, rate * 4, 4, 16)
              + b'data' + struct.pack('<I', size))

    def stream():
        yield header
        left = size
        with path.open('rb') as f:
            while left > 0 and (chunk := f.read(min(left, 1 << 20))):
                left -= len(chunk)
                yield chunk

    return StreamingResponse(stream(), media_type='audio/wav', headers={
        'Content-Length': str(len(header) + size), 'Content-Disposition': f'attachment; filename="sonde-{name[:-4]}-iq.wav"'})


@router.delete('/samples/{name}')
def delete_sample(name: str):
    path = _sample(name)
    try:
        if time.time() - path.stat().st_mtime < SAMPLES_WRITING_SECONDS:
            raise HTTPException(status_code=409, detail='Sondes is writing to this file now. Stop Sondes or wait until the signal is gone.')
        path.unlink()
    except FileNotFoundError:
        pass
    except OSError as e:
        raise HTTPException(status_code=500, detail=f'The file was not deleted: {e}')
    return {'ok': True}


# settings -------------------------------------------------------------------------------------

class SettingsBody(BaseModel):
    frequencies: list[float] | None = None
    scan: bool | None = None
    gain: float | None = None
    keepSamples: bool | None = None


def _settings_answer() -> dict:
    here = sondesdb.station()
    return {'settings': sondesdb.settings(), 'minFreq': sondesdb.MIN_FREQ, 'maxFreq': sondesdb.MAX_FREQ,
            'maxFrequencies': sondesdb.MAX_FREQUENCIES,
            # the launch sites around, computed here: the position goes nowhere
            'sites': sondesdb.nearby_sites(here['lat'], here['lon']) if here else [], 'located': bool(here),
            'sitesTotal': sondesdb.sites_info()['total'], 'sitesUpdated': sondesdb.sites_info()['updated']}


@router.get('/settings')
def get_settings():
    return _settings_answer()


@router.post('/settings')
async def set_settings(body: SettingsBody):
    before = await asyncio.to_thread(sondesdb.settings)
    try:
        saved = await asyncio.to_thread(sondesdb.save_settings, body.model_dump(exclude_none=True))
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    restarted = False
    if saved != before:
        # the daemon reads its settings only when it starts
        async with services.control_lock:
            restarted = await services.restart_if_active(UNIT, service_id='sondes')
    return {**await asyncio.to_thread(_settings_answer), 'restarted': restarted}


_sites_lock = asyncio.Lock()


@router.post('/sites/update')
async def update_sites():
    """Fetch the world's launch sites from SondeHub, on a button of the Settings. The whole list is asked for:
    the request says nothing about where the uConsole is."""
    import httpx
    async with _sites_lock:  # two clicks at once would write one file
        return await _update_sites(httpx)


async def _update_sites(httpx):
    try:
        async with httpx.AsyncClient(timeout=30, follow_redirects=True,
                                     headers={'User-Agent': USER_AGENT, 'Accept': 'application/json'}) as client:
            answer = await client.get(sondesdb.SITES_URL)
            answer.raise_for_status()
            raw = await asyncio.to_thread(answer.json)
    except (httpx.HTTPError, ValueError) as e:
        raise HTTPException(status_code=502, detail=f'SondeHub did not answer: {e or type(e).__name__}')
    try:
        await asyncio.to_thread(sondesdb.save_sites, raw)
    except ValueError as e:
        raise HTTPException(status_code=502, detail=str(e))
    except OSError as e:
        raise HTTPException(status_code=500, detail=f'The list was not saved: {e}')
    return await asyncio.to_thread(_settings_answer)


def map_sondes() -> list[dict]:
    """The sondes in the air, as little as the general map draws (hub.maps_api)."""
    now = time.time()
    try:
        with _db() as db:
            rows = db.execute('SELECT * FROM sondes WHERE last > ? AND last_lat IS NOT NULL ORDER BY last DESC',
                              (now - sondesdb.AIR_SECONDS,)).fetchall()
            speeds = {r['id']: db.execute('SELECT vel_v FROM frames WHERE sonde = ? ORDER BY id DESC LIMIT 1', (r['id'],)).fetchone()
                      for r in rows}
    except (HTTPException, sqlite3.Error):
        return []  # the general map lives without the sondes
    return [{'id': r['id'], 'serial': r['serial'], 'model': r['subtype'] or r['type'] or '', 'lat': r['last_lat'], 'lon': r['last_lon'],
             'alt': r['last_alt'], 'velV': speeds[r['id']]['vel_v'] if speeds[r['id']] else None,
             'phase': sondesdb.phase(r, now), 'last': r['last']} for r in rows]
