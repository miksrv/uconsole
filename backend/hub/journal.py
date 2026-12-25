"""Event journal: one feed of what happened on the uConsole ("what happened while I slept").

journal.db (state dir) is written by the hub process only. Events come two ways:
- the hub's own code adds them when they happen: power (charger, low battery, shutdown), GPS fix lost while a
  track records, services started / stopped / failed, the device turned off and on, hazards near the device
  (hub/hazards.py: weather alerts, earthquakes, wildfires from the internet);
- `Watcher` copies them every POLL_SECONDS from the stores other processes write: mesh messages (mesh.db),
  NOAA alerts (alerts.db), aircraft emergencies (readsb's aircraft.json while ADS-B runs) and weather balloons
  (sondes.db: heard, burst, lost).
Each source keeps its cursor in the `state` table, so nothing is copied twice or lost while the hub is down.

Levels: info (gray), notice (blue: a message to us), warning (amber), alert (red). The sidebar badge counts
warnings and alerts after `seen`, the last event shown on the Journal page.
"""

import json
import logging
import sqlite3
import threading
import time
from pathlib import Path

from .config import STATE_DIR

DB_PATH = STATE_DIR / 'journal.db'

LEVELS = ('info', 'notice', 'warning', 'alert')
SOURCES = ('mesh', 'noaa', 'adsb', 'sondes', 'hazards', 'power', 'gps', 'track', 'services', 'system')
KEEP_DAYS = 180
POLL_SECONDS = 15
RESTART_LOOKS = 5           # so many looks that find a service starting: it does not stay up
UNITS_SECONDS = 60          # unit states for failures: one systemctl call a minute (shared with the pages)
HEARTBEAT_SECONDS = 120     # "last seen" for a power loss is this exact
BACKFILL_SECONDS = 7 * 86400  # the first run copies the last week of messages and alerts
ADSB_REPEAT_SECONDS = 3600  # the same aircraft with the same emergency is one event an hour
SONDES_SECONDS = 6 * 3600   # sondes heard within this are looked at: a flight is two hours

log = logging.getLogger('hub.journal')

SCHEMA = """
CREATE TABLE IF NOT EXISTS events (
    id     INTEGER PRIMARY KEY AUTOINCREMENT,
    time   REAL NOT NULL,
    source TEXT NOT NULL,
    level  TEXT NOT NULL,
    title  TEXT NOT NULL,
    text   TEXT,
    link   TEXT,
    key    TEXT UNIQUE,
    quiet  INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS events_time ON events (time);
CREATE INDEX IF NOT EXISTS events_source ON events (source, id);
CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value TEXT);
"""

_db: sqlite3.Connection | None = None
_lock = threading.RLock()


def _conn() -> sqlite3.Connection:
    """One connection for the hub process (its API threads and the watcher)."""
    global _db
    if _db is None:
        db = sqlite3.connect(DB_PATH, timeout=10, isolation_level=None, check_same_thread=False)
        db.row_factory = sqlite3.Row
        db.execute('PRAGMA journal_mode=WAL')
        db.execute('PRAGMA synchronous=NORMAL')
        db.executescript(SCHEMA)
        if 'quiet' not in {r['name'] for r in db.execute('PRAGMA table_info(events)')}:
            db.execute('ALTER TABLE events ADD COLUMN quiet INTEGER NOT NULL DEFAULT 0')
        _db = db
    return _db


def get_state(key: str, default=None):
    with _lock:
        row = _conn().execute('SELECT value FROM state WHERE key = ?', (key,)).fetchone()
    return json.loads(row['value']) if row else default


def set_state(key: str, value) -> None:
    with _lock:
        _conn().execute('INSERT INTO state VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
                        (key, json.dumps(value)))


def add(source: str, level: str, title: str, text: str | None = None, link: str | None = None,
        key: str | None = None, when: float | None = None, quiet: bool = False) -> int | None:
    """Record an event. With a key, an event already recorded under it is not added again. Never raises:
    the journal must not break what reports to it. `quiet`: in the journal, but no notification (a muted chat)."""
    try:
        with _lock:
            cur = _conn().execute(
                'INSERT OR IGNORE INTO events (time, source, level, title, text, link, key, quiet) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
                (when or time.time(), source, level, title, text, link, key, int(quiet)))
        if not cur.rowcount:
            return None
        _wake()
        return cur.lastrowid
    except Exception:
        log.exception('could not record %s event %r', source, title)
        return None


