"""Sensors: rtl_433 on the SDR dongle, every decoded transmission into sensors.db.

The only writer of sensors.db (schema in hub.sensorsdb). rtl_433 listens to the frequencies of
sensors.json: one, or several in turn (`-H`, the seconds on each). It prints one JSON object a line:
a transmission (has `model`), or a hop to the next frequency (`center_frequency`).

A sensor repeats each transmission two or three times within a second: an event equal to the one
just heard from the same sensor is dropped. rtl_433 sometimes decodes one transmission twice, as two
different sensors (sensorsdb.same_transmission): the better decode is kept, the other is not stored. Readings are kept at most once a minute per sensor.

The service holds the dongle while it runs (services.toml, `uses = ["rtlsdr"]`). Stopping it: systemd
sends SIGTERM to this process and to rtl_433; rtl_433 is never killed hard (it can wedge the dongle).

Where a transmission was heard goes to `places`: the GPS fix of that moment (the service holds the GPS awake
while it runs, location.hold), else the last known position (no sky); a recorded track of that time replaces the latter.

Run: python -m hub.sensors_daemon
"""

import json
import logging
import os
import select
import signal
import subprocess
import threading
import time

from . import location, sensorsdb

RTL_433 = '/usr/bin/rtl_433'  # the Debian package rtl-433 (install.sh)
REPEAT_SECONDS = 2  # the same event from the same sensor within this is a repeat
HEARTBEAT_SECONDS = 30  # also how often it renews its hold on the GPS (location.HOLD_FRESH_S = 90)
HOLD_NAME = 'Sensors'  # shown on the Overview's GPS card
CLEANUP_SECONDS = 3600

log = logging.getLogger('sensors')


class Logger:
    """Stores what rtl_433 decodes. `own_status` False: another program lends its samples to rtl_433 for a
    while (the Receiver's decoder, hub/sdr_decode.py) and must not pose as the Sensors service in `state`."""

    def __init__(self, settings: dict, own_status: bool = True):
        self.conn = sensorsdb.connect()
        self.settings = settings
        self.own_status = own_status
        self.status = {
            'since': time.time(), 'frequencies': settings['frequencies'], 'hop': settings['hop'],
            'freq': settings['frequencies'][0], 'tuned': time.time(), 'packets': 0, 'last': None,
            'heartbeat': time.time(), 'error': None,
        }
        self.recent: dict[str, tuple[float, str]] = {}  # key -> (time, event JSON) of the last event
        self.last_reading: dict[int, float] = {}
        self.window: list[tuple[int, float, dict]] = []  # (packet id, time, event) of the last ALIAS_SECONDS
        self.cleaned = 0.0
        dropped = sensorsdb.dedupe(self.conn)
        if dropped:
            log.info('%d transmissions decoded twice, kept once', dropped)
        self._place_from_tracks()
        self._write_status()

    def _write_status(self) -> None:
        self.status['heartbeat'] = time.time()
        if self.own_status:
            sensorsdb.set_state(self.conn, 'status', self.status)
        self.conn.commit()

    def _place_from_tracks(self) -> None:
        placed = sensorsdb.place_from_tracks(self.conn)
        self.conn.commit()
        if placed:
            log.info('%d transmissions placed on recorded tracks', placed)

    def heartbeat(self) -> None:
        self._write_status()
        if time.time() - self.cleaned > CLEANUP_SECONDS:
            self.cleaned = time.time()
            sensorsdb.cleanup(self.conn, self.settings['keepDays'])
            self._place_from_tracks()
            self.conn.commit()

    def line(self, text: str) -> None:
        try:
            event = json.loads(text)
        except ValueError:
            return
        if not isinstance(event, dict):
            return
        if 'center_frequency' in event and 'model' not in event:
            self.status['freq'] = event['center_frequency']
            self.status['tuned'] = time.time()
            self._write_status()
        elif 'model' in event:
            self.event(event)

    def event(self, event: dict) -> tuple[int, int, bool] | None:
        """Store one decoded transmission. Returns (sensor id, packet id, a place was kept), None for a repeat."""
        now = time.time()
        key = sensorsdb.device_key(event)
        body = {k: v for k, v in event.items() if k not in ('time', 'rssi', 'snr', 'noise', 'freq', 'freq1', 'freq2')}
        same = json.dumps(body, sort_keys=True)
        last = self.recent.get(key)
        self.recent[key] = (now, same)
        if last and now - last[0] < REPEAT_SECONDS and last[1] == same:
            return None
        if len(self.recent) > 5000:
            self.recent = {k: v for k, v in self.recent.items() if now - v[0] < 60}
        self.window = [w for w in self.window if now - w[1] <= sensorsdb.ALIAS_SECONDS]
        for w in self.window:
            if sensorsdb.same_transmission(w[2], w[1], event, now):
                if sensorsdb.rank(event) <= sensorsdb.rank(w[2]):
                    return None  # the decode already stored is as good: this one is the same transmission again
                sensorsdb.drop_packet(self.conn, w[0])
                self.last_reading.clear()  # its reading may be gone: asked from the table again
                self.status['packets'] -= 1
                self.window.remove(w)
                break
        freq = event.get('freq', event.get('freq1'))
        data = json.dumps(event)
        device = self.conn.execute(
            """INSERT INTO devices (key, model, ident, channel, protocol, first, last, count, freq, rssi, snr, data)
               VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)
               ON CONFLICT (key) DO UPDATE SET last = excluded.last, count = count + 1, freq = excluded.freq,
                   rssi = excluded.rssi, snr = excluded.snr, data = excluded.data, protocol = excluded.protocol
               RETURNING id""",
            (key, str(event['model']), _text(event.get('id')), _text(event.get('channel')), event.get('protocol'),
             now, now, freq, event.get('rssi'), event.get('snr'), data)).fetchone()['id']
        values = sensorsdb.values(event)
        if values:
            if device not in self.last_reading:
                row = self.conn.execute('SELECT MAX(time) AS t FROM readings WHERE device = ?', (device,)).fetchone()
                self.last_reading[device] = row['t'] or 0
            if now - self.last_reading[device] >= sensorsdb.READING_SECONDS:
                self.last_reading[device] = now
                self.conn.execute('INSERT INTO readings (device, time, data) VALUES (?, ?, ?)', (device, now, json.dumps(values)))
        packet = self.conn.execute(
            'INSERT INTO packets (time, device, freq, rssi, snr, data) VALUES (?, ?, ?, ?, ?, ?) RETURNING id',
            (now, device, freq, event.get('rssi'), event.get('snr'), data)).fetchone()['id']
        self.window.append((packet, now, event))
        placed = sensorsdb.place_live(self.conn, packet, device, now, event)
        self.status['packets'] += 1
        self.status['last'] = now
        self._write_status()
        return device, packet, placed

    def stopped(self, error: str | None) -> None:
        self.status['error'] = error
        self.status['stopped'] = time.time()
        self._write_status()


