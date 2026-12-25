"""Shell sessions for the hub's web console.

Runs as the desktop user (uconsole-console.service), not as the hub: the hub user has no shell
and no sudo. The hub reaches it through a unix socket that only its group may open
(uconsole-console.socket), after it has checked the browser's session.

A session is a login shell on a PTY. It lives in this process, not in the browser: closing the
tab or losing Wi-Fi keeps it running, and the next attach replays the last output. Several
browsers may attach to one session. Stopping the service ends every session.

Wire format, one connection per attach:
  hub -> daemon   one JSON line: {"op": "attach", "id": "1", "cols": 80, "rows": 24}
                                 {"op": "list"} | {"op": "close", "id": "1"}
  daemon -> hub   one JSON line with the answer; after "attach", raw terminal output follows
  hub -> daemon   after "attach", frames: b"d" + u32 length + bytes (keys)
                                          b"r" + u16 cols + u16 rows (resize)
Only the standard library is used, so the system python runs it.
"""

import asyncio
import fcntl
import json
import os
import pty
import pwd
import signal
import socket
import struct
import sys
import termios
import time

MAX_SESSIONS = 4
REPLAY_BYTES = 256 * 1024
CLIENT_BUFFER_LIMIT = 4 * 1024 * 1024
KEYS_BUFFER_LIMIT = 1024 * 1024  # keys waiting for a shell that does not read (a large paste)


class Session:
    def __init__(self, session_id: str, cols: int, rows: int):
        self.id = session_id
        self.created = time.time()
        self.replay = bytearray()
        self.clients: set[asyncio.StreamWriter] = set()
        self.closed = asyncio.Event()
        self._keys = bytearray()   # not yet taken by the PTY
        self._waiting = False      # the loop calls _send_keys when the PTY takes more
        user = pwd.getpwuid(os.getuid())
        shell = user.pw_shell or '/bin/bash'
        env = {
            'HOME': user.pw_dir, 'USER': user.pw_name, 'LOGNAME': user.pw_name, 'SHELL': shell,
            'TERM': 'xterm-256color', 'COLORTERM': 'truecolor',
            'LANG': os.environ.get('LANG', 'C.UTF-8'),
            'PATH': '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
        }
        runtime = f'/run/user/{os.getuid()}'
        if os.path.isdir(runtime):
            env['XDG_RUNTIME_DIR'] = runtime
        self.pid, self.fd = pty.fork()
        if self.pid == 0:
            try:
                os.chdir(user.pw_dir)
            except OSError:
                os.chdir('/')
            signal.signal(signal.SIGPIPE, signal.SIG_DFL)  # Python ignores it, the shell would inherit that
            # argv[0] with a leading dash: a login shell (reads the profile)
            os.execve(shell, ['-' + os.path.basename(shell)], env)
        self.resize(cols, rows)
        os.set_blocking(self.fd, False)
        asyncio.get_running_loop().add_reader(self.fd, self._on_output)

    def resize(self, cols: int, rows: int) -> None:
        cols, rows = max(2, min(cols, 500)), max(2, min(rows, 300))
        try:
            fcntl.ioctl(self.fd, termios.TIOCSWINSZ, struct.pack('HHHH', rows, cols, 0, 0))
        except OSError:
            pass

    def write(self, data: bytes) -> None:
        """Keys for the shell. The PTY takes a few KB at a time: the rest of a paste waits for it, in order."""
        if self.closed.is_set() or len(self._keys) + len(data) > KEYS_BUFFER_LIMIT:
            return
        self._keys += data
        if not self._waiting:
            self._send_keys()

    def _send_keys(self) -> None:
        try:
            sent = os.write(self.fd, self._keys)
            del self._keys[:sent]
        except BlockingIOError:
            pass
        except OSError:
            self._keys.clear()
        loop = asyncio.get_running_loop()
        if self._keys and not self._waiting:
            loop.add_writer(self.fd, self._send_keys)
            self._waiting = True
        elif not self._keys and self._waiting:
            loop.remove_writer(self.fd)
            self._waiting = False

    def _on_output(self) -> None:
        try:
            data = os.read(self.fd, 65536)
        except BlockingIOError:
            return
        except OSError:
            data = b''
        if not data:
            self.end()
            return
        self.replay += data
        if len(self.replay) > REPLAY_BYTES:
            del self.replay[:len(self.replay) - REPLAY_BYTES]
        for client in list(self.clients):
            # a browser that stopped reading is dropped, the shell is never blocked by it
            if client.transport.get_write_buffer_size() > CLIENT_BUFFER_LIMIT:
                self.clients.discard(client)
                client.close()
            else:
                client.write(data)

    def end(self) -> None:
        if self.closed.is_set():
            return
        self.closed.set()
        asyncio.get_running_loop().remove_reader(self.fd)
        if self._waiting:
            asyncio.get_running_loop().remove_writer(self.fd)
            self._waiting = False
        try:
            os.close(self.fd)
        except OSError:
            pass
        for client in self.clients:
            client.close()
        self.clients.clear()
        SESSIONS.pop(self.id, None)

    def hangup(self) -> None:
        """Close the session: the shell and what it started get SIGHUP, like a closed terminal."""
        try:
            os.killpg(self.pid, signal.SIGHUP)
        except OSError:
            pass
        self.end()

    def info(self) -> dict:
        return {'id': self.id, 'created': self.created, 'clients': len(self.clients)}


