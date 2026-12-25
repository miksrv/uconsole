"""The speaker volume, through the desktop user's helper (audio_daemon.py, socket-activated).

Read through cache.py: every open tab asks, one answer serves them all for a few seconds.
"""

import asyncio
import json

from . import cache, config

CACHE_KEY = 'audio'
_setting = asyncio.Lock()


class AudioError(RuntimeError):
    pass


async def _ask(request: dict) -> dict:
    try:
        reader, writer = await asyncio.wait_for(asyncio.open_unix_connection(config.AUDIO_SOCKET), 5)
    except (OSError, asyncio.TimeoutError) as e:
        raise AudioError(f'The volume helper is not reachable: {e}')
    try:
        writer.write(json.dumps(request).encode() + b'\n')
        await writer.drain()
        line = await asyncio.wait_for(reader.readline(), 10)
    except (OSError, asyncio.TimeoutError) as e:
        raise AudioError(f'The volume helper did not answer: {e}')
    finally:
        writer.close()
    try:
        answer = json.loads(line)
    except ValueError:
        raise AudioError('The volume helper gave no answer')
    if 'error' in answer:
        raise AudioError(answer['error'])
    return {'volume': float(answer['volume']), 'muted': bool(answer['muted'])}


async def get() -> dict:
    return await cache.cached(CACHE_KEY, 4, lambda: _ask({'op': 'get'}))


async def change(volume: float | None = None, muted: bool | None = None) -> dict:
    request: dict = {'op': 'set'}
    if volume is not None:
        request['volume'] = max(0.0, min(1.0, volume))
    if muted is not None:
        request['muted'] = muted
    async with _setting:  # in the order they came, each one sent
        try:
            return await _ask(request)
        finally:
            cache.drop(CACHE_KEY)