# reads for the API ----------------------------------------------------------------------------

def _where(sources: list[str] | None, important: bool) -> tuple[str, list]:
    clauses, args = [], []
    if sources:
        clauses.append(f"source IN ({','.join('?' * len(sources))})")
        args += sources
    if important:
        clauses.append("level IN ('warning', 'alert')")
    return (' WHERE ' + ' AND '.join(clauses)) if clauses else '', args


def page(sources: list[str] | None = None, important: bool = False, offset: int = 0, limit: int = 100) -> dict:
    where, args = _where(sources, important)
    with _lock:
        db = _conn()
        rows = db.execute(f'SELECT id, time, source, level, title, text, link FROM events{where} '
                          'ORDER BY time DESC, id DESC LIMIT ? OFFSET ?', (*args, limit, offset)).fetchall()
        total = db.execute(f'SELECT COUNT(*) FROM events{where}', args).fetchone()[0]
    return {'rows': [dict(r) for r in rows], 'total': total}


def status() -> dict:
    """Polled by every page: what is new since the Journal page was last open."""
    seen = get_state('seen', 0)
    with _lock:
        db = _conn()
        counts = db.execute('SELECT source, level, COUNT(*) AS n FROM events WHERE id > ? GROUP BY source, level',
                            (seen,)).fetchall()
        last = db.execute('SELECT MAX(id) FROM events').fetchone()[0] or 0
    new: dict[str, int] = {}
    levels = {level: 0 for level in LEVELS}
    for r in counts:
        new[r['source']] = new.get(r['source'], 0) + r['n']
        levels[r['level']] += r['n']
    return {
        'seen': seen,
        'last': last,
        'seenAt': get_state('seen_at'),
        # the badge: what needs the owner
        'warnings': levels['warning'],
        'alerts': levels['alert'],
        'new': new,
    }


# news for the desktop (the widget): notifications and their sounds ---------------------------------

NEWS_AGE = 900     # an event copied late (the hub was down) is not news after this
_waiting: set = set()   # (loop, asyncio.Event) of the requests that wait for the next event
_stopping = False


def _wake() -> None:
    for loop, event in list(_waiting):
        try:
            loop.call_soon_threadsafe(event.set)
        except RuntimeError:
            pass


def stop_waiting() -> None:
    """The hub is stopping: answer the waiting requests now, or they hold the stop until they time out."""
    global _stopping
    _stopping = True
    _wake()


def _sound(row) -> str | None:
    """What an event sounds like on the device: message (a chime), mention (three notes: a reply to us or our name
    in a channel), warning (two beeps), siren (a real NOAA alert or a hazard near the device), notice (two falling
    notes: a lesser hazard). The browser picks the same (frontend/src/lib/sound.ts)."""
    if row['level'] == 'info':
        return None
    if row['source'] == 'hazards':
        return 'siren' if row['level'] in ('alert', 'warning') else 'notice'
    if row['source'] == 'mesh':
        # from a channel only replies to us and our name are recorded (Watcher.mesh): a channel chat is a mention;
        # the rest of a channel is only told, with `message`
        return 'message' if '/chats/!' in (row['link'] or '') else 'mention'
    if row['source'] == 'noaa' and row['level'] == 'alert':
        return 'siren'
    if row['source'] == 'sondes':
        return 'notice'  # a balloon is news, not a warning: it comes at night too
    return 'warning'


# Told once and not kept: a hazard far from the device is a notification, not a line of the journal (user's
# choice). Ids are milliseconds, so they keep growing across a restart of the hub.
_passing: list[dict] = []


def tell(source: str, level: str, title: str, text: str | None = None, link: str | None = None,
         sound: str | None = None) -> None:
    """A notification for the desktop that is not recorded."""
    now = time.time()
    last = _passing[-1]['id'] if _passing else 0
    _passing.append({'id': max(int(now * 1000), last + 1), 'time': now, 'source': source, 'level': level, 'title': title,
                     'text': text, 'link': link, 'sound': sound})
    del _passing[:-50]
    _wake()


