"""What a daemon's decoder sees, for a page that looks at it (the Decoder window): a unix socket next to the
daemon's status. Each message goes out with its length in front (u16), so the hub can pass them on whole.
Nothing is computed for nobody: the daemon asks `wanted` first.
"""

import logging
import socket
import struct
import threading
from pathlib import Path

MAX_CLIENTS = 4

log = logging.getLogger('scopefeed')


class Feed:
    def __init__(self, path: Path):
        self.path = path
        self.clients: list[socket.socket] = []
        self.lock = threading.Lock()
        try:
            path.unlink(missing_ok=True)
            self.server = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
            self.server.bind(str(path))
            self.server.listen(MAX_CLIENTS)
            threading.Thread(target=self._accept, daemon=True, name='scope-feed').start()
        except OSError as e:  # no runtime directory (run by hand): the daemon works without it
            log.warning('no scope socket: %s', e)
            self.server = None

    @property
    def wanted(self) -> bool:
        return bool(self.clients)

    def _accept(self) -> None:
        while True:
            try:
                client, _ = self.server.accept()
            except OSError:
                return
            client.setblocking(False)
            with self.lock:
                # a page that left is noticed at a send, and nothing is sent while the daemon has nothing to show
                for old in self.clients[:]:
                    try:
                        gone = old.recv(1) == b''  # pages send nothing: an end of stream is all that can come
                    except BlockingIOError:
                        gone = False
                    except OSError:
                        gone = True
                    if gone:
                        self.clients.remove(old)
                        old.close()
                if len(self.clients) >= MAX_CLIENTS:
                    client.close()
                else:
                    self.clients.append(client)

    def send(self, message: bytes) -> None:
        if not self.clients or not message:
            return
        data = struct.pack('<H', len(message)) + message
        with self.lock:
            for client in self.clients[:]:
                try:
                    if client.send(data) == len(data):
                        continue
                except BlockingIOError:
                    continue  # a slow page loses this message, whole
                except OSError:
                    pass
                # gone, or half a message went out: the page connects again
                self.clients.remove(client)
                client.close()

    def close(self) -> None:
        if self.server:
            self.server.close()
            self.path.unlink(missing_ok=True)
