import asyncio
import json
import signal
import threading
import logging
import re
import tarfile
import time
from contextlib import asynccontextmanager, contextmanager
from pathlib import Path
from typing import Literal

from fastapi import Depends, FastAPI, HTTPException, Request, Response, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from starlette.datastructures import Headers
from pydantic import BaseModel, Field
from websockets.asyncio.client import unix_connect
from websockets.exceptions import WebSocketException

from . import (adsb_api, print_api, printer, teletype, sensors_api, sondes_api, sondes_status, alerts, audio, auth, cache, config, console_api, display, dongle, gps, hazards, hazards_api, health, hotspot, journal, llm,
               location, maps, maps_api,
               mesh_api, power, proc, routes_api, routing, sdr_config, search, search_api, services, system, trackrec)
from .metrics import RANGES, metrics
from .state import read_json

logging.basicConfig(level=logging.INFO, format='%(levelname)s %(name)s: %(message)s')
logging.getLogger('httpx').setLevel(logging.WARNING)  # a line per tile or feed request buried the hub's own log


async def _kept(name: str, run) -> None:
    """A background job of the hub that must never end: one that raised (a full card, an answer nobody
    expected) is logged and started again, not left dead until the next hub start with nobody the wiser."""
    while True:
        try:
            await run()
            return
        except Exception:
            logging.getLogger('hub').exception('%s stopped: started again in 10 s', name)
            await asyncio.sleep(10)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    # background jobs that run while the hub runs
    follower = gps.get()
    follower.on_receiver_moved = _apply_location
    # the journal first: "Started" (and how the last boot ended) comes before what the restore does
    await asyncio.to_thread(journal.hub_started)
    power.after_boot()
    try:
        await asyncio.to_thread(display.after_boot)
    except (display.DisplayError, OSError, ValueError) as e:
        logging.getLogger('hub').warning('screen after the boot: %s', e)
    watcher = journal.Watcher(_service_states)
    tasks = [asyncio.create_task(_kept(name, run)) for name, run in (
        ('power', power.monitor.run), ('gps', follower.run), ('metrics', metrics.run), ('journal', watcher.run),
        ('track extras', trackrec.collectors.run), ('hazards', hazards.runner.run), ('dongle watch', _watch_dongle),
        ('roads', maps.keep_roads), ('search index', search.keep_indexes), ('addresses', search.keep_addresses))]
    # once per boot: start what ran before the reboot (Meshtastic, ADS-B...)
    tasks.append(asyncio.create_task(_restore_services()))
    # the print service waits for jobs if a printer is added and turned on (nothing otherwise)
    tasks.append(asyncio.create_task(_printing()))
    # the teletype looks for events only while it and the printer are on
    tasks.append(asyncio.create_task(_kept('teletype', teletype.run)))
    # the services that use the position start now: the position bus gets a fresh fix if the sky allows
    _ask_position('Hub started')
    # the widget's waiting request (/api/journal/news) must not hold the stop: uvicorn waits for open requests
    uvicorn_exit = signal.getsignal(signal.SIGTERM)

    def on_term(sig, frame):
        journal.stop_waiting()
        if callable(uvicorn_exit):
            uvicorn_exit(sig, frame)

    if threading.current_thread() is threading.main_thread():
        signal.signal(signal.SIGTERM, on_term)
    yield
    for task in tasks:
        task.cancel()
    # let the metrics task save its history
    await asyncio.gather(*tasks, return_exceptions=True)
    await routing.engine.close()
    journal.hub_stopping(await _system_stopping())


async def _system_stopping() -> bool:
    """The whole device is shutting down or rebooting (not only the hub: a deploy, a crash)."""
    try:
        _code, out, _err = await proc.run('/usr/bin/systemctl', 'is-system-running', timeout=5, stderr='drop')
        return out.strip() == 'stopping'
    except Exception:
        return False


async def _service_states() -> dict[str, tuple[str, str]]:
    """For the journal: each service's name and overall state (from the same cache the pages use)."""
    states = await services.states(SERVICES)
    return {s.id: (s.name, services.overall_state([states[u] for u in s.units])) for s in SERVICES.values()}


app = FastAPI(title='uConsole Hub', docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)
app.include_router(adsb_api.router)
app.include_router(sensors_api.router)
app.include_router(sondes_api.router)
app.include_router(console_api.router)
app.include_router(hazards_api.router)
app.include_router(maps_api.router)
app.include_router(mesh_api.router)
app.include_router(print_api.router)
app.include_router(routes_api.router)
app.include_router(search_api.router)
SERVICES = services.load_services()
journal.service_pages.update({s.id: s.url[1:] for s in SERVICES.values() if s.url and s.url.startswith('/#/')})
_control_lock = services.control_lock
MAP_ASSETS = Path('/opt/uconsole-hub/map-assets')
SCAN_SECONDS = 22


