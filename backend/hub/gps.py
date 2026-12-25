"""The GPS: asleep until asked, then the source of the station position (hub/location.py) and of tracks.

One gpsd connection, held only while someone needs it; otherwise gpsd releases the serial port.
- a request (request()): "where am I now". The GPS wakes for up to REQUEST_S. The first good fix
  answers it as precise; without one in time the answer is the last known position, marked not precise.
  Asked by the "where am I" buttons, at hub start and when Meshtastic or ADS-B start.
- live (set_live(), the "live position" buttons of the maps and the Overview): awake until turned off. Without a
  first fix in REQUEST_S it gives up by itself (live_failed says when). Not kept across a hub restart.
- continuous: while a track is recorded, or a page asks to be followed (want(), renewed by its polls).
Every good fix goes on the position bus (location.from_gps): everyone else reads the last position there.

Tracks live in /var/lib/uconsole-hub/tracks.db. Recording survives hub restarts and reboots: the
"recording" state is in the database and the follower resumes it on start.
"""

import asyncio
import json
import logging
import sqlite3
import time
from collections import deque
from xml.sax.saxutils import escape

from . import journal, location
from .config import STATE_DIR
from .geo import distance_m

DB_PATH = STATE_DIR / 'tracks.db'
DEBUG_DIR = STATE_DIR / 'gps-debug'  # raw GPS log of each recorded track, for diagnosis
DEBUG_KEEP_DAYS = 7
DEBUG_MAX_BYTES = 50 * 1024 * 1024
GPSD = ('127.0.0.1', 2947)
LIVE_HOLD = 30           # s to keep gpsd open after the last poll of a map that follows the uConsole
REQUEST_S = 90           # how long a request waits for a fix (a cold start outdoors takes 30-60 s)
FRESH_S = 10             # a fix this recent answers a request at once
MIN_DISTANCE_M = 5       # store a point after moving this far...
MAX_INTERVAL_S = 60      # ...or at least this often while recording (stops are visible)
STREAM_LINES = 400       # the GPS page's raw view: the last lines from gpsd (NMEA and JSON)
MAX_ACCURACY_M = 150     # ignore worse fixes for tracks. gpsd's eph for this receiver is HDOP x 15 m,
                         # a pessimistic bound: 50 m (HDOP 3.3) threw away a whole walk

log = logging.getLogger('gps')

SCHEMA = """
CREATE TABLE IF NOT EXISTS tracks (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    name     TEXT NOT NULL,
    started  REAL NOT NULL,
    ended    REAL,
    points   INTEGER NOT NULL DEFAULT 0,
    distance REAL NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS points (
    track_id INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
    time     REAL NOT NULL,
    lat      REAL NOT NULL,
    lon      REAL NOT NULL,
    alt      REAL,
    speed    REAL,
    accuracy REAL
);
CREATE INDEX IF NOT EXISTS points_track ON points (track_id, time);
-- what else was seen along the track (hub/trackrec.py): kind = gps (signal quality), wifi, bluetooth.
-- lat / lon: the fix at that moment, NULL without one (the place is then taken from the points by time)
CREATE TABLE IF NOT EXISTS samples (
    track_id INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
    time     REAL NOT NULL,
    kind     TEXT NOT NULL,
    lat      REAL,
    lon      REAL,
    data     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS samples_track ON samples (track_id, kind, time);
"""


def connect() -> sqlite3.Connection:
    db = sqlite3.connect(DB_PATH, timeout=10, isolation_level=None, check_same_thread=False)
    db.row_factory = sqlite3.Row
    db.execute('PRAGMA journal_mode=WAL')
    db.execute('PRAGMA foreign_keys=ON')
    db.executescript(SCHEMA)
    return db


def _accuracy(tpv: dict) -> float | None:
    if 'eph' in tpv:
        return tpv['eph']
    if 'epx' in tpv and 'epy' in tpv:
        return max(tpv['epx'], tpv['epy'])
    return None


