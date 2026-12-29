"""SQLite store shared by the mesh daemon (writer) and the hub API (reader).

The daemon is the only Meshtastic client, so everything the hub wants from the node goes through
this file: outgoing messages are rows with status 'pending', anything else (settings, channels,
traceroute) is a row in `commands` that the daemon runs and answers.

Conversations: "ch:<index>" for channel broadcasts, "dm:<node id>" for direct messages,
"old:<name>" for the history of a channel that was deleted.
Links: "dst heard src", counted per hour so any time window can be summed.
"""

import json
import os
import re
import sqlite3
import time
from pathlib import Path

from . import geo
from .config import STATE_DIR
from .sqlutil import like as _like

DB_PATH = Path(os.environ.get('HUB_MESH_DB', STATE_DIR / 'mesh.db'))
BROADCAST_ID = '^all'
DAEMON_STALE_SECONDS = 30
# a request with no answer by then is reported as unanswered (an answer over a few hops takes under a minute)
REQUEST_WAIT = 180

# how long history is kept (days)
KEEP_PACKETS = 14
KEEP_HISTORY = 30   # telemetry, positions
KEEP_LINKS = 90
# a position farther than this from the other end of a link is somebody's joke or an MQTT bridge, not radio
PLAUSIBLE_KM = 300
# sending the same text again within this many seconds sends the unconfirmed copy again instead
RESEND_WINDOW = 3600

SCHEMA = """
CREATE TABLE IF NOT EXISTS messages (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    packet_id    INTEGER,
    rx_time      REAL NOT NULL,
    direction    TEXT NOT NULL,              -- in | out
    from_id      TEXT,
    to_id        TEXT,
    channel      INTEGER NOT NULL DEFAULT 0,
    conversation TEXT NOT NULL,
    text         TEXT NOT NULL,
    snr          REAL,
    rssi         INTEGER,
    hops         INTEGER,
    status       TEXT,                       -- out: pending | sent | delivered | failed: <reason>
    read         INTEGER NOT NULL DEFAULT 0,
    UNIQUE (packet_id, from_id)
);
CREATE INDEX IF NOT EXISTS messages_conversation ON messages (conversation, id);
CREATE INDEX IF NOT EXISTS messages_pending ON messages (direction, status);

CREATE TABLE IF NOT EXISTS nodes (
    id          TEXT PRIMARY KEY,
    num         INTEGER,
    long_name   TEXT,
    short_name  TEXT,
    hw          TEXT,
    role        TEXT,
    last_heard  REAL,
    snr         REAL,
    hops        INTEGER,
    lat         REAL,
    lon         REAL,
    alt         REAL,
    battery     INTEGER,
    voltage     REAL
);

CREATE TABLE IF NOT EXISTS state (
    key   TEXT PRIMARY KEY,
    value TEXT
);

CREATE TABLE IF NOT EXISTS packets (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    time      REAL NOT NULL,
    packet_id INTEGER,
    direction TEXT NOT NULL DEFAULT 'in',
    from_id   TEXT,
    to_id     TEXT,
    port      TEXT,
    channel   INTEGER,
    hops      INTEGER,
    hop_start INTEGER,
    snr       REAL,
    rssi      INTEGER,
    relay     TEXT,                          -- node that handed the packet to us, when it is known
    via_mqtt  INTEGER NOT NULL DEFAULT 0,
    size      INTEGER,
    summary   TEXT
);
CREATE INDEX IF NOT EXISTS packets_time ON packets (time);
CREATE INDEX IF NOT EXISTS packets_from ON packets (from_id, id);

CREATE TABLE IF NOT EXISTS telemetry (
    node TEXT NOT NULL,
    time REAL NOT NULL,
    kind TEXT NOT NULL,                      -- device | environment | power | local
    data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS telemetry_node ON telemetry (node, time);

CREATE TABLE IF NOT EXISTS positions (
    node TEXT NOT NULL,
    time REAL NOT NULL,
    lat  REAL NOT NULL,
    lon  REAL NOT NULL,
    alt  REAL
);
CREATE INDEX IF NOT EXISTS positions_node ON positions (node, time);

CREATE TABLE IF NOT EXISTS links (
    src       TEXT NOT NULL,                 -- the transmitter
    dst       TEXT NOT NULL,                 -- who heard it
    kind      TEXT NOT NULL,                 -- direct | relay | path | neighbor | trace
    hour      INTEGER NOT NULL,              -- unix time / 3600
    count     INTEGER NOT NULL DEFAULT 0,
    snr_sum   REAL NOT NULL DEFAULT 0,
    snr_n     INTEGER NOT NULL DEFAULT 0,
    snr_min   REAL,
    snr_max   REAL,
    rssi_sum  REAL NOT NULL DEFAULT 0,
    rssi_n    INTEGER NOT NULL DEFAULT 0,
    last_seen REAL NOT NULL,
    PRIMARY KEY (src, dst, kind, hour)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS links_hour ON links (hour);

CREATE TABLE IF NOT EXISTS traceroutes (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    time      REAL NOT NULL,
    node      TEXT NOT NULL,
    packet_id INTEGER,
    status    TEXT NOT NULL,                 -- pending | done | failed: <reason>
    done_time REAL,
    route     TEXT                           -- {"towards": [{"id", "snr"}...], "back": [...]}
);
CREATE INDEX IF NOT EXISTS traceroutes_node ON traceroutes (node, id);

-- what we asked a node for (position, telemetry, node info) and what came back, matched by the packet id
CREATE TABLE IF NOT EXISTS requests (
    packet_id INTEGER PRIMARY KEY,
    time      REAL NOT NULL,
    node      TEXT NOT NULL,
    what      TEXT NOT NULL,                 -- position | telemetry | nodeinfo
    channel   INTEGER,
    status    TEXT NOT NULL DEFAULT 'pending',  -- pending | delivered | answered | refused | failed
    done_time REAL,
    result    TEXT                           -- the answer's line for the packet log, or the routing error
);

CREATE TABLE IF NOT EXISTS commands (
    id     INTEGER PRIMARY KEY AUTOINCREMENT,
    time   REAL NOT NULL,
    kind   TEXT NOT NULL,
    args   TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',  -- pending | done | error
    result TEXT
);
"""

