"""The hub's own SDR receiver: waterfall and audio for the Receiver page.

The service is the dongle's user for the hub while it runs. The dongle itself is opened only
while somebody has the page open or a recording runs: rtl_tcp (a child of this process, on
localhost) is started for that time and stopped after. With no page open and no recording the
daemon asks the hub to stop the service (see AUTO_STOP_SECONDS): the receiver is off by default.

One rtl_tcp per stream, one connection per rtl_tcp: rtl_tcp (measured with the rtl-sdr-blog build,
2026-12-14) delivers about half of the samples to a second connection, and loses a SIGTERM that
comes right after its client left.

One receiver for everybody: every open page sees the same frequency and hears the same audio.

The hub reaches it through a WebSocket on a unix socket (SOCKET) and passes messages both ways
after it has checked the browser:
  daemon -> page  text    {"state": {...}}  the whole receiver state, on every change
                  binary  b"W" + u32 sequence + f32 level dBFS + u8 squelch open + WATERFALL_BINS bytes
                  binary  b"A" + int16 PCM, 32 kHz mono (only after {"audio": true})
  page -> daemon  text    {"tune": Hz} {"center": Hz} {"mode": "nfm"} {"bw": Hz} {"squelch": dBFS | null}
                          {"gain": dB | null} {"rate": Hz} {"audio": bool}
                          {"record": true | "iq" | false}  the audio as WAV, or the raw samples of the
                            whole span as SigMF (see IqWriter), or stop
                          {"bookmark": {"name", "freq"?, "mode"?, "bw"?, "id"?}}  add (the tuned frequency when
                            none is given) or change the one with that id
                          {"unbookmark": id} {"bookmarks": [...]}  replace the whole list (import)
                          {"scan": bool}  step through the bookmarks, stay where something is heard
                          {"decode": bool}  decode what is received (hub/sdr_decode.py): rtl_433 on the samples
                            of the span, sensors are stored like the Sensors service stores them; inside
                            400-406 MHz the sonde decoders on the tuned frequency, into the Sondes database
                          {"scope": bool}  this page shows the Decoder view: it gets what the decoder sees
  daemon -> page  binary  b"S" + ...  the wave and bits of a sonde's channel, the strength of the sensors' span
                            (hub/sdr_scope.py), only after {"scope": true} and while Decode is on
  daemon -> page  text    {"packet": {...}}  a sensor transmission or a sonde frame the decoder just stored
The sequence in a waterfall row is `state.seq`: it changes when the centre or the span does.

Run: python -m hub.sdr_daemon
"""

import asyncio
import json
import logging
import os
import queue
import shutil
import signal
import socket
import struct
import subprocess
import threading
import time
import urllib.request
import wave
from pathlib import Path

import numpy as np
from websockets.asyncio.server import unix_serve
from websockets.exceptions import ConnectionClosed

from . import alerts, config, sdr_dsp as dsp
from .sdr_config import Settings
from .sdr_decode import Decoder
from .state import write_json

SOCKET = Path(config.SDR_SOCKET)
RECORDINGS = config.SDR_RECORDINGS
RTL_TCP = alerts.rtl_tool('rtl_tcp')
RTL_PORT = 14423
RECORD_MAX_SECONDS = 3600
RECORD_MIN_FREE = 300 * 1024 * 1024
# IQ is 2 bytes a sample: 30 MB a minute at 0.256 Msps, 246 MB at 2.048 Msps
IQ_MIN_FREE = 500 * 1024 * 1024  # stop with this much left on the card (INTERCEPT's figure)
IQ_MAX_BYTES = 8 * 1024 ** 3
IQ_BEHIND_SECONDS = 2  # the card may fall this far behind the dongle, then the recording stops
IQ_HW = 'RTL-SDR (R820T tuner) of a ClockworkPi uConsole'
IDLE_SECONDS = 3  # keep the stream this long after the last listener left (a page reload)
# The receiver is off unless somebody uses it (user's rule): with no page open and no recording the
# daemon asks the hub to stop the service, which also hands the dongle back to NOAA. The first
# figure covers a page reload, the second a Start from the Overview before the page is opened.
AUTO_STOP_SECONDS = 15
AUTO_STOP_UNUSED_SECONDS = 60
HUB_STOP_URL = os.environ.get('HUB_URL', 'http://127.0.0.1') + '/api/services/sdr/stop'
SQUELCH_HANG_BLOCKS = 6  # 0.3 s open after the signal drops
# Scanner: a bookmark is busy when its passband stands this far above the noise of the span
SCAN_DB = 12
SCAN_SETTLE_BLOCKS = 3  # listen this long to a bookmark before moving on (after the retune)
SCAN_HOLD_BLOCKS = 50  # stay 2.5 s after the signal went away