def _text(value) -> str | None:
    return None if value is None else str(value)


def command(settings: dict) -> list[str]:
    # -M level: rssi, snr, noise and the frequency it was heard on; -M protocol: its decoder number
    cmd = [RTL_433, '-F', 'json', '-M', 'level', '-M', 'protocol', '-M', 'time:unix']
    for freq in settings['frequencies']:
        cmd += ['-f', str(freq)]
    if len(settings['frequencies']) > 1:
        cmd += ['-H', str(settings['hop'])]
    return cmd


def main() -> None:
    logging.basicConfig(level=logging.INFO, format='%(levelname)s %(name)s: %(message)s')
    settings = sensorsdb.settings()
    logger = Logger(settings)
    cmd = command(settings)
    log.info('starting: %s', ' '.join(cmd))
    rtl = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    location.hold(HOLD_NAME)  # the GPS stays awake while we listen: each packet gets the fix of its moment
    errors: list[str] = []

    def read_stderr():
        for raw in rtl.stderr:
            text = raw.decode(errors='replace').strip()
            # its banner, the tuning lines and the dropped-buffer marks are not news. Every start says
            # "Enabled direct sampling" and "PLL not locked" before it tunes (librtlsdr's first setup)
            if text and not text.startswith(('rtl_433 version', 'Use -h', 'Tuned to', 'Registered', 'll+', 'll-', 'Found ', 'Sample rate',
                                             'Exact sample rate', 'Allocating', 'Detached', 'Using device', 'Disabled', 'Bit detection',
                                             'Tuner gain', 'Consider using', 'Bias-T', 'Trying conf', 'New defaults', 'Enabled direct sampling',
                                             '[R82XX] PLL not locked', 'baseband_demod_FM', 'Signal caught')):
                log.info('rtl_433: %s', text)
                errors.append(text)
                del errors[:-5]

    threading.Thread(target=read_stderr, daemon=True).start()

    stopping = False

    def stop(*_):
        nonlocal stopping
        stopping = True
        if rtl.poll() is None:
            rtl.send_signal(signal.SIGINT)

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)

    fd = rtl.stdout.fileno()
    pending = b''
    next_beat = time.monotonic() + HEARTBEAT_SECONDS
    while True:
        ready, _, _ = select.select([fd], [], [], 5)
        if ready:
            chunk = os.read(fd, 65536)
            if not chunk:
                break  # rtl_433 ended
            pending += chunk
            *lines, pending = pending.split(b'\n')
            for raw in lines:
                try:
                    logger.line(raw.decode(errors='replace'))
                except Exception:  # one bad event must not end the night's log
                    log.exception('event not stored: %s', raw[:300])
        if time.monotonic() >= next_beat:
            next_beat = time.monotonic() + HEARTBEAT_SECONDS
            location.hold(HOLD_NAME)
            try:
                logger.heartbeat()
            except Exception:  # a locked or full database must not end the listening: tried again at the next beat
                log.exception('status not written')
    code = rtl.wait()
    location.release(HOLD_NAME)
    error = None if stopping else (errors[-1] if errors else f'rtl_433 ended (exit {code})')
    logger.stopped(error)
    if error:
        log.warning('%s', error)
        raise SystemExit(1)  # systemd starts it again (Restart=on-failure)


if __name__ == '__main__':
    main()
