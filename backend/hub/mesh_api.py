"""Meshtastic routes. The data is written by hub.mesh_daemon, the only client of the node: what changes
the node is a command the daemon runs.

Plain `def`: FastAPI runs these in a thread pool, so sqlite calls do not block the loop.
"""

import re
import sqlite3
import threading
from contextlib import contextmanager

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel

from . import auth, location, meshdb
from .web import snapshot

router = APIRouter()

MESH_TEXT_MAX = 200  # Meshtastic text payload limit is ~200 bytes
MESH_NODE = re.compile(r'^![0-9a-f]{8}$')


@contextmanager
def _mesh_db():
    try:
        db = meshdb.connect()
    except Exception as e:
        raise HTTPException(status_code=503, detail=f'Mesh database unavailable: {e}')
    try:
        yield db
    finally:
        db.close()


def _mesh_command(kind: str, args: dict | None = None, timeout: float = 25):
    with _mesh_db() as db:
        try:
            return meshdb.run_command(db, kind, args, timeout)
        except meshdb.CommandError as e:
            raise HTTPException(status_code=502, detail=str(e))


def _mesh_node(node: str) -> str:
    if not MESH_NODE.match(node):
        raise HTTPException(status_code=400, detail='Bad node id')
    return node


class SendBody(BaseModel):
    conversation: str
    text: str
    replyTo: int | None = None


class ReactBody(BaseModel):
    conversation: str
    message: int
    emoji: str


class OwnerBody(BaseModel):
    long: str
    short: str


class ChannelBody(BaseModel):
    name: str
    key: str = 'default'  # default | none | random | keep | <base64>
    index: int | None = None
    uplink: bool = False
    downlink: bool = False
    precision: int | None = None


class ConfigBody(BaseModel):
    values: dict


class NodeActionBody(BaseModel):
    action: str


class UrlBody(BaseModel):
    url: str


# The status is asked every 5 s by every open page and by the widget: one connection kept for it.
_status_lock = threading.Lock()
_status_conn: sqlite3.Connection | None = None


@router.get('/api/mesh/status', dependencies=[Depends(auth.require_auth)])
def mesh_status():
    global _status_conn
    with _status_lock:
        try:
            if _status_conn is None:
                _status_conn = meshdb.connect()
            return meshdb.status(_status_conn)
        except Exception as e:
            # a new connection next time (the file may have been replaced)
            if _status_conn is not None:
                _status_conn.close()
                _status_conn = None
            if isinstance(e, sqlite3.Error):
                raise HTTPException(status_code=503, detail=f'Mesh database unavailable: {e}')
            raise


@router.get('/api/mesh/conversations', dependencies=[Depends(auth.require_auth)])
def mesh_conversations():
    with _mesh_db() as db:
        return meshdb.conversations(db)


@router.get('/api/mesh/messages', dependencies=[Depends(auth.require_auth)])
def mesh_messages(conversation: str, before: int | None = None, limit: int = 100):
    with _mesh_db() as db:
        return meshdb.messages(db, conversation, before, min(limit, 500))


@router.get('/api/mesh/senders', dependencies=[Depends(auth.require_auth)])
def mesh_senders(conversation: str):
    with _mesh_db() as db:
        return meshdb.senders(db, conversation)


@router.post('/api/mesh/read', dependencies=[Depends(auth.require_auth)])
def mesh_read(conversation: str, upTo: int | None = None):
    """Mark a chat read, or only up to the message `upTo`: the last one the page has shown."""
    with _mesh_db() as db:
        meshdb.mark_read(db, conversation, upTo)
    return {'ok': True}


@router.post('/api/mesh/mute', dependencies=[Depends(auth.require_auth)])
def mesh_mute(conversation: str, muted: bool = True):
    """A muted chat makes no sound and no badge; replies to us and our name in it still do."""
    with _mesh_db() as db:
        meshdb.set_muted(db, conversation, muted)
    return {'ok': True, 'muted': muted}


@router.delete('/api/mesh/conversations', dependencies=[Depends(auth.require_auth)])
def mesh_delete_conversation(conversation: str):
    """Forget the history of a chat on this device. Nothing is sent to the mesh."""
    with _mesh_db() as db:
        return {'deleted': meshdb.delete_conversation(db, conversation)}


