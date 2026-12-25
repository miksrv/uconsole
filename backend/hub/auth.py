"""Single-user password login with an HMAC-signed session cookie."""

import hashlib
import hmac
import re
import secrets
import socket
import time

from fastapi import HTTPException, Request
from starlette.requests import HTTPConnection

from . import config

_SCRYPT = {'n': 2**14, 'r': 8, 'p': 1}


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.scrypt(password.encode(), salt=salt, **_SCRYPT)
    return f'scrypt${salt.hex()}${digest.hex()}'


def verify_password(password: str) -> bool:
    try:
        scheme, salt_hex, digest_hex = config.PASSWORD_HASH.split('$')
    except ValueError:
        return False
    if scheme != 'scrypt':
        return False
    digest = hashlib.scrypt(password.encode(), salt=bytes.fromhex(salt_hex), **_SCRYPT)
    return hmac.compare_digest(digest.hex(), digest_hex)


def _sign(payload: str) -> str:
    # with the password's hash: a new password ends every session
    return hmac.new(f'{config.SECRET}{config.PASSWORD_HASH}'.encode(), payload.encode(), hashlib.sha256).hexdigest()


def make_token() -> str:
    expires = int(time.time()) + config.SESSION_DAYS * 86400
    return f'{expires}.{_sign(str(expires))}'


def token_valid(token: str | None) -> bool:
    if not token or not config.SECRET or '.' not in token:
        return False
    expires, signature = token.split('.', 1)
    if not hmac.compare_digest(_sign(expires), signature):
        return False
    return expires.isdigit() and int(expires) > time.time()


LOCAL_PEERS = {'127.0.0.1', '::1', '::ffff:127.0.0.1'}
LOCAL_NAMES = {'', 'localhost', '127.0.0.1', '[::1]', socket.gethostname()}


def is_local(request: HTTPConnection) -> bool:
    """Request made on the uConsole itself (desktop widget, hub window on its screen).

    The hub is not behind a proxy, so the TCP peer is the real client. The name it asked for must be the
    device's own too: a web site can point its own name at 127.0.0.1 and would pass as local (DNS rebinding).
    """
    name = re.sub(r':\d+$', '', request.headers.get('host', ''))
    return request.client is not None and request.client.host in LOCAL_PEERS and name in LOCAL_NAMES


def has_session(request: HTTPConnection) -> bool:
    """A browser that entered the password (local requests have no cookie)."""
    return token_valid(request.cookies.get(config.SESSION_COOKIE))


def same_origin(request: HTTPConnection) -> bool:
    """False when a page of another site made the request (its Origin differs from our Host).

    Local requests need no password, so a web page opened in the browser on the uConsole must
    not be able to call the hub. Clients that are not browsers send no Origin.
    """
    origin = request.headers.get('origin')
    if not origin:
        return True
    return origin.split('://', 1)[-1] == request.headers.get('host', '')


def require_auth(request: Request) -> None:
    if is_local(request):
        return
    if not token_valid(request.cookies.get(config.SESSION_COOKIE)):
        raise HTTPException(status_code=401, detail='Not logged in')
