"""JSON state files: the one reader and the one writer for the hub and its daemons."""

import json
import os
import threading
from pathlib import Path


def read_json(path: Path, default=None):
    """What the file holds, or the default when it is missing or broken. Checking the content is the caller's."""
    try:
        return json.loads(Path(path).read_text())
    except (OSError, ValueError):
        return default


# For files read on every poll (the position, settings): parsed once per version of the file. The version is
# its stat, so a process sees what another one wrote (the hub and its daemons share these files).
_parsed: dict = {}


def fresh(path: Path, parse=read_json):
    """parse(path), remembered until the file changes; None when there is no file. Do not change the result."""
    try:
        st = path.stat()
    except OSError:
        _parsed.pop(path, None)
        return None
    version = (st.st_mtime_ns, st.st_size, st.st_ino)
    hit = _parsed.get(path)
    if hit and hit[0] == version:
        return hit[1]
    value = parse(path)
    _parsed[path] = (version, value)
    return value


def write_text(path: Path, text: str) -> None:
    """Written next to the file, then renamed over it: a power cut leaves the old file or the new one, never half."""
    path = Path(path)
    # a name of its own: two requests may save the same file at the same moment
    tmp = path.with_name(f'{path.name}.{os.getpid()}-{threading.get_ident()}.tmp')
    try:
        tmp.write_text(text)
        os.replace(tmp, path)
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise


def write_bytes(path: Path, data: bytes) -> None:
    """The same for a file that is not text (a picture of a label)."""
    path = Path(path)
    tmp = path.with_name(f'{path.name}.{os.getpid()}-{threading.get_ident()}.tmp')
    try:
        tmp.write_bytes(data)
        os.replace(tmp, path)
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise


def write_json(path: Path, data, **dumps) -> None:
    write_text(path, json.dumps(data, **dumps))