@router.post('/api/mesh/send', dependencies=[Depends(auth.require_auth)])
def mesh_send(body: SendBody):
    text = body.text.strip()
    if not text:
        raise HTTPException(status_code=400, detail='Empty message')
    if len(text.encode()) > MESH_TEXT_MAX:
        raise HTTPException(status_code=400, detail=f'Message is longer than {MESH_TEXT_MAX} bytes')
    with _mesh_db() as db:
        try:
            return meshdb.queue_text(db, body.conversation, text, body.replyTo)
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e))


@router.post('/api/mesh/messages/{message_id}/resend', dependencies=[Depends(auth.require_auth)])
def mesh_resend(message_id: int):
    """Send a message or reaction again (failed or not confirmed): it moves to the end of the chat."""
    with _mesh_db() as db:
        moved = meshdb.resend(db, message_id)
        if not moved:
            raise HTTPException(status_code=409, detail='This message is being sent or was already confirmed')
    return {'ok': True, 'id': moved}


@router.get('/api/mesh/messages/{message_id}/delivery', dependencies=[Depends(auth.require_auth)])
def mesh_delivery(message_id: int):
    """How far a message of ours got: who repeated it, who confirmed or answered it."""
    with _mesh_db() as db:
        found = meshdb.delivery(db, message_id)
    if not found:
        raise HTTPException(status_code=404, detail='No such message of ours')
    return found


@router.post('/api/mesh/react', dependencies=[Depends(auth.require_auth)])
def mesh_react(body: ReactBody):
    emoji = body.emoji.strip()
    if not emoji or len(emoji.encode()) > 16:
        raise HTTPException(status_code=400, detail='Not an emoji')
    with _mesh_db() as db:
        try:
            meshdb.queue_text(db, body.conversation, emoji, body.message, emoji=True)
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e))
    return {'ok': True}


@router.get('/api/mesh/nodes', dependencies=[Depends(auth.require_auth)])
def mesh_nodes(request: Request):
    with _mesh_db() as db:
        return snapshot(request, {'nodes': meshdb.nodes(db), 'me': meshdb.me_position(db, location.load())})


@router.get('/api/mesh/nodes-page', dependencies=[Depends(auth.require_auth)])
def mesh_nodes_page(request: Request, q: str = '', which: str = 'day', sort: str = 'heard', down: bool = True,
                    offset: int = 0, limit: int = 100):
    """The node table one page at a time (the table loads more while it is scrolled)."""
    if which not in meshdb.NODE_FILTERS or sort not in meshdb.NODE_SORTS:
        raise HTTPException(status_code=400, detail='Unknown filter or sort')
    with _mesh_db() as db:
        me = meshdb.me_position(db, location.load())
        rows, total, every = meshdb.node_page(db, q, which, sort, down, max(0, offset), max(1, min(limit, 1000)), me)
    return snapshot(request, {'nodes': rows, 'total': total, 'all': every, 'me': me})


@router.get('/api/mesh/nodes/{node}', dependencies=[Depends(auth.require_auth)])
def mesh_node(node: str, request: Request):
    with _mesh_db() as db:
        detail = meshdb.node_detail(db, _mesh_node(node))
    if not detail:
        raise HTTPException(status_code=404, detail='Unknown node')
    return snapshot(request, detail)


@router.post('/api/mesh/nodes/{node}/action', dependencies=[Depends(auth.require_auth)])
def mesh_node_action(node: str, body: NodeActionBody):
    """traceroute, position / telemetry / nodeinfo (ask the node), favorite, ignore, remove."""
    node = _mesh_node(node)
    if body.action == 'traceroute':
        return _mesh_command('traceroute', {'node': node})
    if body.action in ('position', 'telemetry', 'nodeinfo'):
        return _mesh_command('request', {'node': node, 'what': body.action})
    if body.action in ('favorite', 'unfavorite', 'ignore', 'unignore', 'remove'):
        return _mesh_command('node_action', {'node': node, 'action': body.action})
    raise HTTPException(status_code=400, detail='Unknown action')


def _sending_channel(db) -> dict:
    """The one channel the node sends its position on: the first with a precision (the firmware's rule)."""
    for channel in meshdb.get_state(db, 'channels', []):
        if channel.get('precision'):
            return {'channel': channel['name'], 'precision': channel['precision']}
    return {'channel': None, 'precision': 0}


