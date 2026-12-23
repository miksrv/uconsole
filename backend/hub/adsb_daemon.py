"""ADS-B logger: runs next to readsb while ADS-B is on (uconsole-adsb.service).

- Every Mode S message of readsb's Beast feed (127.0.0.1:30005) is decoded (hub.modes) and goes to
  the packet log in RAM (/run/uconsole-hub/adsb-packets.db, a few hours).
- Once a second readsb's aircraft.json gives the state of every aircraft: each one heard, its passes
  over the station, a thinned track, the farthest point per direction and figures per hour go to
  adsb.db on the SD card (written every few seconds in one transaction).

Run: python -m hub.adsb_daemon
"""

import json
import logging
import signal
import socket
import sqlite3
import threading
import time
from dataclasses import dataclass, field

from . import adsbdb, location, modes
from .adsbdb import SECTOR_DEG, band_of
from .geo import bearing, distance_km

BEAST = ('127.0.0.1', 30005)
AIRCRAFT_JSON = adsbdb.READSB_DIR / 'aircraft.json'
FLUSH_SECONDS = 5
PACKETS_FLUSH_SECONDS = 1
PRUNE_PACKETS_SECONDS = 60
PRUNE_SECONDS = 3600
STATION_SECONDS = 30
STALE_SECONDS = 60          # readsb keeps an aircraft this long after its last message
FRESH_POSITION = 5          # a position older than this in aircraft.json is not a new one
# a track point is kept when the aircraft turned, climbed or flew on this much since the last one
POINT_SECONDS = 30
POINT_TURN = 4.0
POINT_CLIMB = 300
PLAUSIBLE_KM = 600          # farther than this from the station is a decoding error, not a record

log = logging.getLogger('adsb')


@dataclass
class Pass:
    """One aircraft while it is heard: the sighting row and what changed since the last flush."""
    hex: str
    sighting: int
    start: float
    last: float
    callsign: str | None = None
    squawk: str | None = None
    emergency: str | None = None
    category: str | None = None
    source: str | None = None
    messages: int = 0
    positions: int = 0
    min_alt: int | None = None
    max_alt: int | None = None
    min_dist: float | None = None
    max_dist: float | None = None
    max_gs: float | None = None
    max_rssi: float | None = None
    lat: float | None = None
    lon: float | None = None
    alt: int | None = None
    readsb_messages: int | None = None   # readsb's count when last read: the first reading is the baseline
    pos_time: float = 0.0
    kept: tuple | None = None        # the last track point written: (time, alt, track)
    new: bool = True                 # the aircraft row must count this pass
    delta_messages: int = 0
    delta_positions: int = 0
    dirty: bool = True
    points: list = field(default_factory=list)


def _lo(a, b):
    return b if a is None else a if b is None else min(a, b)


def _hi(a, b):
    return b if a is None else a if b is None else max(a, b)


