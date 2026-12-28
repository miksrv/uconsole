"""The teletype: chosen events are printed the moment they come, each as a short strip.

The one case where something prints by itself, and only what the user turned on (Settings, the printer's line;
off until then). It runs while a printer is added and on. What can be chosen: alerts of the weather radio,
weather alerts and earthquakes near (as the Hazards settings say what "near" is), and the messages of the mesh
that the Mesh section notifies of (a muted chat only when it answers or names us).

The printer is connected for one strip, as for any job, so it has to be switched on and near. An event that
could not be printed is not kept for later: the next strip that comes out says how many were missed. Bluetooth
is never turned on for it (the power saver's choice stands), a printer that did not answer is left alone for
some minutes, and no more than PER_HOUR strips come out in an hour.

`python -m hub.teletype` runs the self-test.
"""

import asyncio
import json
import logging
import threading
import time

from .config import STATE_DIR
from .state import fresh, write_json

FILE = STATE_DIR / 'teletype.json'
POLL_SECONDS = 15
PER_HOUR = 10               # strips in an hour: a busy channel must not eat the roll
REST_SECONDS = 300          # after a printer that did not answer: the events of this time are counted, not tried
BATCH = 5                   # events looked at in one go
TEXT = 400                  # characters of a message or an alert's text on a strip
KINDS = ('radio', 'alerts', 'quakes', 'mesh')

log = logging.getLogger('teletype')


def settings() -> dict:
    """{on, radio, alerts, quakes, mesh, cursor, missed}: what the user chose and where the
    reading stands."""
    saved = fresh(FILE)
    saved = saved if isinstance(saved, dict) else {}
    return {'on': bool(saved.get('on')), **{kind: bool(saved.get(kind, True)) for kind in KINDS},
            'cursor': saved.get('cursor') if isinstance(saved.get('cursor'), dict) else None,
            'missed': int(saved.get('missed') or 0), 'last': saved.get('last')}


def describe() -> dict:
    """For the page: the choices and how the last strips went."""
    now = settings()
    return {**{key: now[key] for key in ('on', *KINDS, 'missed', 'last')}, 'perHour': PER_HOUR}


# the file has two writers, a request's thread (save) and the job (_keep, _forget): each reads, changes and writes
_writing = threading.Lock()


def save(patch: dict) -> dict:
    with _writing:
        now = settings()
        for kind in ('on', *KINDS):
            if isinstance(patch.get(kind), bool):
                now[kind] = patch[kind]
        if patch.get('on') is True and not settings()['on']:
            # turned on: from now on. What came before is history, not news, and nobody counts what was missed while off
            now['cursor'], now['missed'] = None, 0
        write_json(FILE, now)
    return describe()


# events -------------------------------------------------------------------------------------------

def _clip(text: str) -> str:
    text = ' '.join(str(text or '').split())
    return text if len(text) <= TEXT else text[:TEXT - 1].rstrip() + '\u2026'


def message_event(row: dict, name: str, channel: str | None, at: float) -> dict:
    """A message of the mesh. `channel`: its name, None for a direct message. `at`: when the hub saw it, since
    `rx_time` is the clock of the radio, which was found a day off (docs/notes/printing.md)."""
    return {'time': at, 'source': 'Mesh, ' + (channel if channel else 'direct message'), 'title': name, 'text': _clip(row['text'])}


def radio_event(alert: dict) -> dict:
    until = time.strftime('%d %b %H:%M', time.localtime(alert['expires'])) if alert.get('expires') else ''
    areas = ', '.join(a['label'] for a in alert.get('areas') or [])
    return {'time': alert['received'], 'source': 'Weather radio', 'title': alert['name'],
            'text': _clip('. '.join(p for p in (f'Until {until}' if until else '', areas) if p))}


def news_event(news: dict) -> dict:
    return {'time': news['time'], 'source': 'Earthquake' if news['kind'] == 'quake' else 'Weather alert', 'title': news['title'], 'text': _clip(news.get('text'))}


def _messages(now: dict, cursor: dict) -> list[dict]:
    """New messages the Mesh section would notify of (the same rule as its sounds, `journal.Watcher.mesh`): every
    message of a chat that is not muted, and of a muted one only an answer to us or our name; moves cursor['message']."""
    from . import meshdb
    if not now['mesh'] or not meshdb.DB_PATH.exists():
        return []
    db = meshdb.connect()
    try:
        last = db.execute('SELECT MAX(id) FROM messages').fetchone()[0] or 0
        if cursor.get('message') is None or cursor['message'] > last:
            cursor['message'] = last
            return []
        rows = db.execute("SELECT * FROM messages WHERE id > ? AND direction = 'in' AND emoji = 0 ORDER BY id LIMIT ?", (cursor['message'], BATCH)).fetchall()
        if not rows:
            return []
        cursor['message'] = rows[-1]['id']
        # what the Mesh section notifies of: a muted chat only when it answers us or names us
        return [message_event(dict(one['row']), one['name'], one['channel'], time.time())
                for one in meshdb.incoming(db, rows) if not one['muted'] or one['mention']]
    finally:
        db.close()


def _radio(now: dict, cursor: dict) -> list[dict]:
    """New alerts of the weather radio, its tests left out; moves cursor['radio']."""
    from . import alerts
    if not now['radio'] or not alerts.DB_PATH.exists():
        return []
    db = alerts.connect()
    try:
        last = db.execute('SELECT MAX(id) FROM alerts').fetchone()[0] or 0
        if cursor.get('radio') is None or cursor['radio'] > last:
            cursor['radio'] = last
            return []
        rows = db.execute('SELECT * FROM alerts WHERE id > ? ORDER BY id LIMIT ?', (cursor['radio'], BATCH)).fetchall()
        if rows:
            cursor['radio'] = rows[-1]['id']
        # an alert the internet told first is on paper already (the journal keeps its siren quiet by the same question)
        from . import hazards
        return [radio_event(alerts._row(r)) for r in rows if r['level'] != 'test'
                and not (now['alerts'] and hazards.told(r['event'], [a.get('code', '') for a in json.loads(r['areas'] or '[]')]))]
    finally:
        db.close()


