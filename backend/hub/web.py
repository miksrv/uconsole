"""Small helpers shared by the hub's routes."""

import gzip
import hashlib
import json

from fastapi import Request, Response

# smaller answers are not worth the time: a few kilobytes cross even a weak link at once
GZIP_FROM = 4096


def snapshot(request: Request, payload) -> Response:
    """A large answer that is polled: JSON written by the C encoder (FastAPI's own walks every value
    in Python, 0.2 s for the node list on the CM4), and `304` when the page already has this very answer.
    Gzipped when the browser takes it: the node list is 600 kB of JSON, 90 kB gzipped (20 ms on the CM4),
    and on a weak Wi-Fi link the plain one did not arrive before the page's 15 s limit."""
    body = json.dumps(payload, separators=(',', ':'), ensure_ascii=False).encode()
    etag = f'"{hashlib.md5(body).hexdigest()}"'
    headers = {'ETag': etag, 'Cache-Control': 'no-cache', 'Vary': 'Accept-Encoding'}
    if request.headers.get('if-none-match') == etag:
        return Response(status_code=304, headers=headers)
    if len(body) >= GZIP_FROM and 'gzip' in request.headers.get('accept-encoding', ''):
        body = gzip.compress(body, compresslevel=4, mtime=0)
        headers['Content-Encoding'] = 'gzip'
    return Response(body, media_type='application/json', headers=headers)