# columns added after the first version: (table, column, declaration)
COLUMNS = [
    ('messages', 'reply_id', 'INTEGER'),             # packet id of the message this one answers
    ('messages', 'emoji', 'INTEGER NOT NULL DEFAULT 0'),  # 1: a reaction to reply_id, text is the emoji
    ('messages', 'via_mqtt', 'INTEGER NOT NULL DEFAULT 0'),
    ('nodes', 'first_seen', 'REAL'),
    ('nodes', 'rssi', 'INTEGER'),
    ('nodes', 'via_mqtt', 'INTEGER NOT NULL DEFAULT 0'),
    ('nodes', 'pos_time', 'REAL'),
    ('nodes', 'channel_util', 'REAL'),
    ('nodes', 'air_util', 'REAL'),
    ('nodes', 'uptime', 'INTEGER'),
    ('nodes', 'temperature', 'REAL'),
    ('nodes', 'humidity', 'REAL'),
    ('nodes', 'pressure', 'REAL'),
    ('nodes', 'has_key', 'INTEGER NOT NULL DEFAULT 0'),
    ('nodes', 'favorite', 'INTEGER NOT NULL DEFAULT 0'),
    ('nodes', 'ignored', 'INTEGER NOT NULL DEFAULT 0'),
    ('nodes', 'packets', 'INTEGER NOT NULL DEFAULT 0'),
    ('nodes', 'last_port', 'TEXT'),
    ('nodes', 'direct_time', 'REAL'),                # last time we heard it with no hop in between
    ('nodes', 'env_time', 'REAL'),                  # when the node last reported weather
    # how far a message of ours got: the first repeat our radio heard (implicit ACK) ...
    ('messages', 'relay_time', 'REAL'),
    ('messages', 'relay_byte', 'INTEGER'),           # last byte of the repeater's number, as the ACK gave it
    ('messages', 'relay_id', 'TEXT'),                # that node, when only one fits
    # ... and a direct message's confirmation from its receiver
    ('messages', 'ack_time', 'REAL'),
    ('messages', 'ack_hops', 'INTEGER'),
    ('messages', 'ack_snr', 'REAL'),                 # only when it came straight from the receiver
    ('messages', 'ack_relay', 'TEXT'),               # the node that handed the ACK to us
    # how precise a position is, in bits as the sender's channel allows (32 = exact, 13 = about 3 km);
    # NULL: the packet did not say
    ('positions', 'precision', 'INTEGER'),
    ('nodes', 'pos_precision', 'INTEGER'),
]

# what a sent copy learned: a message sent again starts without it
DELIVERY_COLUMNS = {'relay_time', 'relay_byte', 'relay_id', 'ack_time', 'ack_hops', 'ack_snr', 'ack_relay'}


_ready = False


def connect() -> sqlite3.Connection:
    global _ready
    db = sqlite3.connect(DB_PATH, timeout=10, check_same_thread=False, isolation_level=None)
    db.row_factory = sqlite3.Row
    db.execute('PRAGMA synchronous=NORMAL')
    if not _ready:  # once per process: the hub opens a connection for every request
        db.execute('PRAGMA journal_mode=WAL')
        if db.execute('PRAGMA user_version').fetchone()[0] < len(COLUMNS) + 4:
            migrate(db)
        _ready = True
    return db


def migrate(db: sqlite3.Connection) -> None:
    db.executescript(SCHEMA)
    for table, column, declaration in COLUMNS:
        have = {r['name'] for r in db.execute(f'PRAGMA table_info({table})')}
        if column not in have:
            try:
                db.execute(f'ALTER TABLE {table} ADD COLUMN {column} {declaration}')
            except sqlite3.OperationalError:
                pass  # the other process added it a moment ago
    # the unread count is asked every 5 s by every open page: a lookup in a tiny index
    db.execute("CREATE INDEX IF NOT EXISTS messages_unread ON messages (conversation) WHERE direction = 'in' AND read = 0")
    # the chat list asks for the last message of every chat every few seconds: without `emoji` in the index
    # it read the whole table (which is never pruned)
    db.execute('CREATE INDEX IF NOT EXISTS messages_last ON messages (conversation, id) WHERE emoji = 0')
    db.execute(f'PRAGMA user_version = {len(COLUMNS) + 4}')


def node_id(num: int | None) -> str | None:
    return None if num is None else f'!{num & 0xFFFFFFFF:08x}'


# state ------------------------------------------------------------------------

def set_state(db: sqlite3.Connection, key: str, value) -> None:
    db.execute('INSERT INTO state (key, value) VALUES (?, ?) '
               'ON CONFLICT (key) DO UPDATE SET value = excluded.value', (key, json.dumps(value)))


def get_state(db: sqlite3.Connection, key: str, default=None):
    row = db.execute('SELECT value FROM state WHERE key = ?', (key,)).fetchone()
    return json.loads(row['value']) if row else default


# commands: the hub asks, the daemon does ----------------------------------------------

class CommandError(RuntimeError):
    pass


def run_command(db: sqlite3.Connection, kind: str, args: dict | None = None, timeout: float = 25):
    """Queue a command for the daemon and wait for its answer."""
    if time.time() - get_state(db, 'heartbeat', 0) > DAEMON_STALE_SECONDS or not get_state(db, 'connected', False):
        raise CommandError('The node is not connected')
    cur = db.execute('INSERT INTO commands (time, kind, args) VALUES (?, ?, ?)',
                     (time.time(), kind, json.dumps(args or {})))
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        time.sleep(0.15)
        row = db.execute('SELECT status, result FROM commands WHERE id = ?', (cur.lastrowid,)).fetchone()
        if row['status'] != 'pending':
            result = json.loads(row['result']) if row['result'] else None
            if row['status'] == 'error':
                raise CommandError(str(result))
            return result
    db.execute("UPDATE commands SET status = 'error', result = '\"timeout\"' WHERE id = ? AND status = 'pending'",
               (cur.lastrowid,))
    raise CommandError('The node did not answer in time')