class RawLog:
    """While a track records: every line from gpsd (NMEA from the receiver and gpsd's JSON) and what the
    hub did with it, one file per track in DEBUG_DIR, each line prefixed with the time it arrived."""

    def __init__(self):
        self.file = None
        self.track_id: int | None = None
        self.size = 0  # counted here: asking the file (tell) is a system call for every line

    def open(self, track_id: int) -> None:
        if self.track_id == track_id and self.file:
            return
        self.close()
        try:
            DEBUG_DIR.mkdir(parents=True, exist_ok=True)
            cutoff = time.time() - DEBUG_KEEP_DAYS * 86400
            for old in DEBUG_DIR.glob('track-*.log'):
                if old.stat().st_mtime < cutoff:
                    old.unlink()
            self.file = open(DEBUG_DIR / f'track-{track_id}.log', 'a', buffering=1)
            self.size = self.file.tell()
            self.track_id = track_id
        except OSError as e:
            log.warning('GPS debug log not opened: %s', e)

    def close(self) -> None:
        if self.file:
            self.file.close()
        self.file, self.track_id = None, None

    def write(self, kind: str, text: str) -> None:
        if not self.file:
            return
        try:
            if self.size < DEBUG_MAX_BYTES:
                self.size += self.file.write(f'{time.time():.3f} {kind} {text}\n')
        except OSError:
            pass


_tasks: set[asyncio.Task] = set()