@app.middleware('http')
async def refuse_cross_site(request: Request, call_next):
    """Requests that change something must come from the hub's own pages (see auth.same_origin)."""
    if request.method not in ('GET', 'HEAD', 'OPTIONS') and not auth.same_origin(request):
        return JSONResponse({'detail': 'Cross-site request refused'}, status_code=403)
    return await call_next(request)


class LoginBody(BaseModel):
    password: str


class LocationBody(BaseModel):
    lat: float
    lon: float
    alt: float | None = None


class DisplayBody(BaseModel):
    on: bool | None = None
    brightness: int | None = None
    # from the desktop session's idle timer: 'off' after the set time without input, 'resume' at the next key
    idle: Literal['off', 'resume', 'lock'] | None = None
    idleMinutes: int | None = Field(default=None, ge=0, le=display.IDLE_MINUTES_MAX)
    # the desktop asks for the password after this long without input (the widget does it)
    lockMinutes: int | None = Field(default=None, ge=0, le=display.IDLE_MINUTES_MAX)


class AudioBody(BaseModel):
    volume: float | None = None
    muted: bool | None = None


class ToggleBody(BaseModel):
    on: bool


class ChatMessage(BaseModel):
    role: str
    content: str


class ChatBody(BaseModel):
    model: str
    messages: list[ChatMessage]


class ClaimBody(BaseModel):
    app: str
    pid: int


class ReleaseBody(BaseModel):
    pid: int


class FrequencyBody(BaseModel):
    frequency: float


def _host(request: Request) -> str:
    """Host the browser used, without port (IPv6 literals keep their brackets)."""
    host = request.headers.get('host', request.url.hostname or 'localhost')
    if host.startswith('['):
        return host.split(']')[0] + ']'
    return host.rsplit(':', 1)[0] if host.count(':') == 1 else host


_login_lock = asyncio.Lock()


@app.post('/api/login')
async def login(body: LoginBody, response: Response):
    async with _login_lock:  # one at a time: many guesses at once are no faster than one by one
        if not await asyncio.to_thread(auth.verify_password, body.password):
            await asyncio.sleep(1)  # slow down guessing
            raise HTTPException(status_code=401, detail='Wrong password')
    response.set_cookie(
        config.SESSION_COOKIE, auth.make_token(),
        max_age=config.SESSION_DAYS * 86400, httponly=True, samesite='lax',
    )
    return {'ok': True}


@app.post('/api/logout')
async def logout(response: Response):
    response.delete_cookie(config.SESSION_COOKIE)
    return {'ok': True}


@app.get('/api/me', dependencies=[Depends(auth.require_auth)])
async def me(request: Request):
    return {'ok': True, 'local': auth.is_local(request), 'session': auth.has_session(request)}


@app.get('/api/system', dependencies=[Depends(auth.require_auth)])
async def get_system():
    return await system.snapshot()


@app.get('/api/about', dependencies=[Depends(auth.require_auth)])
def get_about():
    return system.about()


@app.get('/api/metrics', dependencies=[Depends(auth.require_auth)])
def get_metrics(range: str = '15m'):
    if range not in RANGES:
        raise HTTPException(status_code=400, detail='Unknown range')
    return metrics.history(range)


# Probe of the SDR dongle for the Health card (dongle.py): at the hub's start before anything takes the dongle,
# then while nothing but an armed NOAA uses it. NOAA is paused for the 4 s it takes, so rarely.
DONGLE_PROBE_FREE = 3600       # seconds between probes while the dongle is free
DONGLE_PROBE_PAUSING = 6 * 3600  # ... while NOAA has to be paused for it
DONGLE_PROBE_DEAF = 600        # a "no signal" verdict is checked again soon: it may clear, and nothing is heard anyway


_dongle_tried = -1e9


async def _probe_dongle() -> None:
    """Probe if it is time and nobody needs the dongle. Callers hold the control lock."""
    global _dongle_tried
    if time.monotonic() - _dongle_tried < DONGLE_PROBE_DEAF:
        return  # also after a probe that gave no verdict: NOAA is not paused every minute for nothing
    last = dongle.last()
    age = time.time() - last['time'] if last else None
    if age is not None and age < (DONGLE_PROBE_DEAF if last['state'] == 'deaf' else DONGLE_PROBE_FREE):
        return
    if services.holders().get('rtlsdr') or not await asyncio.to_thread(health.dongle_present):
        return
    states = await services.states(SERVICES)
    users = [s for s in SERVICES.values() if 'rtlsdr' in s.uses
             and services.in_use(s, states)]
    if any(not s.fallback for s in users):
        return  # ADS-B, the Receiver, Sensors or a survey listen: they are not interrupted
    if users and age is not None and age < DONGLE_PROBE_PAUSING and last['state'] != 'deaf':
        return
    _dongle_tried = time.monotonic()
    paused = [s for s in users if await services.pause(s)]
    cache.drop('units')
    try:
        result = await dongle.probe()
        logging.getLogger('dongle').info('probe: %s (noise %s at low gain, %s at high)', result['state'], result['low'], result['high'])
    except dongle.Busy as e:
        logging.getLogger('dongle').info('probe: no verdict (%s)', e)
    finally:
        for s in paused:
            await services.resume(s)
        cache.drop('units')


