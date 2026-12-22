"""The Receiver's decoder: rtl_433 fed with the samples the Receiver already has. Inside 400-406 MHz, where
weather balloons are, the tuned frequency goes to the sonde decoders instead (hub/sdr_sondes.py): one Decode
button, what it decodes follows the frequency.

The dongle has one user at a time, so the Sensors service cannot run next to the Receiver. But the Receiver
holds the raw samples of its whole span, and rtl_433 reads samples from its standard input as well as from a
dongle (`-r cu8:-`). While the decoder is on, every block of the stream goes to such an rtl_433; what it
decodes is stored exactly like the Sensors service stores it (sensors_daemon.Logger: the same sensors.db,
the same repeats and double decodes dropped, a place from the GPS) and shown on the Receiver page as it comes.

rtl_433 is told the centre and the sample rate when it starts, so it is started again when either changes
(a moment after the last change: stepping through a band must not start it per step). It hears the whole
span, not only the tuned channel.

While it runs the hub is asked to keep the GPS awake, so every transmission gets its place."""

import json
import logging
import os
import queue
import subprocess
import threading
import time
import urllib.request

from . import sensorsdb
from .sdr_scope import envelope
from .sdr_sondes import SondeDecoder, in_band
from .sensors_daemon import RTL_433, Logger

SETTLE_SECONDS = 0.6   # the centre and span must stay this long before rtl_433 starts on them
QUEUE_BLOCKS = 60      # 3 s of samples may wait for rtl_433; more is dropped (whole blocks: I/Q pairs stay aligned)
GPS_SECONDS = 20       # the hub keeps the GPS awake 30 s per ask
HUB_GPS_URL = os.environ.get('HUB_URL', 'http://127.0.0.1') + '/api/location/hold'

log = logging.getLogger('sdr.decode')