SESSIONS: dict[str, Session] = {}


def _reap() -> None:
    try:
        while os.waitpid(-1, os.WNOHANG)[0]:
            pass
    except ChildProcessError:
        pass


async def _reply(writer: asyncio.StreamWriter, answer: dict) -> None:
    writer.write(json.dumps(answer).encode() + b'\n')
    await writer.drain()


async def handle(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
    session = None
    try:
        request = json.loads(await asyncio.wait_for(reader.readline(), 10))
        op = request.get('op')
        if op == 'list':
            await _reply(writer, {'ok': True, 'sessions': [s.info() for s in SESSIONS.values()],
                                  'max': MAX_SESSIONS})
            return
        session_id = str(request.get('id', '1'))[:16]
        if op == 'close':
            if session_id in SESSIONS:
                SESSIONS[session_id].hangup()
            await _reply(writer, {'ok': True})
            return
        if op != 'attach':
            await _reply(writer, {'ok': False, 'error': 'Unknown request'})
            return

        cols, rows = int(request.get('cols', 80)), int(request.get('rows', 24))
        session = SESSIONS.get(session_id)
        created = session is None
        if created:
            if len(SESSIONS) >= MAX_SESSIONS:
                await _reply(writer, {'ok': False, 'error': f'At most {MAX_SESSIONS} sessions. Close one first.'})
                return
            session = SESSIONS[session_id] = Session(session_id, cols, rows)
        else:
            session.resize(cols, rows)
        await _reply(writer, {'ok': True, 'id': session_id, 'new': created})
        if session.replay:
            writer.write(bytes(session.replay))
        session.clients.add(writer)

        while True:
            kind = await reader.readexactly(1)
            if kind == b'd':
                (length,) = struct.unpack('>I', await reader.readexactly(4))
                if length > 1 << 20:
                    return
                session.write(await reader.readexactly(length))
            elif kind == b'r':
                cols, rows = struct.unpack('>HH', await reader.readexactly(4))
                session.resize(cols, rows)
            else:
                return
    except (asyncio.IncompleteReadError, ConnectionError, TimeoutError, ValueError, OSError):
        pass
    finally:
        if session:
            session.clients.discard(writer)
        writer.close()


async def main() -> None:
    loop = asyncio.get_running_loop()
    loop.add_signal_handler(signal.SIGCHLD, _reap)
    stop = asyncio.Event()
    loop.add_signal_handler(signal.SIGTERM, stop.set)
    if os.environ.get('LISTEN_FDS') == '1':
        # socket-activated: systemd made the socket with the right owner and mode
        server = await asyncio.start_unix_server(handle, sock=socket.socket(fileno=3))
    elif len(sys.argv) > 1:
        server = await asyncio.start_unix_server(handle, path=sys.argv[1])
    else:
        sys.exit('usage: python -m hub.console_daemon <socket path>  (or systemd socket activation)')
    async with server:
        await stop.wait()
    for session in list(SESSIONS.values()):
        session.hangup()


if __name__ == '__main__':
    asyncio.run(main())
