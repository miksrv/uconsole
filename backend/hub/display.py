"""uConsole screen backlight via sysfs.

`brightness` is writable by group video (the hub user is in it). Brightness 0 turns the
backlight off; the brightness-up key (brightnessctl +10%) turns it back on from the keyboard.
The level before "off" is remembered so "on" restores it.

Off when idle: the desktop session (swayidle, started by the widget) tells the hub when nobody
has touched the device for `idleMinutes` and when somebody does again. A screen the idle timer
turned off is marked (`idle`), and only such a screen is woken by a key: one turned off by hand
or by the power saver (the backpack) stays off whatever is pressed.

Idle means no input, and some things are watched without touching anything: the receiver page
open on the device itself (`hold` / `release`, from its WebSocket) and the desktop programs of
`WATCHED_APPS`. While one of them is there the idle timer's "off" waits (`_waiting`); swayidle
says it once per idle period, so the hub looks again by itself (`idle_check`, from the power
loop every 10 s, and only while waiting) and turns the screen off when the last of them is gone.

Lock (`lockMinutes`, 0 = never, the default): the hub only keeps the setting. The desktop session
locks itself (swaylock, from the widget) after that long without input, a timer of its own beside
the screen's; never after the boot (the user's, 2026-12-29). Its swayidle asks first (`lock_due`): what is watched is
not locked either.

The calls come from several threads at once (the web requests, the power loop), so what changes the
state holds `_lock`: a key pressed while the idle check runs must not leave the screen dark.

Self-test: `python -m hub.display`.
"""

import threading
from pathlib import Path

from .config import RUN_DIR, STATE_DIR
from .state import fresh, write_json

BACKLIGHT_ROOT = Path('/sys/class/backlight')
STATE_FILE = STATE_DIR / 'display.json'
BOOT_MARK = RUN_DIR / 'display-boot'      # gone at a reboot: tells a boot from a restart of the hub
IDLE_MINUTES_MAX = 120
# process names (/proc/<pid>/comm) of desktop programs one looks at without pressing anything
WATCHED_APPS = ('sdrpp', 'sdrangel', 'retroarch')

_lock = threading.RLock()
_holds: dict[str, int] = {}     # who in the hub keeps the screen on now -> how many times
_waiting = False                # the idle time has passed, something watched keeps the screen on


class DisplayError(RuntimeError):
    pass


def _device() -> Path:
    devices = sorted(BACKLIGHT_ROOT.glob('*'))
    if not devices:
        raise DisplayError('No backlight device')
    return devices[0]


def _read_int(path: Path) -> int:
    return int(path.read_text().strip())


def _state() -> dict:
    state = fresh(STATE_FILE)
    return state if isinstance(state, dict) else {}


def _save(**changes) -> None:
    with _lock:
        state = {**_state(), **changes}
        if state != _state():
            write_json(STATE_FILE, state)


def _saved_level(default: int) -> int:
    try:
        return int(_state()['level']) or default
    except (ValueError, KeyError, TypeError):
        return default


def idle_minutes() -> int:
    """Minutes without input after which the screen goes off; 0 = never."""
    try:
        return max(0, min(int(_state().get('idleMinutes', 0)), IDLE_MINUTES_MAX))
    except (ValueError, TypeError):
        return 0


def lock_minutes() -> int:
    """Minutes without input after which the desktop asks for the user's password; 0 = never."""
    try:
        return max(0, min(int(_state().get('lockMinutes', 0)), IDLE_MINUTES_MAX))
    except (ValueError, TypeError):
        return 0


def set_lock_minutes(minutes: int) -> dict:
    _save(lockMinutes=max(0, min(int(minutes), IDLE_MINUTES_MAX)))
    return get()


def lock_due() -> dict:
    """The lock's idle time has passed: lock now? Not while something on the screen is watched."""
    return {'lockNow': bool(lock_minutes()) and not watched()}


def idle_dark() -> bool:
    """The screen is off because the idle timer turned it off."""
    return bool(_state().get('idle'))


def hold(who: str) -> None:
    """Something on the screen is being watched: the idle timer does not turn it off until `release`."""
    _holds[who] = _holds.get(who, 0) + 1


def release(who: str) -> None:
    if _holds.get(who, 0) > 1:
        _holds[who] -= 1
    else:
        _holds.pop(who, None)


def watched() -> list[str]:
    """What keeps the screen on now. Reads /proc: for the idle timer, not for a status request."""
    found = list(_holds)
    for comm in Path('/proc').glob('[0-9]*/comm'):
        try:
            name = comm.read_text().strip()
        except OSError:
            continue    # the process has just ended
        if name in WATCHED_APPS and name not in found:
            found.append(name)
    return found


def idle_waiting() -> bool:
    return _waiting


def get() -> dict:
    device = _device()
    brightness = _read_int(device / 'brightness')
    maximum = _read_int(device / 'max_brightness')
    return {'on': brightness > 0, 'brightness': brightness, 'max': maximum, 'idleMinutes': idle_minutes(),
            'lockMinutes': lock_minutes()}


