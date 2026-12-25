"""Service registry (services.toml) and systemd control."""

import asyncio
import time
import tomllib
from dataclasses import dataclass
from pathlib import Path

from . import cache, config, journal, proc
from .config import RUN_DIR, STATE_DIR  # RUN_DIR is cleared on reboot, kept across hub restarts
from .state import read_json, write_json

SYSTEMCTL = '/usr/bin/systemctl'
ACTIONS = ('start', 'stop', 'restart')
# one start / stop at a time, whoever asks (the Overview, the SDR wrapper, ADS-B settings)
control_lock = asyncio.Lock()


@dataclass(frozen=True)
class Service:
    id: str
    name: str
    units: tuple[str, ...]
    url: str | None = None
    uses: tuple[str, ...] = ()
    first_boot: bool = False
    restore: bool = True
    fallback: bool = False
    hidden: bool = False
    # false: no row in the desktop widget (the web console); the pages show the service as any other
    widget: bool = True

    @property
    def armed_flag(self) -> Path:
        """A fallback service holds its resource only while armed (a Start). Restored at boot from services-wanted.json."""
        return RUN_DIR / f'{self.id}.armed'


# What runs after a reboot: every Start and Stop is remembered here, the hub restores it once per boot.
WANTED_FILE = STATE_DIR / 'services-wanted.json'
RESTORED_FLAG = RUN_DIR / 'services.restored'


def wanted() -> dict[str, bool]:
    data = read_json(WANTED_FILE)
    return data if isinstance(data, dict) else {}


def _remember(changes: dict[str, bool]) -> None:
    data = wanted()
    data.update(changes)
    write_json(WANTED_FILE, data)


class ResourceBusy(RuntimeError):
    pass


class SystemctlError(RuntimeError):
    pass


def load_services() -> dict[str, Service]:
    with open(config.SERVICES_FILE, 'rb') as f:
        raw = tomllib.load(f)
    services = {}
    for item in raw.get('service', []):
        item['units'] = tuple(item['units'])
        item['uses'] = tuple(item.get('uses', ()))
        service = Service(**item)
        services[service.id] = service
    return services


def all_units(services: dict[str, Service]) -> list[str]:
    return sorted({unit for s in services.values() for unit in s.units})


async def _systemctl(*args: str, timeout: float = 90) -> str:
    try:
        code, out, err = await proc.run(SYSTEMCTL, '--no-ask-password', *args, timeout=timeout)
    except TimeoutError:
        raise SystemctlError(f'systemctl {" ".join(args)} timed out')
    finally:
        if args[0] != 'show':
            cache.drop('units')  # something was started or stopped
    if code != 0:
        raise SystemctlError(err.strip() or f'systemctl {" ".join(args)} failed')
    return out


async def unit_states(units: list[str]) -> dict[str, dict]:
    """ActiveState / SubState / UnitFileState for each unit, in one systemctl call."""
    out = await _systemctl('show', '--property=ActiveState,SubState,UnitFileState', *units)
    states = {}
    # `show` prints one block per unit, in argument order
    for unit, block in zip(units, out.strip().split('\n\n')):
        props = dict(line.split('=', 1) for line in block.splitlines() if '=' in line)
        states[unit] = {
            'active': props.get('ActiveState', 'unknown'),
            'sub': props.get('SubState', ''),
            'enabled': props.get('UnitFileState', ''),
        }
    return states


# systemd keeps a control group for a unit only while it has processes
CGROUPS = Path('/sys/fs/cgroup/system.slice')
SETTLED = ('active', 'inactive', 'failed')
_alive: frozenset[str] | None = None
_settled = False


async def states(services: dict[str, Service]) -> dict[str, dict]:
    """The state of every unit, shared by all who ask. `systemctl show` makes systemd load and drop each
    stopped unit (measured with one open tab asking every 5 s: 2.6 % of a core in systemd, 0.9 % in D-Bus),
    so it runs once a minute, and at once when a unit got or lost its processes (a look at /sys, no process)
    or the hub itself started or stopped something. While a unit is on its way up or down: every 4 s."""
    global _alive, _settled
    units = all_units(services)
    alive = frozenset(u for u in units if (CGROUPS / u).is_dir())
    if alive != _alive:
        _alive = alive
        cache.drop('units')
    watched = _settled and CGROUPS.is_dir()
    found = await cache.cached('units', 60 if watched else 4, lambda: unit_states(units))
    _settled = all(u['active'] in SETTLED for u in found.values())
    return found


def in_use(service: Service, states: dict[str, dict]) -> bool:
    """The service holds its hardware now. One that failed does not, though it is not `stopped`."""
    return any(states[u]['active'] not in ('inactive', 'failed') for u in service.units)


