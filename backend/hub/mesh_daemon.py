"""Always-on Meshtastic client: the only API client of meshtasticd.

meshtasticd hands each received packet to ONE connected client (measured: two parallel
clients got disjoint packets), so this daemon is the single listener and the single writer:

- every packet goes to the packet log; messages, node info, positions and telemetry to their tables
- who heard whom is worked out of each packet (see `links`) and counted per hour
- outgoing messages queued by the hub API are sent, and commands of the hub (settings, channels,
  traceroute...) are run: see meshdb.run_command

Run: python -m hub.mesh_daemon
"""

import base64
import json
import logging
import os
import signal
import sqlite3
import threading
import time

from google.protobuf.message import DecodeError
from meshtastic.protobuf import apponly_pb2, channel_pb2, mesh_pb2, portnums_pb2, telemetry_pb2
from meshtastic.tcp_interface import TCPInterface
from pubsub import pub

from . import location, meshdb
from .geo import distance_m
from .meshdb import node_id

HOST = '127.0.0.1'
NODES_SYNC_SECONDS = 60
CLOCK_SETTLE_SECONDS = 20   # after the connection the radio hands over old packets: not used to read its clock
CLOCK_PACKETS = 12          # the radio's clock is read from this many last packets
POLL_SECONDS = 0.5
HEARTBEAT_SECONDS = 10
PRUNE_SECONDS = 3600
TRACEROUTE_TIMEOUT = 90
BROADCAST_NUM = 0xFFFFFFFF
RELAY_MEMORY = 86400          # a relay is looked for among nodes heard this recently
POSITION_MIN_SECONDS = 1800   # a node that stands still gets a history point this often
UNKNOWN_SNR = -128
# Live position (a switch in the hub): the hub's position bus is handed to the node as its fixed position.
# Each hand-over is a settings write on the node (SD card), so it is thinned: at once after LIVE_MOVE_M,
# otherwise at most every LIVE_EVERY_S. The daemon only reads the bus: it never wakes the GPS.
LIVE_CHECK_SECONDS = 10
LIVE_MOVE_M = 100
LIVE_EVERY_S = 300
LIVE_JITTER_M = 10

# settings the hub may read and write: names as Node.writeConfig takes them
CONFIG_SECTIONS = ['device', 'position', 'power', 'network', 'display', 'lora', 'bluetooth', 'security']
MODULE_SECTIONS = ['mqtt', 'telemetry', 'neighbor_info', 'store_forward', 'range_test', 'serial',
                   'external_notification', 'canned_message', 'detection_sensor', 'ambient_lighting',
                   'paxcounter', 'remote_hardware', 'audio']
HIDDEN_FIELDS = {('security', 'private_key'), ('device', 'version')}

log = logging.getLogger('mesh')


# protobuf <-> plain data, for the settings forms -------------------------------------------

def _repeated(field) -> bool:
    flag = getattr(field, 'is_repeated', None)
    return bool(flag) if flag is not None else field.label == field.LABEL_REPEATED


def _kind(field) -> str:
    if field.type == field.TYPE_BOOL:
        return 'bool'
    if field.type == field.TYPE_ENUM:
        return 'enum'
    if field.type == field.TYPE_STRING:
        return 'string'
    if field.type == field.TYPE_BYTES:
        return 'bytes'
    if field.type in (field.TYPE_FLOAT, field.TYPE_DOUBLE):
        return 'float'
    if field.type == field.TYPE_MESSAGE:
        return 'message'
    return 'int'


def _plain(field, value):
    kind = _kind(field)
    if kind == 'enum':
        found = field.enum_type.values_by_number.get(value)
        return found.name if found else value
    if kind == 'bytes':
        return base64.b64encode(value).decode()
    if kind == 'float':
        return round(value, 6)
    return value


def describe(message, section: str = '') -> list[dict]:
    """The fields of a config message with their types and values: enough to draw a form."""
    fields = []
    for field in message.DESCRIPTOR.fields:
        if (section, field.name) in HIDDEN_FIELDS:
            continue
        kind, repeated = _kind(field), _repeated(field)
        value = getattr(message, field.name)
        item: dict = {'name': field.name, 'type': kind, 'repeated': repeated}
        if kind == 'enum':
            item['options'] = [v.name for v in field.enum_type.values]
        if kind == 'message':
            if repeated:
                continue  # lists of messages are not edited here
            item['fields'] = describe(value)
        elif repeated:
            item['value'] = [_plain(field, v) for v in value]
        else:
            item['value'] = _plain(field, value)
        fields.append(item)
    return fields


def _parse(field, value):
    kind = _kind(field)
    if kind == 'enum':
        if isinstance(value, int):
            return value
        return field.enum_type.values_by_name[str(value)].number
    if kind == 'bytes':
        return base64.b64decode(value or '')
    if kind == 'bool':
        return bool(value)
    if kind == 'float':
        return float(value or 0)
    if kind == 'string':
        return str(value or '')
    return int(value or 0)


def apply_values(message, values: dict, section: str = '') -> None:
    """Write a dict made from `describe` back into the message. Unknown names are an error."""
    for name, value in values.items():
        field = message.DESCRIPTOR.fields_by_name.get(name)
        if field is None or (section, name) in HIDDEN_FIELDS:
            raise ValueError(f'Unknown setting: {name}')
        kind = _kind(field)
        if kind == 'message':
            if _repeated(field) or not isinstance(value, dict):
                raise ValueError(f'{name} cannot be set here')
            apply_values(getattr(message, name), value)
        elif _repeated(field):
            message.ClearField(name)
            getattr(message, name).extend(_parse(field, v) for v in (value or []))
        else:
            setattr(message, name, _parse(field, value))


def _clean(data: dict) -> dict:
    """A decoded payload without the raw protobuf the library leaves in it."""
    return {k: v for k, v in data.items() if k != 'raw'}