def news(after: int | None, passing: int | None = None) -> dict:
    """Events after `after` that deserve a notification: everything above info, and what NOAA heard (its tests
    too, without a sound). Without `after` only where the journal ends: what is there already is not news.
    `passing`: the same cursor for what was told without being recorded (`tell`)."""
    told = [] if passing is None else [e for e in _passing if e['id'] > passing and e['time'] > time.time() - NEWS_AGE]
    passing_last = max(_passing[-1]['id'] if _passing else 0, int(time.time() * 1000) if passing is None else passing)
    with _lock:
        db = _conn()
        last = db.execute('SELECT MAX(id) FROM events').fetchone()[0] or 0
        rows = [] if after is None else db.execute(
            "SELECT id, time, source, level, title, text, link FROM events WHERE id > ? AND quiet = 0 AND time > ? "
            "AND (level != 'info' OR source = 'noaa') ORDER BY id LIMIT 20", (after, time.time() - NEWS_AGE)).fetchall()
    if len(rows) == 20:
        last = rows[-1]['id']  # the rest with the next question
    return {'last': last, 'events': [{**dict(r), 'sound': _sound(r)} for r in rows] + told, 'passingLast': passing_last}


async def wait_news(after: int | None, timeout: float, passing: int | None = None) -> dict:
    """`news`, waiting up to `timeout` seconds for the first one: the widget keeps one such request open, so a
    notification costs no polling."""
    import asyncio
    found = await asyncio.to_thread(news, after, passing)
    if found['events'] or after is None or after > found['last'] or timeout <= 0 or _stopping:
        return found
    item = (asyncio.get_running_loop(), asyncio.Event())
    _waiting.add(item)
    try:
        # an event may have come between the read and the registration
        again = await asyncio.to_thread(news, after, passing)
        if again['last'] == found['last'] and not again['events']:
            await asyncio.wait_for(item[1].wait(), timeout)
    except asyncio.TimeoutError:
        pass
    finally:
        _waiting.discard(item)
    return await asyncio.to_thread(news, after, passing)


def mark_seen(up_to: int) -> None:
    with _lock:
        if up_to > get_state('seen', 0):
            set_state('seen', up_to)
            set_state('seen_at', time.time())


def trim() -> None:
    with _lock:
        _conn().execute('DELETE FROM events WHERE time < ?', (time.time() - KEEP_DAYS * 86400,))


# the device turned off and on ---------------------------------------------------------------------

def _boot() -> tuple[str, float]:
    boot_id = Path('/proc/sys/kernel/random/boot_id').read_text().strip()
    btime = next(float(line.split()[1]) for line in Path('/proc/stat').read_text().splitlines()
                 if line.startswith('btime'))
    return boot_id, btime


def hub_started() -> None:
    """Called once at hub start. A new boot gets "Started", and before it how the last one ended:
    a shutdown (the hub stopped with the system) or a power loss (it never stopped: the battery was cut)."""
    try:
        boot_id, btime = _boot()
    except (OSError, StopIteration):
        return
    previous = get_state('boot')
    if previous and previous.get('id') == boot_id:
        return  # the hub restarted (a deploy), not the device
    if previous:
        stop = get_state('stop')
        if stop and stop.get('boot') == previous['id'] and stop.get('system'):
            add('system', 'info', 'Shut down', when=stop['time'], key=f"stop:{previous['id']}")
        else:
            seen = get_state('heartbeat') or previous.get('time')
            add('system', 'warning', 'Turned off without a shutdown',
                'The power was cut (battery empty or removed) or the system hung. Last seen at this time.',
                when=seen, key=f"lost:{previous['id']}")
    add('system', 'info', 'Started', link='#/', when=btime, key=f'boot:{boot_id}')
    set_state('boot', {'id': boot_id, 'time': btime})


def hub_stopping(system: bool) -> None:
    """Called when the hub stops. `system`: the whole device is going down (not only the hub)."""
    try:
        boot_id, _ = _boot()
    except (OSError, StopIteration):
        return
    set_state('stop', {'boot': boot_id, 'time': time.time(), 'system': system})


# copied from the stores of other processes ----------------------------------------------------------

def _height(m: float) -> str:
    return f'{m:,.0f} m' if m < 2000 else f'{m / 1000:.1f} km'


