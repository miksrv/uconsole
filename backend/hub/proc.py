"""Short commands the hub runs (systemctl, nmcli, bluetoothctl, vcgencmd, pmtiles): one place that
time-boxes them and never leaves a hung one behind. Not for the rtl tools: those stream from the dongle
and must be stopped with SIGINT / SIGTERM, never killed.
"""

import asyncio
from pathlib import Path


async def run(*cmd: str, timeout: float | None, stderr: str = 'pipe') -> tuple[int, str, str]:
    """Exit code, stdout, stderr. TimeoutError after killing and reaping the command; OSError if it cannot start.

    stderr: 'pipe' (returned), 'drop', or 'merge' (into stdout).
    """
    where = {'pipe': asyncio.subprocess.PIPE, 'drop': asyncio.subprocess.DEVNULL,
             'merge': asyncio.subprocess.STDOUT}[stderr]
    proc = await asyncio.create_subprocess_exec(*cmd, stdout=asyncio.subprocess.PIPE, stderr=where)
    try:
        out, err = await asyncio.wait_for(proc.communicate(), timeout)
    except TimeoutError:
        proc.kill()
        await proc.wait()  # reaped: no zombie, no "process still running" at exit
        raise
    return proc.returncode, out.decode(errors='replace'), (err or b'').decode(errors='replace')


def has_route() -> bool:
    """A default route: without one nothing is asked (no network, or the hotspot is the only one)."""
    try:
        lines = Path('/proc/net/route').read_text().splitlines()[1:]
    except OSError:
        return True   # not Linux: development
    for line in lines:
        fields = line.split()
        if len(fields) > 3 and fields[1] == '00000000' and int(fields[3], 16) & 2:
            return True
    return False