def _write(level: int) -> None:
    try:
        (_device() / 'brightness').write_text(str(level))
    except OSError as e:
        raise DisplayError(f'Cannot set brightness: {e}')


def set_brightness(level: int) -> dict:
    with _lock:
        maximum = _read_int(_device() / 'max_brightness')
        level = max(0, min(level, maximum))
        _write(level)
        if level > 0:
            _save(level=level, idle=False)
        else:
            _save(idle=False)
        return get()


def _light() -> dict:
    """On, at the level from before it went off."""
    return set_brightness(_saved_level(default=max(1, get()['max'] // 3)))


def set_power(on: bool) -> dict:
    global _waiting
    with _lock:
        _waiting = False
        current = get()
        if on == current['on']:
            # said by hand: a screen the idle timer turned off and the user wants off is no longer the timer's
            _save(idle=False)
            return current
        if on:
            return _light()
        _save(level=current['brightness'], idle=False)
        _write(0)
        return get()


def set_idle_minutes(minutes: int) -> dict:
    global _waiting
    with _lock:
        _waiting = False
        _save(idleMinutes=max(0, min(int(minutes), IDLE_MINUTES_MAX)))
        return get()


def idle_off() -> dict:
    """Nobody has touched the device for the set time."""
    global _waiting
    busy = bool(watched())
    with _lock:
        current = get()
        _waiting = False
        if current['on'] and idle_minutes():
            if busy:
                _waiting = True
            else:
                _save(level=current['brightness'], idle=True)
                _write(0)
        return get()


def idle_check() -> None:
    """While the idle timer waits for what is watched to end: has it ended?"""
    if not _waiting or watched():
        return
    with _lock:
        # a key may have come while /proc was read: then nobody waits any more
        if _waiting:
            idle_off()


def idle_resume() -> dict:
    """A key or the trackball after the idle timer: wakes only the screen that timer turned off."""
    global _waiting
    with _lock:
        _waiting = False
        if not idle_dark():
            return get()
        current = get()
        if current['on']:
            # the brightness key was faster
            _save(idle=False)
            return current
        return _light()


def after_boot() -> None:
    """The device went down while the idle timer had the screen off: systemd brings that darkness back as the lowest
    level. The level from before is set again, once per boot."""
    if BOOT_MARK.exists():
        return
    BOOT_MARK.parent.mkdir(parents=True, exist_ok=True)
    BOOT_MARK.touch()
    if idle_dark():
        _light()


def _selftest() -> None:
    import tempfile
    global BACKLIGHT_ROOT, STATE_FILE, BOOT_MARK, watched
    with tempfile.TemporaryDirectory() as tmp:
        BACKLIGHT_ROOT, STATE_FILE, BOOT_MARK = Path(tmp, 'light'), Path(tmp, 'display.json'), Path(tmp, 'run/boot')
        light = BACKLIGHT_ROOT / 'backlight@0'
        light.mkdir(parents=True)
        (light / 'max_brightness').write_text('9')
        (light / 'brightness').write_text('6')
        seen: list[str] = []
        real, watched = watched, lambda: list(seen)

        def level() -> int:
            return _read_int(light / 'brightness')

        idle_off()
        assert level() == 6, 'no idle time set: nothing happens'
        set_idle_minutes(5)
        set_lock_minutes(10)
        assert get()['idleMinutes'] == 5 and get()['lockMinutes'] == 10 and lock_due()['lockNow']
        idle_off()
        assert level() == 0 and idle_dark()
        idle_resume()
        assert level() == 6 and not idle_dark()
        # off by hand, also on top of the timer's off: no key wakes it
        idle_off()
        set_power(False)
        idle_resume()
        assert level() == 0
        set_power(True)
        assert level() == 6
        # something is watched: the off waits, and comes when that ends
        seen.append('sdr')
        idle_off()
        assert level() == 6 and idle_waiting() and not lock_due()['lockNow']
        idle_check()
        assert level() == 6
        seen.clear()
        idle_check()
        assert level() == 0 and idle_dark() and not idle_waiting()
        idle_resume()
        # a key while the check looks for what is watched: the screen stays on
        seen.append('sdr')
        idle_off()

        def key_meanwhile() -> list[str]:
            idle_resume()
            return []
        watched = key_meanwhile
        idle_check()
        assert level() == 6 and not idle_dark()
        watched = lambda: []    # noqa: E731
        # down while dark: the lowest level after the boot, the user's own again; a restart of the hub changes nothing
        idle_off()
        (light / 'brightness').write_text('1')
        after_boot()
        assert level() == 6 and not idle_dark()
        idle_off()
        after_boot()
        assert level() == 0 and idle_dark()
        watched = real
        hold('a'), hold('a'), release('a')
        assert 'a' in watched()
        release('a')
        assert 'a' not in watched()
    print('display: ok')


if __name__ == '__main__':
    _selftest()