# reads for the API ------------------------------------------------------------

def status(db: sqlite3.Connection) -> dict:
    heartbeat = get_state(db, 'heartbeat', 0)
    alive = time.time() - heartbeat < DAEMON_STALE_SECONDS
    last = db.execute("SELECT * FROM messages WHERE direction = 'in' AND emoji = 0 ORDER BY id DESC LIMIT 1").fetchone()
    me = get_state(db, 'me')  # read once: this is polled every 5 s by every page and the widget
    summary, mutes = unread_summary(db, me), muted(db)
    last_dict = None
    if last:
        last_dict = _told_message(db, last, me, mutes)
    return {
        'daemon': alive,
        'connected': alive and bool(get_state(db, 'connected', False)),
        'me': me,
        'channels': get_state(db, 'channels', []),
        # what asks for attention: every unread message of a chat that is not muted, and in a muted one
        # only what answers us or names us (as Telegram counts them)
        'unread': sum(s['mentions'] if key in mutes else s['unread'] for key, s in summary.items()),
        # every unread message, muted chats included: the sidebar's count (gray while nothing above asks for attention)
        'unreadAll': sum(s['unread'] for s in summary.values()),
        'last': last_dict,
        'attention': _attention(db, last_dict, me, mutes),
        'requests': requests(db),
    }


def _told_message(db: sqlite3.Connection, row: sqlite3.Row, me: dict | None, mutes: set[str]) -> dict:
    mine = _my_packets(db, row['conversation'])
    return {**message_dict(row=row, names=_names_of(db, row['from_id'])), 'muted': row['conversation'] in mutes,
            'mention': _is_mention(row, _mention_test(db, me), mine), 'replyToMe': row['reply_id'] in mine}


def _attention(db: sqlite3.Connection, last: dict | None, me: dict | None, mutes: set[str]) -> dict | None:
    """The newest message a page notifies of: not of a muted chat, unless it answers or names us. `last` alone
    would hide a direct message behind a muted channel's one that came right after it."""
    if last is None or not last['muted'] or last['mention']:
        return last
    for row in db.execute("SELECT * FROM messages WHERE direction = 'in' AND emoji = 0 ORDER BY id DESC LIMIT 20").fetchall():
        message = _told_message(db, row, me, mutes)
        if not message['muted'] or message['mention']:
            return message
    return None


def requests(db: sqlite3.Connection, minutes: float = 15) -> list[dict]:
    """The requests of the last minutes and how each ended; one still waiting past REQUEST_WAIT is 'timeout'."""
    now = time.time()
    rows = db.execute('SELECT r.*, n.long_name, n.short_name FROM requests r LEFT JOIN nodes n ON n.id = r.node '
                      'WHERE r.time > ? ORDER BY r.time', (now - minutes * 60,)).fetchall()
    out = []
    for r in rows:
        status, done = r['status'], r['done_time']
        if status in ('pending', 'delivered') and now - r['time'] > REQUEST_WAIT:
            status, done = 'timeout', r['time'] + REQUEST_WAIT
        out.append({'id': r['packet_id'], 'time': r['time'], 'node': r['node'], 'name': r['long_name'] or r['short_name'],
                    'what': r['what'], 'channel': r['channel'], 'status': status, 'done': done, 'result': r['result']})
    return out


# mentions and muted chats ---------------------------------------------------------

def muted(db: sqlite3.Connection) -> set[str]:
    return set(get_state(db, 'muted', []))


def set_muted(db: sqlite3.Connection, conversation: str, on: bool) -> None:
    now = muted(db)
    now = now | {conversation} if on else now - {conversation}
    set_state(db, 'muted', sorted(now))


def _mention_test(db: sqlite3.Connection, me: dict | None = None):
    """A test for text that names this node: its long or short name as a whole word, with or without @.
    `me`: the state 'me' if the caller already has it."""
    me = me or get_state(db, 'me') or {}
    names = [n for n in (me.get('longName'), me.get('shortName')) if n and n.strip()]
    if not names:
        return lambda text: False
    pattern = re.compile('|'.join(rf'(?<!\w){re.escape(n.strip())}(?!\w)' for n in names), re.IGNORECASE)
    return lambda text: bool(pattern.search(text or ''))


def _my_packets(db: sqlite3.Connection, conversation: str) -> set[int]:
    return {r[0] for r in db.execute("SELECT packet_id FROM messages WHERE conversation = ? AND direction = 'out' "
                                     "AND packet_id IS NOT NULL", (conversation,))}


def _is_mention(row, names_me, mine: set[int]) -> bool:
    """An incoming channel message that answers one of ours or names us. In a direct chat everything is to us."""
    if row['direction'] != 'in' or row['conversation'].startswith('dm:'):
        return False
    return (row['reply_id'] is not None and row['reply_id'] in mine) or names_me(row['text'])


def incoming(db: sqlite3.Connection, rows) -> list[dict]:
    """What each incoming message (a row of `messages`) is to the user, for whatever tells of new messages (the
    journal with its sounds, the teletype): {row, key, name, channel, mention, reply, muted}. `name`: who sent it;
    `channel`: the chat's name, None for a direct message; `mention`: it answers one of ours (`reply`) or names us;
    `muted`: its chat is muted, where only a mention is told."""
    if not rows:
        return []
    names_me, mutes = _mention_test(db), muted(db)
    channels = {c['index']: c['name'] for c in get_state(db, 'channels', [])}
    mine: dict[str, set[int]] = {}
    told = []
    for r in rows:
        key = r['conversation']
        if key not in mine:
            mine[key] = _my_packets(db, key)
        sender = _names_of(db, r['from_id']).get(r['from_id'], {})
        told.append({
            'row': r, 'key': key, 'name': sender.get('long') or sender.get('short') or r['from_id'] or 'Unknown node',
            'channel': None if key.startswith('dm:') else channels.get(r['channel'], f"channel {r['channel']}") if key.startswith('ch:') else key[4:],
            'mention': _is_mention(r, names_me, mine[key]), 'reply': r['reply_id'] is not None and r['reply_id'] in mine[key],
            'muted': key in mutes})
    return told