class Daemon:
    def __init__(self) -> None:
        self.db = adsbdb.connect()
        self.pk = adsbdb.connect_packets()
        self.stop = threading.Event()
        self.lock = threading.Lock()
        self.pending: list[tuple] = []
        self.feed = False
        self.count = 0                  # messages since the last rate figure
        self.rate = 0.0
        self.passes: dict[str, Pass] = {}
        self.json_mtime = 0.0
        self.readsb_total: int | None = None
        self.hour = int(time.time() // 3600)
        self.hour_aircraft: set[str] = set()
        self.hour_messages = 0
        self.hour_positions = 0
        self.hour_max: float | None = None
        self.coverage: dict[tuple[int, int, int], tuple] = {}
        self.station: dict | None = None
        self.forgotten = adsbdb.get_state(self.db, 'forgotten', 0)
        self.refs: dict[str, tuple[float, float]] = {}
        self.resume()

    def resume(self) -> None:
        """Passes still going on when the daemon stopped go on (a restart is not a new pass)."""
        for r in self.db.execute('SELECT * FROM sightings WHERE end >= ?', (time.time() - adsbdb.SIGHTING_GAP,)):
            self.passes[r['hex']] = Pass(
                hex=r['hex'], sighting=r['id'], start=r['start'], last=r['end'], callsign=r['callsign'], squawk=r['squawk'],
                emergency=r['emergency'], messages=r['messages'], positions=r['positions'], min_alt=r['min_alt'],
                max_alt=r['max_alt'], min_dist=r['min_dist'], max_dist=r['max_dist'], max_gs=r['max_gs'], max_rssi=r['max_rssi'],
                lat=r['last_lat'], lon=r['last_lon'], new=False, dirty=False)

    # the Beast feed ----------------------------------------------------------------------

    def _reference(self, hex_id: str):
        return self.refs.get(hex_id) or (self.station and (self.station['lat'], self.station['lon']))

    def read_beast(self) -> None:
        while not self.stop.is_set():
            try:
                with socket.create_connection(BEAST, timeout=5) as sock:
                    sock.settimeout(5)
                    self.feed = True
                    log.info('connected to readsb')
                    buffer = bytearray()
                    while not self.stop.is_set():
                        try:
                            data = sock.recv(65536)
                        except TimeoutError:
                            continue  # readsb sends a heartbeat now and then; quiet air is fine
                        if not data:
                            break
                        buffer += data
                        now = time.time()
                        rows = []
                        for kind, level, msg in modes.beast_frames(buffer):
                            if kind == 0x31:
                                continue  # Mode A/C or a heartbeat
                            try:
                                decoded = modes.decode(msg, self._reference)
                            except Exception:  # one odd frame must not end the thread: the log would stop for good
                                log.exception('cannot decode %s', msg.hex())
                                continue
                            if decoded:
                                rows.append((now, decoded['hex'], decoded['df'], decoded['kind'], decoded['text'],
                                             modes.signal_dbfs(level), msg.hex()))
                        if rows:
                            with self.lock:
                                self.pending.extend(rows)
                                self.count += len(rows)
            except OSError as e:
                if self.feed:
                    log.info('readsb feed lost: %s', e)
            self.feed = False
            self.stop.wait(3)

    def flush_packets(self) -> None:
        with self.lock:
            rows, self.pending = self.pending, []
        if rows:
            cursor = self.pk.cursor()
            cursor.execute('BEGIN')
            try:
                cursor.executemany('INSERT INTO packets (time, hex, df, kind, text, rssi, raw) VALUES (?, ?, ?, ?, ?, ?, ?)', rows)
                cursor.execute('COMMIT')
            except Exception:
                cursor.execute('ROLLBACK')  # these rows are lost (a log in RAM), the next BEGIN must still work
                raise

    def prune_packets(self) -> None:
        """Rows go in id order, so the oldest are found by scanning from the lowest id: no index on time."""
        cutoff_time = time.time() - adsbdb.KEEP_PACKETS_SECONDS
        row = self.pk.execute('SELECT id FROM packets WHERE time >= ? ORDER BY id LIMIT 1', (cutoff_time,)).fetchone()
        last = self.pk.execute('SELECT MAX(id) FROM packets').fetchone()[0] or 0
        cutoff = max(row[0] if row else last + 1, last - adsbdb.KEEP_PACKETS_ROWS)
        self.pk.execute('DELETE FROM packets WHERE id < ?', (cutoff,))

    # aircraft.json -------------------------------------------------------------------------

    def read_aircraft(self) -> None:
        try:
            mtime = AIRCRAFT_JSON.stat().st_mtime
            if mtime == self.json_mtime:
                return
            data = json.loads(AIRCRAFT_JSON.read_text())
        except (OSError, ValueError):
            return
        self.json_mtime = mtime
        now = data.get('now', time.time())
        total = data.get('messages', 0)
        if self.readsb_total is not None:
            self.hour_messages += total - self.readsb_total if total >= self.readsb_total else total
        self.readsb_total = total
        for a in data.get('aircraft', []):
            if a.get('seen', 99) < STALE_SECONDS:
                self.update(a, now)

    def new_pass(self, hex_id: str, t: float) -> Pass:
        cursor = self.db.execute('INSERT INTO sightings (hex, start, end) VALUES (?, ?, ?)', (hex_id, t, t))
        return Pass(hex=hex_id, sighting=cursor.lastrowid, start=t, last=t)

    def update(self, a: dict, now: float) -> None:
        hex_id = a['hex']
        t = now - a.get('seen', 0)
        p = self.passes.get(hex_id)
        if p is None or t - p.last > adsbdb.SIGHTING_GAP:
            p = self.passes[hex_id] = self.new_pass(hex_id, t)
        p.last = max(p.last, t)
        p.dirty = True
        self.hour_aircraft.add(hex_id)
        callsign = (a.get('flight') or '').strip()
        if callsign:
            p.callsign = callsign
        if a.get('squawk'):
            p.squawk = a['squawk']
        if a.get('emergency') and a['emergency'] != 'none':
            p.emergency = a['emergency']
        p.category = a.get('category') or p.category
        p.source = a.get('type') or p.source
        count = a.get('messages', 0)
        delta = 0 if p.readsb_messages is None else count - p.readsb_messages if count >= p.readsb_messages else count
        p.readsb_messages = count
        p.messages += delta
        p.delta_messages += delta
        if isinstance(a.get('rssi'), (int, float)) and a['rssi'] > -49.5:
            p.max_rssi = _hi(p.max_rssi, round(a['rssi'], 1))
        ground = a.get('alt_baro') == 'ground'
        alt = a.get('alt_baro') if isinstance(a.get('alt_baro'), int) else None
        if alt is not None:
            p.alt = alt
            p.min_alt, p.max_alt = _lo(p.min_alt, alt), _hi(p.max_alt, alt)
        elif ground:
            p.alt = 0
        if isinstance(a.get('gs'), (int, float)):
            p.max_gs = _hi(p.max_gs, round(a['gs'], 1))
        if 'lat' not in a or a.get('seen_pos', 99) > FRESH_POSITION:
            return
        pos_time = now - a['seen_pos']
        if pos_time <= p.pos_time + 0.2:
            return
        lat, lon = a['lat'], a['lon']
        dist = None
        if self.station:
            dist = distance_km(self.station['lat'], self.station['lon'], lat, lon)
            if dist > PLAUSIBLE_KM:
                return  # a bad decode: it must not become the last position or the CPR reference
        p.pos_time = pos_time
        p.lat, p.lon = lat, lon
        self.refs[hex_id] = (lat, lon)
        if self.station:
            p.min_dist, p.max_dist = _lo(p.min_dist, round(dist, 2)), _hi(p.max_dist, round(dist, 2))
            self.hour_max = _hi(self.hour_max, round(dist, 2))
            sector = int(bearing(self.station['lat'], self.station['lon'], lat, lon) // SECTOR_DEG) % (360 // SECTOR_DEG)
            key = (int(pos_time // 86400), sector, band_of(alt, ground))
            best = self.coverage.get(key)
            if best is None or dist > best[0]:
                self.coverage[key] = (round(dist, 2), round(lat, 5), round(lon, 5), alt, hex_id, round(pos_time, 1))
        track = a.get('track') if isinstance(a.get('track'), (int, float)) else a.get('true_heading')
        kept = p.kept
        keep = kept is None or pos_time - kept[0] >= POINT_SECONDS
        if not keep and track is not None and kept[2] is not None:
            keep = abs((track - kept[2] + 180) % 360 - 180) >= POINT_TURN
        if not keep and alt is not None and kept[1] is not None:
            keep = abs(alt - kept[1]) >= POINT_CLIMB
        if not keep and kept is not None and (kept[1] == 0) != ground:
            keep = True
        if keep:
            p.kept = (pos_time, 0 if ground else alt, track)
            gs = a.get('gs')
            p.points.append((p.sighting, round(pos_time, 1), round(lat, 6), round(lon, 6), alt, int(ground),
                             round(gs, 1) if isinstance(gs, (int, float)) else None,
                             round(track, 1) if isinstance(track, (int, float)) else None))
            p.positions += 1
            p.delta_positions += 1
            self.hour_positions += 1

    # writing -------------------------------------------------------------------------------

    def flush(self) -> None:
        forgotten = adsbdb.get_state(self.db, 'forgotten', 0)
        if forgotten != self.forgotten:
            # the history was cleared on the Settings tab: start over with what is in the air now
            self.forgotten = forgotten
            self.passes.clear()
            self.refs.clear()
            self.coverage.clear()
            self.hour_aircraft.clear()
            self.hour_messages = self.hour_positions = 0
            self.hour_max = None
            return
        now = time.time()
        db = self.db
        # What this pass wrote is taken out of memory only after the COMMIT (`written`): if the write fails
        # (disk full, database locked) everything is still here for the next pass.
        written: list = []
        db.execute('BEGIN')
        try:
            for p in list(self.passes.values()):
                points = len(p.points)
                if points:
                    db.executemany('INSERT OR IGNORE INTO positions (sighting, time, lat, lon, alt, ground, gs, track) '
                                   'VALUES (?, ?, ?, ?, ?, ?, ?, ?)', p.points[:points])
                saved = None
                if p.dirty:
                    db.execute('UPDATE sightings SET end = ?, callsign = ?, squawk = ?, emergency = ?, messages = ?, positions = ?, '
                               'min_alt = ?, max_alt = ?, min_dist = ?, max_dist = ?, max_gs = ?, max_rssi = ?, last_lat = ?, last_lon = ? '
                               'WHERE id = ?',
                               (round(p.last, 1), p.callsign, p.squawk, p.emergency, p.messages, p.positions, p.min_alt, p.max_alt,
                                p.min_dist, p.max_dist, p.max_gs, p.max_rssi, p.lat, p.lon, p.sighting))
                    db.execute(
                        'INSERT INTO aircraft (hex, first_seen, last_seen, callsign, squawk, category, source, sightings, messages, '
                        'positions, max_alt, min_dist, max_dist, max_rssi, last_lat, last_lon, last_alt) '
                        'VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?) '
                        'ON CONFLICT (hex) DO UPDATE SET last_seen = MAX(last_seen, excluded.last_seen), '
                        'callsign = COALESCE(excluded.callsign, callsign), squawk = COALESCE(excluded.squawk, squawk), '
                        'category = COALESCE(excluded.category, category), source = COALESCE(excluded.source, source), '
                        'sightings = sightings + ?, messages = messages + excluded.messages, positions = positions + excluded.positions, '
                        'max_alt = MAX(COALESCE(max_alt, excluded.max_alt), COALESCE(excluded.max_alt, max_alt)), '
                        'min_dist = MIN(COALESCE(min_dist, excluded.min_dist), COALESCE(excluded.min_dist, min_dist)), '
                        'max_dist = MAX(COALESCE(max_dist, excluded.max_dist), COALESCE(excluded.max_dist, max_dist)), '
                        'max_rssi = MAX(COALESCE(max_rssi, excluded.max_rssi), COALESCE(excluded.max_rssi, max_rssi)), '
                        'last_lat = COALESCE(excluded.last_lat, last_lat), last_lon = COALESCE(excluded.last_lon, last_lon), '
                        'last_alt = COALESCE(excluded.last_alt, last_alt)',
                        (p.hex, round(p.start, 1), round(p.last, 1), p.callsign, p.squawk, p.category, p.source, p.delta_messages,
                         p.delta_positions, p.max_alt, p.min_dist, p.max_dist, p.max_rssi, p.lat, p.lon, p.alt, 1 if p.new else 0))
                    saved = (p.delta_messages, p.delta_positions)
                written.append((p, points, saved, now - p.last > adsbdb.SIGHTING_GAP))
            coverage = dict(self.coverage)
            for (day, sector, band), (dist, lat, lon, alt, hex_id, t) in coverage.items():
                db.execute('INSERT INTO coverage (day, sector, band, dist, lat, lon, alt, hex, time) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) '
                           'ON CONFLICT (day, sector, band) DO UPDATE SET dist = excluded.dist, lat = excluded.lat, lon = excluded.lon, '
                           'alt = excluded.alt, hex = excluded.hex, time = excluded.time WHERE excluded.dist > coverage.dist',
                           (day, sector, band, dist, lat, lon, alt, hex_id, t))
            hour_messages, hour_positions = self.hour_messages, self.hour_positions
            db.execute('INSERT INTO hourly (hour, messages, aircraft, positions, max_dist) VALUES (?, ?, ?, ?, ?) '
                       'ON CONFLICT (hour) DO UPDATE SET messages = messages + excluded.messages, '
                       'aircraft = MAX(aircraft, excluded.aircraft), positions = positions + excluded.positions, '
                       'max_dist = MAX(COALESCE(max_dist, 0), COALESCE(excluded.max_dist, 0))',
                       (self.hour, hour_messages, len(self.hour_aircraft), hour_positions, self.hour_max))
            with self.lock:
                self.rate, self.count = round(self.count / FLUSH_SECONDS, 1), 0
            adsbdb.set_state(db, 'heartbeat', now)
            adsbdb.set_state(db, 'feed', self.feed)
            adsbdb.set_state(db, 'rate', self.rate)
            db.execute('COMMIT')
        except Exception:
            db.execute('ROLLBACK')
            raise
        for p, points, saved, gone in written:
            del p.points[:points]
            if saved:
                p.new = False
                p.delta_messages -= saved[0]
                p.delta_positions -= saved[1]
                p.dirty = False
            if gone:
                self.passes.pop(p.hex, None)
                self.refs.pop(p.hex, None)
        for key, value in coverage.items():
            if self.coverage.get(key) is value:
                del self.coverage[key]
        self.hour_messages -= hour_messages
        self.hour_positions -= hour_positions
        if int(now // 3600) != self.hour:
            self.hour = int(now // 3600)
            self.hour_aircraft.clear()
            self.hour_max = None

    def load_station(self) -> None:
        saved = location.load()
        self.station = {'lat': saved['lat'], 'lon': saved['lon']} if saved and 'lat' in saved else None

    # the loop ------------------------------------------------------------------------------

    def run(self) -> None:
        threading.Thread(target=self.read_beast, name='beast', daemon=True).start()
        last = {'flush': 0.0, 'packets': 0.0, 'prune_packets': time.monotonic(), 'prune': 0.0, 'station': 0.0}
        while not self.stop.is_set():
            mono = time.monotonic()
            try:
                if mono - last['station'] >= STATION_SECONDS:
                    last['station'] = mono
                    self.load_station()
                self.read_aircraft()
                if mono - last['packets'] >= PACKETS_FLUSH_SECONDS:
                    last['packets'] = mono
                    self.flush_packets()
                if mono - last['flush'] >= FLUSH_SECONDS:
                    last['flush'] = mono
                    self.flush()
                if mono - last['prune_packets'] >= PRUNE_PACKETS_SECONDS:
                    last['prune_packets'] = mono
                    self.prune_packets()
                if mono - last['prune'] >= PRUNE_SECONDS:
                    last['prune'] = mono
                    adsbdb.prune(self.db, adsbdb.settings()['keepDays'])
            except sqlite3.Error as e:
                # a locked database or a full card: the passes in memory are worth more than a restart,
                # the step is tried again at its next turn
                log.warning('database: %s', e)
            self.stop.wait(0.5)
        try:
            self.flush_packets()
            self.flush()
            adsbdb.set_state(self.db, 'heartbeat', 0)
        except sqlite3.Error as e:
            log.warning('last write failed: %s', e)


def main() -> None:
    logging.basicConfig(level=logging.INFO, format='%(levelname)s %(name)s: %(message)s')
    daemon = Daemon()
    signal.signal(signal.SIGTERM, lambda *_: daemon.stop.set())
    signal.signal(signal.SIGINT, lambda *_: daemon.stop.set())
    daemon.run()


if __name__ == '__main__':
    main()