def overall_state(unit_info: list[dict]) -> str:
    active = [u['active'] for u in unit_info]
    if any(a == 'failed' for a in active):
        return 'failed'
    if any(a in ('activating', 'reloading') for a in active):
        return 'starting'
    if any(a == 'deactivating' for a in active):
        return 'stopping'
    if all(a == 'active' for a in active):
        return 'running'
    if all(a == 'inactive' for a in active):
        return 'stopped'
    return 'partial'


# Desktop apps (SDR++, SDRangel...) take a resource through deploy/uconsole-sdr-run, which calls the hub.
# The holder is kept with the wrapper's pid, so a crashed wrapper does not block the resource forever.
# In RAM: after a power cut the pid may belong to something else.
HOLDERS_FILE = RUN_DIR / 'holders.json'


def holders() -> dict[str, dict]:
    """resource -> {app, pid, since}, only for live processes."""
    data = read_json(HOLDERS_FILE)
    if not isinstance(data, dict):
        return {}
    return {res: h for res, h in data.items() if Path(f'/proc/{h["pid"]}').exists()}


def _save_holders(data: dict) -> None:
    write_json(HOLDERS_FILE, data)


async def claim(services: dict[str, Service], resource: str, app: str, pid: int) -> list[str]:
    """Free a resource for a desktop app: stop hub services that use it. Returns stopped ids."""
    states = await unit_states(all_units(services))
    stopped = []
    for s in services.values():
        if resource in s.uses and overall_state([states[u] for u in s.units]) != 'stopped':
            await _systemctl('stop', *reversed(s.units))
            stopped.append(s.id)
    data = holders()
    data[resource] = {'app': app, 'pid': pid, 'since': time.time(), 'stopped': stopped}
    _save_holders(data)
    return stopped


async def release(services: dict[str, Service], resource: str, pid: int) -> None:
    data = holders()
    holder = data.get(resource)
    if holder and holder['pid'] != pid:
        return  # someone else holds it now
    data.pop(resource, None)
    _save_holders(data)
    # the dongle goes back to the service the desktop app pushed off (if it is still wanted), else to an armed fallback
    remembered = wanted()
    for service_id in (holder or {}).get('stopped', []):
        s = services.get(service_id)
        if s and not s.fallback and remembered.get(s.id):
            await _systemctl('start', *s.units)
            return
    for s in services.values():
        if s.fallback and resource in s.uses and s.armed_flag.exists():
            await _systemctl('start', *s.units)


async def describe(services: dict[str, Service], host: str) -> list[dict]:
    found = await states(services)
    held = holders()
    wanted_now = wanted()
    from . import health  # (health imports this module)
    dongle = health.dongle_problem()
    result = []
    for s in services.values():
        units = [{'name': u, **found[u]} for u in s.units]
        result.append({
            'id': s.id,
            'name': s.name,
            'url': s.url.replace('{host}', host) if s.url else None,
            'uses': list(s.uses),
            # runs again after a reboot
            'restores': s.restore and wanted_now.get(s.id, s.first_boot),
            'restore': s.restore,
            'fallback': s.fallback,
            'hidden': s.hidden,
            'widget': s.widget,
            'disabled': s.fallback and not s.armed_flag.exists(),
            'state': overall_state(units),
            'units': units,
            'blockedBy': next((held[r]['app'] for r in s.uses if r in held), None),
            # its hardware does not work (the SDR dongle is gone or wedged): the pages say so instead of "off, Start"
            'problem': dongle if 'rtlsdr' in s.uses else None,
        })
    return result


async def control(services: dict[str, Service], service_id: str, action: str) -> list[str]:
    """Run an action. Returns ids of services stopped to free shared hardware."""
    service = services[service_id]
    stopped = []
    if action in ('start', 'restart'):
        held = holders()
        busy = [held[r]['app'] for r in service.uses if r in held]
        if busy:
            raise ResourceBusy(f'The SDR dongle is in use by {busy[0]} on the desktop. Close it first.')
    if service.fallback:
        # manual Start arms it (it then comes back after other users of its hardware), Stop disarms it.
        # After the check above: a refused Start must not leave it armed, or it would start by itself
        # when the desktop app lets the dongle go.
        if action == 'stop':
            service.armed_flag.unlink(missing_ok=True)
        else:
            service.armed_flag.touch()
    if action in ('start', 'restart') and service.uses:
        states = await unit_states(all_units(services))
        for other in services.values():
            if other.id == service.id or not set(other.uses) & set(service.uses):
                continue
            if overall_state([states[u] for u in other.units]) != 'stopped':
                await _systemctl('stop', *other.units)
                stopped.append(other.id)
    if action == 'stop':
        # stop in reverse order: UI/web first, then the hardware owner
        await _systemctl('stop', *reversed(service.units))
        await _resume_fallbacks(services, service)
    else:
        try:
            await _systemctl(action, *service.units)
        except SystemctlError:
            # it did not start, but the others are already off the hardware: remembered as such, and an
            # armed fallback (NOAA) gets the dongle back instead of staying paused for nothing
            _remember({other: False for other in stopped if not services[other].fallback})
            await _resume_fallbacks(services, service)
            raise
    # what runs after a reboot: this one as asked, the ones it pushed off the hardware stay off;
    # a paused fallback (NOAA) stays armed, so it is still wanted
    _remember({service_id: action != 'stop',
               **{other: False for other in stopped if not services[other].fallback}})
    return stopped