def unread_summary(db: sqlite3.Connection, me: dict | None = None) -> dict[str, dict]:
    """Per conversation with unread messages: how many, how many of them are mentions, the first unread id."""
    rows = db.execute("SELECT id, conversation, direction, text, reply_id FROM messages "
                      "WHERE direction = 'in' AND read = 0 AND emoji = 0 ORDER BY id").fetchall()
    names_me = _mention_test(db, me) if rows else None
    result: dict[str, dict] = {}
    mine: dict[str, set[int]] = {}
    for r in rows:
        key = r['conversation']
        s = result.setdefault(key, {'unread': 0, 'mentions': 0, 'first': r['id']})
        s['unread'] += 1
        if key not in mine:
            mine[key] = _my_packets(db, key)
        if _is_mention(r, names_me, mine[key]):
            s['mentions'] += 1
    return result


def _names_of(db: sqlite3.Connection, node: str | None) -> dict[str, dict]:
    """node_names for one node, without reading the whole table."""
    r = db.execute('SELECT long_name, short_name FROM nodes WHERE id = ?', (node,)).fetchone() if node else None
    return {node: {'long': r['long_name'], 'short': r['short_name']}} if r else {}


class _Names:
    """Node names, looked up as they are asked for: a page of a chat names a dozen nodes, the table holds
    every node the mesh ever showed. Only get() is needed by the code below."""

    def __init__(self, db: sqlite3.Connection):
        self.db = db
        self.known: dict[str, dict | None] = {}

    def get(self, node: str, default=None):
        if node not in self.known:
            self.known.update(_names_of(self.db, node) or {node: None})
        found = self.known[node]
        return default if found is None else found


def node_names(db: sqlite3.Connection) -> _Names:
    return _Names(db)


def message_dict(row: sqlite3.Row, names: dict) -> dict:
    sender = names.get(row['from_id'] or '', {})
    return {
        'id': row['id'],
        'packetId': row['packet_id'],
        'time': row['rx_time'],
        'direction': row['direction'],
        'from': row['from_id'],
        'fromName': sender.get('long') or row['from_id'],
        'fromShort': sender.get('short'),
        'to': row['to_id'],
        'channel': row['channel'],
        'conversation': row['conversation'],
        'text': row['text'],
        'snr': row['snr'],
        'rssi': row['rssi'],
        'hops': row['hops'],
        'viaMqtt': bool(row['via_mqtt']),
        'status': row['status'],
        'read': bool(row['read']),
        'replyId': row['reply_id'],
    }


def senders(db: sqlite3.Connection, conversation: str, limit: int = 200) -> list[dict]:
    """The nodes that wrote in a chat (a reaction counts), the one that wrote last first: whom the message
    line offers after an "@"."""
    names = node_names(db)
    result = []
    for r in db.execute("SELECT from_id, MAX(id), MAX(rx_time) AS last FROM messages WHERE conversation = ? AND direction = 'in' "
                        "AND from_id IS NOT NULL GROUP BY from_id ORDER BY MAX(id) DESC LIMIT ?", (conversation, limit)):
        name = names.get(r['from_id'], {})
        result.append({'id': r['from_id'], 'name': name.get('long') or r['from_id'], 'short': name.get('short'), 'time': r['last']})
    return result


def conversations(db: sqlite3.Connection) -> list[dict]:
    names = node_names(db)
    rows = db.execute("SELECT conversation, MAX(id) AS last_id FROM messages WHERE emoji = 0 GROUP BY conversation").fetchall()
    by_key = {r['conversation']: r for r in rows}
    summary, mutes = unread_summary(db), muted(db)

    def make(key: str, title: str, row) -> dict:
        c = _conversation(db, key, title, row, names)
        s = summary.get(key) or {}
        return {**c, 'unread': s.get('unread', 0), 'mentions': s.get('mentions', 0),
                'firstUnread': s.get('first'), 'muted': key in mutes}

    result = []
    # channels always listed, even with no messages yet
    for ch in get_state(db, 'channels', []):
        key = f"ch:{ch['index']}"
        result.append(make(key, ch['name'] or f"Channel {ch['index']}", by_key.pop(key, None)))
    for key, row in by_key.items():
        if key.startswith('dm:'):
            node = names.get(key[3:], {})
            title = node.get('long') or key[3:]
        elif key.startswith('old:'):
            title = key[4:]
        else:
            title = key
        result.append(make(key, title, row))
    # channels first, then DMs by latest activity, deleted channels last
    order = {'channel': 0, 'dm': 1, 'archive': 2}
    return sorted(result, key=lambda c: (order[c['kind']], 0 if c['kind'] == 'channel' else -(c['lastTime'] or 0)))


def _conversation(db, key: str, title: str, row, names) -> dict:
    last = db.execute('SELECT * FROM messages WHERE id = ?', (row['last_id'],)).fetchone() if row else None
    return {
        'id': key,
        'title': title,
        'kind': 'channel' if key.startswith('ch:') else 'dm' if key.startswith('dm:') else 'archive',
        'lastTime': last['rx_time'] if last else None,
        'last': message_dict(last, names) if last else None,
    }


