"""Where the Sondes daemon keeps its status (RAM) and the raw signal, for both sides: the daemon imports
numpy, the hub must not."""

from .config import RUN_DIR, STATE_DIR

STATUS_FILE = RUN_DIR / 'sondes.json'
# what the decoder sees, for the Decoder window of the Sondes page (hub/scopefeed.py, hub/sdr_scope.py)
SCOPE_SOCKET = RUN_DIR / 'sondes-scope.sock'
# the raw signal kept with `keepSamples`: <UTC start>-<Hz>-<rate>-s16.raw, the channel as int16 I/Q
SAMPLES_DIR = STATE_DIR / 'sondes-iq'