async def restore(services: dict[str, Service], log) -> None:
    """Once per boot: start what was running before the reboot (or the power-off at low battery)."""
    if RESTORED_FLAG.exists():
        return  # the hub restarted (a deploy), not the device
    RESTORED_FLAG.touch()
    remembered = wanted()
    states = await unit_states(all_units(services))
    if not WANTED_FILE.exists():
        # nothing remembered yet: what runs now (the device was set up before this), else the first-boot defaults
        remembered = {s.id: s.first_boot or overall_state([states[u] for u in s.units]) == 'running'
                      for s in services.values() if s.restore}
        write_json(WANTED_FILE, remembered)
    taken: set[str] = set()
    # the others first: an armed fallback (NOAA) waits for the hardware they leave free
    for s in sorted(services.values(), key=lambda s: s.fallback):
        if not (s.restore and remembered.get(s.id)):
            continue
        if s.fallback:
            s.armed_flag.touch()  # armed again; paused if the hardware is taken
        if taken & set(s.uses):
            continue
        taken |= set(s.uses)
        if overall_state([states[u] for u in s.units]) == 'running':
            continue
        try:
            await _systemctl('start', *s.units)
            log.info('restored %s after the reboot', s.name)
            journal.service_action(s.id, s.name, 'start', 'It ran before the reboot.')
        except SystemctlError as e:
            log.warning('could not restore %s: %s', s.name, e)
            journal.add('services', 'alert', f'{s.name} did not start after the reboot', str(e), journal.service_link(s.id))
    cache.drop('units')


# Restarts and pauses the hub does on its own (new settings, a channel scan). They mark the service as
# touched by the hub, so the journal's watcher does not report "stopped by itself". Callers hold control_lock.

async def restart_if_active(*units: str, service_id: str | None = None) -> bool:
    """Restart units so they pick up new settings, only if they all run. True if restarted."""
    states = await unit_states(list(units))
    if not all(states[u]['active'] == 'active' for u in units):
        return False
    if service_id:
        journal.controlled(service_id)
    await _systemctl('restart', *units)
    return True


async def pause(service: Service) -> bool:
    """Stop a running service for a moment (its hardware is needed). True if it ran: then resume() it."""
    states = await unit_states(list(service.units))
    if overall_state([states[u] for u in service.units]) != 'running':
        return False
    journal.controlled(service.id, hold=120)
    await _systemctl('stop', *reversed(service.units))
    return True


async def resume(service: Service) -> None:
    journal.controlled(service.id)
    await _systemctl('start', *service.units)


async def reconcile(services: dict[str, Service]) -> None:
    """An armed fallback (NOAA) that waits though nobody has its hardware any more gets it back: the service
    that pushed it off died by itself, or a desktop app was killed and never said it was done. Called once a
    minute under the control lock."""
    found = await states(services)
    held = holders()
    for s in services.values():
        if not (s.fallback and s.armed_flag.exists()) or any(r in held for r in s.uses):
            continue
        if overall_state([found[u] for u in s.units]) != 'stopped':
            continue
        rivals = [o for o in services.values() if o.id != s.id and set(o.uses) & set(s.uses)]
        if not any(in_use(o, found) for o in rivals):
            await resume(s)


async def _resume_fallbacks(services: dict[str, Service], freed_by: Service) -> None:
    """Hand freed hardware back to an armed fallback service (e.g. NOAA after ADS-B)."""
    if any(r in holders() for r in freed_by.uses):
        return  # a desktop app has it
    for other in services.values():
        if (other.fallback and other.id != freed_by.id and set(other.uses) & set(freed_by.uses)
                and other.armed_flag.exists()):
            await _systemctl('start', *other.units)