def messages(db: sqlite3.Connection, conversation: str, before: int | None, limit: int) -> list[dict]:
    names = node_names(db)
    query = 'SELECT * FROM messages WHERE conversation = ? AND emoji = 0'
    args: list = [conversation]
    if before:
        query += ' AND id < ?'
        args.append(before)
    query += ' ORDER BY id DESC LIMIT ?'
    args.append(limit)
    rows = list(reversed(db.execute(query, args).fetchall()))
    result = [message_dict(r, names) for r in rows]
    names_me, mine = _mention_test(db), _my_packets(db, conversation)
    for m, r in zip(result, rows):
        m['mention'] = _is_mention(r, names_me, mine)
        m['replyToMe'] = r['reply_id'] in mine

    # reactions sit under the message they answer; a reply shows a line of what it answers
    by_packet = {m['packetId']: m for m in result if m['packetId']}
    for m in result:
        m['reactions'] = []
        m['reply'] = None
    packet_ids = list(by_packet)
    for start in range(0, len(packet_ids), 400):
        chunk = packet_ids[start:start + 400]
        marks = ','.join('?' * len(chunk))
        for r in db.execute(f'SELECT * FROM messages WHERE conversation = ? AND emoji = 1 AND reply_id IN ({marks}) '
                            'ORDER BY id', [conversation, *chunk]):
            sender = names.get(r['from_id'] or '', {})
            by_packet[r['reply_id']]['reactions'].append({
                'emoji': r['text'], 'from': r['from_id'], 'mine': r['direction'] == 'out',
                'status': r['status'] if r['direction'] == 'out' else None, 'id': r['id'],
                'name': 'You' if r['direction'] == 'out' else sender.get('short') or sender.get('long') or r['from_id'],
            })
    for m in result:
        if not m['replyId']:
            continue
        target = by_packet.get(m['replyId'])
        if target:
            m['reply'] = {'id': target['id'], 'from': 'You' if target['direction'] == 'out' else target['fromName'],
                          'text': target['text'][:120]}
        else:
            r = db.execute('SELECT * FROM messages WHERE conversation = ? AND packet_id = ? AND emoji = 0',
                           (conversation, m['replyId'])).fetchone()
            if r:
                sender = names.get(r['from_id'] or '', {})
                m['reply'] = {'id': r['id'], 'from': 'You' if r['direction'] == 'out' else sender.get('long') or r['from_id'],
                              'text': r['text'][:120]}
    return result


def mark_read(db: sqlite3.Connection, conversation: str, up_to: int | None = None) -> None:
    """Mark the conversation read, or only up to the message `up_to` (the last one seen on the screen)."""
    if up_to is None:
        db.execute("UPDATE messages SET read = 1 WHERE conversation = ? AND read = 0", (conversation,))
    else:
        db.execute("UPDATE messages SET read = 1 WHERE conversation = ? AND read = 0 AND id <= ?", (conversation, up_to))


def delete_conversation(db: sqlite3.Connection, conversation: str) -> int:
    return db.execute('DELETE FROM messages WHERE conversation = ?', (conversation,)).rowcount


def queue_text(db: sqlite3.Connection, conversation: str, text: str, reply_to: int | None = None,
               emoji: bool = False) -> dict:
    """Queue a message. `reply_to` is the row id of the message it answers (or reacts to)."""
    me = get_state(db, 'me') or {}
    if conversation.startswith('ch:'):
        to_id, channel = BROADCAST_ID, int(conversation[3:])
    elif conversation.startswith('dm:'):
        to_id, channel = conversation[3:], 0
    else:
        raise ValueError('This chat is read only')
    reply_id = None
    if reply_to is not None:
        target = db.execute('SELECT packet_id FROM messages WHERE id = ? AND conversation = ?',
                            (reply_to, conversation)).fetchone()
        if not target or not target['packet_id']:
            raise ValueError('That message cannot be answered yet')
        reply_id = target['packet_id']
    elif emoji:
        raise ValueError('A reaction needs a message')
    if not emoji:
        # the same text again while the earlier copy got no confirmation (the user pressed Send once more):
        # that copy is sent again and moves to the end, instead of a second one
        again = db.execute(
            "SELECT id FROM messages WHERE conversation = ? AND direction = 'out' AND emoji = 0 AND text = ? "
            "AND reply_id IS ? AND rx_time > ? AND (status IN ('sent', 'relayed') OR status LIKE 'failed:%') "
            "ORDER BY id DESC LIMIT 1", (conversation, text, reply_id, time.time() - RESEND_WINDOW)).fetchone()
        if again:
            moved = resend(db, again['id'])
            if moved:
                row = db.execute('SELECT * FROM messages WHERE id = ?', (moved,)).fetchone()
                return {**message_dict(row, node_names(db)), 'reactions': [], 'reply': None, 'replaces': again['id']}
    cur = db.execute(
        "INSERT INTO messages (rx_time, direction, from_id, to_id, channel, conversation, text, status, read, "
        "reply_id, emoji) VALUES (?, 'out', ?, ?, ?, ?, ?, 'pending', 1, ?, ?)",
        (time.time(), me.get('id'), to_id, channel, conversation, text, reply_id, int(emoji)))
    row = db.execute('SELECT * FROM messages WHERE id = ?', (cur.lastrowid,)).fetchone()
    return {**message_dict(row, node_names(db)), 'reactions': [], 'reply': None}


def resend(db: sqlite3.Connection, message_id: int) -> int | None:
    """Send a message or reaction of ours once more: one that failed, or one nobody confirmed.

    The daemon sends it as a new packet. The row moves to the end of the chat with the time of now
    (a new row id: the chat is ordered by id), so the copy that may still get through is where it was sent.
    Returns the new id, or None when the message cannot be sent again."""
    db.execute('BEGIN IMMEDIATE')
    try:
        row = db.execute("SELECT * FROM messages WHERE id = ? AND direction = 'out' "
                         "AND (status IN ('sent', 'relayed') OR status LIKE 'failed:%')", (message_id,)).fetchone()
        if not row:
            db.execute('ROLLBACK')
            return None
        columns = [c for c in row.keys() if c not in ('id', 'packet_id', 'rx_time', 'status') and c not in DELIVERY_COLUMNS]
        cur = db.execute(
            f"INSERT INTO messages ({', '.join(columns)}, rx_time, status) VALUES ({', '.join('?' * len(columns))}, ?, 'pending')",
            [row[c] for c in columns] + [time.time()])
        db.execute('DELETE FROM messages WHERE id = ?', (message_id,))
        db.execute('COMMIT')
        return cur.lastrowid
    except BaseException:
        db.execute('ROLLBACK')
        raise


