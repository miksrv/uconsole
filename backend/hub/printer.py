"""The printer as the hub sees it: the one added in Settings, its switch, and the jobs sent to the print service.

Printing is an optional extra: until a printer is added and turned on nothing of it runs or shows
(docs/PRINTING.md). `printer.json` in the state dir holds the printer (its Bluetooth address stays there and is
never sent to a page) and what was learnt at the last contact. The work itself is done by hub.print_daemon
behind uconsole-print.socket, which listens only while printing is on.

Bluetooth is shared with the track's scans (`power.bluetooth_lock`: one of them at a time) and is turned on for
a job when it was off (the power saver, the switch on the Power page), and off again after.
"""

import asyncio
import base64
import json
import logging
import re
import time
from contextlib import asynccontextmanager

from . import btinfo, cache, config, gps, power, print_data, system, teletype, trackrec
from .config import STATE_DIR
from .state import fresh, write_json

FILE = STATE_DIR / 'printer.json'
UNITS = ('uconsole-print.socket', 'uconsole-print.service')
MODEL = 'CTP500'
DOTS = 384
PAIR_SECONDS = 25
JOB_SECONDS = 120       # a long strip takes 10 s a decimetre; a label is given this for each of its copies
ANSWER_BYTES = 8 * 1024 * 1024  # a preview comes back as one line: the picture in base64
TEXT_IDS = ('node', 'aircraft', 'hazard')   # cards whose id is not a number
_ADDRESS = re.compile(r'[0-9A-F]{2}(:[0-9A-F]{2}){5}')
_LOOKS_LIKE = re.compile(r'coreprint|ctp-?500|printer', re.I)

log = logging.getLogger('printer')
_lock = asyncio.Lock()      # one change of the printer or one job at a time


class PrinterError(RuntimeError):
    pass


MESSAGES = {
    'no-answer': 'The printer is not connected. Check it.',
    'bluetooth': 'Bluetooth could not be turned on.',
    'service': 'The print service does not answer.',
}


def _saved() -> dict:
    data = fresh(FILE)
    return data if isinstance(data, dict) and _ADDRESS.fullmatch(str(data.get('address', ''))) else {}


def visible() -> bool:
    """Printing shows in the interface: a printer is added and turned on."""
    saved = _saved()
    return bool(saved) and bool(saved.get('on'))


def describe() -> dict:
    saved = _saved()
    return {
        'added': bool(saved),
        'on': bool(saved.get('on')),
        'name': saved.get('name'),
        'model': MODEL if saved else None,
        # the last contact: {time, ok, percent, low, error}
        'last': saved.get('last'),
    }


async def _units(on: bool) -> None:
    try:
        if on:
            await power.run(power.SYSTEMCTL, '--no-ask-password', 'start', UNITS[0])
        else:
            await power.run(power.SYSTEMCTL, '--no-ask-password', 'stop', *UNITS)
    except RuntimeError as e:
        raise PrinterError(f'The print service: {e}')


async def apply() -> None:
    """At the hub's start: the socket listens if printing is on. Without a printer nothing is touched."""
    if visible():
        await _units(True)


@asynccontextmanager
async def _bluetooth(turn_on: bool = True):
    """Bluetooth for one job. A track's scan waits for it and it waits for a running scan. `turn_on=False` (the
    teletype): a job nobody asked for now never turns Bluetooth on, also when it went off while this waited."""
    async with power.bluetooth_lock:
        was = await power.bluetooth_powered()
        if was is False and not turn_on:
            raise PrinterError('Bluetooth is off')
        if was is False:
            try:
                await power.set_bluetooth(True)
            except RuntimeError as e:
                raise PrinterError(f'{MESSAGES["bluetooth"]} {e}')
            await asyncio.sleep(1)      # the adapter needs a moment before it can call out
        try:
            yield
        finally:
            # a track that began meanwhile scans with Bluetooth: it stays on for it
            if was is False:
                if gps.get().recording is not None and trackrec.settings()['bluetooth']:
                    trackrec.bluetooth_left_on()        # the track's to turn off from here
                else:
                    try:
                        await power.set_bluetooth(False)
                    except RuntimeError as e:
                        log.warning('Bluetooth stays on after the job: %s', e)
            cache.drop('bluetooth')


