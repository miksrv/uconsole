"""Short-lived cache for status reads that start a process (systemctl, nmcli, bluetoothctl, ip).

The desktop widget and every open browser tab poll the hub every few seconds. Each of those commands
also costs CPU in systemd, D-Bus and NetworkManager, so one result is shared by all of them for a few
seconds. Whatever changes the state calls drop(), so a click is seen at once.
"""

import asyncio
import time

_values: dict[str, tuple[float, object]] = {}
_locks: dict[str, asyncio.Lock] = {}
_drops: dict[str, int] = {}


async def cached(key: str, seconds: float, load):
    lock = _locks.setdefault(key, asyncio.Lock())
    async with lock:
        hit = _values.get(key)
        if hit and time.monotonic() - hit[0] < seconds:
            return hit[1]
        drops = _drops.get(key, 0)
        value = await load()
        # dropped while it was read (a start finished meanwhile): this answer may be the old state, so it
        # goes to the one who asked and is not kept
        if _drops.get(key, 0) == drops:
            _values[key] = (time.monotonic(), value)
        return value


def drop(*keys: str) -> None:
    for key in keys:
        _values.pop(key, None)
        _drops[key] = _drops.get(key, 0) + 1