class MeshDaemon:
    def __init__(self):
        self.db = meshdb.connect()
        # one sqlite connection shared by the reader and the main thread. Re-entrant: a send holds it until its
        # row is written (see send_pending) and logs the packet on the way
        self.lock = threading.RLock()
        self.iface: TCPInterface | None = None
        self.me_num: int | None = None
        self.me_id: str | None = None
        self.lost = threading.Event()
        self.stop = threading.Event()
        # num -> when it was heard, and when it was heard with no hop in between
        self.known: dict[int, dict] = {}
        self.radio_ahead: float | None = None    # how far the radio's clock is ahead of the device's (radio_time)
        self.clock_seen: list[float] = []        # rxTime - now of the last packets (see handle)
        self.connected_at = 0.0
        self.traces: dict[int, int] = {}  # packet id of a traceroute -> its row
        self.last_position: dict[str, tuple] = {}
        self.synced: dict[str, tuple] = {}  # node rows as last written by sync_nodes
        self.live_given: tuple | None = None  # (time, lat, lon) last handed to the node by the live position
        pub.subscribe(self.on_receive, 'meshtastic.receive')
        pub.subscribe(self.on_lost, 'meshtastic.connection.lost')

    # connection ---------------------------------------------------------------

    def repair_times(self):
        """Messages dated by the radio's clock while it ran wrong get the time their packet was logged at
        (the packets of the last two weeks are kept; older messages stay as they are)."""
        logged: dict[tuple, float] = {}
        for r in self.db.execute("SELECT packet_id, from_id, MIN(time) AS time FROM packets "
                                 "WHERE direction = 'in' AND port = 'TEXT_MESSAGE_APP' GROUP BY packet_id, from_id"):
            logged[(r['packet_id'], r['from_id'])] = r['time']
        moved = 0
        for r in self.db.execute("SELECT id, packet_id, from_id, rx_time FROM messages WHERE direction = 'in'").fetchall():
            at = logged.get((r['packet_id'], r['from_id']))
            if at is not None and abs(r['rx_time'] - at) > 300:
                self.db.execute('UPDATE messages SET rx_time = ? WHERE id = ?', (at, r['id']))
                moved += 1
        if moved:
            log.info('%d messages got the time of the device instead of the radio\'s', moved)

    def run(self):
        backoff = 2
        try:
            self.repair_times()
        except sqlite3.Error as e:
            log.warning('message times were not repaired: %s', e)
        while not self.stop.is_set():
            try:
                log.info('connecting to meshtasticd at %s', HOST)
                self.iface = TCPInterface(HOST)
                self.lost.clear()
                backoff = 2
                self.on_connected()
                self.loop()
            except (Exception, SystemExit) as e:  # meshtasticd down, restarting, etc.
                log.warning('connection error: %s', e)
            finally:
                self.set_state('connected', False)
                if self.iface:
                    try:
                        self.iface.close()
                    except Exception:
                        pass
                    self.iface = None
            self.heartbeat()
            self.stop.wait(backoff)
            backoff = min(backoff * 2, 30)

    def loop(self):
        last_nodes = last_beat = time.time()
        last_prune = last_live = 0.0
        while not self.stop.is_set() and not self.lost.is_set():
            now = time.time()
            if now - last_live >= LIVE_CHECK_SECONDS:
                try:
                    self.follow_live()
                except Exception as e:  # a bad file or a node that refused must not end the loop
                    log.warning('live position: %s', e)
                last_live = now
            if now - last_beat >= HEARTBEAT_SECONDS:
                self.heartbeat()
                self.expire_traces()
                last_beat = now
            if now - last_nodes >= NODES_SYNC_SECONDS:
                self.sync_nodes()
                last_nodes = now
            if now - last_prune >= PRUNE_SECONDS:
                with self.lock:
                    meshdb.prune(self.db)
                last_prune = now
            self.send_pending()
            self.run_commands()
            self.stop.wait(POLL_SECONDS)

    def on_connected(self):
        self.connected_at, self.clock_seen, self.radio_ahead = time.time(), [], None
        info = self.iface.getMyNodeInfo() or {}
        user = info.get('user', {})
        self.me_num = info.get('num')
        self.me_id = user.get('id') or node_id(self.me_num)
        me = {'id': self.me_id, 'num': self.me_num,
              'longName': user.get('longName'), 'shortName': user.get('shortName')}
        self.set_state('me', me)
        self.publish_channels()
        self.publish_config()
        self.set_state('connected', True)
        self.live_given = None  # the live position is given again after a reconnect
        self.heartbeat()
        log.info('connected as %s (%s)', me['longName'], me['id'])
        self.sync_nodes()
        now = time.time()
        with self.lock:  # the reader thread walks `known` for every relayed packet
            # from the hub's own table, whose times are the device's: the radio's list has the radio's clock, and
            # how far that is off is not known yet (radio_time)
            for r in self.db.execute('SELECT num, last_heard, direct_time FROM nodes WHERE num IS NOT NULL AND last_heard IS NOT NULL'):
                if r['num'] not in self.known:
                    self.known[r['num']] = {'heard': min(r['last_heard'], now), 'direct': min(r['direct_time'] or 0, now)}
        log.info('%d nodes known, %d heard in the last day', len(self.known),
                 sum(1 for k in list(self.known.values()) if now - k['heard'] < 86400))

    def on_lost(self, interface=None):
        log.warning('connection lost')
        self.lost.set()

    def heartbeat(self):
        self.set_state('heartbeat', time.time())

    def set_state(self, key, value):
        with self.lock:
            meshdb.set_state(self.db, key, value)

    # what the hub shows about the node itself ------------------------------------------------

    def preset_name(self) -> str:
        lora = self.iface.localNode.localConfig.lora
        preset = lora.DESCRIPTOR.fields_by_name['modem_preset'].enum_type.values_by_number[lora.modem_preset].name
        return ''.join(part.capitalize() for part in preset.split('_'))  # MEDIUM_FAST -> MediumFast

    def channel_url(self, channel) -> str:
        """A link (and QR code) that adds this one channel to another node."""
        shared = apponly_pb2.ChannelSet()
        shared.settings.append(channel.settings)
        shared.lora_config.CopyFrom(self.iface.localNode.localConfig.lora)
        data = base64.urlsafe_b64encode(shared.SerializeToString()).decode().rstrip('=')
        return f'https://meshtastic.org/e/?add=true#{data}'

    def publish_channels(self):
        # an unnamed primary channel is shown by its modem preset name, like the Meshtastic apps do
        preset = self.preset_name()
        channels = []
        for ch in self.iface.localNode.channels or []:
            if not ch.role:
                continue
            psk = ch.settings.psk
            channels.append({
                'index': ch.index,
                'name': ch.settings.name or (preset if ch.role == 1 else f'Channel {ch.index}'),
                'rawName': ch.settings.name,
                'primary': ch.role == 1,
                'key': 'none' if len(psk) == 0 else 'default' if psk == b'\x01' else 'custom',
                'psk': base64.b64encode(psk).decode(),
                'uplink': ch.settings.uplink_enabled,
                'downlink': ch.settings.downlink_enabled,
                'precision': ch.settings.module_settings.position_precision,
                'url': self.channel_url(ch),
            })
        self.set_state('channels', channels)

    def publish_config(self):
        node = self.iface.localNode
        sections = []
        for group, holder, names in (('device', node.localConfig, CONFIG_SECTIONS),
                                     ('module', node.moduleConfig, MODULE_SECTIONS)):
            for name in names:
                if name in holder.DESCRIPTOR.fields_by_name:
                    sections.append({'name': name, 'group': group, 'fields': describe(getattr(holder, name), name)})
        user = (self.iface.getMyNodeInfo() or {}).get('user', {})
        metadata = getattr(self.iface, 'metadata', None)
        self.set_state('config', {
            'time': time.time(),
            'owner': {'long': user.get('longName'), 'short': user.get('shortName'), 'hw': user.get('hwModel'),
                      'role': user.get('role', 'CLIENT'), 'hasKey': bool(user.get('publicKey'))},
            'firmware': getattr(metadata, 'firmware_version', None) or None,
            'preset': self.preset_name(),
            'url': node.getURL(includeAll=True),
            'sections': sections,
        })

    # incoming -----------------------------------------------------------------

    def on_receive(self, packet, interface=None):
        try:
            with self.lock:
                self.db.execute('BEGIN')
                try:
                    self.handle(packet)
                    self.db.execute('COMMIT')
                except Exception:
                    self.db.execute('ROLLBACK')
                    raise
        except Exception:
            log.exception('failed to store packet')

    def link(self, src: str | None, dst: str | None, kind: str, snr=None, rssi=None, now: float | None = None):
        """Count one observation of "dst heard src"."""
        if not src or not dst or src == dst:
            return
        now = now or time.time()
        self.db.execute("""
            INSERT INTO links (src, dst, kind, hour, count, snr_sum, snr_n, snr_min, snr_max, rssi_sum, rssi_n, last_seen)
            VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT (src, dst, kind, hour) DO UPDATE SET
                count = count + 1,
                snr_sum = snr_sum + excluded.snr_sum, snr_n = snr_n + excluded.snr_n,
                snr_min = MIN(COALESCE(snr_min, excluded.snr_min), COALESCE(excluded.snr_min, snr_min)),
                snr_max = MAX(COALESCE(snr_max, excluded.snr_max), COALESCE(excluded.snr_max, snr_max)),
                rssi_sum = rssi_sum + excluded.rssi_sum, rssi_n = rssi_n + excluded.rssi_n,
                last_seen = excluded.last_seen
        """, (src, dst, kind, int(now // 3600), snr or 0, int(snr is not None), snr, snr,
              rssi or 0, int(rssi is not None), now))

    def resolve_relay(self, byte: int, sender: int | None, now: float) -> int | None:
        """A packet names its last relay by one byte of its number: find the node, if only one fits."""
        fits = [num for num, k in self.known.items()
                if num & 0xFF == byte and num not in (self.me_num, sender) and now - k['heard'] < RELAY_MEMORY]
        direct = [num for num in fits if now - self.known[num]['direct'] < RELAY_MEMORY]
        if len(direct) == 1:
            return direct[0]
        if not direct and len(fits) == 1:
            return fits[0]
        return None

    def radio_time(self, when: float | None, now: float | None = None) -> float | None:
        """A time the radio gave (`lastHeard` of its node list) by the device's clock. meshtasticd keeps a clock of
        its own, set from the mesh: on 2026-12-27 it ran 28 hours ahead, and every node was "heard tomorrow".
        None until a packet has shown how far the two clocks are apart."""
        if not when or self.radio_ahead is None:
            return None
        return min(when - self.radio_ahead, now or time.time())

    def handle(self, packet: dict):
        now = time.time()
        # The radio hands over, at the connection, packets it received while nobody listened: their rxTime is old
        # and says nothing of its clock. So the first seconds are left out, and of the last packets the one that
        # looks newest counts (a packet can only come late, never early).
        if packet.get('rxTime') and now - self.connected_at > CLOCK_SETTLE_SECONDS:
            self.clock_seen = (self.clock_seen + [packet['rxTime'] - now])[-CLOCK_PACKETS:]
            ahead = max(self.clock_seen)
            # to the minute: the node list is written again only when it changed, and a second of jitter would change all of it
            self.radio_ahead = round(ahead / 60) * 60.0 if abs(ahead) > 120 else 0.0
        decoded = packet.get('decoded') or {}
        port = decoded.get('portnum') or ('ENCRYPTED' if packet.get('encrypted') else 'UNKNOWN')
        from_num, to_num = packet.get('from'), packet.get('to')
        from_id = node_id(from_num)
        to_id = meshdb.BROADCAST_ID if to_num == BROADCAST_NUM else node_id(to_num)
        via_mqtt = bool(packet.get('viaMqtt'))
        # protobuf leaves out zeros: no hopLimit means 0, no hopStart means the sender did not say
        hop_start = packet.get('hopStart')
        hops = max(0, hop_start - packet.get('hopLimit', 0)) if hop_start else None
        rssi = packet.get('rxRssi')
        snr = packet.get('rxSnr', 0.0 if rssi is not None else None)
        mine = from_num == self.me_num
        direct = hops == 0 and not via_mqtt and not mine and rssi is not None

        # who heard whom
        relay_id = None
        if direct:
            self.link(from_id, self.me_id, 'direct', snr, rssi, now)
        elif hops and not via_mqtt and not mine and packet.get('relayNode'):
            relay = self.resolve_relay(packet['relayNode'] & 0xFF, from_num, now)
            if relay:
                relay_id = node_id(relay)
                self.link(relay_id, self.me_id, 'relay', snr, rssi, now)
                # the relay itself was just heard, directly: that is fresher than its own packets
                self.known[relay].update(heard=now, direct=now)
                self.db.execute('UPDATE nodes SET last_heard = ?, direct_time = ?, snr = ?, rssi = ?, hops = 0 WHERE id = ?',
                                (now, now, snr, rssi, relay_id))
                if hops == 1:  # one hop: the relay heard the sender itself
                    self.link(from_id, relay_id, 'path', now=now)

        if not mine and from_num:
            known = self.known.setdefault(from_num, {'heard': now, 'direct': 0})
            known['heard'] = now
            if direct:
                known['direct'] = now
            self.db.execute("""
                INSERT INTO nodes (id, num, first_seen, last_heard, packets, last_port, via_mqtt, hops, snr, rssi, direct_time)
                VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)
                ON CONFLICT (id) DO UPDATE SET
                    first_seen = COALESCE(first_seen, excluded.first_seen),
                    last_heard = excluded.last_heard,
                    packets = packets + 1,
                    last_port = excluded.last_port,
                    via_mqtt = excluded.via_mqtt,
                    hops = COALESCE(excluded.hops, hops),
                    snr = COALESCE(excluded.snr, snr),
                    rssi = COALESCE(excluded.rssi, rssi),
                    direct_time = COALESCE(excluded.direct_time, direct_time)
            """, (from_id, from_num, now, now, port, int(via_mqtt), hops,
                  snr if direct else None, rssi if direct else None, now if direct else None))

        summary = self.handle_port(port, packet, decoded, from_id, to_id, hops, snr, rssi, via_mqtt, now, relay_id)
        self.db.execute(
            "INSERT INTO packets (time, packet_id, direction, from_id, to_id, port, channel, hops, hop_start, snr, rssi, "
            "relay, via_mqtt, size, summary) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            # what our own node sends by itself (telemetry, node info) comes back to us as well
            (now, packet.get('id'), 'out' if mine else 'in', from_id, to_id, port, packet.get('channel', 0), hops, hop_start, snr, rssi,
             relay_id, int(via_mqtt), len(decoded.get('payload') or b''), summary))
        if decoded.get('requestId'):
            self.on_request_answer(decoded['requestId'], port, decoded, mine, summary, now)

    def handle_port(self, port, packet, decoded, from_id, to_id, hops, snr, rssi, via_mqtt, now, relay_id=None) -> str | None:
        """Store what the packet carries. Returns one line for the packet log."""
        if port == 'TEXT_MESSAGE_APP' and 'text' in decoded:
            return self.on_text(packet, decoded, from_id, to_id, hops, snr, rssi, via_mqtt, now)

        if port == 'NODEINFO_APP' and 'user' in decoded:
            user = decoded['user']
            self.db.execute(
                'UPDATE nodes SET long_name = COALESCE(?, long_name), short_name = COALESCE(?, short_name), '
                'hw = COALESCE(?, hw), role = ?, has_key = MAX(has_key, ?) WHERE id = ?',
                (user.get('longName'), user.get('shortName'), user.get('hwModel'), user.get('role', 'CLIENT'),
                 int(bool(user.get('publicKey'))), from_id))
            return f"{user.get('longName') or ''} ({user.get('shortName') or '?'})"

        if port == 'POSITION_APP' and 'position' in decoded:
            position = decoded['position']
            if 'latitudeI' not in position or 'longitudeI' not in position:
                return 'no position'
            lat, lon, alt = position['latitudeI'] * 1e-7, position['longitudeI'] * 1e-7, position.get('altitude')
            precision = position.get('precisionBits')  # the sender's channel precision; absent: not said
            self.db.execute('UPDATE nodes SET lat = ?, lon = ?, alt = COALESCE(?, alt), pos_time = ?, pos_precision = ? WHERE id = ?',
                            (lat, lon, alt, now, precision, from_id))
            last = self.last_position.get(from_id)
            moved = not last or abs(last[1] - lat) > 0.0003 or abs(last[2] - lon) > 0.0003  # about 30 m
            if moved or now - last[0] > POSITION_MIN_SECONDS:
                self.db.execute('INSERT INTO positions (node, time, lat, lon, alt, precision) VALUES (?, ?, ?, ?, ?, ?)',
                                (from_id, now, lat, lon, alt, precision))
                self.last_position[from_id] = (now, lat, lon)
            return f'{lat:.4f}, {lon:.4f}' + (f', {alt} m' if alt else '')

        if port == 'TELEMETRY_APP' and 'telemetry' in decoded:
            return self.on_telemetry(decoded['telemetry'], from_id, now)

        if port == 'NEIGHBORINFO_APP' and 'neighborinfo' in decoded:
            info = decoded['neighborinfo']
            reporter = node_id(info.get('nodeId')) or from_id
            neighbors = info.get('neighbors') or []
            for neighbor in neighbors:
                self.link(node_id(neighbor.get('nodeId')), reporter, 'neighbor', neighbor.get('snr'), now=now)
            return f'{len(neighbors)} neighbors'

        if port == 'TRACEROUTE_APP' and 'traceroute' in decoded:
            return self.on_traceroute(packet, decoded, now)

        if port == 'ROUTING_APP':
            reason = (decoded.get('routing') or {}).get('errorReason', 'NONE')
            request = decoded.get('requestId')
            if request:
                self.on_ack(request, reason, packet, hops, snr, relay_id, now)
            return 'ack' if reason == 'NONE' else reason.lower().replace('_', ' ')

        if port == 'WAYPOINT_APP' and 'waypoint' in decoded:
            return decoded['waypoint'].get('name')
        return None

    def on_text(self, packet, decoded, from_id, to_id, hops, snr, rssi, via_mqtt, now) -> str:
        text = decoded['text']
        channel = packet.get('channel', 0)
        emoji = int(bool(decoded.get('emoji')))
        if packet.get('to') == BROADCAST_NUM:
            conversation = f'ch:{channel}'
        elif packet.get('to') == self.me_num:
            conversation = f'dm:{from_id}'
        else:
            return text[:80]  # between two other nodes: logged, not a chat of ours
        # `now`, the device's clock, not the packet's rxTime: meshtasticd keeps a clock of its own, set from the mesh,
        # and on 2026-12-27 it was 28 hours ahead (every message was dated tomorrow)
        self.db.execute(
            "INSERT OR IGNORE INTO messages (packet_id, rx_time, direction, from_id, to_id, channel, conversation, "
            "text, snr, rssi, hops, via_mqtt, reply_id, emoji, read) VALUES (?, ?, 'in', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (packet.get('id'), now, from_id, to_id, channel, conversation, text,
             snr, rssi, hops, int(via_mqtt), decoded.get('replyId'), emoji, emoji))
        log.info('message %s from %s: %r', conversation, from_id, text[:80])
        return text[:80]

    def on_telemetry(self, telemetry: dict, from_id: str, now: float) -> str | None:
        parts = []
        for key, kind in (('deviceMetrics', 'device'), ('environmentMetrics', 'environment'),
                          ('powerMetrics', 'power'), ('localStats', 'local')):
            data = telemetry.get(key)
            if not data:
                continue
            self.db.execute('INSERT INTO telemetry (node, time, kind, data) VALUES (?, ?, ?, ?)',
                            (from_id, now, kind, json.dumps(_clean(data), default=str)))
            if kind == 'device':
                self.db.execute(
                    'UPDATE nodes SET battery = COALESCE(?, battery), voltage = COALESCE(?, voltage), '
                    'channel_util = COALESCE(?, channel_util), air_util = COALESCE(?, air_util), '
                    'uptime = COALESCE(?, uptime) WHERE id = ?',
                    (data.get('batteryLevel'), data.get('voltage'), data.get('channelUtilization'),
                     data.get('airUtilTx'), data.get('uptimeSeconds'), from_id))
                if 'batteryLevel' in data:
                    parts.append(f"battery {min(data['batteryLevel'], 100)}%")
                if 'channelUtilization' in data:
                    parts.append(f"channel {data['channelUtilization']:.1f}%")
            elif kind == 'environment':
                self.db.execute(
                    'UPDATE nodes SET temperature = COALESCE(?, temperature), humidity = COALESCE(?, humidity), '
                    'pressure = COALESCE(?, pressure), env_time = ? WHERE id = ?',
                    (data.get('temperature'), data.get('relativeHumidity'), data.get('barometricPressure'), now, from_id))
                if 'temperature' in data:
                    parts.append(f"{data['temperature']:.1f} °C")
                if 'relativeHumidity' in data:
                    parts.append(f"{data['relativeHumidity']:.0f}% humidity")
            else:
                parts.append(kind)
        return ', '.join(parts) or None

    def on_traceroute(self, packet: dict, decoded: dict, now: float) -> str:
        route = decoded['traceroute']
        request = decoded.get('requestId')
        if not request:
            return 'request'
        # an answer: `to` asked, `from` is the node that was traced

        def chain(ends: tuple, middle: list, snrs: list) -> list[dict]:
            nums = [ends[0], *middle, ends[1]]
            valid = len(snrs) == len(nums) - 1
            hops = [{'id': node_id(nums[0]), 'snr': None}]
            for i, num in enumerate(nums[1:]):
                value = snrs[i] / 4 if valid and snrs[i] != UNKNOWN_SNR else None
                hops.append({'id': node_id(num), 'snr': value})
                if BROADCAST_NUM not in (nums[i], num):  # a relay that did not sign the route
                    self.link(node_id(nums[i]), node_id(num), 'trace', value, now=now)
            return hops

        towards = chain((packet.get('to'), packet.get('from')), route.get('route') or [], route.get('snrTowards') or [])
        back = None
        if packet.get('hopStart') and len(route.get('snrBack') or []) == len(route.get('routeBack') or []) + 1:
            back = chain((packet.get('from'), packet.get('to')), route.get('routeBack') or [], route['snrBack'])
        row = self.traces.pop(request, None)
        if row and packet.get('to') == self.me_num:
            self.db.execute("UPDATE traceroutes SET status = 'done', done_time = ?, route = ? WHERE id = ?",
                            (now, json.dumps({'towards': towards, 'back': back}), row))
        return f'{len(towards) - 2} relays' if len(towards) > 2 else 'direct'

    def on_ack(self, request: int, reason: str, packet: dict, hops, snr, relay_id, now: float):
        """An answer to something we sent: a message was delivered, or a request could not be."""
        sender = packet.get('from')
        row = self.traces.get(request)
        if row and reason != 'NONE':
            del self.traces[request]
            self.db.execute("UPDATE traceroutes SET status = ?, done_time = ? WHERE id = ?",
                            (f'failed: {reason}', now, row))
        if reason != 'NONE':
            status = f'failed: {reason}'
        elif sender == self.me_num:
            status = 'relayed'  # our own radio heard another node repeat it
        else:
            status = 'delivered'
        # a broadcast has nobody to confirm it: being repeated is all it gets
        self.db.execute(
            "UPDATE messages SET status = CASE WHEN ? = 'relayed' AND to_id = ? THEN 'delivered' ELSE ? END "
            "WHERE direction = 'out' AND packet_id = ? AND (status IN ('sent', 'relayed') "
            "OR (? = 'delivered' AND status LIKE 'failed:%'))",  # a confirmation that came after the radio gave up
            (status, meshdb.BROADCAST_ID, status, request, status))
        if reason != 'NONE':
            return
        if sender == self.me_num:
            # The first repeat our radio heard (the firmware tells only the first one). Whether it names the
            # repeater (relayNode, one byte) is not confirmed yet: relay_byte keeps what came, to check.
            byte = packet.get('relayNode')
            byte = byte & 0xFF if byte else None
            relay = self.resolve_relay(byte, None, now) if byte is not None else None
            self.db.execute(
                "UPDATE messages SET relay_time = ?, relay_byte = ?, relay_id = ? "
                "WHERE direction = 'out' AND packet_id = ? AND relay_time IS NULL",
                (now, byte, node_id(relay), request))
        else:
            # the receiver's own confirmation: how it came back to us
            self.db.execute(
                "UPDATE messages SET ack_time = ?, ack_hops = ?, ack_snr = ?, ack_relay = ? "
                "WHERE direction = 'out' AND packet_id = ? AND to_id = ? AND ack_time IS NULL",
                (now, hops, snr if hops == 0 else None, relay_id, request, node_id(sender)))

    def expire_traces(self):
        with self.lock:
            rows = self.db.execute("SELECT id, packet_id FROM traceroutes WHERE status = 'pending' AND time < ?",
                                   (time.time() - TRACEROUTE_TIMEOUT,)).fetchall()
            for row in rows:
                self.traces.pop(row['packet_id'], None)
                self.db.execute("UPDATE traceroutes SET status = 'failed: no answer', done_time = ? WHERE id = ?",
                                (time.time(), row['id']))

    def sync_nodes(self):
        """Names, keys and flags from the node's own database; what was heard comes from the packets."""
        nodes = dict(self.iface.nodes or {}) if self.iface else {}
        rows = []
        for nid, n in nodes.items():
            user, pos, metrics = n.get('user', {}), n.get('position', {}), n.get('deviceMetrics', {})
            rows.append((
                user.get('id') or nid, n.get('num'), user.get('longName'), user.get('shortName'),
                user.get('hwModel'), user.get('role', 'CLIENT') if user else None, self.radio_time(n.get('lastHeard')),
                n.get('snr') if n.get('hopsAway') == 0 else None, n.get('hopsAway'),
                pos.get('latitude'), pos.get('longitude'), pos.get('altitude'),
                metrics.get('batteryLevel'), metrics.get('voltage'), metrics.get('channelUtilization'),
                metrics.get('airUtilTx'), int(bool(user.get('publicKey'))), int(bool(n.get('isFavorite'))),
                int(bool(n.get('isIgnored'))), self.radio_time(n.get('lastHeard')), pos.get('precisionBits'),
            ))
        # the node's database rarely changes: only the rows that did are written (SD card, CPU)
        rows = [row for row in rows if self.synced.get(row[0]) != row]
        if not rows:
            return
        with self.lock:
            self.db.execute('BEGIN')
            try:
                self._write_nodes(rows)
                self.db.execute('COMMIT')
            except Exception:
                # an open transaction would refuse every later BEGIN: each packet after it would be lost
                self.db.execute('ROLLBACK')
                raise
        self.synced.update((row[0], row) for row in rows)

    def _write_nodes(self, rows: list[tuple]) -> None:
        ahead = self.radio_ahead or 0.0
        if ahead:
            # rows written while the radio's clock was trusted: a time in the future is certainly one of them
            self.db.execute('UPDATE nodes SET last_heard = last_heard - ? WHERE last_heard > ?', (ahead, time.time() + 120))
            self.db.execute('UPDATE nodes SET first_seen = first_seen - ? WHERE first_seen > ?', (ahead, time.time() + 120))
        # what is still in the future (the radio's clock went right again before the repair) is not a time at all
        self.db.execute('UPDATE nodes SET last_heard = NULL WHERE last_heard > ?', (time.time() + 120,))
        self.db.execute('UPDATE nodes SET first_seen = ? WHERE first_seen > ?', (time.time(), time.time() + 120))
        self.db.executemany("""
            INSERT INTO nodes (id, num, long_name, short_name, hw, role, last_heard, snr, hops,
                               lat, lon, alt, battery, voltage, channel_util, air_util, has_key, favorite, ignored,
                               first_seen, pos_precision)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT (id) DO UPDATE SET
                num = excluded.num,
                long_name = COALESCE(excluded.long_name, long_name),
                short_name = COALESCE(excluded.short_name, short_name),
                hw = COALESCE(excluded.hw, hw),
                role = COALESCE(excluded.role, role),
                -- a stored time that is the radio's own, uncorrected (as far ahead as its clock is), gives way
                last_heard = CASE WHEN excluded.last_heard IS NOT NULL AND ABS(COALESCE(last_heard, 0) - excluded.last_heard - ?) < 300
                                  THEN excluded.last_heard ELSE MAX(COALESCE(excluded.last_heard, 0), COALESCE(last_heard, 0)) END,
                snr = COALESCE(snr, excluded.snr),
                hops = COALESCE(hops, excluded.hops),
                lat = COALESCE(excluded.lat, lat),
                lon = COALESCE(excluded.lon, lon),
                alt = COALESCE(excluded.alt, alt),
                battery = COALESCE(excluded.battery, battery),
                voltage = COALESCE(excluded.voltage, voltage),
                channel_util = COALESCE(excluded.channel_util, channel_util),
                air_util = COALESCE(excluded.air_util, air_util),
                has_key = MAX(has_key, excluded.has_key),
                favorite = excluded.favorite,
                ignored = excluded.ignored,
                first_seen = COALESCE(first_seen, excluded.first_seen),
                pos_precision = CASE WHEN excluded.lat IS NULL THEN pos_precision ELSE excluded.pos_precision END
        """, [row + (ahead,) for row in rows])
        self.db.execute('UPDATE nodes SET last_heard = NULL WHERE last_heard = 0')

    # outgoing -----------------------------------------------------------------

    def log_sent(self, packet_id, to_id, port: str, channel: int, summary: str | None, size: int = 0):
        with self.lock:
            self.db.execute(
                "INSERT INTO packets (time, packet_id, direction, from_id, to_id, port, channel, size, summary) "
                "VALUES (?, ?, 'out', ?, ?, ?, ?, ?, ?)",
                (time.time(), packet_id, self.me_id, to_id, port, channel, size, summary))

    def send_pending(self):
        with self.lock:
            pending = self.db.execute(
                "SELECT id, to_id, channel, text, reply_id, emoji FROM messages "
                "WHERE direction = 'out' AND status = 'pending' ORDER BY id").fetchall()
        for row in pending:
            # The lock is held from the send until the row has the packet id: an ack that comes back at once
            # (the reader thread) must find the message as 'sent', or it would stay "not confirmed" for ever.
            with self.lock:
                self._send_one(row)

    def _send_one(self, row) -> None:
        try:
            if row['emoji']:
                packet = mesh_pb2.MeshPacket()
                packet.channel = row['channel']
                packet.decoded.payload = row['text'].encode()
                packet.decoded.portnum = portnums_pb2.PortNum.TEXT_MESSAGE_APP
                packet.decoded.reply_id = row['reply_id']
                packet.decoded.emoji = 1
                packet.id = self.iface._generatePacketId()
                packet = self.iface._sendPacket(packet, row['to_id'], wantAck=True)
            else:
                packet = self.iface.sendText(row['text'], destinationId=row['to_id'], channelIndex=row['channel'],
                                             wantAck=True, replyId=row['reply_id'])
            status, packet_id = 'sent', getattr(packet, 'id', None)
            log.info('sent message %d as packet %s', row['id'], packet_id)
            self.log_sent(packet_id, row['to_id'], 'TEXT_MESSAGE_APP', row['channel'], row['text'][:80],
                          len(row['text'].encode()))
        except (Exception, SystemExit) as e:
            status, packet_id = f'failed: {e}', None
            log.warning('send failed for message %d: %s', row['id'], e)
        self.db.execute('UPDATE messages SET status = ?, packet_id = ? WHERE id = ?',
                        (status, packet_id, row['id']))

    # commands of the hub ------------------------------------------------------------------

    def run_commands(self):
        with self.lock:
            pending = self.db.execute("SELECT id, kind, args FROM commands WHERE status = 'pending' ORDER BY id").fetchall()
        for row in pending:
            handler = getattr(self, f"cmd_{row['kind']}", None)
            try:
                if handler is None:
                    raise ValueError(f"Unknown command {row['kind']}")
                result, status = handler(**json.loads(row['args'])), 'done'
                log.info('command %s: done', row['kind'])
            except (Exception, SystemExit) as e:
                # the library ends the program where it does not agree: its code says nothing
                result = 'The Meshtastic library did not accept it' if isinstance(e, SystemExit) else str(e) or type(e).__name__
                status = 'error'
                log.warning('command %s failed: %s', row['kind'], result)
            with self.lock:
                self.db.execute('UPDATE commands SET status = ?, result = ? WHERE id = ? AND status = ?',
                                (status, json.dumps(result), row['id'], 'pending'))

    def cmd_export_config(self):
        """The node's settings as the YAML of `meshtastic --export-config` (owner, channels, config,
        module config, fixed position, keys). For `python -m hub.cli mesh-export` only: it holds the
        private key, so no hub endpoint may run it."""
        from meshtastic.__main__ import export_config

        class WithoutExtras:
            # canned messages and ringtone wait for the node with no timeout: leave them out
            def __init__(self, iface):
                self._iface = iface

            def __getattr__(self, name):
                return getattr(self._iface, name)

            def getCannedMessage(self):
                return None

            def getRingtone(self):
                return None

        return export_config(WithoutExtras(self.iface))

    def cmd_set_owner(self, long: str, short: str):
        self.iface.localNode.setOwner(long_name=long, short_name=short)
        me = {'id': self.me_id, 'num': self.me_num, 'longName': long.strip(), 'shortName': short.strip()[:4]}
        user = (self.iface.getMyNodeInfo() or {}).get('user')
        if user is not None:
            user['longName'], user['shortName'] = me['longName'], me['shortName']
        self.set_state('me', me)
        with self.lock:
            self.db.execute('UPDATE nodes SET long_name = ?, short_name = ? WHERE id = ?',
                            (me['longName'], me['shortName'], self.me_id))
        self.publish_config()
        return me

    def cmd_set_config(self, section: str, values: dict):
        node = self.iface.localNode
        if section in CONFIG_SECTIONS:
            holder = node.localConfig
        elif section in MODULE_SECTIONS:
            holder = node.moduleConfig
        else:
            raise ValueError(f'Unknown section: {section}')
        target = getattr(holder, section)
        before = target.SerializeToString()
        try:
            apply_values(target, values, section)
        except Exception:
            target.ParseFromString(before)  # nothing half-applied
            raise
        if target.SerializeToString() == before:
            return {'changed': False}
        node.writeConfig(section)
        self.publish_config()
        self.publish_channels()  # an unnamed primary channel is named after the preset
        return {'changed': True}

    def cmd_channel_set(self, name: str, key: str = 'default', index: int | None = None,
                        uplink: bool = False, downlink: bool = False, precision: int | None = None):
        # everything is checked before the library's copy of the channel is touched: that copy is what is shown
        if precision is not None and not 0 <= int(precision) <= 32:
            raise ValueError('Position precision is 0 to 32 bits')
        if len(name.encode()) > 11:
            raise ValueError('A channel name is at most 11 bytes')
        psk = None
        if key not in ('default', 'none', 'random', 'keep'):
            try:
                psk = base64.b64decode(key, validate=True)
            except ValueError:
                psk = b''
            if len(psk) not in (1, 16, 32):
                raise ValueError('A key is 16 or 32 bytes in base64')
        node = self.iface.localNode
        if index is None:
            channel = node.getDisabledChannel()
            if channel is None:
                raise ValueError('All 8 channels are in use')
            if any(c.role and c.settings.name == name for c in node.channels):
                raise ValueError(f'There is already a channel named {name}')
            channel.role = channel_pb2.Channel.Role.SECONDARY
        else:
            channel = node.getChannelByChannelIndex(index)
            if channel is None or not channel.role:
                raise ValueError('No such channel')
        channel.settings.name = name
        if key == 'default':
            channel.settings.psk = b'\x01'
        elif key == 'none':
            channel.settings.psk = b''
        elif key == 'random':
            channel.settings.psk = os.urandom(32)
        elif psk:
            channel.settings.psk = psk
        channel.settings.uplink_enabled = bool(uplink)
        channel.settings.downlink_enabled = bool(downlink)
        if precision is not None:
            channel.settings.module_settings.position_precision = int(precision)
        node.writeChannel(channel.index)
        # The firmware sends its position on one channel only: the first one whose precision is not 0.
        # A position given to this channel is taken from the others, so the choice is the one it sends on.
        cleared = []
        if precision:
            for other in node.channels or []:
                if other.role and other.index != channel.index and other.settings.module_settings.position_precision:
                    other.settings.module_settings.position_precision = 0
                    node.writeChannel(other.index)
                    cleared.append(other.settings.name or (self.preset_name() if other.role == 1 else f'Channel {other.index}'))
        self.publish_channels()
        self.publish_config()
        return {'index': channel.index, 'cleared': cleared}

    def cmd_channel_delete(self, index: int):
        node = self.iface.localNode
        channel = node.getChannelByChannelIndex(index)
        if channel is None or channel.role != channel_pb2.Channel.Role.SECONDARY:
            raise ValueError('Only a secondary channel can be deleted')
        name = channel.settings.name or f'Channel {index}'
        node.deleteChannel(index)
        # the channels after it move up one place: their chats follow, the deleted one is kept as history
        with self.lock:
            self.db.execute('UPDATE messages SET conversation = ? WHERE conversation = ?', (f'old:{name}', f'ch:{index}'))
            for moved in range(index + 1, 8):
                self.db.execute('UPDATE messages SET conversation = ?, channel = ? WHERE conversation = ?',
                                (f'ch:{moved - 1}', moved - 1, f'ch:{moved}'))
            mutes = meshdb.muted(self.db) - {f'ch:{index}'}
            after = {f'ch:{n}': f'ch:{n - 1}' for n in range(index + 1, 8)}
            meshdb.set_state(self.db, 'muted', sorted(after.get(m, m) for m in mutes))
        self.publish_channels()
        self.publish_config()
        return {'archived': f'old:{name}'}

    def cmd_channel_import(self, url: str):
        """Adds the channels of a shared link to free slots. Not through the library's setURL: that one also sends
        the link's radio settings (region, preset) to the node, which must stay as they are."""
        shared = apponly_pb2.ChannelSet()
        try:
            code = url.split('#', 1)[1].strip()
            shared.ParseFromString(base64.urlsafe_b64decode(code + '=' * (-len(code) % 4)))
        except (IndexError, ValueError, DecodeError):
            raise ValueError('This is not a link with Meshtastic channels')
        node = self.iface.localNode
        known = {c.settings.name for c in node.channels or [] if c.role}
        fresh = [s for s in shared.settings if s.name and s.name not in known]
        if not fresh:
            raise ValueError('The link has no channels that are not here already')
        added = []
        for settings in fresh:
            channel = node.getDisabledChannel()
            if channel is None:
                break
            channel.settings.CopyFrom(settings)
            channel.role = channel_pb2.Channel.Role.SECONDARY
            node.writeChannel(channel.index)
            added.append(settings.name)
        self.publish_channels()
        self.publish_config()
        if len(added) < len(fresh):
            raise ValueError(f'All 8 channels are in use now: {len(fresh) - len(added)} of {len(fresh)} did not fit')
        return {'added': added}

    def cmd_traceroute(self, node: str):
        known = (self.iface.nodes or {}).get(node, {})
        with self.lock:  # held from the send: the answer must find the row and its entry in self.traces
            packet = self.iface.sendData(
                mesh_pb2.RouteDiscovery(), destinationId=node, portNum=portnums_pb2.PortNum.TRACEROUTE_APP,
                wantResponse=True, channelIndex=known.get('channel', 0),
                hopLimit=self.iface.localNode.localConfig.lora.hop_limit or 3)
            cur = self.db.execute("INSERT INTO traceroutes (time, node, packet_id, status) VALUES (?, ?, ?, 'pending')",
                                  (time.time(), node, packet.id))
            self.traces[packet.id] = cur.lastrowid
        self.log_sent(packet.id, node, 'TRACEROUTE_APP', known.get('channel', 0), 'request')
        return {'id': cur.lastrowid}

    def cmd_request(self, node: str, what: str, channel: int | None = None):
        # The node answers on the channel the request came on, and refuses a position on a channel where its
        # position is off: ask on the channel its last position came on, else on the one it was last heard on.
        if channel is None and what == 'position':
            with self.lock:
                row = self.db.execute("SELECT channel FROM packets WHERE from_id = ? AND port = 'POSITION_APP' "
                                      "AND direction = 'in' AND via_mqtt = 0 ORDER BY time DESC LIMIT 1", (node,)).fetchone()
            channel = row['channel'] if row else None
        if channel is None:
            channel = (self.iface.nodes or {}).get(node, {}).get('channel', 0)
        if what == 'position':
            data, port = mesh_pb2.Position(), portnums_pb2.PortNum.POSITION_APP
        elif what == 'telemetry':
            data, port = telemetry_pb2.Telemetry(), portnums_pb2.PortNum.TELEMETRY_APP
            data.device_metrics.CopyFrom(telemetry_pb2.DeviceMetrics())
        elif what == 'nodeinfo':
            mine = (self.iface.getMyNodeInfo() or {}).get('user', {})
            data, port = mesh_pb2.User(), portnums_pb2.PortNum.NODEINFO_APP
            data.id, data.long_name, data.short_name = self.me_id, mine.get('longName', ''), mine.get('shortName', '')
        else:
            raise ValueError(f'Unknown request: {what}')
        with self.lock:  # held from the send: the answer must find the row
            packet = self.iface.sendData(data, destinationId=node, portNum=port, wantResponse=True, channelIndex=channel)
            self.db.execute('INSERT OR REPLACE INTO requests (packet_id, time, node, what, channel) VALUES (?, ?, ?, ?, ?)',
                            (packet.id, time.time(), node, what, channel))
        self.log_sent(packet.id, node, portnums_pb2.PortNum.Name(port), channel, 'request')
        return {'channel': channel}

    def on_request_answer(self, request: int, port: str, decoded: dict, mine: bool, summary: str | None, now: float):
        """A packet that answers one of our requests: the answer itself, or a routing note about it."""
        if port == 'ROUTING_APP':
            reason = (decoded.get('routing') or {}).get('errorReason', 'NONE')
            if reason == 'NONE':
                if not mine:  # our own radio's note only says it went out; the node's says it got there
                    self.db.execute("UPDATE requests SET status = 'delivered' WHERE packet_id = ? AND status = 'pending'",
                                    (request,))
                return
            status, result = ('refused' if reason == 'NO_RESPONSE' else 'failed'), reason
        else:
            status, result = 'answered', summary
        self.db.execute("UPDATE requests SET status = ?, result = ?, done_time = ? "
                        "WHERE packet_id = ? AND status IN ('pending', 'delivered')", (status, result, now, request))

    def cmd_node_action(self, node: str, action: str):
        local = self.iface.localNode
        if action == 'favorite':
            local.setFavorite(node)
        elif action == 'unfavorite':
            local.removeFavorite(node)
        elif action == 'ignore':
            local.setIgnored(node)
        elif action == 'unignore':
            local.removeIgnored(node)
        elif action == 'remove':
            local.removeNode(node)
            (self.iface.nodes or {}).pop(node, None)
        else:
            raise ValueError(f'Unknown action: {action}')
        with self.lock:
            if action == 'remove':
                self.db.execute('DELETE FROM nodes WHERE id = ?', (node,))
            elif action in ('favorite', 'unfavorite'):
                self.db.execute('UPDATE nodes SET favorite = ? WHERE id = ?', (int(action == 'favorite'), node))
            else:
                self.db.execute('UPDATE nodes SET ignored = ? WHERE id = ?', (int(action == 'ignore'), node))
        entry = (self.iface.nodes or {}).get(node)
        if entry is not None:
            if action in ('favorite', 'unfavorite'):
                entry['isFavorite'] = action == 'favorite'
            elif action in ('ignore', 'unignore'):
                entry['isIgnored'] = action == 'ignore'
        return {}

    def cmd_live_position(self, on: bool):
        """The switch: the node follows the hub's position bus, or stops sharing any position."""
        self.set_state('live_position', bool(on))
        self.live_given = None
        if on:
            if not self.follow_live():
                raise ValueError('No position yet: ask the GPS or enter one (Overview, GPS)')
        else:
            self.give_position(None, None, None)
        return {'on': bool(on)}

    def follow_live(self) -> bool:
        """With the live switch on, hand the bus's position to the node when it moved. False: nothing to give."""
        with self.lock:
            if not meshdb.get_state(self.db, 'live_position', False):
                return False
        here = location.load()
        if not here:
            return False
        now = time.time()
        if self.live_given:
            moved = distance_m(self.live_given[1], self.live_given[2], here['lat'], here['lon'])
            if moved < LIVE_MOVE_M and (moved < LIVE_JITTER_M or now - self.live_given[0] < LIVE_EVERY_S):
                return True
        self.give_position(here['lat'], here['lon'], here.get('alt'))
        self.live_given = (now, here['lat'], here['lon'])
        return True

    def cmd_fixed_position(self, lat: float | None = None, lon: float | None = None, alt: float | None = None):
        """Give the node a position to share on the mesh, or take it back (no arguments). By hand: the live
        position stops, or it would move the shared point again."""
        self.set_state('live_position', False)
        self.give_position(lat, lon, alt)
        return {}

    def give_position(self, lat: float | None, lon: float | None, alt: float | None):
        local = self.iface.localNode
        if lat is None or lon is None:
            local.removeFixedPosition()
        else:
            local.setFixedPosition(float(lat), float(lon), int(alt or 0))
        with self.lock:
            self.db.execute('UPDATE nodes SET lat = ?, lon = ?, alt = ?, pos_time = ? WHERE id = ?',
                            (lat, lon, alt if lat is not None else None, time.time(), self.me_id))
            # the exact position the node holds: its own broadcasts come back cut to the channel's precision
            # and are stored like anyone's, so the mesh map takes this one to draw the node where it really is
            meshdb.set_state(self.db, 'given_position',
                             {'lat': lat, 'lon': lon, 'alt': alt, 'time': time.time()} if lat is not None else None)
        entry = (self.iface.nodes or {}).get(self.me_id)
        if entry is not None and lat is None:
            entry.pop('position', None)
        local.localConfig.position.fixed_position = lat is not None
        self.publish_config()

    def cmd_device(self, action: str):
        local = self.iface.localNode
        if action == 'reboot':
            local.reboot(2)
        elif action == 'reset_nodedb':
            local.resetNodeDb()
        else:
            raise ValueError(f'Unknown action: {action}')
        return {}


def main():
    logging.basicConfig(level=logging.INFO, format='%(levelname)s %(name)s: %(message)s')
    logging.getLogger('meshtastic').setLevel(logging.WARNING)
    daemon = MeshDaemon()
    signal.signal(signal.SIGTERM, lambda *_: daemon.stop.set())
    signal.signal(signal.SIGINT, lambda *_: daemon.stop.set())
    daemon.run()


if __name__ == '__main__':
    main()