async def _ask(request: dict, timeout: float) -> dict:
    """One request to the print service; systemd starts it with the connection."""
    for attempt in (1, 2):
        try:
            reader, writer = await asyncio.open_unix_connection(config.PRINT_SOCKET, limit=ANSWER_BYTES)
        except OSError:
            if attempt == 2:
                raise PrinterError(MESSAGES['service'])
            await _units(True)      # the socket was stopped behind the hub's back
            continue
        try:
            writer.write(json.dumps(request).encode() + b'\n')
            await writer.drain()
            line = await asyncio.wait_for(reader.readline(), timeout)
            if line:
                return json.loads(line)
            # it was just leaving after its idle time: the next connection starts a new one. Not for a print: the
            # service may have died with the strip half out (a deploy), and asked again it would print it twice
            if request.get('op') == 'print':
                raise PrinterError(MESSAGES['service'])
        except (OSError, ValueError, TimeoutError):
            raise PrinterError(MESSAGES['service'])
        finally:
            writer.close()
    raise PrinterError(MESSAGES['service'])


def _remember(saved: dict, answer: dict | None, error: str | None) -> dict:
    before = saved.get('last') or {}
    battery = (answer or {}).get('printer') or {}
    last = {'time': round(time.time()), 'ok': error is None,
            # the printer may answer without its voltage: the last known figure stays
            'percent': battery.get('percent', before.get('percent')), 'low': battery.get('low', bool(before.get('low')))}
    if error:
        last['error'] = error
    return {**saved, 'last': last}


@asynccontextmanager
async def _held():
    yield


async def _job(saved: dict, request: dict, timeout: float = JOB_SECONDS, hold: bool = True, turn_on: bool = True) -> dict:
    """A request about this printer, with Bluetooth held for it (`hold=False`: the caller holds it). The answer
    of the service, or PrinterError in words for the user; what was learnt is kept either way (when the printer
    is the saved one)."""
    error = None
    try:
        async with (_bluetooth(turn_on) if hold else _held()):
            answer = await _ask({**request, 'address': saved['address']}, timeout)
        if not answer.get('ok'):
            log.info('%s: %s (%s)', request.get('op'), answer.get('error'), answer.get('detail'))
            error = MESSAGES.get(answer.get('error')) or f"Printing failed: {answer.get('detail') or 'unknown error'}"
    except PrinterError as e:
        answer, error = None, str(e)
    if _saved().get('address') == saved['address']:
        write_json(FILE, _remember(_saved(), answer, error))
    if error:
        raise PrinterError(error)
    return answer


def _battery(answer: dict) -> dict:
    printer = answer.get('printer') or {}
    return {'percent': printer.get('percent'), 'low': bool(printer.get('low'))}


async def search() -> list[dict]:
    """Bluetooth devices around that have a name, what looks like a printer first: {address, name, signal, paired, printer}."""
    async with _lock, _bluetooth():
        try:
            scan = await trackrec.bluetooth_scan()
        except (RuntimeError, OSError, TimeoutError) as e:
            raise PrinterError(f'The Bluetooth search failed: {e}')
    found = []
    for address, name, signal, *details in scan['devs']:
        if not name:
            continue
        info = details[0] if details else {}
        found.append({'address': address, 'name': name, 'signal': signal, 'paired': bool(info.get('paired')),
                      'printer': info.get('icon') == 'printer' or bool(_LOOKS_LIKE.search(name))})
    return sorted(found, key=lambda d: (not d['printer'], -(d['signal'] if d['signal'] is not None else -200)))


async def add(address: str, name: str) -> dict:
    """Pair with the printer and keep it, turned on. It must answer as a CTP500 does."""
    address = address.upper()
    if not _ADDRESS.fullmatch(address):
        raise PrinterError('Not a Bluetooth address')
    async with _lock:
        had = _saved()
        await _units(True)
        candidate = {'address': address, 'name': name.strip()[:40] or MODEL, 'on': True, 'added': round(time.time())}
        try:
            async with _bluetooth():
                if not await _paired(address):
                    # a failed pairing is not the end: what counts is that the printer answers below
                    try:
                        await power.run(power.BLUETOOTHCTL, '--timeout', str(PAIR_SECONDS), 'pair', address, timeout=PAIR_SECONDS + 5)
                    except RuntimeError as e:
                        log.info('pair: %s', e)
                answer = await _job(candidate, {'op': 'status'}, timeout=30, hold=False)
            if (answer.get('printer') or {}).get('dots') != DOTS:
                raise PrinterError(f'This device does not answer as a {MODEL} printer.')
        except PrinterError:
            if not (had and had.get('on')):
                await _units(False)
            raise
        if had and had['address'] != address:
            await _forget(had['address'])
        write_json(FILE, _remember(candidate, answer, None))
        return describe()