def delivery(db: sqlite3.Connection, message_id: int) -> dict | None:
    """What is known about how far one message of ours got: asked once, when its status is clicked.

    The first repeat our radio heard (who, if the firmware names it), the receiver's own confirmation for a
    direct message, who answered it (a reply or a reaction proves that node got it) and, for the node it was
    meant for (the receiver, or the author of the message it replies to), whether it was heard since."""
    row = db.execute("SELECT * FROM messages WHERE id = ? AND direction = 'out'", (message_id,)).fetchone()
    if not row:
        return None
    names = node_names(db)

    def node(node_id: str | None) -> dict | None:
        if not node_id:
            return None
        n = names.get(node_id, {})
        return {'id': node_id, 'name': n.get('long') or node_id, 'short': n.get('short')}

    sent = row['rx_time']
    result: dict = {'id': row['id'], 'time': sent, 'status': row['status'], 'conversation': row['conversation'],
                    'broadcast': row['to_id'] == BROADCAST_ID, 'relay': None, 'ack': None, 'answers': [], 'target': None}
    if row['relay_time']:
        result['relay'] = {'time': row['relay_time'], 'node': node(row['relay_id']), 'byte': row['relay_byte']}
    if row['ack_time']:
        result['ack'] = {'time': row['ack_time'], 'hops': row['ack_hops'], 'snr': row['ack_snr'], 'via': node(row['ack_relay'])}
    if row['packet_id']:
        for r in db.execute("SELECT from_id, text, emoji, rx_time FROM messages WHERE direction = 'in' AND conversation = ? "
                            "AND reply_id = ? ORDER BY id LIMIT 20", (row['conversation'], row['packet_id'])):
            result['answers'].append({'node': node(r['from_id']), 'reaction': bool(r['emoji']), 'text': r['text'][:80],
                                      'time': r['rx_time']})

    target, why = None, None
    if row['to_id'] != BROADCAST_ID:
        target, why = row['to_id'], 'receiver'
    elif row['reply_id']:
        r = db.execute("SELECT from_id, direction FROM messages WHERE conversation = ? AND packet_id = ? AND emoji = 0",
                       (row['conversation'], row['reply_id'])).fetchone()
        if r and r['direction'] == 'in':
            target, why = r['from_id'], 'replied'
    if target:
        n = db.execute('SELECT last_heard, hops, snr, direct_time, via_mqtt FROM nodes WHERE id = ?', (target,)).fetchone()
        heard = db.execute('SELECT COUNT(*) AS n, MIN(time) AS first FROM packets WHERE from_id = ? AND time > ?',
                           (target, sent)).fetchone()
        result['target'] = {
            **node(target), 'why': why,
            'lastHeard': n['last_heard'] if n else None, 'hops': n['hops'] if n else None,
            'snr': n['snr'] if n else None, 'directTime': n['direct_time'] if n else None,
            'viaMqtt': bool(n['via_mqtt']) if n else False,
            'heardSince': heard['n'], 'firstHeardAfter': heard['first'],
            'answered': any(a['node'] and a['node']['id'] == target for a in result['answers']),
        }
    return result


# nodes ------------------------------------------------------------------------------

def nodes(db: sqlite3.Connection) -> list[dict]:
    return [dict(r) for r in db.execute('SELECT * FROM nodes ORDER BY last_heard DESC NULLS LAST')]


MAP_COLUMNS = ('id', 'long_name', 'short_name', 'lat', 'lon', 'alt', 'last_heard', 'hops', 'snr', 'via_mqtt', 'role',
               'temperature', 'humidity', 'pressure', 'env_time')


def map_nodes(db: sqlite3.Connection) -> list[dict]:
    """The nodes that have a position, with what the general map draws (polled every few seconds)."""
    return [dict(r) for r in db.execute(f'SELECT {", ".join(MAP_COLUMNS)} FROM nodes '
                                        'WHERE lat IS NOT NULL AND lon IS NOT NULL ORDER BY last_heard DESC NULLS LAST')]


NODE_FILTERS = ('day', 'week', 'direct', 'position', 'favorite', 'mqtt', 'all')
NODE_SORTS = ('name', 'heard', 'hops', 'snr', 'distance', 'battery', 'util', 'packets')


def node_page(db: sqlite3.Connection, q: str, which: str, sort: str, down: bool, offset: int, limit: int,
              origin: dict | None) -> tuple[list[dict], int, int]:
    """One page of the node table: searched, filtered and sorted here, as the table shows it.
    Returns (rows, how many match, how many nodes there are). Nothing known sorts last either way."""
    every = nodes(db)
    now = time.time()
    text = q.strip().lower()

    def keep(n):
        if text and text not in ' '.join(str(n[k] or '') for k in ('long_name', 'short_name', 'id', 'hw', 'role')).lower():
            return False
        if which == 'day':
            return (n['last_heard'] or 0) > now - 86400
        if which == 'week':
            return (n['last_heard'] or 0) > now - 7 * 86400
        if which == 'direct':
            return (n['direct_time'] or 0) > now - 7 * 86400
        if which == 'position':
            return n['lat'] is not None and n['lon'] is not None
        if which == 'favorite':
            return n['favorite'] == 1
        if which == 'mqtt':
            return n['via_mqtt'] == 1
        return True

    def value(n):
        if sort == 'name':
            return (n['long_name'] or n['short_name'] or n['id'] or '').lower()
        if sort == 'distance':
            if origin and n['lat'] is not None and n['lon'] is not None:
                return geo.distance_m(origin['lat'], origin['lon'], n['lat'], n['lon'])
            return None
        return n[{'heard': 'last_heard', 'hops': 'hops', 'snr': 'snr', 'battery': 'battery',
                  'util': 'channel_util', 'packets': 'packets'}[sort]]

    matched = [n for n in every if keep(n)]
    known = sorted((n for n in matched if value(n) is not None), key=value, reverse=down)
    unknown = [n for n in matched if value(n) is None]
    ordered = known + unknown
    return ordered[offset:offset + limit], len(ordered), len(every)