class Decoder:
    """`feed` is called by the receiver thread with every block; `on_packet` gets each stored transmission or
    sonde frame (from a reader thread), `on_scope` what the decoder sees while `scope` is set (hub/sdr_scope.py)."""

    def __init__(self, on_packet, on_scope):
        self.on_packet = on_packet
        self.on_scope = on_scope  # what the decoder sees (hub/sdr_scope.py)...
        self.scope = False        # ...while a page shows its Decoder view (set by the receiver)
        self.count = 0          # transmissions stored since it was switched on
        self.dropped = 0        # blocks rtl_433 was too slow for
        self.error: str | None = None
        self._tuned: tuple[int, int] | None = None  # (centre, rate) of the running rtl_433
        self._want: tuple[int, int] | None = None
        self._want_since = 0.0
        self._proc: subprocess.Popen | None = None
        self._queue: queue.Queue | None = None
        self._logger: Logger | None = None
        self._lock = threading.Lock()  # the logger: one reader thread at a time uses its connection
        self._sondes: SondeDecoder | None = None  # while the tuned frequency is in the sondes' band
        self._closed = False
        threading.Thread(target=self._keep_gps, daemon=True, name='decode-gps').start()

    def feed(self, raw: bytearray, center: int, rate: int, freq: int) -> None:
        if self._closed:
            return  # the receiver thread may still hold this decoder for one more block
        if in_band(freq):
            if self._sondes is None:
                self._stop_proc()
                self._sondes = SondeDecoder(self.on_packet, self.on_scope, lambda: self.scope)
                if self._closed:  # closed from the other thread meanwhile: nobody else would end this one
                    self._drop_sondes()
                    return
            self._sondes.feed(raw, center, rate, freq)
            return
        if self._sondes is not None:
            self._drop_sondes()
        if self.scope:
            self.on_scope(envelope(raw))
        want = (center, rate)
        now = time.monotonic()
        if want != self._want:
            self._want, self._want_since = want, now
        if want != self._tuned:
            self._stop_proc()
            if now - self._want_since < SETTLE_SECONDS:
                return
            self._start_proc(center, rate)
            if self._closed:
                self._stop_proc()
                return
        try:
            self._queue.put_nowait(bytes(raw))
        except queue.Full:
            self.dropped += 1

    def pause(self) -> None:
        """The stream ended: rtl_433 leaves, the next block starts it again."""
        self._stop_proc()

    def _drop_sondes(self) -> None:
        sondes, self._sondes = self._sondes, None
        if sondes:
            threading.Thread(target=sondes.close, daemon=True).start()  # it waits for its decoders: not in the receiver thread

    def close(self, wait: bool = False) -> None:
        """`wait`: the process is leaving, the sonde decoder's last frames must be in the database first."""
        self._closed = True
        self._stop_proc()
        sondes, self._sondes = self._sondes, None
        if sondes:
            if wait:
                sondes.close()
            else:
                threading.Thread(target=sondes.close, daemon=True).start()
        with self._lock:
            if self._logger is not None:
                self._logger.conn.close()
                self._logger = None

    def state(self) -> dict:
        sondes = self._sondes
        if sondes:
            return {'kind': 'sondes', 'count': sondes.count, 'dropped': sondes.dropped, 'error': sondes.error, 'sonde': sondes.state()}
        return {'kind': 'sensors', 'count': self.count, 'dropped': self.dropped, 'error': self.error, 'sonde': None}

    def _start_proc(self, center: int, rate: int) -> None:
        cmd = [RTL_433, '-r', 'cu8:-', '-s', str(rate), '-f', str(center), '-F', 'json', '-M', 'level', '-M', 'protocol',
               '-M', 'time:unix']
        try:
            proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        except OSError as e:
            self.error = f'rtl_433 did not start: {e}'
            self._tuned = (center, rate)  # not tried again for every block
            self._queue = queue.Queue(maxsize=1)
            return
        self.error = None
        self._proc, self._tuned = proc, (center, rate)
        self._queue = q = queue.Queue(maxsize=QUEUE_BLOCKS)
        threading.Thread(target=self._write, args=(proc, q), daemon=True, name='decode-in').start()
        threading.Thread(target=self._read, args=(proc,), daemon=True, name='decode-out').start()
        log.info('decoding %.3f Msps around %.4f MHz', rate / 1e6, center / 1e6)

    def _stop_proc(self) -> None:
        proc, self._proc, self._tuned = self._proc, None, None
        if proc is None:
            return
        try:
            self._queue.put_nowait(None)  # wakes the writer if it waits for a block
        except queue.Full:
            pass  # it is busy writing: the closed pipe ends it
        try:
            proc.stdin.close()  # the end of its input: rtl_433 finishes what it has and leaves
        except OSError:
            pass
        try:
            proc.wait(timeout=2)
        except subprocess.TimeoutExpired:
            proc.terminate()  # it reads a pipe, not the dongle: nothing to wedge

    @staticmethod
    def _write(proc: subprocess.Popen, q: queue.Queue) -> None:
        while True:
            block = q.get()
            if block is None or proc.poll() is not None:
                return
            try:
                proc.stdin.write(block)
            except (OSError, ValueError):
                return

    def _read(self, proc: subprocess.Popen) -> None:
        for raw in proc.stdout:
            try:
                event = json.loads(raw)
            except ValueError:
                continue
            if not isinstance(event, dict) or 'model' not in event:
                continue
            try:
                with self._lock:
                    if self._closed:
                        return
                    if self._logger is None:
                        self._logger = Logger(sensorsdb.settings(), own_status=False)
                    stored = self._logger.event(event)
                    if stored is None:
                        continue
                    device, packet, placed = stored
                    name = self._logger.conn.execute('SELECT name, count FROM devices WHERE id = ?', (device,)).fetchone()
                self.count += 1
                self.on_packet({
                    'packet': packet, 'time': time.time(), 'device': device, 'model': str(event['model']),
                    'ident': None if event.get('id') is None else str(event['id']),
                    'channel': None if event.get('channel') is None else str(event['channel']),
                    'name': name['name'] if name else None, 'count': name['count'] if name else 1,
                    'kind': sensorsdb.kind(str(event['model']), event), 'values': sensorsdb.values(event),
                    'freq': event.get('freq', event.get('freq1')), 'rssi': event.get('rssi'), 'snr': event.get('snr'),
                    'placed': placed,
                })
            except Exception:  # one bad event must not end the decoding
                log.exception('event not stored: %s', raw[:300])

    def _keep_gps(self) -> None:
        while not self._closed:
            try:
                urllib.request.urlopen(urllib.request.Request(HUB_GPS_URL, data=b'', method='POST'), timeout=5).close()
            except OSError:
                pass  # the hub restarts: the next ask reaches it
            time.sleep(GPS_SECONDS)