log = logging.getLogger('sdr')


class Receiver(Settings):
    """Owns the dongle stream and the DSP. Its loop runs in a thread; the asyncio side changes
    settings under `lock` (see sdr_config.Settings) and gets rows, audio and state changes through
    the callbacks."""

    live = True

    def __init__(self, on_row, on_audio, on_change, on_packet, on_scope):
        super().__init__()
        self.on_packet = on_packet
        self.on_scope = on_scope
        self.scope_wanted = False  # a page shows the Decoder view
        self._decoder: Decoder | None = None
        self.wanted = threading.Event()  # somebody listens or a recording runs
        self.stopping = False
        self.on_row, self.on_audio, self.on_change = on_row, on_audio, on_change
        self._rtl: subprocess.Popen | None = None
        self.audio_wanted = False
        self._pages = 0
        self._wave: wave.Wave_write | None = None
        self._iq: IqWriter | None = None

    def _scan_step(self, row, rate: int) -> bool:
        """The scanner, once a block: is the bookmark busy? If not, and nothing was heard for a while, go to the next."""
        c = self.config
        with self.lock:
            if self.scan is None:
                return True
            if self._scan_wait > 0:
                self._scan_wait -= 1
                return False
            # the passband against the noise of the whole span (a quarter of the bins are below it)
            per_bin = rate / dsp.WATERFALL_BINS
            middle = (c['freq'] - c['center']) / per_bin + dsp.WATERFALL_BINS / 2
            half = max(c['bw'] / 2 / per_bin, 1)
            band = row[max(int(middle - half), 0):int(middle + half) + 1]
            busy = len(band) > 0 and (int(band.max()) - float(np.percentile(row, 25))) * dsp.DB_STEP > SCAN_DB
            was = self.scan['holding']
            if busy:
                self._scan_hold = SCAN_HOLD_BLOCKS
            elif self._scan_hold > 0:
                self._scan_hold -= 1
            self.scan['holding'] = self._scan_hold > 0
            changed = was != self.scan['holding']
            if not self.scan['holding']:
                marks = c['bookmarks']
                if len(marks) < 2:
                    self.scan = None
                else:
                    at = next((i for i, b in enumerate(marks) if b['id'] == self.scan['id']), -1)
                    mark = marks[(at + 1) % len(marks)]
                    self.scan['id'] = mark['id']
                    c['mode'], c['bw'], c['freq'] = mark['mode'], mark['bw'], mark['freq']
                    self._place(mark['freq'])
                    self._rebuild = True
                    self._scan_wait = SCAN_SETTLE_BLOCKS
                changed = True
            heard = self._scan_hold > SCAN_HOLD_BLOCKS - SQUELCH_HANG_BLOCKS
        if changed:
            self.on_change()
        return heard  # the audio closes soon after the signal, the scanner waits longer

    def set_listeners(self, pages: int, audio: int, scope: int) -> None:
        self.audio_wanted = audio > 0
        self.scope_wanted = scope > 0
        decoder = self._decoder
        if decoder:
            decoder.scope = self.scope_wanted
        self._pages = pages
        self._update_wanted()

    def _update_wanted(self) -> None:
        if self._pages or self.recording:
            self.wanted.set()
        else:
            self.wanted.clear()

    # Decode: sensors or sondes (called under `lock`) ------------------------------------------------

    def _set_decode(self, on: bool) -> None:
        if on and not self._decoder:
            self._decoder = Decoder(self._decoded, self.on_scope)
            self._decoder.scope = self.scope_wanted
        elif not on and self._decoder:
            decoder, self._decoder = self._decoder, None
            threading.Thread(target=decoder.close, daemon=True).start()  # it may wait for rtl_433: not under the lock

    def _decode_state(self) -> dict | None:
        return self._decoder.state() if self._decoder else None

    def close_decoder(self) -> None:
        """At the end of the process: the decoder leaves and what it holds is written."""
        with self.lock:
            decoder, self._decoder = self._decoder, None
        if decoder:
            decoder.close(wait=True)

    def _decoded(self, packet: dict) -> None:
        self.on_packet(packet)
        self.on_change()

    # recording (the file is written by the receiver thread) -------------------------------

    def _start_recording(self, kind: str) -> None:
        if self.recording:
            return
        self.error = None
        RECORDINGS.mkdir(exist_ok=True)
        if shutil.disk_usage(RECORDINGS).free < (IQ_MIN_FREE if kind == 'iq' else RECORD_MIN_FREE):
            self.error, self.error_at = 'Not enough free space to record', time.time()
            return
        c = self.config
        if kind == 'iq':
            self._iq = IqWriter(RECORDINGS / f'{time.strftime("%Y%m%d-%H%M%S")}_{c["center"]}_iq', c)
            self.recording = {'name': self._iq.data.name, 'kind': 'iq', 'since': time.time(), 'seconds': 0.0, 'bytes': 0}
            self._tell_recording()
            self._update_wanted()
            return
        name = f'{time.strftime("%Y%m%d-%H%M%S")}_{c["freq"]}_{c["mode"]}.wav'
        self._wave = wave.open(str(RECORDINGS / name), 'wb')
        self._wave.setnchannels(1)
        self._wave.setsampwidth(2)
        self._wave.setframerate(dsp.AUDIO_RATE)
        self.recording = {'name': name, 'kind': 'audio', 'since': time.time(), 'seconds': 0.0}
        self._tell_recording()
        self._update_wanted()

    def _tell_recording(self) -> None:
        """For the hub's list of recordings: which file is not finished."""
        write_json(config.SDR_RECORDING_NOW, {'name': self.recording['name'], 'pid': os.getpid()})

    def _stop_recording(self) -> None:
        if not self.recording:
            return
        config.SDR_RECORDING_NOW.unlink(missing_ok=True)
        if self._iq:
            self._iq.finish()
            if self.stopping:
                self._iq.wait(5)
            self._iq = None
            self.recording = None
            self._update_wanted()
            return
        self._wave.close()
        if self.recording['seconds'] < 0.2:
            # nothing was heard (the squelch stayed shut)
            (RECORDINGS / self.recording['name']).unlink(missing_ok=True)
        self._wave = None
        self.recording = None
        self._update_wanted()

    # the stream --------------------------------------------------------------------------

    def run(self) -> None:
        while not self.stopping:
            if not self.wanted.wait(0.5):
                continue
            try:
                self._session()
                self.error = None
            except (OSError, RuntimeError) as e:
                self.error = str(e) if isinstance(e, RuntimeError) else f'No samples from the dongle: {e}'
                log.warning('%s', self.error)
                with self.lock:
                    if self._iq:
                        self._stop_recording()  # the next session would leave a gap the file cannot show
            except Exception as e:
                # anything else must not end this thread: the daemon would stay up with a receiver that never streams
                self.error = f'Receiver error: {e}'
                log.exception('receiver session failed')
                with self.lock:
                    if self._iq:
                        self._stop_recording()
            self.streaming = False
            self.load = None
            self.on_change()
            if self.error and not self.stopping:
                time.sleep(3)
        with self.lock:
            self._stop_recording()

    def _session(self) -> None:
        """One run of rtl_tcp: from the first listener to the last."""
        c = self.config
        with self.lock:
            rate = c['rate']
            self._pending = self._gain_commands()
            self._rebuild = True
            self._skip = 4  # the tuner settles
            center = c['center']
        if self._rtl and not _stop_rtl(self._rtl):
            raise RuntimeError('The SDR dongle is still held by the last session')
        self._rtl = rtl = subprocess.Popen(
            [RTL_TCP, '-a', '127.0.0.1', '-p', str(RTL_PORT), '-f', str(center), '-s', str(rate)],
            stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True)
        threading.Thread(target=_rtl_log, args=(rtl,), daemon=True).start()
        conn = None
        try:
            # it listens after it has opened the dongle and set the tuner up (about 2 s)
            deadline = time.monotonic() + 10
            while conn is None:
                if rtl.poll() is not None or time.monotonic() > deadline:
                    raise RuntimeError('The SDR dongle does not answer: unplugged, or used by another program')
                try:
                    conn = socket.create_connection(('127.0.0.1', RTL_PORT), timeout=5)
                except OSError:
                    time.sleep(0.2)
            conn.settimeout(5)
            _recv_exact(conn, bytearray(12))  # "RTL0", tuner type, gain count
            self._stream(conn, rate)
        finally:
            if conn:
                conn.close()
            if _stop_rtl(rtl):
                self._rtl = None
            decoder = self._decoder  # the page may switch Decode off right now
            if decoder:
                decoder.pause()
            log.info('stream closed')

    def _stream(self, conn: socket.socket, rate: int) -> None:
        c = self.config
        raw = bytearray(2 * int(rate * dsp.BLOCK_SECONDS))
        channel = None
        hang = 0
        idle_since = None
        blocks, busy, since = 0, 0.0, time.monotonic()
        self.streaming = True
        self.error = None
        self.on_change()
        log.info('streaming %.3f Msps around %.4f MHz', rate / 1e6, c['center'] / 1e6)
        while not self.stopping:
            # leave a little after the last listener: a reload must not restart the stream
            if self.wanted.is_set():
                idle_since = None
            elif idle_since is None:
                idle_since = time.monotonic()
            elif time.monotonic() - idle_since > IDLE_SECONDS:
                break
            with self.lock:
                pending, self._pending = self._pending, []
                if c['rate'] != rate:
                    # changed on the running stream; the blocks still on their way are skipped
                    rate = c['rate']
                    raw = bytearray(2 * int(rate * dsp.BLOCK_SECONDS))
                if self._rebuild:
                    self._rebuild = False
                    channel = dsp.Channel(rate, c['freq'] - c['center'], c['mode'], c['bw'])
                seq, squelch, center, tuned = self.seq, c['squelch'], c['center'], c['freq']
            for command, value in pending:
                conn.sendall(struct.pack('>BI', command, value))
            _recv_exact(conn, raw)
            started = time.perf_counter()
            blocks += 1
            if self._iq:
                self._record_iq(raw, center, rate)
            if self._skip:
                self._skip -= 1
                continue
            decoder = self._decoder
            if decoder and self.scan is None:  # a scan retunes all the time: nothing to decode on the way
                decoder.feed(raw, center, rate, tuned)
            iq = dsp.to_complex(raw)
            audio = channel.process(iq)
            if squelch is None or channel.level >= squelch:
                hang = SQUELCH_HANG_BLOCKS
            elif hang:
                hang -= 1
            is_open = hang > 0
            row = dsp.spectrum(iq)
            if self.scan is not None:
                # while scanning only a busy bookmark is heard (and recorded)
                is_open = self._scan_step(row, rate)
            self.on_row(b'W' + struct.pack('<IfB', seq, channel.level, is_open) + row.tobytes())
            wav = self._wave is not None  # an audio recording (an IQ one was written above)
            if self.audio_wanted or wav:
                pcm = dsp.to_pcm(audio) if is_open else bytes(2 * len(audio))
                if self.audio_wanted:
                    self.on_audio(b'A' + pcm)
                if wav and is_open:
                    self._record(pcm)
            busy += time.perf_counter() - started
            # every 3 s: how much of one core the DSP takes and whether every sample arrives
            elapsed = time.monotonic() - since
            if elapsed >= 3:
                self.load = {'cpu': round(busy / elapsed * 100, 1),
                             'samples': round(blocks * dsp.BLOCK_SECONDS / elapsed * 100, 1)}
                blocks, busy, since = 0, 0.0, time.monotonic()
                self.on_change()

    def _record(self, pcm: bytes) -> None:
        with self.lock:
            if not self.recording or not self._wave:
                return
            self._wave.writeframesraw(pcm)
            before = self.recording['seconds']
            self.recording['seconds'] = before + len(pcm) / 2 / dsp.AUDIO_RATE
            full = self.recording['seconds'] >= RECORD_MAX_SECONDS
            # look at the disk once a minute of audio
            if not full and int(before / 60) != int(self.recording['seconds'] / 60):
                full = shutil.disk_usage(RECORDINGS).free < RECORD_MIN_FREE
                self._wave.writeframes(b'')  # the length in the header: what a power cut leaves can be played
            if full:
                self._stop_recording()
        if full or int(before) != int(before + len(pcm) / 2 / dsp.AUDIO_RATE):
            self.on_change()  # the page shows the seconds


    def _record_iq(self, raw: bytearray, center: int, rate: int) -> None:
        """Every block of the stream goes to the IQ file as it came (also the ones a retune skips: the
        file keeps time). A retune starts a new capture at the next sample."""
        with self.lock:
            iq, rec = self._iq, self.recording
            if not iq or not rec:
                return
            stop = None
            if iq.failed:
                stop = f'The IQ recording stopped: {iq.failed}'
            elif iq.queue.qsize() * len(raw) > IQ_BEHIND_SECONDS * rate * 2:
                stop = 'The IQ recording stopped: the SD card is too slow for this span (try a narrower one)'
            else:
                iq.retune(rec['bytes'] // 2, center)
                iq.queue.put(bytes(raw))
                before = rec['bytes']
                rec['bytes'] = before + len(raw)
                rec['seconds'] = rec['bytes'] / 2 / rate
                if rec['bytes'] >= IQ_MAX_BYTES or rec['seconds'] >= RECORD_MAX_SECONDS:
                    stop = ''
                elif before >> 26 != rec['bytes'] >> 26 and shutil.disk_usage(RECORDINGS).free < IQ_MIN_FREE:
                    stop = 'The IQ recording stopped: the SD card is nearly full'  # looked at every 64 MB
            if stop is not None:
                self._stop_recording()
                if stop:
                    self.error = stop
                    log.warning('%s', stop)
            second = stop is not None or int(rec['seconds']) != int(rec['seconds'] - len(raw) / 2 / rate)
        if second:
            self.on_change()  # the page shows the seconds and the size


class IqWriter:
    """The raw samples of the whole span as a SigMF recording: `<base>.sigmf-data` (unsigned 8-bit I/Q
    pairs as rtl_tcp sends them, `cu8`) and `<base>.sigmf-meta` (JSON: sample rate, and a capture per
    centre frequency with the sample it starts at). The data is written by a thread of its own: a card
    that stalls for a moment must not hold up the stream (rtl_tcp would drop samples)."""

    def __init__(self, base: Path, config: dict):
        self.data = base.with_name(base.name + '.sigmf-data')
        self.meta_path = base.with_name(base.name + '.sigmf-meta')
        self.queue: queue.Queue[bytes | None] = queue.Queue()
        self.failed: str | None = None
        self.center = config['center']
        mode = config['mode'].upper()
        gain = 'auto' if config['gain'] is None else f"{config['gain']} dB"
        self.meta = {
            'global': {
                'core:datatype': 'cu8',
                'core:sample_rate': config['rate'],
                'core:version': '1.2.0',
                'core:hw': IQ_HW,
                'core:recorder': 'uConsole Hub receiver (rtl_tcp)',
                'core:description': f"Listening to {config['freq'] / 1e6:.4f} MHz {mode}; tuner gain {gain}",
            },
            'captures': [{'core:sample_start': 0, 'core:frequency': self.center, 'core:datetime': _utc_now()}],
            'annotations': [],
        }
        self._file = self.data.open('wb')
        self._write_meta()
        self._thread = threading.Thread(target=self._run, name='iq-writer', daemon=True)
        self._thread.start()

    def retune(self, sample: int, center: int) -> None:
        if center != self.center:
            self.center = center
            self.meta['captures'].append({'core:sample_start': sample, 'core:frequency': center, 'core:datetime': _utc_now()})
            self._write_meta()

    def finish(self) -> None:
        """The thread writes what is still queued, then closes the file."""
        self.queue.put(None)

    def wait(self, seconds: float) -> None:
        """For the end of the service: the last seconds of samples reach the card before the process leaves."""
        self._thread.join(seconds)

    def _write_meta(self) -> None:
        try:
            write_json(self.meta_path, self.meta, indent=2)
        except OSError as e:
            self.failed = str(e)

    def _run(self) -> None:
        while (block := self.queue.get()) is not None:
            if self.failed:
                continue  # empty the queue; the receiver stops the recording
            try:
                self._file.write(block)
            except OSError as e:
                self.failed = str(e)
        self._file.close()


def _utc_now() -> str:
    return time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())