def me_position(db: sqlite3.Connection, fallback: dict | None = None) -> dict | None:
    """Where this node is: the exact position the hub gave it, else its own position, else the hub's saved
    location. (Its own row holds what the mesh heard back: cut to the channel's precision.)"""
    given = get_state(db, 'given_position')
    if given and given.get('lat') is not None:
        return {'lat': given['lat'], 'lon': given['lon'], 'alt': given.get('alt'), 'source': 'given'}
    me = get_state(db, 'me') or {}
    row = db.execute('SELECT lat, lon, alt FROM nodes WHERE id = ?', (me.get('id'),)).fetchone()
    if row and row['lat'] is not None and row['lon'] is not None:
        return {'lat': row['lat'], 'lon': row['lon'], 'alt': row['alt'], 'source': 'node'}
    if fallback and fallback.get('lat') is not None:
        return {'lat': fallback['lat'], 'lon': fallback['lon'], 'alt': fallback.get('alt'), 'source': 'hub'}
    return None


def _link_rows(db, where: str, args: list) -> list[dict]:
    rows = db.execute(f"""
        SELECT src, dst, kind, SUM(count) AS count, SUM(snr_sum) AS snr_sum, SUM(snr_n) AS snr_n,
               MIN(snr_min) AS snr_min, MAX(snr_max) AS snr_max, SUM(rssi_sum) AS rssi_sum, SUM(rssi_n) AS rssi_n,
               MAX(last_seen) AS last_seen, MIN(hour) AS first_hour
        FROM links WHERE {where} GROUP BY src, dst, kind
    """, args).fetchall()
    return [{
        'src': r['src'], 'dst': r['dst'], 'kind': r['kind'], 'count': r['count'],
        'snr': round(r['snr_sum'] / r['snr_n'], 1) if r['snr_n'] else None,
        'snrMin': r['snr_min'], 'snrMax': r['snr_max'],
        'rssi': round(r['rssi_sum'] / r['rssi_n']) if r['rssi_n'] else None,
        'last': r['last_seen'], 'first': r['first_hour'] * 3600,
    } for r in rows]