async def _watch_dongle() -> None:
    while True:
        await asyncio.sleep(60)
        try:
            async with _control_lock:
                await _probe_dongle()
                await services.reconcile(SERVICES)
        except Exception:
            logging.getLogger('dongle').exception('probe failed')


async def _printing() -> None:
    try:
        await printer.apply()
    except printer.PrinterError as e:
        logging.getLogger('printer').warning('%s', e)


async def _restore_services() -> None:
    async with _control_lock:
        try:
            await _probe_dongle()
        except Exception:
            logging.getLogger('dongle').exception('probe failed')
        try:
            await services.restore(SERVICES, logging.getLogger('services'))
        except Exception:
            logging.getLogger('services').exception('restoring services failed')


# services that use the station position: their start asks the GPS for a fresh one (in the background)
POSITION_USERS = ('meshtastic', 'adsb')
_position_tasks: set[asyncio.Task] = set()


def _ask_position(reason: str) -> None:
    task = asyncio.get_running_loop().create_task(gps.get().request(reason))
    _position_tasks.add(task)
    task.add_done_callback(_position_tasks.discard)


@app.get('/api/services', dependencies=[Depends(auth.require_auth)])
async def get_services(request: Request):
    return await services.describe(SERVICES, _host(request))


@app.post('/api/services/{service_id}/{action}', dependencies=[Depends(auth.require_auth)])
async def control_service(service_id: str, action: str, request: Request):
    global _sdr_started
    if service_id not in SERVICES:
        raise HTTPException(status_code=404, detail='Unknown service')
    if action not in services.ACTIONS:
        raise HTTPException(status_code=400, detail='Unknown action')
    async with _control_lock:
        try:
            stopped = await services.control(SERVICES, service_id, action)
            name = SERVICES[service_id].name
            journal.service_action(service_id, name, action, _who(request, service_id, action))
            for other in stopped:
                journal.service_action(other, SERVICES[other].name, 'stop', f'To free the SDR dongle for {name}.')
            if service_id == 'sdr' and action != 'stop':
                _sdr_started = time.monotonic()
                await _sdr_off_close()
            if action in ('start', 'restart') and service_id in POSITION_USERS:
                _ask_position(f'{SERVICES[service_id].name} started')
        except services.ResourceBusy as e:
            raise HTTPException(status_code=409, detail=str(e))
        except services.SystemctlError as e:
            raise HTTPException(status_code=500, detail=str(e))
    return {'stopped': stopped, 'services': await services.describe(SERVICES, _host(request))}


def _who(request: Request, service_id: str, action: str) -> str | None:
    """Why, in words for the journal, when it was not a click on a page: the Receiver stops itself."""
    # is_local: the hub's socket is dual-stack, so the daemon's 127.0.0.1 arrives as ::ffff:127.0.0.1
    if service_id == 'sdr' and action == 'stop' and auth.is_local(request) and not request.headers.get('origin'):
        return 'Nobody was listening.'
    return None


# System health (the Overview card) ---------------------------------------------------------

@app.get('/api/health', dependencies=[Depends(auth.require_auth)])
async def get_health():
    throttled = await cache.cached('throttled', 30, system._throttled)
    checks = await asyncio.to_thread(health.collect, throttled)
    return {'state': health.summary(checks), 'checks': checks}


# Event journal -----------------------------------------------------------------------------

@app.get('/api/journal', dependencies=[Depends(auth.require_auth)])
def get_journal(source: str | None = None, important: bool = False, offset: int = 0, limit: int = 100):
    sources = [s for s in (source or '').split(',') if s in journal.SOURCES] or None
    return journal.page(sources, important, max(0, offset), max(1, min(limit, 500)))


@app.get('/api/journal/status', dependencies=[Depends(auth.require_auth)])
def get_journal_status():
    return journal.status()


@app.get('/api/journal/news', dependencies=[Depends(auth.require_auth)])
async def journal_news(after: int | None = None, wait: float = 50, passing: int | None = None):
    """What to notify about after event `after`; waits for the first one (the desktop widget keeps it open).
    `passing`: the cursor of the notifications that are not recorded (hazards far away)."""
    return await journal.wait_news(after, max(0.0, min(wait, 55.0)), passing)


TEST_SOUNDS = {'message': 'notice', 'mention': 'notice', 'notice': 'notice', 'warning': 'warning', 'siren': 'alert'}


@app.post('/api/journal/test-sound', dependencies=[Depends(auth.require_auth)])
def journal_test_sound(sound: str, request: Request):
    """A notification with one of the sounds, through the same way as a real event (the widget and the browser
    tabs follow /api/journal/news): for trying them. Only from the device itself; not recorded in the journal."""
    _local_only(request)
    if sound not in TEST_SOUNDS:
        raise HTTPException(status_code=400, detail=f"Unknown sound: one of {', '.join(TEST_SOUNDS)}")
    journal.tell('test', TEST_SOUNDS[sound], f'Sound test: {sound}', 'A test of the notification sound.', '#/journal', sound=sound)
    return {'ok': True}