def _recv_exact(conn: socket.socket, buffer: bytearray) -> None:
    view = memoryview(buffer)
    got = 0
    while got < len(buffer):
        n = conn.recv_into(view[got:])
        if not n:
            raise ConnectionError('rtl_tcp closed the stream')
        got += n


class Server:
    def __init__(self):
        self.loop = asyncio.get_running_loop()
        self.clients: dict = {}  # connection -> {'audio': bool, 'queue': asyncio.Queue}
        self.receiver = Receiver(self._from_thread(self._send_row), self._from_thread(self._send_audio),
                                 self._from_thread(self.broadcast_state), self._from_thread(self._send_packet),
                                 self._from_thread(self._send_scope))
        self._save_handle = None

    def _from_thread(self, func):
        def call(*args):
            try:
                self.loop.call_soon_threadsafe(func, *args)
            except RuntimeError:
                pass  # the loop is closed: the daemon is stopping
        return call

    def _put(self, client: dict, message) -> None:
        # a slow page loses rows and audio, it does not hold the others back
        if client['queue'].full():
            try:
                client['queue'].get_nowait()
            except asyncio.QueueEmpty:
                pass
        client['queue'].put_nowait(message)

    def _send_row(self, row: bytes) -> None:
        for client in self.clients.values():
            self._put(client, row)

    def _send_audio(self, chunk: bytes) -> None:
        for client in self.clients.values():
            if client['audio']:
                self._put(client, chunk)

    def _send_scope(self, chunk: bytes) -> None:
        if not chunk:
            return
        for client in self.clients.values():
            # a page that falls behind loses these first: its queue also carries the state and the packets
            if client['scope'] and client['queue'].qsize() < client['queue'].maxsize // 2:
                self._put(client, chunk)

    def _send_packet(self, packet: dict) -> None:
        message = json.dumps({'packet': packet})
        for client in self.clients.values():
            self._put(client, message)

    def broadcast_state(self) -> None:
        message = json.dumps({'state': self.receiver.state() | {'listeners': len(self.clients)}})
        for client in self.clients.values():
            self._put(client, message)

    def _listeners_changed(self) -> None:
        self.receiver.set_listeners(len(self.clients), sum(c['audio'] for c in self.clients.values()),
                                    sum(c['scope'] for c in self.clients.values()))

    def _save_later(self) -> None:
        if self._save_handle:
            self._save_handle.cancel()
        self._save_handle = self.loop.call_later(2, self.receiver.save)

    async def handle(self, conn) -> None:
        client = {'audio': False, 'scope': False, 'queue': asyncio.Queue(maxsize=60)}
        self.clients[conn] = client
        self._listeners_changed()
        self.broadcast_state()

        async def sender():
            try:
                while True:
                    await conn.send(await client['queue'].get())
            except ConnectionClosed:
                pass  # the page left: `handle` sees it too

        task = asyncio.create_task(sender())
        try:
            async for message in conn:
                if not isinstance(message, str):
                    continue
                try:
                    command = json.loads(message)
                    if not isinstance(command, dict):
                        continue
                    if 'audio' in command:
                        client['audio'] = bool(command['audio'])
                        self._listeners_changed()
                    if 'scope' in command:
                        client['scope'] = bool(command['scope'])
                        self._listeners_changed()
                    self.receiver.apply(command)
                except (ValueError, TypeError, KeyError, AttributeError, OSError) as e:
                    log.warning('bad command %s: %s', message[:200], e)
                    continue
                self.broadcast_state()
                self._save_later()
        except ConnectionClosed:
            pass
        finally:
            task.cancel()
            del self.clients[conn]
            self._listeners_changed()
            self.broadcast_state()


