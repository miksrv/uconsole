"""The print service: draws a strip and sends it to the printer.

Started by systemd when the hub connects to its socket (uconsole-print.socket, which the hub keeps listening
only while a printer is added and turned on in Settings), and gone again after two idle minutes: nothing of
printing runs between two jobs. The printer is connected for the time of one job, never kept. Jobs go one at
a time, so two strips started together do not mix on paper. Pillow is loaded here, not in the hub.

Wire format, one request per connection, both ways one JSON line:
  {"op": "status", "address": "AA:BB:..."}                      -> {"ok": true, "printer": {volts, percent, low, dots...}}
  {"op": "print", "address": "...", "strip": {"kind": "test", ...}}  -> {"ok": true, "printer": {...}, "rows": 141}
  {"op": "preview", "strip": {"kind": "mesh", "data": {...}}}   -> {"ok": true, "png": "<base64>", "rows": 900}
  a label: {"kind": "label", "data": {...}, "density": "light" | "medium" | "dark", "copies": 1..10}
  a failure                                                     -> {"ok": false, "error": "no-answer" | "bluetooth" | "failed", "detail": "..."}
"""

import asyncio
import base64
import json
import logging
import os
import socket
import sys
import time

from . import ctp500

IDLE_SECONDS = 120
REQUEST_BYTES = 8 * 1024 * 1024     # a label carries its pictures and the tiles of its maps
COPIES = 10
BETWEEN = 96            # rows of white between two copies: 12 mm, room to tear or cut

log = logging.getLogger('print')
_paper = asyncio.Lock()     # one job on the paper at a time
_open = 0                   # requests being served
_last = time.monotonic()


def _strip(spec: dict, printer: dict):
    from . import print_render, print_strips    # Pillow: loaded with the first strip, not for a status request
    kind = spec.get('kind')
    if kind == 'test':
        return print_render.test_strip(str(spec.get('printer_name') or 'CTP500'), printer, time.strftime('%Y-%m-%d %H:%M'))
    if kind == 'label' and isinstance(spec.get('data'), dict):
        from . import print_label
        return print_label.build(spec['data'])
    if kind in print_strips.KINDS and isinstance(spec.get('data'), dict):
        return print_strips.build(kind, spec['data'])
    raise ctp500.PrinterError('failed', f'Unknown strip: {kind}')


def _preview(spec: dict) -> dict:
    strip = _strip(spec, {})
    image = strip.png()
    # a label also tells where each of its blocks came out
    return {'png': base64.b64encode(image).decode(), 'rows': int.from_bytes(image[20:24], 'big'), 'layout': getattr(strip, 'layout', None)}


def _status(address: str) -> dict:
    with ctp500.Link(address) as link:
        return {'printer': link.status()}


def _print(address: str, spec: dict) -> dict:
    with ctp500.Link(address) as link:
        # asked before the print: after one the printer may answer with a single byte
        printer = link.status()
        bitmap = _strip(spec, printer).bitmap()
        # several copies of a label go as one picture, a finger of white paper between them
        copies = spec.get('copies')
        copies = min(COPIES, max(1, copies)) if isinstance(copies, int) else 1
        copies = min(copies, max(1, ctp500.MAX_ROWS // (len(bitmap) // ctp500.ROW_BYTES + BETWEEN)))
        bitmap = (bitmap + bytes(ctp500.ROW_BYTES * BETWEEN)) * (copies - 1) + bitmap
        link.print(bitmap, str(spec.get('density') or 'medium'))
        return {'printer': printer, 'rows': len(bitmap) // ctp500.ROW_BYTES}


async def serve(request: dict) -> dict:
    op, address = request.get('op'), str(request.get('address') or '')
    try:
        if op == 'status':
            job = (_status, address)
        elif op == 'print' and isinstance(request.get('strip'), dict):
            job = (_print, address, request['strip'])
        elif op == 'preview' and isinstance(request.get('strip'), dict):
            # no printer in it: drawn at once, next to a job that is on the paper
            return {'ok': True, **await asyncio.to_thread(_preview, request['strip'])}
        else:
            return {'ok': False, 'error': 'failed', 'detail': 'Unknown request'}
        async with _paper:
            return {'ok': True, **await asyncio.to_thread(*job)}
    except ctp500.PrinterError as e:
        return {'ok': False, 'error': e.code, 'detail': str(e)}
    except Exception as e:  # a bad strip must not end the service
        log.exception('%s failed', op)
        return {'ok': False, 'error': 'failed', 'detail': str(e) or type(e).__name__}


async def handle(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
    global _open, _last
    _open += 1
    try:
        try:
            request = json.loads(await asyncio.wait_for(reader.readline(), 10))
            answer = await serve(request) if isinstance(request, dict) else {'ok': False, 'error': 'failed', 'detail': 'Bad request'}
        except (ValueError, TimeoutError, asyncio.LimitOverrunError):
            answer = {'ok': False, 'error': 'failed', 'detail': 'Bad request'}
        writer.write(json.dumps(answer).encode() + b'\n')
        await writer.drain()
    except OSError:
        pass    # the hub went away: the job is done or failed all the same
    finally:
        writer.close()
        _open -= 1
        _last = time.monotonic()


async def main() -> None:
    logging.basicConfig(level=logging.INFO, format='%(name)s: %(message)s')
    if os.environ.get('LISTEN_FDS') == '1':
        server = await asyncio.start_unix_server(handle, sock=socket.socket(fileno=3), limit=REQUEST_BYTES)
    elif len(sys.argv) > 1:
        server = await asyncio.start_unix_server(handle, path=sys.argv[1], limit=REQUEST_BYTES)     # development
    else:
        sys.exit('No socket: started by uconsole-print.socket, or give a path')
    async with server:
        # systemd keeps the socket and starts the service again with the next request
        while _open or time.monotonic() - _last < IDLE_SECONDS:
            await asyncio.sleep(5)


if __name__ == '__main__':
    asyncio.run(main())
