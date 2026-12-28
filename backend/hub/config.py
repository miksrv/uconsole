import os
from pathlib import Path

PACKAGE_DIR = Path(__file__).resolve().parent

SERVICES_FILE = Path(os.environ.get('HUB_SERVICES', PACKAGE_DIR / 'services.toml'))
STATIC_DIR = Path(os.environ.get('HUB_STATIC', PACKAGE_DIR.parent.parent / 'frontend' / 'dist'))

# Everything the hub and its daemons keep (StateDirectory of the units), and what lives in RAM until a reboot
# (RuntimeDirectory of the hub unit, preserved across hub restarts).
STATE_DIR = Path(os.environ.get('HUB_STATE_DIR', '/var/lib/uconsole-hub'))
RUN_DIR = Path(os.environ.get('HUB_RUN_DIR', '/run/uconsole-hub'))

# Written by deploy/install.sh into /etc/uconsole-hub/hub.env
PASSWORD_HASH = os.environ.get('HUB_PASSWORD_HASH', '')
SECRET = os.environ.get('HUB_SECRET', '')

# Where hub.console_daemon listens (uconsole-console.socket)
CONSOLE_SOCKET = os.environ.get('HUB_CONSOLE_SOCKET', '/run/uconsole-console.sock')
AUDIO_SOCKET = os.environ.get('HUB_AUDIO_SOCKET', '/run/uconsole-audio.sock')
# Where hub.print_daemon listens (uconsole-print.socket), while a printer is added and turned on
PRINT_SOCKET = os.environ.get('HUB_PRINT_SOCKET', '/run/uconsole-print.sock')
# Where hub.sdr_daemon listens (the Receiver page) and what it records
SDR_SOCKET = os.environ.get('HUB_SDR_SOCKET', str(RUN_DIR / 'sdr.sock'))
# the file the receiver records into now: {name, pid}
SDR_RECORDING_NOW = RUN_DIR / 'sdr-recording.json'
SDR_DIR = Path(os.environ.get('HUB_SDR_DIR', STATE_DIR))
SDR_RECORDINGS = SDR_DIR / 'sdr-recordings'

SESSION_COOKIE = 'hub_session'
SESSION_DAYS = 30
