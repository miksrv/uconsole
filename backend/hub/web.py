"""Small helpers shared by the hub's routes."""

import hashlib
import json

from fastapi import Request, Response


def snapshot(request: Request, payload) -> Response:
    """A large answer that is polled: JSON written by the C encoder (FastAPI's own walks every value
    in Python, 0.2 s for the node list on the CM4), and `304` when the page already has this very answer."""
    body = json.dumps(payload, separators=(',', ':'), ensure_ascii=False).encode()
    etag = f'"{hashlib.md5(body).hexdigest()}"'
    headers = {'ETag': etag, 'Cache-Control': 'no-cache'}
    if request.headers.get('if-none-match') == etag:
        return Response(status_code=304, headers=headers)
    return Response(body, media_type='application/json', headers=headers)