async def _paired(address: str) -> bool:
    try:
        return bool((await btinfo.read()).get(address, (None, {}))[1].get('paired'))
    except Exception as e:  # D-Bus does not answer: pairing is tried, it does no harm
        log.info('BlueZ: %s', e)
        return False


async def _forget(address: str) -> None:
    try:
        await power.run(power.BLUETOOTHCTL, 'remove', address, timeout=10)
    except RuntimeError as e:
        log.info('remove: %s', e)   # Bluetooth is off or the pairing is gone already


async def remove() -> dict:
    async with _lock:
        saved = _saved()
        FILE.unlink(missing_ok=True)
        teletype.save({'on': False})    # the next printer does not start printing by itself
        await _units(False)
        if saved:
            await _forget(saved['address'])
        return describe()


async def set_on(on: bool) -> dict:
    async with _lock:
        saved = _saved()
        if not saved:
            raise PrinterError('No printer is added')
        await _units(on)
        write_json(FILE, {**_saved(), 'on': on})
        return describe()


def ready() -> dict:
    """The saved printer, when printing is on; refused otherwise."""
    saved = _saved()
    if not (saved and saved.get('on')):
        raise PrinterError('Printing is off: add a printer in Settings')
    return saved


async def check() -> dict:
    """Ask the printer for its state now."""
    async with _lock:
        await _job(ready(), {'op': 'status'}, timeout=30)
        return describe()


async def _strip(kind: str, ident: str | None = None, hours: float | None = None) -> dict:
    """What the print service is to draw: a preset (`ident` None: summary, overall, mesh...) or the card of one
    thing (a track, a mesh node, a mesh channel, an aircraft, a sensor, a point, a sonde, a hazard)."""
    ready()
    try:
        if ident is None:
            if kind not in print_data.PRESETS:
                raise PrinterError('There is no such strip')
            if kind in ('summary', 'overall'):
                throttled = await cache.cached('throttled', 30, system._throttled)
                gather = (print_data.overall, throttled) if kind == 'overall' else (print_data.summary, hours or print_data.HOURS, throttled)
            else:
                gather = (print_data.PRESETS[kind],)
        else:
            if kind not in print_data.CARDS or (kind not in TEXT_IDS and not (ident.isascii() and ident.isdigit())):
                raise PrinterError('There is no such strip')
            gather = (print_data.CARDS[kind], ident if kind in TEXT_IDS else int(ident))
        data = await asyncio.to_thread(*gather)
    except PrinterError:
        raise
    except Exception as e:  # a store that cannot be read at all
        log.exception('strip %s %s', kind, ident or '')
        raise PrinterError(f'The strip could not be put together: {e}')
    if not data:
        raise PrinterError('There is nothing like that to print')
    return {'kind': kind, 'data': data}


async def preview(kind: str, ident: str | None = None, hours: float | None = None) -> bytes:
    """A strip as it would come out now, dot for dot: a PNG 384 wide."""
    return (await preview_strip(await _strip(kind, ident, hours)))[0]


async def preview_strip(strip: dict) -> tuple[bytes, list | None]:
    """A strip (what the print service knows to draw) drawn without the printer: the picture, and for a label
    where each block of it came out."""
    ready()
    answer = await _ask({'op': 'preview', 'strip': strip}, 60)
    if not answer.get('ok'):
        raise PrinterError(f"The strip could not be drawn: {answer.get('detail') or 'unknown error'}")
    try:
        return base64.b64decode(answer['png']), answer.get('layout')
    except (KeyError, TypeError, ValueError):
        raise PrinterError(MESSAGES['service'])


async def print_out(kind: str, ident: str | None = None, hours: float | None = None) -> dict:
    return await print_strip(await _strip(kind, ident, hours))


async def print_event(strip: dict) -> dict:
    """A strip of the teletype. Unlike a job the user started, Bluetooth is not turned on for it: while it is off
    (the power saver, the switch on the Power page) the event is not printed."""
    async with _lock:
        saved = ready()
        if await power.bluetooth_powered() is False:
            raise PrinterError('Bluetooth is off')
        return _battery(await _job(saved, {'op': 'print', 'strip': strip}, turn_on=False))


async def print_strip(strip: dict) -> dict:
    """Print a strip (what the print service knows to draw). {percent, low} of the printer's battery."""
    async with _lock:
        saved = ready()
        copies = strip.get('copies') if isinstance(strip.get('copies'), int) else 1
        return _battery(await _job(saved, {'op': 'print', 'strip': {**strip, 'printer_name': saved.get('name')}}, JOB_SECONDS * max(1, copies)))