def _ask_hub_to_stop() -> None:
    try:
        request = urllib.request.Request(HUB_STOP_URL, data=b'', method='POST')
        urllib.request.urlopen(request, timeout=60).close()
    except OSError as e:  # the hub stops us before it answers: a cut connection is the normal end
        log.info('asked the hub to stop the receiver: %s', e)


async def _auto_stop(server: Server) -> None:
    limit = AUTO_STOP_UNUSED_SECONDS
    idle = 0
    while True:
        await asyncio.sleep(1)
        if server.clients or server.receiver.recording:
            idle, limit = 0, AUTO_STOP_SECONDS
            continue
        idle += 1
        if idle >= limit:
            log.info('nobody listens: asking the hub to stop the receiver')
            # a daemon thread, not the loop's pool: the loop must not wait for it when the stop arrives
            threading.Thread(target=_ask_hub_to_stop, daemon=True, name='auto-stop').start()
            idle, limit = 0, 120  # the hub was busy or down: ask again later


async def main() -> None:
    logging.basicConfig(level=logging.INFO, format='%(levelname)s %(name)s: %(message)s')
    logging.getLogger('websockets').setLevel(logging.WARNING)
    server = Server()
    thread = threading.Thread(target=server.receiver.run, name='receiver')
    thread.start()

    stop = asyncio.Event()
    for sig in (signal.SIGTERM, signal.SIGINT):
        server.loop.add_signal_handler(sig, stop.set)
    SOCKET.unlink(missing_ok=True)
    async with unix_serve(server.handle, str(SOCKET), max_size=262144):  # room for an import of bookmarks
        log.info('receiver ready (%s)', RTL_TCP)
        watcher = asyncio.create_task(_auto_stop(server))
        await stop.wait()
        watcher.cancel()
    server.receiver.stopping = True
    # the thread stops rtl_tcp (the dongle must be left cleanly) before it ends
    await asyncio.to_thread(thread.join, 25)
    await asyncio.to_thread(server.receiver.close_decoder)  # a sonde's last frames are stored before the process ends
    server.receiver.save()
    SOCKET.unlink(missing_ok=True)


def _stop_rtl(rtl: subprocess.Popen) -> bool:
    """Ask rtl_tcp to leave, again if it did not hear: it forgets a signal that comes while it
    drops its client (about a second). Never SIGKILL: that can wedge the dongle."""
    for _ in range(15):
        if rtl.poll() is not None:
            return True
        rtl.terminate()
        try:
            rtl.wait(1)
            return True
        except subprocess.TimeoutExpired:
            pass
    log.warning('rtl_tcp does not exit')
    return False


def _rtl_log(rtl: subprocess.Popen) -> None:
    for line in rtl.stderr:
        line = line.strip()
        # one line per dropped buffer is noise
        if line and not line.startswith(('ll+', 'll-')):
            log.info('rtl_tcp: %s', line)


if __name__ == '__main__':
    asyncio.run(main())