class GpsFollower:
    def __init__(self):
        self.db = connect()
        self.fix: dict | None = None        # latest TPV with a position
        self.mode = 0
        self.connected = False
        self.connected_at: float | None = None   # the last time gpsd was opened (health check)
        self.last_nmea: float | None = None      # the last NMEA line from the receiver
        self.error: str | None = None
        # for the GPS page: gpsd's latest reports as they came, and the raw stream
        self.tpv: dict | None = None
        self.sky: dict | None = None
        self.device: dict | None = None
        self.stream: deque[dict] = deque(maxlen=STREAM_LINES)
        self.seq = 0
        self.sentences: dict[str, dict] = {}   # NMEA sentence -> {count, last} since gpsd was opened
        self.wanted_until = 0.0
        self._wake = asyncio.Event()
        self._loop: asyncio.AbstractEventLoop | None = None
        self._last_point: dict | None = None
        self.skipped = 0                    # fixes dropped as too inaccurate since the track started
        self._had_fix = False
        self._lost_reported: float | None = None   # journal: when "fix lost" was last written
        self._lost_back: float | None = None
        self.request_until = 0.0
        self.live_since: float | None = None   # live position on since then (None: off)
        self.live_fix = False                  # live got its first fix (from then on it stays on without one)
        self.live_failed: float | None = None  # live gave up for want of a first fix at that time
        self._waiters: list[asyncio.Future] = []
        self._pending: list[dict] = []      # requests waiting for a fix: {'since', 'reason', 'until'}
        self.last_request: dict | None = None
        # called (as a task) when the station moved far from where readsb thinks it is
        self.on_receiver_moved = None
        row = self.db.execute('SELECT * FROM tracks WHERE ended IS NULL ORDER BY id DESC LIMIT 1').fetchone()
        self.recording: int | None = row['id'] if row else None
        self.raw = RawLog()
        if self.recording:
            self.raw.open(self.recording)
            self.raw.write('hub', 'hub started, recording resumed')

    # demand -------------------------------------------------------------------

    def want(self) -> None:
        self.wanted_until = time.time() + LIVE_HOLD
        self._kick()

    def set_live(self, on: bool) -> None:
        """The live position: the GPS stays awake and every good fix goes on the bus, until turned off."""
        if on and self.live_since is None:
            self.live_since = time.time()
            self.live_fix = self._fresh() is not None
            self.live_failed = None
            self._kick()
        elif not on:
            self.live_since = None

    def _live_on(self) -> bool:
        """Live is on; it is turned off here when no first fix came in time."""
        if self.live_since is None:
            return False
        if not self.live_fix and time.time() - self.live_since > REQUEST_S:
            self.live_since, self.live_failed = None, time.time()
            log.info('live position: no fix in %d s, off', REQUEST_S)
            return False
        return True

    def _needed(self) -> bool:
        now = time.time()
        return (self.recording is not None or self._live_on() or now < self.wanted_until
                or now < self.request_until or bool(location.holders()))

    def _fresh(self) -> dict | None:
        fix = self.fix
        return fix if self.connected and fix is not None and time.time() - fix['received'] < FRESH_S else None

    def live(self, follow: bool = False) -> dict:
        """For the maps. Only a map that follows the uConsole keeps the GPS awake."""
        if follow:
            self.want()
        return {
            'connected': self.connected,
            'mode': self.mode,
            'fix': self._fresh(),
            'error': self.error,
            'recording': self.track(self.recording) if self.recording else None,
        }

    async def request(self, reason: str) -> dict:
        """Where am I now: wake the GPS and wait for a fix, at most REQUEST_S.
        Returns {'precise', 'position'}: without a fix the position is the last known one."""
        if self._fresh():
            self._publish(self.fix)
            return self._answered(reason, time.time(), 'fix')
        loop = asyncio.get_running_loop()
        waiter = loop.create_future()
        self._waiters.append(waiter)
        started = time.time()
        pending = {'since': started, 'reason': reason, 'until': started + REQUEST_S}
        self._pending.append(pending)
        self.request_until = max(self.request_until, pending['until'])
        self._kick()
        try:
            await asyncio.wait_for(asyncio.shield(waiter), REQUEST_S)
            result = 'fix'
        except TimeoutError:
            result = 'timeout'
        finally:
            if waiter in self._waiters:
                self._waiters.remove(waiter)
            self._pending.remove(pending)
            if not self._pending:
                self.request_until = 0.0
        return self._answered(reason, started, result)

    @property
    def searching(self) -> dict | None:
        """The latest request still waiting for a fix."""
        return self._pending[-1] if self._pending else None

    def _answered(self, reason: str, started: float, result: str) -> dict:
        self.last_request = {'time': started, 'done': time.time(), 'reason': reason, 'result': result,
                             'error': self.error if result != 'fix' else None}
        return {'precise': result == 'fix', 'position': location.load(), 'request': self.last_request}

    def _publish(self, fix: dict) -> None:
        """A good fix: on the position bus, and an answer to whoever waits for one."""
        location.put_live(fix)
        try:
            location.from_gps(fix)
        except (OSError, ValueError) as e:
            log.warning('position not saved: %s', e)
        for waiter in self._waiters:
            if not waiter.done():
                waiter.set_result(fix)
        if self.on_receiver_moved and location.receiver_stale():
            location.write_receiver()
            task = asyncio.get_running_loop().create_task(self.on_receiver_moved())
            _tasks.add(task)  # kept until done: a task nobody holds may be collected half way
            task.add_done_callback(_tasks.discard)

    def status(self) -> dict:
        """What the GPS is doing, for the location card."""
        live = self._live_on()
        held = location.holders()
        state = ('recording' if self.recording else 'searching' if self.searching or (live and not self.live_fix)
                 else 'live' if live else 'held' if held else 'following' if time.time() < self.wanted_until else 'asleep')
        return {
            'state': state,
            'heldBy': held,
            'live': {'on': live, 'since': self.live_since, 'gotFix': self.live_fix, 'failed': self.live_failed},
            'recording': self.recording is not None,
            'connected': self.connected,
            'mode': location.FIX_MODES.get(self.mode, '?'),
            'fix': self._fresh(),
            'searching': self.searching,
            'lastRequest': self.last_request,
            'error': self.error,
        }

    def debug(self, after: int = 0) -> dict:
        """The GPS page: holds the GPS awake (as a map that follows), returns gpsd's latest reports and the
        stream lines newer than `after`."""
        self.want()
        # copies first: the follower appends from the event loop while this runs in a worker thread
        stream = list(self.stream)
        lines = [x for x in stream if x['seq'] > after] if after < self.seq else []
        return {
            'now': time.time(),  # ages are counted against the hub's clock, not the browser's
            'connected': self.connected,
            'connectedAt': self.connected_at,
            'error': self.error,
            'device': self.device,
            'tpv': self.tpv,
            'sky': self.sky,
            'sentences': {k: dict(v) for k, v in dict(self.sentences).items()},
            'lastNmea': self.last_nmea,
            'seq': self.seq,
            'lines': lines[-STREAM_LINES:],
            'recording': self.recording is not None,
        }

    # recording ----------------------------------------------------------------

    def start_track(self, name: str | None = None) -> dict:
        if self.recording:
            return self.track(self.recording)
        now = time.time()
        name = name or time.strftime('Track %Y-%m-%d %H:%M', time.localtime(now))
        self.recording = self.db.execute('INSERT INTO tracks (name, started) VALUES (?, ?)', (name, now)).lastrowid
        self._last_point = None
        self.skipped = 0
        self.raw.open(self.recording)
        self.raw.write('hub', f'track started, gps connected={self.connected} mode={self.mode}')
        self._lost_reported = self._lost_back = None
        journal.add('track', 'info', 'Track recording started', name, '#/map/tracks')
        self._kick()
        return self.track(self.recording)

    def stop_track(self) -> dict | None:
        if not self.recording:
            return None
        track_id, self.recording = self.recording, None
        self.raw.write('hub', 'track stopped')
        self.raw.close()
        self.db.execute('UPDATE tracks SET ended = ? WHERE id = ?', (time.time(), track_id))
        track = self.track(track_id)
        journal.add('track', 'info', 'Track recording stopped', track['name'] if track else None, f'#/map/track/{track_id}')
        return track

    def _journal_fix(self, has_fix: bool) -> None:
        """While a track records: the fix lost (at most one line in 10 min: under trees it comes and goes), and back."""
        now = time.time()
        if not has_fix:
            if self._lost_reported is None or now - self._lost_reported > 600:
                self._lost_reported, self._lost_back = now, None
                journal.add('gps', 'warning', 'GPS fix lost', 'The track records no points until the fix is back.', '#/gps')
        elif self._lost_reported is not None and self._lost_back is None:
            self._lost_back = now
            journal.add('gps', 'info', 'GPS fix back', f'After {max(1, round((now - self._lost_reported) / 60))} min.', '#/gps')

    def _record(self, fix: dict) -> None:
        track_id = self.recording  # a stop from another thread may clear it under us
        if track_id is None:
            return
        accuracy = fix.get('accuracy')
        if accuracy is not None and accuracy > MAX_ACCURACY_M:
            self.skipped += 1
            self.raw.write('hub', f'skipped: accuracy {accuracy:.0f} m')
            if self.skipped in (1, 10) or self.skipped % 100 == 0:
                log.info('track %s: %d fixes skipped, accuracy %.0f m > %d m',
                         self.recording, self.skipped, accuracy, MAX_ACCURACY_M)
            return
        last = self._last_point
        moved = distance_m(last['lat'], last['lon'], fix['lat'], fix['lon']) if last else 0.0
        if last and moved < MIN_DISTANCE_M and fix['received'] - last['received'] < MAX_INTERVAL_S:
            return
        self.raw.write('hub', f'point stored, moved {moved:.1f} m')
        self.db.execute('INSERT INTO points VALUES (?, ?, ?, ?, ?, ?, ?)',
                        (track_id, fix['received'], fix['lat'], fix['lon'], fix.get('alt'),
                         fix.get('speed'), accuracy))
        self.db.execute('UPDATE tracks SET points = points + 1, distance = distance + ? WHERE id = ?',
                        (moved, track_id))
        self._last_point = fix

    def add_sample(self, kind: str, data: dict) -> None:
        """Something seen along the track being recorded (a Wi-Fi scan, the GPS quality...)."""
        track_id = self.recording
        if track_id is None:
            return
        fix = self._fresh()
        self.db.execute('INSERT INTO samples VALUES (?, ?, ?, ?, ?, ?)',
                        (track_id, time.time(), kind, fix['lat'] if fix else None, fix['lon'] if fix else None,
                         json.dumps(data, separators=(',', ':'))))

    def sample_counts(self, track_id: int) -> dict[str, int]:
        return {r['kind']: r['n'] for r in
                self.db.execute('SELECT kind, COUNT(*) AS n FROM samples WHERE track_id = ? GROUP BY kind', (track_id,))}

    # queries ------------------------------------------------------------------

    def current(self) -> dict | None:
        """The track being recorded plus what the GPS is doing, so a stuck recording is visible."""
        if not self.recording:
            return None
        fix = self.fix
        age = time.time() - fix['received'] if fix else None
        return {**self.track(self.recording), 'gps': {
            'connected': self.connected, 'mode': self.mode, 'error': self.error,
            'fix_age': age, 'accuracy': fix.get('accuracy') if fix else None, 'skipped': self.skipped,
        }}

    def track(self, track_id: int) -> dict | None:
        row = self.db.execute('SELECT * FROM tracks WHERE id = ?', (track_id,)).fetchone()
        return dict(row) if row else None

    def tracks(self) -> list[dict]:
        return [dict(r) for r in self.db.execute('SELECT * FROM tracks ORDER BY id DESC')]

    def points(self, track_id: int) -> list[list[float]]:
        return [[r['lon'], r['lat']] for r in
                self.db.execute('SELECT lon, lat FROM points WHERE track_id = ? ORDER BY time', (track_id,))]

    def delete(self, track_id: int) -> None:
        if track_id == self.recording:
            self.stop_track()
        self.db.execute('DELETE FROM tracks WHERE id = ?', (track_id,))

    def import_track(self, name: str, points: list[dict]) -> dict:
        """A track from a file: points with lat, lon and maybe alt and time. Runs in a worker thread."""
        now = time.time()
        # a file without times still needs an order: one second a point, ending now
        if any(p.get('time') is None for p in points):
            points = [{**p, 'time': now - len(points) + i} for i, p in enumerate(points)]
        distance = sum(distance_m(a['lat'], a['lon'], b['lat'], b['lon']) for a, b in zip(points, points[1:]))
        # its own connection: on the shared one a point of the track being recorded would land in this
        # transaction (and be lost with it if the import fails)
        db = connect()
        try:
            db.execute('BEGIN')
            try:
                track_id = db.execute(
                    'INSERT INTO tracks (name, started, ended, points, distance) VALUES (?, ?, ?, ?, ?)',
                    (name.strip()[:80] or 'Imported track', points[0]['time'], points[-1]['time'], len(points), distance)
                ).lastrowid
                db.executemany('INSERT INTO points VALUES (?, ?, ?, ?, ?, NULL, NULL)',
                               [(track_id, p['time'], p['lat'], p['lon'], p.get('alt')) for p in points])
                db.execute('COMMIT')
            except Exception:
                db.execute('ROLLBACK')
                raise
        finally:
            db.close()
        return self.track(track_id)

    def gpx(self, track_id: int) -> str:
        track = self.track(track_id)
        rows = self.db.execute('SELECT * FROM points WHERE track_id = ? ORDER BY time', (track_id,))
        iso = lambda t: time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime(t))  # noqa: E731
        points = []
        for r in rows:
            ele = f'<ele>{r["alt"]:.1f}</ele>' if r['alt'] is not None else ''
            points.append(f'      <trkpt lat="{r["lat"]:.7f}" lon="{r["lon"]:.7f}">{ele}<time>{iso(r["time"])}</time></trkpt>')
        return '\n'.join([
            '<?xml version="1.0" encoding="UTF-8"?>',
            '<gpx version="1.1" creator="uConsole Hub" xmlns="http://www.topografix.com/GPX/1/1">',
            f'  <trk><name>{escape(track["name"])}</name><trkseg>',
            *points,
            '  </trkseg></trk>',
            '</gpx>',
            '',
        ])

    # gpsd loop ----------------------------------------------------------------

    def _kick(self) -> None:
        """Wakes the follower. Routes that are plain functions call this from a worker thread,
        where setting an asyncio.Event directly would not wake the loop."""
        if self._loop:
            self._loop.call_soon_threadsafe(self._wake.set)
        else:
            self._wake.set()

    async def run(self) -> None:
        self._loop = asyncio.get_running_loop()
        while True:
            if not self._needed():
                self._wake.clear()
                try:
                    # short: a service that holds the GPS (location.hold) is another process, it cannot kick
                    await asyncio.wait_for(self._wake.wait(), 10)
                except TimeoutError:
                    pass
                continue
            try:
                await self._follow()
                self.error = None
            except Exception as e:  # whatever it is (a full disk, an odd report from gpsd): the follower goes on
                self.error = ('Silent: gpsd gets nothing from the receiver' if self.connected else 'gpsd does not answer') \
                    if isinstance(e, TimeoutError) else f'gpsd: {e}'
                log.warning('%s', self.error)
                self.raw.write('hub', self.error)
            finally:
                self.connected = False
            await asyncio.sleep(3)

    async def _follow(self) -> None:
        reader, writer = await asyncio.wait_for(asyncio.open_connection(*GPSD), 5)
        try:
            # NMEA too: only written to the debug log while a track records
            writer.write(b'?WATCH={"enable":true,"json":true,"nmea":true};\n')
            await writer.drain()
            self.connected = True
            self.connected_at = time.time()
            self.sentences = {}
            self.tpv = self.sky = None
            self._had_fix = False
            log.info('gpsd connected')
            self.raw.write('hub', 'gpsd connected')
            while self._needed():
                line = await asyncio.wait_for(reader.readline(), 15)
                if not line:
                    raise OSError('gpsd closed the connection')
                if self.recording:
                    self.raw.write('nmea' if line[:1] in (b'$', b'!') else 'gpsd', line.decode(errors='replace').rstrip())
                now = time.time()
                text = line.decode(errors='replace').rstrip()
                self.seq += 1
                self.stream.append({'seq': self.seq, 'time': now, 'kind': 'json' if line[:1] == b'{' else 'nmea', 'text': text})
                if line[:1] == b'$':
                    self.last_nmea = now  # the receiver itself talks (the health check)
                    self.error = None
                    name = text[1:6]
                    entry = self.sentences.setdefault(name, {'count': 0, 'last': now})
                    entry['count'] += 1
                    entry['last'] = now
                if line[:1] != b'{':
                    continue
                msg = json.loads(line)
                kind = msg.get('class')
                if kind == 'SKY':
                    # gpsd may send the DOPs alone: keep the last satellite list then
                    if 'satellites' not in msg and self.sky:
                        msg['satellites'] = self.sky.get('satellites', [])
                    self.sky = {**msg, 'received': now}
                elif kind == 'DEVICES' and msg.get('devices'):
                    self.device = msg['devices'][0]
                elif kind == 'DEVICE':
                    self.device = {**(self.device or {}), **msg}
                if kind != 'TPV':
                    continue
                self.tpv = {**msg, 'received': now}
                self.mode = msg.get('mode', 0)
                has_fix = self.mode >= 2 and 'lat' in msg and 'lon' in msg
                if has_fix != self._had_fix:
                    self._had_fix = has_fix
                    log.info('GPS fix %s (mode %s, accuracy %s m)', 'acquired' if has_fix else 'lost',
                             self.mode, _accuracy(msg))
                    self.raw.write('hub', f"fix {'acquired' if has_fix else 'lost'} mode {self.mode}")
                    if self.recording:
                        self._journal_fix(has_fix)
                if has_fix:
                    if self.live_since is not None:
                        self.live_fix = True
                    self.fix = {
                        'lat': msg['lat'], 'lon': msg['lon'], 'alt': msg.get('altMSL', msg.get('alt')),
                        'speed': msg.get('speed'), 'track': msg.get('track'), 'accuracy': _accuracy(msg),
                        'mode': self.mode, 'received': time.time(),
                    }
                    accuracy = self.fix['accuracy']
                    if accuracy is None or accuracy <= MAX_ACCURACY_M:
                        self._publish(self.fix)
                    if self.recording:
                        self._record(self.fix)
        finally:
            writer.close()


follower: GpsFollower | None = None


def get() -> GpsFollower:
    global follower
    if follower is None:
        follower = GpsFollower()
    return follower