@router.get('/api/mesh/graph', dependencies=[Depends(auth.require_auth)])
def mesh_graph(request: Request, hours: float = 24):
    """Who heard whom in the time window (0: everything kept), with the nodes to draw them between."""
    with _mesh_db() as db:
        return snapshot(request, {
            'hours': hours,
            'me': (meshdb.get_state(db, 'me') or {}).get('id'),
            'mePosition': meshdb.me_position(db, location.load()),
            # how others see it: the channel the node sends its position on and its precision (None: on none)
            'meShare': _sending_channel(db) if meshdb.get_state(db, 'given_position') else None,
            'links': meshdb.links(db, hours or None),
            'nodes': meshdb.nodes(db),
        })


@router.get('/api/mesh/packets', dependencies=[Depends(auth.require_auth)])
def mesh_packets(after: int | None = None, node: str | None = None, port: str | None = None, limit: int = 200,
                 before: int | None = None, q: str | None = None):
    with _mesh_db() as db:
        return meshdb.packets(db, after, node, port, max(1, min(limit, 1000)), before, q)


@router.get('/api/mesh/stats', dependencies=[Depends(auth.require_auth)])
def mesh_stats(request: Request, hours: float = 24):
    with _mesh_db() as db:
        return snapshot(request, meshdb.stats(db, max(1, min(hours, 24 * meshdb.KEEP_PACKETS)),
                                               meshdb.me_position(db, location.load())))


@router.get('/api/mesh/config', dependencies=[Depends(auth.require_auth)])
def mesh_config(request: Request):
    with _mesh_db() as db:
        config_ = meshdb.get_state(db, 'config')
        if not config_:
            raise HTTPException(status_code=503, detail='The node has not been read yet')
        return snapshot(request, {**config_, 'channels': meshdb.get_state(db, 'channels', []),
                                   'position': meshdb.me_position(db), 'hubLocation': location.load(),
                                   'livePosition': bool(meshdb.get_state(db, 'live_position', False))})


@router.post('/api/mesh/config/{section}', dependencies=[Depends(auth.require_auth)])
def mesh_set_config(section: str, body: ConfigBody):
    return _mesh_command('set_config', {'section': section, 'values': body.values})


@router.post('/api/mesh/owner', dependencies=[Depends(auth.require_auth)])
def mesh_set_owner(body: OwnerBody):
    long, short = body.long.strip(), body.short.strip()
    if not long or not short or len(long.encode()) > 39 or len(short.encode()) > 4:
        raise HTTPException(status_code=400, detail='A long name (up to 39 bytes) and a short name (up to 4) are needed')
    return _mesh_command('set_owner', {'long': long, 'short': short})


@router.post('/api/mesh/channels', dependencies=[Depends(auth.require_auth)])
def mesh_set_channel(body: ChannelBody):
    name = body.name.strip()
    if body.index is None and not name:
        raise HTTPException(status_code=400, detail='A new channel needs a name')
    return _mesh_command('channel_set', {**body.model_dump(), 'name': name})


@router.delete('/api/mesh/channels/{index}', dependencies=[Depends(auth.require_auth)])
def mesh_delete_channel(index: int):
    return _mesh_command('channel_delete', {'index': index}, timeout=40)


@router.post('/api/mesh/channels/import', dependencies=[Depends(auth.require_auth)])
def mesh_import_channels(body: UrlBody):
    if '#' not in body.url:
        raise HTTPException(status_code=400, detail='Not a Meshtastic channel link')
    return _mesh_command('channel_import', {'url': body.url.strip()}, timeout=40)


@router.post('/api/mesh/position', dependencies=[Depends(auth.require_auth)])
def mesh_share_position(share: bool):
    """Give the node the hub's saved location to share on the mesh, or take it back."""
    if not share:
        return _mesh_command('fixed_position', {})
    saved = location.load()
    if not saved:
        raise HTTPException(status_code=400, detail='No position yet: ask the GPS or enter one (Overview, GPS)')
    return _mesh_command('fixed_position', {'lat': saved['lat'], 'lon': saved['lon'], 'alt': saved.get('alt')})


@router.post('/api/mesh/live-position', dependencies=[Depends(auth.require_auth)])
def mesh_live_position(on: bool):
    """The switch: the node shares the hub's position as it changes (read from the bus, the GPS is not woken)."""
    if on and not location.load():
        raise HTTPException(status_code=400, detail='No position yet: ask the GPS or enter one (Overview, GPS)')
    return _mesh_command('live_position', {'on': on})


@router.post('/api/mesh/device/{action}', dependencies=[Depends(auth.require_auth)])
def mesh_device(action: str):
    if action not in ('reboot', 'reset_nodedb'):
        raise HTTPException(status_code=400, detail='Unknown action')
    return _mesh_command('device', {'action': action})
