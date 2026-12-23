"""NOAA Weather Radio SAME alert watcher.

rtl_fm (NFM on the configured channel) -> this process -> multimon-ng (EAS decoder) -> alerts.db.
The audio passes through here so that the hub can say how well the station is heard and let a page
listen to the broadcast: every 2 s the reception goes to /run/uconsole-hub/noaa.json (RAM, also the
sign of life the hub reads), and each client of the socket next to it gets the audio as it comes.
Holds the RTL-SDR dongle while running; the hub pauses it for ADS-B / the Receiver and resumes it after.

Run: python -m hub.noaa_watch
"""

import logging
import math
import signal
import socket
import subprocess
import sys
import threading
import time
import warnings
from collections import deque

from . import alerts, same
from .state import write_json

try:
    with warnings.catch_warnings():
        warnings.simplefilter('ignore', DeprecationWarning)
        import audioop  # in the standard library up to Python 3.12
except ImportError:  # without it the reception is unknown, everything else works
    audioop = None

RTL_FM = alerts.rtl_tool('rtl_fm')
MULTIMON = '/usr/bin/multimon-ng'
BLOCK = alerts.AUDIO_RATE // 10 * 2  # 0.1 s of int16 mono
STATE_SECONDS = 2
MAX_LISTENERS = 4

log = logging.getLogger('noaa')