_news_since: float | None = None    # the hazards' news live in the hub's memory, and so does the place in them


def _news(now: dict, _cursor: dict) -> list[dict]:
    """What the hazards watcher told as near since the last look: weather alerts, earthquakes."""
    global _news_since
    from . import hazards
    since, _news_since = _news_since, time.time()
    if since is None:
        return []
    found = []
    for news in hazards.news(since):
        if not news['near'] or news['kind'] not in ('alert', 'quake') or not now['alerts' if news['kind'] == 'alert' else 'quakes']:
            continue
        # an alert the weather radio already told (hazards tells it quietly) is on paper from the radio
        if news['kind'] == 'alert' and news.get('sound') is None and now['radio']:
            continue
        found.append(news_event(news))
    return found


def gather() -> tuple[list[dict], dict]:
    """The events that came since the last look, oldest first, and the settings with the cursor moved."""
    now = settings()
    cursor = dict(now['cursor'] or {})
    events = []
    for read in (_radio, _news, _messages):
        try:
            events += read(now, cursor)
        except Exception:   # a store that is being written or is gone: the next look tries again
            log.exception('%s could not be read', read.__name__)
    now['cursor'] = cursor
    return sorted(events, key=lambda e: e['time']), now


class Limiter:
    """No more than `most` strips in an hour, and a rest after a printer that did not answer."""

    def __init__(self, most: int = PER_HOUR):
        self.most, self.printed, self.rest_until = most, [], 0.0

    def allows(self, now: float) -> bool:
        self.printed = [t for t in self.printed if t > now - 3600]
        return now >= self.rest_until and len(self.printed) < self.most

    def done(self, now: float) -> None:
        self.printed.append(now)

    def failed(self, now: float) -> None:
        self.rest_until = now + REST_SECONDS


def _keep(change: dict) -> None:
    """What the job learnt, written into the settings as they are now: the choices may have changed meanwhile."""
    with _writing:
        latest = settings()
        if latest['on']:
            write_json(FILE, {**latest, **change})


def _forget() -> None:
    """The place in the stores is dropped while nothing may print (the printer is off): turned on again, the
    reading starts from that moment, and a week of old messages does not come out."""
    with _writing:
        latest = settings()
        if latest['cursor']:
            write_json(FILE, {**latest, 'cursor': None})


async def run() -> None:
    """The hub's job: looks for events while the teletype and the printer are on."""
    global _news_since
    from . import printer
    limiter = Limiter()
    while True:
        await asyncio.sleep(POLL_SECONDS)
        if not (settings()['on'] and printer.visible()):
            _news_since = None      # turned on again, it starts from now: what the hazards told meanwhile is not printed
            if settings()['cursor']:
                await asyncio.to_thread(_forget)
            continue
        events, now = await asyncio.to_thread(gather)
        missed = now['missed']
        # the place in the stores is kept before anything is printed: a hub that restarts in the middle (a deploy)
        # does not print the same strips again
        if settings()['cursor'] != now['cursor']:
            await asyncio.to_thread(_keep, {'cursor': now['cursor']})
        for event in events:
            at = time.time()
            if not limiter.allows(at):
                missed += 1
                continue
            try:
                await printer.print_event({'kind': 'event', 'data': {**event, 'missed': missed}})
                limiter.done(at)
                missed, now['last'] = 0, {'time': round(at), 'ok': True}
            except printer.PrinterError as e:
                log.info('not printed: %s', e)
                limiter.failed(at)
                missed += 1
                now['last'] = {'time': round(at), 'ok': False, 'error': str(e)}
        # the choices may have changed while a strip was printed: only the reading is written back
        if events:
            await asyncio.to_thread(_keep, {'missed': missed, 'last': now['last']})


def _selftest() -> None:
    at = 1_800_000_000.0
    event = message_event({'rx_time': at + 90000, 'text': '  hello\n there  '}, 'A node', 'LongFast', at)
    assert event == {'time': at, 'source': 'Mesh, LongFast', 'title': 'A node', 'text': 'hello there'}, event
    assert message_event({'text': 'x' * 900}, 'A', None, at)['text'].endswith('\u2026')
    assert message_event({'text': 'hi'}, 'A', None, at)['source'] == 'Mesh, direct message'
    radio = radio_event({'received': at, 'name': 'Flood Warning', 'expires': at + 3600, 'areas': [{'label': 'A County'}, {'label': 'B County'}]})
    assert radio['title'] == 'Flood Warning' and radio['text'].startswith('Until ') and radio['text'].endswith('A County, B County'), radio
    assert radio_event({'received': at, 'name': 'Tornado Warning', 'expires': None, 'areas': []})['text'] == ''
    assert news_event({'time': at, 'kind': 'quake', 'title': 'Earthquake M 4.1', 'text': '12 km away'})['source'] == 'Earthquake'
    limiter = Limiter(2)
    assert limiter.allows(at)
    limiter.done(at)
    limiter.done(at + 1)
    assert not limiter.allows(at + 2) and limiter.allows(at + 3602)
    limiter.failed(at + 3602)
    assert not limiter.allows(at + 3700) and limiter.allows(at + 3602 + REST_SECONDS)
    print('teletype: ok')


if __name__ == '__main__':
    _selftest()