@app.post('/api/journal/seen', dependencies=[Depends(auth.require_auth)])
def journal_seen(upTo: int):
    journal.mark_seen(upTo)
    return journal.status()


# Desktop SDR apps (deploy/uconsole-sdr-run) ------------------------------------------------

def _local_only(request: Request):
    if not auth.is_local(request):
        raise HTTPException(status_code=403, detail='Only from the device itself')


@app.post('/api/sdr/claim', dependencies=[Depends(_local_only)])
async def sdr_claim(body: ClaimBody):
    async with _control_lock:
        stopped = await services.claim(SERVICES, 'rtlsdr', body.app[:40], body.pid)
    for other in stopped:
        journal.service_action(other, SERVICES[other].name, 'stop', f'{body.app[:40]} took the SDR dongle.')
    return {'stopped': stopped}


@app.post('/api/sdr/release', dependencies=[Depends(_local_only)])
async def sdr_release(body: ReleaseBody):
    async with _control_lock:
        await services.release(SERVICES, 'rtlsdr', body.pid)
    return {'ok': True}


# Receiver page (hub.sdr_daemon holds the dongle and does the DSP) ---------------------------------

@app.websocket('/api/sdr/ws')
async def sdr_ws(ws: WebSocket):
    """Waterfall rows and audio one way, tuning commands the other: see hub/sdr_daemon.py."""
    await ws.accept()
    if not auth.same_origin(ws) or not (auth.is_local(ws) or auth.has_session(ws)):
        await ws.close(code=4401, reason='Not logged in')
        return
    # the receiver shown on the device's own screen is watched, not idle: the screen stays on (hub/display.py)
    here = auth.is_local(ws)
    try:
        async with await _sdr_daemon() as daemon:
            if here:
                display.hold('sdr')

            async def down():
                async for message in daemon:
                    if isinstance(message, str):
                        await ws.send_text(message)
                    else:
                        await ws.send_bytes(message)

            async def up():
                while True:
                    message = await ws.receive()
                    if message['type'] == 'websocket.disconnect':
                        return
                    if message.get('text'):
                        await daemon.send(message['text'][:200000])  # an import of bookmarks is long

            try:
                tasks = [asyncio.create_task(down()), asyncio.create_task(up())]
                _done, pending = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
                for task in pending:
                    task.cancel()
                await asyncio.gather(*tasks, return_exceptions=True)
            finally:
                if here:
                    display.release('sdr')
    except (OSError, WebSocketException):
        await _sdr_off(ws)  # the receiver is off: the same page, to look at and set up
    try:
        await ws.close(code=4503, reason='The receiver is not running')
    except (RuntimeError, WebSocketDisconnect):
        pass  # the browser left first


# when the hub last started the receiver: its daemon needs a moment before its socket listens
_sdr_started = 0.0
SDR_START_WAIT = 15


async def _sdr_daemon():
    """A connection to the receiver daemon. Right after a start (systemd returns before the daemon listens,
    and the page connects again at once) wait for its socket instead of answering "off": an "off" page
    would stay off until reloaded."""
    while True:
        try:
            return await unix_connect(config.SDR_SOCKET, max_size=1 << 20, compression=None)
        except (OSError, WebSocketException):
            if time.monotonic() - _sdr_started > SDR_START_WAIT:
                raise
            await asyncio.sleep(0.25)


# The Receiver page while the receiver is off: its settings and bookmarks can be seen and changed
# (an import of frequencies does not need the dongle). The hub answers the page's WebSocket itself
# with the daemon's own settings code; the daemon reads what was saved when it starts.
_sdr_off_pages: set[WebSocket] = set()
_sdr_settings: sdr_config.Settings | None = None


async def _sdr_off(ws: WebSocket) -> None:
    global _sdr_settings
    if not _sdr_off_pages:
        _sdr_settings = sdr_config.Settings()  # read again: the daemon may have changed the file
    settings = _sdr_settings
    _sdr_off_pages.add(ws)

    def state() -> str:
        return json.dumps({'state': settings.state() | {'listeners': 0}})

    try:
        await ws.send_text(state())
        while True:
            message = await ws.receive()
            if message['type'] == 'websocket.disconnect':
                return
            try:
                command = json.loads((message.get('text') or '')[:200000])
                if not isinstance(command, dict):
                    continue
                settings.apply(command)
                await asyncio.to_thread(settings.save)
            except (ValueError, TypeError, KeyError, AttributeError, OSError):
                continue
            text = state()
            for page in list(_sdr_off_pages):
                try:
                    await page.send_text(text)
                except (RuntimeError, WebSocketDisconnect):
                    pass
    except (RuntimeError, WebSocketDisconnect):
        pass
    finally:
        _sdr_off_pages.discard(ws)


