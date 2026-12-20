"""Web console routes: the hub passes the browser's terminal to hub.console_daemon.

A shell is more than the rest of the hub can do, so the console always needs the password:
the "no password on the device itself" rule does not apply here.
"""

import asyncio
import json

from fastapi import APIRouter, Depends, HTTPException, Request, WebSocket, WebSocketDisconnect

from . import auth, config

router = APIRouter()


def _require_session(request: Request):
    if not auth.has_session(request):
        raise HTTPException(status_code=401, detail='The console needs the hub password')


async def _console_request(request: dict) -> dict:
    try:
        reader, writer = await asyncio.open_unix_connection(config.CONSOLE_SOCKET)
    except OSError:
        raise HTTPException(status_code=503, detail='Console service is not running')
    try:
        writer.write(json.dumps(request).encode() + b'\n')
        await writer.drain()
        return json.loads(await asyncio.wait_for(reader.readline(), 5))
    except (OSError, ValueError, TimeoutError):
        raise HTTPException(status_code=503, detail='Console service does not answer')
    finally:
        writer.close()


@router.get('/api/console', dependencies=[Depends(_require_session)])
async def console_sessions():
    return await _console_request({'op': 'list'})


@router.delete('/api/console/{session_id}', dependencies=[Depends(_require_session)])
async def console_close(session_id: str):
    return await _console_request({'op': 'close', 'id': session_id})


@router.websocket('/api/console/ws')
async def console_ws(ws: WebSocket, id: str = '1', cols: int = 80, rows: int = 24):
    """Terminal stream: binary messages are keys and output, a text message is {"resize": [cols, rows]}."""
    await ws.accept()
    # browsers always send Origin with a WebSocket; nothing else may open a shell
    if not ws.headers.get('origin') or not auth.same_origin(ws) or not auth.has_session(ws):
        await ws.close(code=4401, reason='Not logged in')
        return
    try:
        reader, writer = await asyncio.open_unix_connection(config.CONSOLE_SOCKET)
    except OSError:
        await ws.close(code=4503, reason='Console service is not running')
        return
    try:
        writer.write(json.dumps({'op': 'attach', 'id': id, 'cols': cols, 'rows': rows}).encode() + b'\n')
        await writer.drain()
        answer = json.loads(await asyncio.wait_for(reader.readline(), 5))
        if not answer.get('ok'):
            await ws.close(code=4409, reason=str(answer.get('error', 'Refused'))[:120])
            return

        async def output():
            while data := await reader.read(65536):
                await ws.send_bytes(data)
            # the shell exited or the session was closed
            await ws.close(code=4000, reason='Session ended')

        async def keys():
            while True:
                message = await ws.receive()
                if message['type'] == 'websocket.disconnect':
                    return
                if message.get('bytes') is not None:
                    data = message['bytes']
                    writer.write(b'd' + len(data).to_bytes(4, 'big') + data)
                elif message.get('text'):
                    size = json.loads(message['text']).get('resize')
                    if size:
                        writer.write(b'r' + int(size[0]).to_bytes(2, 'big') + int(size[1]).to_bytes(2, 'big'))
                await writer.drain()

        tasks = [asyncio.create_task(output()), asyncio.create_task(keys())]
        _done, pending = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        for task in pending:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
    except (OSError, ValueError, TimeoutError, WebSocketDisconnect, RuntimeError):
        pass
    finally:
        writer.close()