class Watcher:
    def __init__(self, unit_states=None):
        # async () -> {service id: (name, state)}; given by main.py, which knows the services
        self.unit_states = unit_states
        self._mesh: sqlite3.Connection | None = None
        self._alerts: sqlite3.Connection | None = None
        self._sondes: sqlite3.Connection | None = None
        self._sonde_bursts: set[str] = set()  # the flights whose burst was told since the hub started
        self._services: dict[str, str] = {}
        self._tries: dict[str, int] = {}     # looks (one a minute) that found it starting
        self._looping: set[str] = set()
        self._units_at = 0.0
        self._beat_at = 0.0
        self._trim_at = 0.0

    async def run(self) -> None:
        import asyncio
        while True:
            for step in (self.mesh, self.noaa, self.adsb, self.sondes):
                try:
                    await asyncio.to_thread(step)
                except Exception:
                    log.exception('journal: %s failed', step.__name__)
            now = time.time()
            if now - self._units_at >= UNITS_SECONDS:
                self._units_at = now
                try:
                    await self.services()
                except Exception:
                    log.exception('journal: services failed')
                try:
                    from . import health
                    health.journal_changes(await asyncio.to_thread(health.collect))
                except Exception:
                    log.exception('journal: health failed')
            try:
                if now - self._beat_at >= HEARTBEAT_SECONDS:
                    self._beat_at = now
                    set_state('heartbeat', now)
                if now - self._trim_at >= 86400:
                    self._trim_at = now
                    trim()
            except Exception:
                log.exception('journal: upkeep failed')
            await asyncio.sleep(POLL_SECONDS)

    # mesh: direct messages, and in channels only replies to us and our name (not reactions)
    def mesh(self) -> None:
        from . import meshdb
        if self._mesh is None:
            if not meshdb.DB_PATH.exists():
                return
            self._mesh = meshdb.connect()
        db = self._mesh
        cursor = get_state('mesh_id')
        if cursor is None:
            row = db.execute('SELECT MIN(id) - 1 FROM messages WHERE rx_time > ?',
                             (time.time() - BACKFILL_SECONDS,)).fetchone()
            cursor = row[0] if row and row[0] is not None else (
                db.execute('SELECT MAX(id) FROM messages').fetchone()[0] or 0)
        rows = db.execute("SELECT * FROM messages WHERE id > ? AND direction = 'in' AND emoji = 0 ORDER BY id LIMIT 500",
                          (cursor,)).fetchall()
        if not rows:
            set_state('mesh_id', cursor)
            return
        names_me = meshdb._mention_test(db)
        mutes = meshdb.muted(db)
        channels = {c['index']: c['name'] for c in meshdb.get_state(db, 'channels', [])}
        mine: dict[str, set[int]] = {}
        for r in rows:
            key = r['conversation']
            if key not in mine:
                mine[key] = meshdb._my_packets(db, key)
            mention = meshdb._is_mention(r, names_me, mine[key])
            sender = meshdb._names_of(db, r['from_id']).get(r['from_id'], {})
            name = sender.get('long') or sender.get('short') or r['from_id'] or 'Unknown node'
            # the rest of a channel's chatter is told, not recorded: a chime on the device as in the browser
            # (user's rule 2026-12-19: both sound alike; a muted channel sounds only for a reply to us or our name)
            if not key.startswith('dm:') and not mention:
                if key not in mutes and r['rx_time'] > time.time() - NEWS_AGE:
                    channel = channels.get(r['channel'], f"channel {r['channel']}") if key.startswith('ch:') else key[4:]
                    tell('mesh', 'notice', f'{name} in {channel}', r['text'], f'#/mesh/chats/{key}', sound='message')
                continue
            if key.startswith('dm:'):
                title, level, link = f'{name}: direct message', 'notice', f'#/mesh/chats/{key[3:]}'
            else:
                channel = channels.get(r['channel'], f"channel {r['channel']}") if key.startswith('ch:') else key[4:]
                title = f"{name} {'replied to you' if r['reply_id'] in mine[key] else 'mentioned you'} in {channel}"
                level, link = 'notice', f'#/mesh/chats/{key}'
            # a muted chat is quiet, except for a reply to us or our name in it (the same rule as in the browser)
            add('mesh', level, title, r['text'], link, key=f"mesh:{r['id']}", when=r['rx_time'],
                quiet=key in mutes and not mention)
        set_state('mesh_id', rows[-1]['id'])

    # NOAA: every alert the watcher stored
    def noaa(self) -> None:
        from . import alerts
        if self._alerts is None:
            if not alerts.DB_PATH.exists():
                return
            self._alerts = alerts.connect()
        db = self._alerts
        cursor = get_state('noaa_id')
        if cursor is None:
            row = db.execute('SELECT MIN(id) - 1 FROM alerts WHERE received > ?',
                             (time.time() - BACKFILL_SECONDS,)).fetchone()
            cursor = row[0] if row and row[0] is not None else (
                db.execute('SELECT MAX(id) FROM alerts').fetchone()[0] or 0)
        rows = db.execute('SELECT * FROM alerts WHERE id > ? ORDER BY id LIMIT 200', (cursor,)).fetchall()
        level_of = {'warning': 'alert', 'watch': 'warning', 'statement': 'notice', 'test': 'info'}
        for r in rows:
            areas = ', '.join(a.get('label', '') for a in json.loads(r['areas'] or '[]')) or r['originator']
            until = time.strftime('%b %d %H:%M', time.localtime(r['expires'])) if r['expires'] else None
            # the same alert already came from the internet (hub/hazards.py): recorded, but no second siren
            from . import hazards
            add('noaa', level_of.get(r['level'], 'warning'), r['name'],
                f'{areas}' + (f' · until {until}' if until else ''), '#/noaa', key=f"noaa:{r['id']}", when=r['received'],
                quiet=hazards.told(r['event'], [a.get('code', '') for a in json.loads(r['areas'] or '[]')]))
        set_state('noaa_id', rows[-1]['id'] if rows else cursor)

    # Sondes: a weather balloon heard (told on the desktop), its burst and where it was lost (journal only).
    # No cursor: each event has a key, so asking again adds nothing.
    def sondes(self) -> None:
        from . import sondesdb
        if self._sondes is None:
            if not sondesdb.DB_PATH.exists():
                return
            db = sqlite3.connect(f'file:{sondesdb.DB_PATH}?mode=ro', uri=True, timeout=5, check_same_thread=False)
            db.row_factory = sqlite3.Row
            self._sondes = db
        db = self._sondes
        now = time.time()
        for r in db.execute('SELECT * FROM sondes WHERE last > ? ORDER BY first', (now - SONDES_SECONDS,)).fetchall():
            link = f"#/sondes/flight/{r['id']}"
            model = r['subtype'] or r['type'] or 'sonde'
            # the serial in the key: a flight forgotten on the page and heard again is told again, a number
            # given to another sonde after it is not mixed up with it
            key = f"sonde:{r['id']}:{r['serial']}"
            site = sondesdb.launch_site(r)
            heard = [f"{model} on {r['freq'] / 1e6:.2f} MHz" if r['freq'] else model]
            if r['first_alt'] is not None:
                heard.append(f"first heard at {_height(r['first_alt'])}")
            if site:
                heard.append(f"launched from {site['name'].split(',')[0].split('(')[0].strip()}")
            add('sondes', 'notice', f"Weather balloon {r['serial']} heard", ', '.join(heard) + '.', link, key=f'{key}:heard', when=r['first'])
            fell = r['max_alt'] is not None and r['last_alt'] is not None and r['max_alt'] - r['last_alt'] > sondesdb.BURST_DROP_M
            # a burst is told when the sonde was seen rising to it: first heard on its way down, its top is not known
            rose = fell and r['first_alt'] is not None and r['max_alt'] - r['first_alt'] > sondesdb.BURST_DROP_M
            if rose and key not in self._sonde_bursts:
                # told once: the frames are read for it (the top itself may not have been heard, sondesdb.burst)
                self._sonde_bursts.add(key)
                frames = db.execute('SELECT time, alt, vel_v FROM frames WHERE sonde = ? ORDER BY time', (r['id'],)).fetchall()
                top = sondesdb.burst(frames) or {'alt': r['max_alt'], 'time': r['max_alt_time'], 'heard': True}
                title = f"burst at {_height(top['alt'])}" if top['heard'] else f"burst at about {_height(top['alt'])}"
                text = 'It is falling now.' if top['heard'] else f"Heard up to {_height(r['max_alt'])}, then falling: the top itself was not heard."
                add('sondes', 'info', f"Weather balloon {r['serial']} {title}", text, link, key=f'{key}:burst', when=top['time'])
            if now - r['last'] > sondesdb.AIR_SECONDS:
                frame = db.execute('SELECT dist FROM frames WHERE sonde = ? ORDER BY id DESC LIMIT 1', (r['id'],)).fetchone()
                text = f"Last heard {'falling' if fell else 'rising'} at {_height(r['last_alt'])}" if r['last_alt'] is not None else 'Not heard any more'
                if frame and frame['dist'] is not None:
                    text += f", {frame['dist'] / 1000:.0f} km away"
                add('sondes', 'info', f"Weather balloon {r['serial']} lost", f"{text}, after {r['frames']} frames.", link,
                    key=f'{key}:lost', when=r['last'])

    # ADS-B: an aircraft squawking 7500 / 7600 / 7700 or reporting an emergency, while readsb runs
    def adsb(self) -> None:
        from . import adsb_api
        raw = adsb_api._fresh_aircraft()
        # the full listing (with the aircraft database) only when something squawks or reports an emergency
        if not raw or not any(a.get('emergency') not in (None, 'none') or a.get('squawk') in adsb_api.EMERGENCY_SQUAWKS
                              for a in raw.get('aircraft', [])):
            return
        _, aircraft = adsb_api.aircraft_now()
        now = time.time()
        for a in aircraft:
            if not a['emergency']:
                continue
            prefix = f"adsb:{a['hex']}:{a['emergency']}:"
            with _lock:
                recent = _conn().execute('SELECT 1 FROM events WHERE key >= ? AND key < ? AND time > ?',
                                         (prefix, prefix + '~', now - ADSB_REPEAT_SECONDS)).fetchone()
            if recent:
                continue
            name = a.get('flight') or a.get('reg') or a['hex'].upper()
            details = [f"squawk {a['squawk']}" if a.get('squawk') else None,
                       f"{a['alt']:,} ft".replace(',', ' ') if isinstance(a.get('alt'), int) else None,
                       f"{a['dist']} km away" if a.get('dist') is not None else None,
                       a.get('type') or None]
            add('adsb', 'alert', f"{name}: {a['emergency']}", ' · '.join(d for d in details if d),
                f"#/adsb/aircraft/{a['hex']}", key=f'{prefix}{int(now)}', when=now)

    # services: one that failed, or stopped by itself while it was meant to run
    async def services(self) -> None:
        if self.unit_states is None:
            return
        states = await self.unit_states()
        for service_id, (name, state) in states.items():
            before = self._services.get(service_id)
            self._services[service_id] = state
            # one that ends and is started again by systemd all the time never becomes `failed`
            tries = self._tries[service_id] = max(0, self._tries.get(service_id, 0) + (1 if state == 'starting' else -1))
            if tries == RESTART_LOOKS and service_id not in self._looping:
                self._looping.add(service_id)
                add('services', 'warning', f'{name} does not stay up', 'It ends and starts again. Look at its log, or stop it.',
                    service_link(service_id))
            elif not tries:
                self._looping.discard(service_id)
            if before is None or before == state:
                continue
            if state == 'failed':
                add('services', 'alert', f'{name} failed', 'It stopped with an error. Start it again on its page or on the Overview.',
                    service_link(service_id))
            elif before == 'running' and state == 'stopped' and time.time() - _controlled.get(service_id, 0) > UNITS_SECONDS + 30:
                add('services', 'warning', f'{name} stopped by itself', None, service_link(service_id))


# the hub page of each service (filled by main.py from services.toml); one without a page opens the Overview,
# where every service has its Start and Stop
service_pages: dict[str, str] = {}


def service_link(service_id: str) -> str:
    return service_pages.get(service_id, '#/')


# what the hub itself started or stopped: told by main.py, so the watcher does not report it as "by itself"
_controlled: dict[str, float] = {}


def controlled(service_id: str, hold: float = 0) -> None:
    """The hub is about to stop or restart this service itself (no event of its own). hold: seconds it
    stays stopped on purpose (a pause), on top of the watcher's own allowance (it looks once in UNITS_SECONDS,
    so a stop the hub made is seen up to that much later: with 30 s alone it was reported as "by itself")."""
    _controlled[service_id] = time.time() + hold


def service_action(service_id: str, name: str, action: str, why: str | None = None) -> None:
    controlled(service_id)
    title = {'start': f'{name} started', 'stop': f'{name} stopped', 'restart': f'{name} restarted'}.get(action, f'{name}: {action}')
    add('services', 'info', title, why, service_link(service_id))
