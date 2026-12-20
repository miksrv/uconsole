"""The speaker volume for the hub: reads and sets the default PipeWire sink of the desktop user.

PipeWire runs in the desktop user's session (its socket is in /run/user/<uid>, mode 0700), so the hub
user cannot reach it. This helper runs as the desktop user (uconsole-audio.service), is started by
its socket on the first request (uconsole-audio.socket, only the hub's group may connect) and leaves
after IDLE_SECONDS without one, so it costs nothing while nobody looks.

Wire format, one connection per request:
  hub -> daemon   one JSON line: {"op": "get"} | {"op": "set", "volume": 0.4} | {"op": "set", "muted": false}
  daemon -> hub   one JSON line: {"volume": 0.4, "muted": false} or {"error": "..."}
Only the standard library is used, so the system python runs it.
"""

import json
import os
import re
import socket
import subprocess
import sys

IDLE_SECONDS = 120
SINK = '@DEFAULT_AUDIO_SINK@'


def _env() -> dict:
    env = dict(os.environ)
    env.setdefault('XDG_RUNTIME_DIR', f'/run/user/{os.getuid()}')
    return env


def _wpctl(*args: str) -> str:
    done = subprocess.run(['wpctl', *args], capture_output=True, text=True, timeout=5, env=_env())
    if done.returncode != 0:
        raise RuntimeError((done.stderr or done.stdout).strip() or f'wpctl {args[0]} failed')
    return done.stdout


def get() -> dict:
    # "Volume: 0.30 [MUTED]"
    out = _wpctl('get-volume', SINK)
    found = re.search(r'Volume:\s*([0-9.]+)', out)
    if not found:
        raise RuntimeError(f'Unexpected answer: {out.strip()}')
    return {'volume': round(float(found.group(1)), 2), 'muted': 'MUTED' in out}


def handle(request: dict) -> dict:
    if request.get('op') == 'set':
        if 'volume' in request:
            volume = max(0.0, min(1.0, float(request['volume'])))
            _wpctl('set-volume', SINK, f'{volume:.2f}')
        if 'muted' in request:
            _wpctl('set-mute', SINK, '1' if request['muted'] else '0')
    return get()


def serve(listener: socket.socket) -> None:
    listener.settimeout(IDLE_SECONDS)
    while True:
        try:
            conn, _ = listener.accept()
        except socket.timeout:
            return  # idle: the socket starts us again on the next request
        with conn:
            conn.settimeout(10)
            try:
                line = conn.makefile('rb').readline(4096)
                answer = handle(json.loads(line or b'{}'))
            except Exception as e:  # noqa: BLE001 - every failure is an answer, never a crash
                answer = {'error': str(e)}
            try:
                conn.sendall(json.dumps(answer).encode() + b'\n')
            except OSError:
                pass


def main() -> None:
    if os.environ.get('LISTEN_FDS') != '1':
        print(json.dumps(handle({'op': 'get'})))  # run by hand: print the state
        return
    serve(socket.socket(fileno=3))


if __name__ == '__main__':
    sys.exit(main())
