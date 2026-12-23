"""Self-test of the alert chain without a real broadcast: synthesize SAME audio -> multimon-ng -> parser.

Run: python -m hub.same_selftest
"""

import math
import struct
import subprocess
import sys
import tempfile
from pathlib import Path

from . import same

RATE = 22050
BAUD = 520.83
MARK, SPACE = 2083.33, 1562.5
# a fake required weekly test from a fake station; day 347 12:00 UTC, valid 30 min
HEADER = 'ZCZC-WXR-RWT-006001-006013+0030-3471200-KTEST/NW-'


def afsk(message: bytes) -> bytes:
    samples, phase, t = [], 0.0, 0.0
    samples_per_bit = RATE / BAUD
    for byte in message:
        for bit in range(8):  # LSB first
            freq = MARK if (byte >> bit) & 1 else SPACE
            t += samples_per_bit
            while len(samples) < round(t):
                phase += 2 * math.pi * freq / RATE
                samples.append(int(12000 * math.sin(phase)))
    return struct.pack(f'<{len(samples)}h', *samples)


def main():
    silence = b'\x00\x00' * RATE
    burst = afsk(bytes([0xAB] * 16) + HEADER.encode())
    audio = silence + (burst + silence) * 3
    out = subprocess.run(['/usr/bin/multimon-ng', '-q', '-t', 'raw', '-a', 'EAS', '-'],
                         input=audio, capture_output=True).stdout.decode()
    lines = [line for line in out.splitlines() if 'ZCZC' in line]
    print('multimon-ng:', lines[:1] or out.strip()[:200])
    alert = same.parse(lines[0]) if lines else None
    print('parsed:', alert)
    ok = bool(alert and alert['event'] == 'RWT' and alert['sender'] == 'KTEST/NW')
    ok = watcher(audio) and ok
    print('SELFTEST', 'OK' if ok else 'FAILED')
    sys.exit(0 if ok else 1)


def watcher(audio: bytes) -> bool:
    """The same audio through the watcher itself (hub.noaa_watch with a file in place of rtl_fm):
    the alert must land in the store, and the state file must be gone when it ends."""
    from . import alerts, noaa_watch
    with tempfile.TemporaryDirectory() as tmp:
        tmp = Path(tmp)
        (tmp / 'audio.raw').write_bytes(audio)
        alerts.DB_PATH, alerts.CONFIG_FILE = tmp / 'alerts.db', tmp / 'noaa.json'
        alerts.STATE_FILE, alerts.AUDIO_SOCKET = tmp / 'state.json', tmp / 'audio.sock'
        noaa_watch.rtl_command = lambda frequency: ['/bin/cat', str(tmp / 'audio.raw')]
        try:
            noaa_watch.main()
        except SystemExit:
            pass
        db = alerts.connect()
        stored = alerts.listing(db)
        status = alerts.status(db)
        print('watcher:', [(a['event'], [x['label'] for x in a['areas']]) for a in stored], 'last test:', status['lastTest'])
        return len(stored) == 1 and stored[0]['event'] == 'RWT' and not alerts.STATE_FILE.exists() and not status['watching']


if __name__ == '__main__':
    main()