async def _sdr_off_close() -> None:
    """The receiver started: the pages that were looking at it while off connect again, to the daemon."""
    for page in list(_sdr_off_pages):
        _sdr_off_pages.discard(page)
        try:
            await page.close(code=4503, reason='The receiver started')
        except RuntimeError:
            pass


# audio: <time>_<Hz listened to>_<mode>.wav; IQ: <time>_<centre Hz>_iq.sigmf-data (+ .sigmf-meta)
_RECORDING_NAME = re.compile(r'^(\d{8})-(\d{6})_(\d+)_([a-z]+)\.(wav|sigmf-data)$')


def _recorded_now() -> str | None:
    """The file the receiver records into. Behind a closed squelch it does not grow for minutes: its age says nothing."""
    now = read_json(config.SDR_RECORDING_NOW)
    return now['name'] if isinstance(now, dict) and Path(f"/proc/{now.get('pid')}").exists() else None


def _recording(name: str) -> Path:
    if not _RECORDING_NAME.match(name):
        raise HTTPException(status_code=404, detail='No such recording')
    return config.SDR_RECORDINGS / name


def _sigmf_meta(data: Path) -> Path:
    return data.with_name(data.name.removesuffix('.sigmf-data') + '.sigmf-meta')


@app.get('/api/sdr/recordings', dependencies=[Depends(auth.require_auth)])
def sdr_recordings():
    items = []
    now = _recorded_now()
    try:
        files = sorted(config.SDR_RECORDINGS.iterdir(), reverse=True)
    except OSError:
        files = []
    for path in files:
        match = _RECORDING_NAME.match(path.name)
        if not match:
            continue
        try:
            st = path.stat()
        except OSError:
            continue  # deleted meanwhile
        size = st.st_size
        item = {
            'name': path.name,
            'time': time.mktime(time.strptime(match[1] + match[2], '%Y%m%d%H%M%S')),
            'freq': int(match[3]), 'mode': match[4], 'size': size,
            'kind': 'audio' if match[5] == 'wav' else 'iq',
            # 16-bit mono after a 44-byte header
            'seconds': max(size - 44, 0) / 2 / 32000,
            # still growing: the receiver records into it (the page does not offer to play or delete it)
            'writing': path.name == now or time.time() - st.st_mtime < 5,
        }
        if item['kind'] == 'iq':
            try:
                meta = json.loads(_sigmf_meta(path).read_text())
                item['rate'] = int(meta['global']['core:sample_rate'])
            except (OSError, ValueError, KeyError, TypeError):
                continue  # not a whole recording
            try:
                item['size'] += _sigmf_meta(path).stat().st_size
            except OSError:
                continue
            item['seconds'] = size / 2 / item['rate']  # unsigned 8-bit I and Q
        items.append(item)
    return items


def _tar_header(name: str, size: int, mtime: float) -> bytes:
    info = tarfile.TarInfo(name)
    info.size, info.mtime, info.mode = size, int(mtime), 0o644
    return info.tobuf(format=tarfile.USTAR_FORMAT)


def _sigmf_archive(data: Path) -> StreamingResponse:
    """A SigMF archive (`.sigmf`: a tar of the folder <name>/ with the meta and data files), put
    together while it is sent: the data can be gigabytes, nothing is copied."""
    base = data.name.removesuffix('.sigmf-data')
    parts = []
    for path in (_sigmf_meta(data), data):
        stat = path.stat()
        parts.append((path, stat.st_size, _tar_header(f'{base}/{path.name}', stat.st_size, stat.st_mtime)))

    def stream():
        for path, size, header in parts:
            yield header
            left = size
            with path.open('rb') as f:
                while left > 0 and (chunk := f.read(min(left, 1 << 20))):
                    left -= len(chunk)
                    yield chunk
            yield b'\0' * (-size % 512)
        yield b'\0' * 1024  # the end of the archive

    length = sum(len(header) + size + -size % 512 for _, size, header in parts) + 1024
    return StreamingResponse(stream(), media_type='application/x-tar', headers={
        'Content-Length': str(length), 'Content-Disposition': f'attachment; filename="{base}.sigmf"'})


@app.get('/api/sdr/recordings/{name}', dependencies=[Depends(auth.require_auth)])
def sdr_recording(name: str):
    path = _recording(name)
    if not path.is_file():
        raise HTTPException(status_code=404, detail='No such recording')
    if path.suffix == '.sigmf-data':
        if not _sigmf_meta(path).is_file():
            raise HTTPException(status_code=404, detail='No such recording')
        return _sigmf_archive(path)
    return FileResponse(path, media_type='audio/wav', filename=name)


@app.delete('/api/sdr/recordings/{name}', dependencies=[Depends(auth.require_auth)])
def sdr_delete_recording(name: str):
    path = _recording(name)
    if name == _recorded_now():
        raise HTTPException(status_code=409, detail='The receiver records into this file: stop the recording first')
    path.unlink(missing_ok=True)
    if path.suffix == '.sigmf-data':
        _sigmf_meta(path).unlink(missing_ok=True)
    return {'ok': True}