def links(db: sqlite3.Connection, hours: float | None) -> list[dict]:
    """Who heard whom in the last `hours` (None: everything kept)."""
    if hours is None:
        return _link_rows(db, '1', [])
    since = time.time() - hours * 3600
    return _link_rows(db, 'hour >= ? AND last_seen >= ?', [int(since // 3600), since])


def node_detail(db: sqlite3.Connection, node: str) -> dict | None:
    row = db.execute('SELECT * FROM nodes WHERE id = ?', (node,)).fetchone()
    if not row:
        return None
    since = time.time() - 7 * 86400
    telemetry = [{'time': r['time'], 'kind': r['kind'], **json.loads(r['data'])}
                 for r in db.execute('SELECT * FROM telemetry WHERE node = ? AND time >= ? ORDER BY time', (node, since))]
    positions = [dict(r) for r in db.execute(
        'SELECT time, lat, lon, alt, precision FROM positions WHERE node = ? ORDER BY time DESC LIMIT 500', (node,))]
    names = node_names(db)
    routes = []
    for r in db.execute('SELECT * FROM traceroutes WHERE node = ? ORDER BY id DESC LIMIT 10', (node,)):
        route = json.loads(r['route']) if r['route'] else None
        if route:
            for leg in ('towards', 'back'):
                for hop in route.get(leg) or []:
                    hop['name'] = (names.get(hop['id']) or {}).get('short') or hop['id']
        routes.append({'id': r['id'], 'time': r['time'], 'status': r['status'], 'doneTime': r['done_time'], 'route': route})
    return {
        'node': dict(row),
        'telemetry': telemetry,
        'positions': positions,
        'links': _link_rows(db, '(src = ? OR dst = ?) AND hour >= ?', [node, node, int(since // 3600)]),
        'packets': packets(db, node=node, limit=40, since=since),
        'traceroutes': routes,
    }


# packets and statistics -------------------------------------------------------------

def packets(db: sqlite3.Connection, after: int | None = None, node: str | None = None, port: str | None = None,
            limit: int = 200, before: int | None = None, q: str | None = None, since: float | None = None) -> list[dict]:
    """Newest first. `after`: only rows newer than that id (the live view); `before`: only older ones
    (the next page). `q`: text in the ids, the names of the nodes, the kind or the summary. `since`: not older
    than this time."""
    query, args = 'SELECT * FROM packets WHERE 1', []
    if since is not None:
        # as an id, found through the time index: the rows are read from the newest id down, and for a node
        # with few packets that would walk the whole log (to_id and relay have no index)
        first = db.execute('SELECT id FROM packets WHERE time >= ? ORDER BY time LIMIT 1', (since,)).fetchone()
        if not first:
            return []
        query += ' AND id >= ?'
        args.append(first[0])
    if after is not None:
        query += ' AND id > ?'
        args.append(after)
    if before is not None:
        query += ' AND id < ?'
        args.append(before)
    if node:
        query += ' AND (from_id = ? OR to_id = ? OR relay = ?)'
        args += [node, node, node]
    if port:
        query += ' AND port = ?'
        args.append(port)
    text = (q or '').strip()
    if text:
        like = _like(text)
        named = "SELECT id FROM nodes WHERE long_name LIKE ? ESCAPE '\\' OR short_name LIKE ? ESCAPE '\\'"
        query += (f" AND (from_id LIKE ? ESCAPE '\\' OR to_id LIKE ? ESCAPE '\\' OR relay LIKE ? ESCAPE '\\'"
                  f" OR port LIKE ? ESCAPE '\\' OR summary LIKE ? ESCAPE '\\'"
                  f" OR from_id IN ({named}) OR to_id IN ({named}))")
        args += [like] * 9
    query += ' ORDER BY id DESC LIMIT ?'
    args.append(limit)
    return [dict(r) for r in db.execute(query, args)]


def _distance_km(a: dict, b: dict) -> float:
    return geo.distance_km(a['lat'], a['lon'], b['lat'], b['lon'])


def stats(db: sqlite3.Connection, hours: float, me_pos: dict | None) -> dict:
    now = time.time()
    since = now - hours * 3600
    bucket = 3600 if hours <= 48 else 86400
    shift = time.localtime(now).tm_gmtoff if bucket == 86400 else 0  # days of the device's clock, not of UTC
    series: dict[int, dict[str, int]] = {}
    ports: dict[str, int] = {}
    for r in db.execute("SELECT CAST((time + ?) / ? AS INTEGER) AS b, port, COUNT(*) AS n FROM packets "
                        "WHERE time >= ? AND direction = 'in' GROUP BY b, port", (shift, bucket, since)):
        series.setdefault(r['b'], {})[r['port'] or 'UNKNOWN'] = r['n']
        ports[r['port'] or 'UNKNOWN'] = ports.get(r['port'] or 'UNKNOWN', 0) + r['n']
    hops = {r['hops']: r['n'] for r in db.execute(
        "SELECT hops, COUNT(*) AS n FROM packets WHERE time >= ? AND direction = 'in' AND via_mqtt = 0 "
        "AND hops IS NOT NULL GROUP BY hops", (since,))}
    talkers = [dict(r) for r in db.execute(
        "SELECT from_id AS id, COUNT(*) AS packets, ROUND(AVG(snr), 1) AS snr, MIN(hops) AS hops FROM packets "
        "WHERE time >= ? AND direction = 'in' GROUP BY from_id ORDER BY packets DESC LIMIT 12", (since,))]
    relays = [dict(r) for r in db.execute(
        "SELECT relay AS id, COUNT(*) AS packets, COUNT(DISTINCT from_id) AS nodes FROM packets "
        "WHERE time >= ? AND direction = 'in' AND relay IS NOT NULL AND hops > 0 "
        "GROUP BY relay ORDER BY packets DESC LIMIT 8", (since,))]
    totals = db.execute(
        "SELECT COUNT(*) AS packets, COUNT(DISTINCT from_id) AS nodes, SUM(via_mqtt) AS mqtt, "
        "SUM(CASE WHEN hops = 0 AND via_mqtt = 0 THEN 1 ELSE 0 END) AS direct "
        "FROM packets WHERE time >= ? AND direction = 'in'", (since,)).fetchone()

    # range records: distances between nodes that have a position
    where = {r['id']: {'lat': r['lat'], 'lon': r['lon']}
             for r in db.execute('SELECT id, lat, lon FROM nodes WHERE lat IS NOT NULL AND lon IS NOT NULL')}
    me = (get_state(db, 'me') or {}).get('id')
    if me and me_pos:
        where[me] = me_pos
    records: dict = {'farthestDirect': None, 'farthestHeard': None, 'longestLink': None, 'directNodes': 0, 'medianDirectKm': None}
    all_links = links(db, hours)
    direct_km = []
    for link in all_links:
        if link['src'] not in where or link['dst'] not in where:
            continue
        km = round(_distance_km(where[link['src']], where[link['dst']]), 2)
        if km > PLAUSIBLE_KM:
            continue
        entry = {'src': link['src'], 'dst': link['dst'], 'kind': link['kind'], 'km': km, 'snr': link['snr'], 'count': link['count']}
        # the last relay of a packet was heard by our own radio too: as direct as a 0-hop packet
        if link['kind'] in ('direct', 'relay') and link['dst'] == me:
            direct_km.append(km)
            if not records['farthestDirect'] or km > records['farthestDirect']['km']:
                records['farthestDirect'] = entry
        if link['kind'] != 'path' and (not records['longestLink'] or km > records['longestLink']['km']):
            records['longestLink'] = entry
    records['directNodes'] = len({l['src'] for l in all_links if l['kind'] in ('direct', 'relay') and l['dst'] == me})
    if direct_km:
        direct_km.sort()
        records['medianDirectKm'] = direct_km[len(direct_km) // 2]
    if me in where:
        for r in db.execute("SELECT id, hops FROM nodes WHERE last_heard >= ? AND via_mqtt = 0 AND id != ?", (since, me)):
            if r['id'] in where:
                km = round(_distance_km(where[me], where[r['id']]), 2)
                if km <= PLAUSIBLE_KM and (not records['farthestHeard'] or km > records['farthestHeard']['km']):
                    records['farthestHeard'] = {'src': r['id'], 'dst': me, 'km': km, 'hops': r['hops']}

    return {
        'hours': hours, 'bucket': bucket,
        'series': [{'t': b * bucket - shift, 'ports': counts} for b, counts in sorted(series.items())],
        'ports': ports, 'hops': hops, 'talkers': talkers, 'relays': relays,
        'totals': {k: totals[k] or 0 for k in totals.keys()},
        'records': records,
        'utilization': [{'t': r['time'], **json.loads(r['data'])} for r in db.execute(
            "SELECT time, data FROM telemetry WHERE node = ? AND kind = 'device' AND time >= ? ORDER BY time", (me, since))],
    }


def prune(db: sqlite3.Connection) -> None:
    now = time.time()
    db.execute('DELETE FROM packets WHERE time < ?', (now - KEEP_PACKETS * 86400,))
    db.execute('DELETE FROM telemetry WHERE time < ?', (now - KEEP_HISTORY * 86400,))
    db.execute('DELETE FROM positions WHERE time < ?', (now - KEEP_HISTORY * 86400,))
    db.execute('DELETE FROM links WHERE hour < ?', (int((now - KEEP_LINKS * 86400) // 3600),))
    db.execute("DELETE FROM commands WHERE time < ?", (now - 3600,))
    db.execute('DELETE FROM requests WHERE time < ?', (now - 86400,))
    db.execute('PRAGMA wal_checkpoint(TRUNCATE)')
