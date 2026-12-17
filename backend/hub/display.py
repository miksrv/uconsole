"""uConsole screen backlight via sysfs.

`brightness` is writable by group video (the hub user is in it). Brightness 0 turns the
backlight off; the brightness-up key (brightnessctl +10%) turns it back on from the keyboard.
The level before "off" is remembered so "on" restores it.
"""

from pathlib import Path

from .config import STATE_DIR
from .state import read_json, write_json

BACKLIGHT_ROOT = Path('/sys/class/backlight')
STATE_FILE = STATE_DIR / 'display.json'


class DisplayError(RuntimeError):
    pass


def _device() -> Path:
    devices = sorted(BACKLIGHT_ROOT.glob('*'))
    if not devices:
        raise DisplayError('No backlight device')
    return devices[0]


def _read_int(path: Path) -> int:
    return int(path.read_text().strip())


def _saved_level(default: int) -> int:
    try:
        return int(read_json(STATE_FILE)['level']) or default
    except (ValueError, KeyError, TypeError):
        return default


def get() -> dict:
    device = _device()
    brightness = _read_int(device / 'brightness')
    maximum = _read_int(device / 'max_brightness')
    return {'on': brightness > 0, 'brightness': brightness, 'max': maximum}


def set_brightness(level: int) -> dict:
    device = _device()
    maximum = _read_int(device / 'max_brightness')
    level = max(0, min(level, maximum))
    try:
        (device / 'brightness').write_text(str(level))
    except OSError as e:
        raise DisplayError(f'Cannot set brightness: {e}')
    if level > 0:
        write_json(STATE_FILE, {'level': level})
    return get()


def set_power(on: bool) -> dict:
    current = get()
    if on == current['on']:
        return current
    if not on:
        write_json(STATE_FILE, {'level': current['brightness']})
        return set_brightness(0)
    return set_brightness(_saved_level(default=max(1, current['max'] // 3)))