# NOAA weather radio alerts -------------------------------------------------------------

_alerts_conn = None
_alerts_lock = threading.Lock()


@contextmanager
def _alerts_db():
    """One connection kept open: while the NOAA watcher is off nobody else holds alerts.db, and every
    open and close of the only connection rebuilt the WAL index on the SD card (the status is polled)."""
    global _alerts_conn
    with _alerts_lock:
        if _alerts_conn is None:
            _alerts_conn = alerts.connect()
        yield _alerts_conn


@app.get('/api/alerts', dependencies=[Depends(auth.require_auth)])
def get_alerts():
    with _alerts_db() as db:
        return {'status': alerts.status(db), 'alerts': alerts.listing(db)}


@app.get('/api/alerts/status', dependencies=[Depends(auth.require_auth)])
def get_alerts_status():
    with _alerts_db() as db:
        return alerts.status(db)


@app.post('/api/alerts/read', dependencies=[Depends(auth.require_auth)])
def read_alerts():
    with _alerts_db() as db:
        alerts.mark_read(db)
    return {'ok': True}


async def _feed_to_page(ws: WebSocket, path, read_one, service: str) -> None:
    """What a daemon sends on its unix socket, passed to a page as binary messages (`read_one(reader)` gives
    the next one, b'' at the end) until either side leaves."""
    await ws.accept()
    if not auth.same_origin(ws) or not (auth.is_local(ws) or auth.has_session(ws)):
        await ws.close(code=4401, reason='Not logged in')
        return
    try:
        reader, writer = await asyncio.open_unix_connection(str(path))
    except OSError:
        await ws.close(code=4503, reason=f'{service} is not listening')
        return

    async def down():
        while block := await read_one(reader):
            await ws.send_bytes(block)

    async def up():  # nothing comes from the page but its leaving
        while (await ws.receive())['type'] != 'websocket.disconnect':
            pass

    tasks = [asyncio.create_task(down()), asyncio.create_task(up())]
    try:
        await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
    finally:
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        writer.close()
    try:
        await ws.close(code=4503, reason=f'{service} stopped listening')
    except (RuntimeError, WebSocketDisconnect):
        pass  # the browser left first


async def _scope_message(reader: asyncio.StreamReader) -> bytes:
    try:
        size = int.from_bytes(await reader.readexactly(2), 'little')
        return await reader.readexactly(size)
    except asyncio.IncompleteReadError:
        return b''  # the service stopped


@app.websocket('/api/sondes/scope')
async def sondes_scope(ws: WebSocket):
    """What the Sondes service's decoder sees, for the Decoder window of its page: the messages of
    hub/sdr_scope.py, one a WebSocket message, while the page looks."""
    await _feed_to_page(ws, sondes_status.SCOPE_SOCKET, _scope_message, 'Sondes')


@app.websocket('/api/alerts/audio')
async def alerts_audio(ws: WebSocket):
    """The broadcast the NOAA watcher hears, for a page that listens: int16 mono, alerts.AUDIO_RATE."""
    await _feed_to_page(ws, alerts.AUDIO_SOCKET, lambda reader: reader.read(8192), 'NOAA')


async def _restart_noaa_if_armed():
    await services.restart_if_active(*SERVICES['noaa'].units, service_id='noaa')


@app.post('/api/alerts/frequency', dependencies=[Depends(auth.require_auth)])
async def set_alerts_frequency(body: FrequencyBody):
    if round(body.frequency, 3) not in alerts.CHANNELS:
        raise HTTPException(status_code=400, detail='Not a NOAA weather radio channel')
    alerts.save_config(frequency=round(body.frequency, 3))
    async with _control_lock:
        await _restart_noaa_if_armed()
    return alerts.config()


@app.post('/api/alerts/scan', dependencies=[Depends(auth.require_auth)])
async def scan_noaa_channels():
    """Measure all 7 channels with rtl_power (needs the dongle: NOAA is paused meanwhile)."""
    noaa = SERVICES['noaa']
    holder = services.holders().get('rtlsdr')
    if holder:
        raise HTTPException(status_code=409, detail=f'SDR dongle is in use by {holder["app"]} on the desktop')
    async with _control_lock:
        states = await services.unit_states(services.all_units(SERVICES))
        busy = [s.name for s in SERVICES.values() if 'rtlsdr' in s.uses and s.id != 'noaa'
                and services.in_use(s, states)]
        if busy:
            raise HTTPException(status_code=409, detail=f'SDR dongle is in use by {", ".join(busy)}')
        was_running = await services.pause(noaa)
        try:
            result = await alerts_scan()
        finally:
            if was_running:
                await services.resume(noaa)
    return result