class Reception:
    """How well the station is heard, from the audio alone (measured 2026-12-15 with `rtl_fm -M fm`).

    No carrier: the FM detector gives white noise at a fixed level, RMS about 9300 whatever the gain,
    and the RMS of the sample-to-sample difference is 1.42 x that (white). A carrier quiets the noise:
    the level drops (a weak station indoors: about 3900, the rest of the noise is hiss, ratio 1.7), and
    with a strong one what is left is the voice, mostly low frequencies (ratio under 1).
    """
    NOISE_RMS = 9300.0
    WINDOW = 50  # blocks: 5 s

    def __init__(self):
        self.blocks = deque(maxlen=self.WINDOW)

    def feed(self, block: bytes) -> None:
        if audioop is None or len(block) < 8:
            return
        rms = audioop.rms(block, 2)
        edge = audioop.rms(audioop.add(block[2:], audioop.mul(block[:-2], 2, -1), 2), 2)
        self.blocks.append((rms, edge / max(rms, 1)))

    def state(self) -> dict | None:
        if not self.blocks:
            return None
        blocks = sorted(self.blocks)
        rms, ratio = blocks[len(blocks) // 2]  # the middle block: a click or a pause does not count
        if rms > self.NOISE_RMS * 0.8 and 1.25 < ratio < 1.6:
            return {'state': 'none', 'quality': 0.0, 'rms': rms}
        if ratio < 1.15:
            return {'state': 'clear', 'quality': 1.0, 'rms': rms}
        # hiss with the voice: how far the noise went down. 14 dB of quieting is easy to follow
        # (measured by ear on 162.425 MHz), 20 dB reads as clean.
        quieting = 20 * math.log10(self.NOISE_RMS / max(rms, 1))
        return {'state': 'clear' if quieting >= 14 else 'weak',
                'quality': round(min(0.95, max(0.1, quieting / 20)), 2), 'rms': rms}


class Listeners:
    """Pages that listen to the broadcast: each gets the raw audio from a socket."""

    def __init__(self):
        self.clients: list[socket.socket] = []
        self.lock = threading.Lock()
        try:
            alerts.AUDIO_SOCKET.unlink(missing_ok=True)
            self.server = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
            self.server.bind(str(alerts.AUDIO_SOCKET))
            self.server.listen(MAX_LISTENERS)
            threading.Thread(target=self._accept, daemon=True).start()
        except OSError as e:  # no runtime directory (run by hand): alerts still work
            log.warning('no audio socket: %s', e)
            self.server = None

    def _accept(self) -> None:
        while True:
            try:
                client, _ = self.server.accept()
            except OSError:
                return
            client.setblocking(False)
            with self.lock:
                if len(self.clients) >= MAX_LISTENERS:
                    client.close()
                else:
                    self.clients.append(client)

    def send(self, block: bytes) -> None:
        if not self.clients:
            return
        with self.lock:
            for client in self.clients[:]:
                try:
                    client.send(block)
                except BlockingIOError:
                    pass  # a slow page loses this block, not the others
                except OSError:
                    self.clients.remove(client)
                    client.close()

    def close(self) -> None:
        if self.server:
            self.server.close()
            alerts.AUDIO_SOCKET.unlink(missing_ok=True)


def write_state(state: dict | None) -> None:
    try:
        if state is None:
            alerts.STATE_FILE.unlink(missing_ok=True)
        else:
            write_json(alerts.STATE_FILE, state)
    except OSError:
        pass


def decode(decoder: subprocess.Popen, frequency: float) -> None:
    """multimon-ng's lines: every SAME header becomes an alert."""
    db = alerts.connect()
    for raw in decoder.stdout:
        line = raw.decode(errors='replace').strip()
        if 'ZCZC' not in line:
            if line.startswith('EAS') and 'NNNN' in line:
                log.info('end of message')
            continue
        # one header that could not be stored (a locked database, a full card) must not end this thread:
        # the watcher would go on "listening" and never store another alert
        try:
            alerts.set_state(db, 'last_header', {'time': time.time(), 'raw': line})
            alert = same.parse(line)
            if not alert:
                log.warning('could not parse: %s', line)
                continue
            if alerts.store(db, alert, frequency):
                log.warning('ALERT %s (%s) %s', alert['name'], alert['event'],
                            ', '.join(a['label'] for a in alert['areas']))
        except Exception:
            log.exception('could not store: %s', line)


def rtl_command(frequency: float) -> list[str]:
    """The audio source: int16 mono at alerts.AUDIO_RATE on its stdout (the self-test puts a file here)."""
    return [RTL_FM, '-f', f'{frequency}M', '-M', 'fm', '-s', str(alerts.AUDIO_RATE), '-E', 'dc', '-g', '40', '-']


def main():
    logging.basicConfig(level=logging.INFO, format='%(levelname)s %(name)s: %(message)s')
    db = alerts.connect()
    frequency = alerts.config()['frequency']
    started = time.time()
    alerts.set_state(db, 'started_at', started)
    db.close()

    rtl = subprocess.Popen(rtl_command(frequency), stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    decoder = subprocess.Popen(
        [MULTIMON, '-q', '-t', 'raw', '-a', 'EAS', '-'],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)

    stopping = broken = False

    def stop(*_):
        nonlocal stopping
        stopping = True
        rtl.terminate()  # its end of file ends the loop below, which stops the decoder
    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)

    decoding = threading.Thread(target=decode, args=(decoder, frequency), daemon=True)
    decoding.start()
    listeners = Listeners()
    reception = Reception()
    log.info('watching NOAA weather radio on %.3f MHz', frequency)

    written = 0.0
    try:
        while block := rtl.stdout.read(BLOCK):
            decoder.stdin.write(block)
            decoder.stdin.flush()
            reception.feed(block)
            listeners.send(block)
            now = time.monotonic()
            if now - written >= STATE_SECONDS:
                written = now
                write_state({'time': time.time(), 'frequency': frequency, 'since': started,
                             'reception': reception.state(), 'listeners': len(listeners.clients)})
    except BrokenPipeError:
        broken = True
        log.warning('the decoder went away')
    finally:
        # not listening any more: the hub must not show "Listening" for another moment
        write_state(None)
        listeners.close()
        if rtl.poll() is None:
            rtl.terminate()
        # the decoder ends at the end of its input, with what it still had to say
        try:
            decoder.stdin.close()
            decoder.wait(timeout=3)
        except (OSError, subprocess.TimeoutExpired):
            decoder.terminate()
    code = rtl.wait()
    decoder.wait()
    decoding.join(timeout=3)
    log.info('rtl_fm exited with %s', code)
    # non-zero exit lets systemd restart us (dongle busy, unplugged, the decoder died); on a stop systemd
    # signals the decoder too, so a broken pipe then is no failure
    sys.exit(0 if code in (0, -15) and (stopping or not broken) else 1)


if __name__ == '__main__':
    main()