async def alerts_scan() -> dict:
    # rtl_power does not always stop by itself (-e): run it for a fixed time, then SIGINT (it flushes and exits)
    proc = await asyncio.create_subprocess_exec(
        alerts.rtl_tool('rtl_power'), '-f', '162.375M:162.575M:5k', '-g', '40', '-i', '5', '-',
        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL)
    collect = asyncio.create_task(proc.stdout.read())
    await asyncio.sleep(SCAN_SECONDS)
    if proc.returncode is None:
        proc.send_signal(signal.SIGINT)
    if not await dongle.leave(proc):
        collect.cancel()
        raise HTTPException(status_code=503, detail='The SDR dongle does not answer')
    out = await collect
    bins: dict[float, list[float]] = {}
    for line in out.decode().splitlines():
        cols = [c.strip() for c in line.split(',')]
        try:
            start, step = float(cols[2]), float(cols[4])
            values = [float(v) for v in cols[6:]]
        except (IndexError, ValueError):
            continue  # a partial line cut by SIGINT
        for i, value in enumerate(values):
            bins.setdefault(start + i * step, []).append(value)
    if not bins:
        raise HTTPException(status_code=500, detail='Scan returned no data (is the dongle connected?)')
    spectrum = {f: sum(v) / len(v) for f, v in bins.items()}
    noise = sorted(spectrum.values())[len(spectrum) // 2]
    channels = []
    for mhz in alerts.CHANNELS:
        near = [v for f, v in spectrum.items() if abs(f - mhz * 1e6) <= 7500]
        channels.append({'frequency': mhz, 'snr': round(max(near) - noise, 1) if near else None})
    best = max(channels, key=lambda c: c['snr'] or -99)
    scan = {'time': time.time(), 'channels': channels}
    if (best['snr'] or 0) >= 6:
        alerts.save_config(frequency=best['frequency'], scan=scan)
    else:
        alerts.save_config(scan=scan)
    return {'config': alerts.config(), 'best': best}


# Local LLM (Ollama) -------------------------------------------------------------------

@app.get('/api/llm/models', dependencies=[Depends(auth.require_auth)])
def llm_models():
    try:
        return llm.models()
    except llm.LlmError as e:
        raise HTTPException(status_code=503, detail=str(e))


@app.post('/api/llm/chat', dependencies=[Depends(auth.require_auth)])
def llm_chat(body: ChatBody):
    messages = [m.model_dump() for m in body.messages if m.role in ('user', 'assistant')]
    # sync generator: Starlette iterates it in a thread pool
    return StreamingResponse(llm.chat_stream(body.model, messages), media_type='application/x-ndjson')


# Hotspot ----------------------------------------------------------------------------

@app.get('/api/hotspot', dependencies=[Depends(auth.require_auth)])
async def get_hotspot():
    try:
        return await hotspot.status()
    except hotspot.HotspotError as e:
        raise HTTPException(status_code=503, detail=str(e))


@app.post('/api/hotspot', dependencies=[Depends(auth.require_auth)])
async def set_hotspot(body: ToggleBody):
    try:
        return await hotspot.set_on(body.on)
    except hotspot.HotspotError as e:
        raise HTTPException(status_code=500, detail=str(e))


# Power ------------------------------------------------------------------------------

@app.get('/api/power', dependencies=[Depends(auth.require_auth)])
async def get_power():
    return {'battery': power.monitor.battery(), 'saver': await power.monitor.saver_status()}


@app.post('/api/power/saver', dependencies=[Depends(auth.require_auth)])
async def set_power_saver(body: ToggleBody):
    try:
        return await power.monitor.set_saver(body.on)
    except RuntimeError as e:
        raise HTTPException(status_code=500, detail=str(e))


@app.post('/api/power/bluetooth', dependencies=[Depends(auth.require_auth)])
async def set_bluetooth(body: ToggleBody):
    try:
        on = await power.set_bluetooth(body.on)
    except RuntimeError as e:
        raise HTTPException(status_code=500, detail=str(e))
    journal.add('power', 'info', f"Bluetooth turned {'on' if on else 'off'}", link='#/power')
    return {'on': on}


_power_tasks: set[asyncio.Task] = set()


@app.post('/api/power/{action}', dependencies=[Depends(auth.require_auth)])
async def power_action(action: str):
    if action not in ('shutdown', 'reboot'):
        raise HTTPException(status_code=404, detail='Unknown action')
    task = asyncio.create_task(power.shutdown(reboot=action == 'reboot'))
    _power_tasks.add(task)  # kept until done: a task nobody holds may be collected before it runs systemctl
    task.add_done_callback(_power_tasks.discard)
    return {'ok': True}


# Screen ---------------------------------------------------------------------------

@app.get('/api/display', dependencies=[Depends(auth.require_auth)])
def get_display():
    try:
        return display.get()
    except display.DisplayError as e:
        raise HTTPException(status_code=503, detail=str(e))


@app.post('/api/display', dependencies=[Depends(auth.require_auth)])
def set_display(body: DisplayBody):
    try:
        if body.idle is not None:
            if body.idle == 'lock':
                return display.lock_due()
            return display.idle_off() if body.idle == 'off' else display.idle_resume()
        if body.idleMinutes is not None:
            return display.set_idle_minutes(body.idleMinutes)
        if body.lockMinutes is not None:
            return display.set_lock_minutes(body.lockMinutes)
        if body.brightness is not None:
            return display.set_brightness(body.brightness)
        if body.on is not None:
            return display.set_power(body.on)
        return display.get()
    except display.DisplayError as e:
        raise HTTPException(status_code=500, detail=str(e))


# Speaker volume (the desktop user's PipeWire, through hub/audio_daemon.py) ------------

@app.get('/api/audio', dependencies=[Depends(auth.require_auth)])
async def get_audio():
    try:
        return await audio.get()
    except audio.AudioError as e:
        raise HTTPException(status_code=503, detail=str(e))


@app.post('/api/audio', dependencies=[Depends(auth.require_auth)])
async def set_audio(body: AudioBody):
    try:
        return await audio.change(volume=body.volume, muted=body.muted)
    except audio.AudioError as e:
        raise HTTPException(status_code=503, detail=str(e))


# Station location -----------------------------------------------------------------

# Receivers that take the station location, and the unit to restart so it takes effect.
LOCATION_CONSUMERS = [{'name': 'ADS-B (readsb)', 'unit': 'readsb.service', 'service': 'adsb'}]


async def _apply_location() -> list[str]:
    """Restart running consumers so they pick up the new location. Returns their names."""
    applied = []
    async with _control_lock:
        for consumer in LOCATION_CONSUMERS:
            if await services.restart_if_active(consumer['unit'], service_id=consumer['service']):
                applied.append(consumer['name'])
    return applied


def _location_state() -> dict:
    return {'saved': location.load(), 'gps': gps.get().status(), 'consumers': [c['name'] for c in LOCATION_CONSUMERS]}


@app.get('/api/location', dependencies=[Depends(auth.require_auth)])
async def get_location():
    return _location_state()


@app.post('/api/location/request', dependencies=[Depends(auth.require_auth)])
async def location_request():
    """Where am I now: the GPS wakes and answers within 90 s, or the last known position comes back as not precise."""
    answer = await gps.get().request('Asked in the hub')
    return {**answer, **_location_state()}


@app.post('/api/location/live', dependencies=[Depends(auth.require_auth)])
def location_live(on: bool):
    """The live position (maps and the Overview): the GPS stays awake until turned off, or gives up without a
    first fix in 90 s. While a track records the GPS is awake anyway: turning live off does not stop it."""
    gps.get().set_live(on)
    return _location_state()


@app.post('/api/location/hold', dependencies=[Depends(auth.require_auth)])
def location_hold():
    """Keep the GPS awake for the next 30 s, like a map that follows (the Receiver's sensor decoder asks while it
    runs, so what it hears gets a place)."""
    gps.get().want()
    return {'ok': True}


@app.post('/api/location', dependencies=[Depends(auth.require_auth)])
async def set_location(body: LocationBody):
    """A position entered by hand (no GPS indoors): on the bus until the GPS gets a fix."""
    try:
        location.save(body.lat, body.lon, body.alt, 'manual')
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    applied = []
    if location.receiver_stale():
        location.write_receiver()
        applied = await _apply_location()
    return {**_location_state(), 'applied': applied}


class AppFiles(StaticFiles):
    """The built frontend. index.html is checked on every load (no-cache): it names the chunks, and a cached
    old copy asks for chunks a deploy has deleted. Chunks carry their hash in the name: kept a year."""

    async def get_response(self, path: str, scope):
        if path.startswith('assets/'):
            response = await self._packed(path, scope) or await super().get_response(path, scope)
            response.headers['Cache-Control'] = 'public, max-age=31536000, immutable'
        else:
            response = await super().get_response(path, scope)
            response.headers['Cache-Control'] = 'no-cache'
        return response

    async def _packed(self, path: str, scope):
        """The `.gz` the build put next to a script or a stylesheet (vite.config.ts), for a browser that takes
        gzip: the hub never compresses anything itself. The type is still the one of the file inside."""
        if not path.endswith(('.js', '.mjs', '.css')):
            return None
        accepted = Headers(scope=scope).get('accept-encoding', '')
        if 'gzip' not in accepted or not (Path(self.directory) / (path + '.gz')).is_file():
            return None
        response = await super().get_response(path + '.gz', scope)
        response.headers['Content-Encoding'] = 'gzip'
        response.headers['Vary'] = 'Accept-Encoding'
        return response


if config.STATIC_DIR.is_dir():
    if MAP_ASSETS.is_dir():
        # basemap fonts and sprites (public data, no login needed)
        app.mount('/map-assets', StaticFiles(directory=MAP_ASSETS), name='map-assets')
    app.mount('/', AppFiles(directory=config.STATIC_DIR, html=True), name='static')
