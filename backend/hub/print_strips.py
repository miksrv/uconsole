"""The presets as strips: how the figures gathered by the hub (print_data.py) are laid out on paper.

Runs in the print service. `build(kind, data)` returns the strip. A part without data is left out, never
printed empty (docs/PRINTING.md). English, like the interface; names from the mesh are printed as they are.
"""

import time

from .print_render import Strip, plain


def num(value) -> str:
    return f'{round(value):,}'.replace(',', ' ')


def size(value: float) -> str:
    for unit, step in (('GB', 1e9), ('MB', 1e6), ('kB', 1e3)):
        if value >= step:
            return f'{value / step:.1f} {unit}'
    return f'{round(value)} B'


def span(seconds: float) -> str:
    minutes = int(seconds // 60)
    if minutes >= 1440:
        return f'{minutes // 1440} d {minutes % 1440 // 60} h'
    return f'{minutes // 60} h {minutes % 60} min' if minutes >= 60 else f'{minutes} min'


def km(value: float) -> str:
    return f'{value:.1f} km' if value < 100 else f'{num(value)} km'


def stamp(when: float, day: bool = False) -> str:
    return time.strftime('%Y-%m-%d' if day else '%Y-%m-%d %H:%M', time.localtime(when))


def _head(subtitle: str, data: dict, hours: float | None = None) -> Strip:
    # the period is always told, at the top
    return Strip().title('uConsole Hub').subtitle(subtitle).period(f"{hours:g} h to {stamp(data['time'])}" if hours else stamp(data['time']))


def _foot(strip: Strip, data: dict) -> Strip:
    return strip.foot(f"{data['host']}, printed {stamp(data['time'], day=True)}")


def _table(strip: Strip, title: str, rows: list) -> Strip:
    """A section of label and value lines; a row without a value is left out, and the section with no rows at all."""
    rows = [(label, value) for label, value in rows if value]
    if rows:
        strip.head(title)
        for label, value in rows:
            strip.pair(label, plain(str(value)))
    return strip


def overall(data: dict) -> Strip:
    strip = _head('Statistics', data)
    storage = data.get('storage')
    checks = data.get('health')
    if data.get('uptime') or storage or checks:
        strip.head('System')
        if data.get('uptime'):
            strip.pair('Up', span(data['uptime']))
        load = data.get('load') or {}
        for label, key, top, unit in (('Processor', 'cpu', 100, '%'), ('Memory', 'memory', 100, '%'), ('Temperature', 'temperature', 85, '\u00b0C'),
                                      ('Battery', 'battery', 100, '%')):
            if load.get(key) is not None:
                strip.meter(label, load[key] / top, f'{load[key]:.0f} {unit}')
        if storage:
            used = storage['total'] - storage['free']
            strip.meter('Storage', used / storage['total'], f"{size(used)} of {size(storage['total'])}")
    if checks:
        # health is one line while all is well; what is not is named under it (the user, 2026-12-27: no section of its own)
        # a part that is off (Meshtastic stopped) is not a problem
        bad = [check for check in checks if check['state'] not in ('ok', 'off')]
        strip.pair('System health', 'NOT OK' if bad else 'OK', bold=bool(bad))
        for check in bad:
            strip.pair(check['label'], {'warn': 'look at it', 'fail': 'FAILS'}.get(check['state'], 'not known'), bold=True)
            if check.get('text'):
                strip.note(check['text'])
    if data.get('kept'):
        strip.head('Kept by the hub').lead(size(storage['hub']) if storage else '').bars([(name, n, size(n)) for name, n in data['kept']])
    counts = [(name, (data.get(key) or {}).get(field)) for name, key, field in (
        ('Mesh nodes', 'mesh', 'nodes'), ('Aircraft', 'adsb', 'aircraft'), ('Sensors', 'sensors', 'sensors'), ('Balloons', 'sondes', 'sondes'),
        ('Tracks', 'tracks', 'tracks'))]
    if sum(1 for _, n in counts if n) > 1:
        strip.head('Known to the hub').bars([(name, n, num(n)) for name, n in counts if n])
    # what the bars above do not say
    mesh, adsb, sondes, tracks = (data.get(key) or {} for key in ('mesh', 'adsb', 'sondes', 'tracks'))
    _table(strip, 'In figures', [
        ('Mesh messages', mesh.get('messages') and num(mesh['messages'])),
        ('Mesh packets kept', mesh.get('packets') and num(mesh['packets'])),
        ('ADS-B messages', adsb.get('messages') and num(adsb['messages'])),
        ('Farthest aircraft', adsb.get('farthest') and km(adsb['farthest'])),
        ('Highest balloon', sondes.get('highest') and f"{num(sondes['highest'])} m"),
        ('Way recorded', tracks.get('metres') and km(tracks['metres'] / 1000))])
    return _foot(strip, data)


def mesh(data: dict) -> Strip:
    strip = _head('Mesh', data, data['hours'])
    totals = data.get('totals') or {}
    if not totals.get('packets'):
        return _foot(strip.gap().lead('Nothing was received'), data)
    strip.head('Heard').lead(f"{num(totals['packets'])} packets, {num(totals['nodes'])} nodes")
    strip.pair('Heard directly', num(totals.get('direct') or 0)).pair('Through MQTT', num(totals.get('mqtt') or 0))
    if channel := data.get('channel'):
        strip.meter('Channel busy', channel['mean'] / 100, f"{channel['mean']:.1f} %, peak {channel['peak']:.1f} %")
    if data.get('columns'):
        strip.head('Packets by the hour').columns(data['columns'])
    if data.get('ports'):
        strip.head('Packets by kind').bars([(name, n, num(n)) for name, n in data['ports'][:8]])
    if data.get('hops'):
        strip.head('Hops away').bars([(str(hops), n, num(n)) for hops, n in data['hops']])
    direct, heard = data.get('farthestDirect'), data.get('farthestHeard')
    if direct or heard:
        strip.head('Farthest')
        if direct:
            strip.pair('Direct', km(direct['km']) + (f", SNR {direct['snr']:g} dB" if direct.get('snr') is not None else ''))
        if heard:
            strip.pair('Heard', km(heard['km']) + (f", {heard['hops']} hops" if heard.get('hops') is not None else ''))
    for title, rows in (('Most active', data.get('talkers')), ('Relays', data.get('relays'))):
        if rows:
            strip.head(title)
            for row in rows:
                strip.pair(plain(row['name']), num(row['packets']), clip=True)
    return _foot(strip, data)


def adsb(data: dict) -> Strip:
    strip = _head('ADS-B', data, data['hours'])
    day, ever = data.get('day'), data.get('allTime')
    if not day and not ever:
        return _foot(strip.gap().lead('No aircraft was received yet'), data)
    if day:
        strip.head('Heard').lead(f"{num(day['aircraft'])} aircraft, {num(day['sightings'])} sightings")
        for name, key in (('Messages', 'messages'), ('Positions', 'positions')):
            if day.get(key):
                strip.pair(name, num(day[key]))
        if day.get('max_dist'):
            strip.pair('Farthest', km(day['max_dist']))
        if data.get('military'):
            strip.pair('Military', num(data['military']))
        if data.get('emergencies'):
            strip.pair('Emergencies', num(data['emergencies']))
        if data.get('columns'):
            strip.head('Aircraft by the hour').columns(data['columns'])
        for title, rows, unit in (('Farthest', data.get('farthest'), km), ('Highest', data.get('highest'), lambda v: f'{num(v)} ft')):
            if rows:
                strip.head(title)
                for name, value in rows:
                    strip.pair(plain(name), unit(value), clip=True)
        if data.get('types'):
            strip.head('Types').bars([(name, n, num(n)) for name, n in data['types']])
        if data.get('operators'):
            strip.head('Operators')
            for name, n in data['operators']:
                strip.pair(plain(name), num(n), clip=True)
    else:
        strip.gap().lead('Nothing was received')
    if ever:
        strip.head(f"Since {stamp(ever['since'], day=True)}" if ever.get('since') else 'All time').pair('Aircraft', num(ever['aircraft']), 16, True)
        if ever.get('max_dist'):
            strip.pair('Farthest', km(ever['max_dist']))
    return _foot(strip, data)


def moment(when: float, near: float | None = None) -> str:
    """A time for a reader: the clock alone on the day of `near`, else with the day of the week and the date."""
    at = time.localtime(when)
    if near is not None and at[:3] == time.localtime(near)[:3]:
        return time.strftime('%H:%M', at)
    return time.strftime('%a %d %b, %H:%M', at)


def summary(data: dict) -> Strip:
    since, now, hours = data['since'], data['time'], data['hours']
    one_day = time.localtime(since)[:3] == time.localtime(now)[:3]
    strip = Strip().title('uConsole Hub').subtitle('Summary')
    strip.period(f"{time.strftime('%d %b %H:%M', time.localtime(since))} – {time.strftime('%d %b %Y %H:%M', time.localtime(now))}")
    if data.get('alerts'):
        strip.head('Weather alerts')
        for i, alert in enumerate(data['alerts']):
            strip.gap(8 if i else 0).lead(alert['title'])
            if alert.get('from') and alert.get('until'):
                strip.text(f"{moment(alert['from'])} – {moment(alert['until'], alert['from'])}")
            elif alert.get('until'):
                strip.text(f"until {moment(alert['until'])}")
            if alert.get('received'):
                strip.note(f"{alert['source'].capitalize()}, received {moment(alert['received'], now)}")
    quakes = data.get('quakes')
    if quakes and quakes['near']:
        from . import print_map     # the maps are loaded with the first strip that has one
        strip.head('Earthquakes nearby')
        strongest = max(quakes['near'], key=lambda q: q['mag'])
        # a long period: the ten strongest, in the order they came
        for quake in sorted(sorted(quakes['near'], key=lambda q: -q['mag'])[:10], key=lambda q: q['time']):
            clock = time.strftime('%H:%M' if hours <= 24 and one_day else '%d %b %H:%M', time.localtime(quake['time']))
            strip.pair(f"{clock}   M {quake['mag']:.1f}", f"{quake['km']:.0f} km from me", bold=quake is strongest)
        strip.note(f"{len(quakes['near'])} within {quakes['km']} km. In the whole state: {quakes['all']} (from M {quakes['least']:g})").gap(6)
        strip.picture(print_map.quake_map(quakes.get('me'), quakes['near'], quakes.get('land') or [], quakes.get('cities') or [])).gap(4)
    elif quakes and quakes['all']:
        strip.head('Earthquakes').text(f"None within {quakes['km']} km").note(f"In the whole state: {quakes['all']} (from M {quakes['least']:g})")
    if mesh := data.get('mesh'):
        strip.head('Mesh').lead(f"{num(mesh['packets'])} packets, {num(mesh['nodes'])} nodes")
        strip.text(f"New nodes: {num(mesh['new'])}, messages: {num(mesh['messages'])}").gap(6)
        strip.note(f"Packets a{'n hour' if mesh['by'] == 'hour' else ' day'}").columns([(label, n) for label, n in mesh['columns']])
        for text in mesh.get('texts') or []:
            if plain(text['text']):     # a message of emoji alone has nothing the paper can show
                strip.text(f"{moment(text['time'], now)}  {plain(text['from']) or text['id']}", 12, bold=True, gap=3).text(plain(text['text']), gap=5)
        if mesh['messages'] > len(mesh.get('texts') or []) and mesh.get('texts'):
            strip.note(f"and {num(mesh['messages'] - len(mesh['texts']))} more before these")
    received = [(name, row) for name, row in (('adsb', data.get('adsb')), ('sensors', data.get('sensors')), ('sondes', data.get('sondes'))) if row]
    if received:
        strip.head('Received')
        for name, row in received:
            if name == 'adsb':
                strip.pair('Aircraft', num(row['aircraft']) + (f", farthest {km(row['farthest'])}" if row.get('farthest') else ''))
            elif name == 'sensors':
                strip.pair('Sensors', f"{num(row['sensors'])}, {num(row['packets'])} packets")
            else:
                strip.pair('Weather balloons', num(row['sondes']) + (f", up to {num(row['highest'])} m" if row.get('highest') else ''))
    if system := data.get('system'):
        strip.head('System')
        if system['problems']:
            for problem in system['problems']:
                strip.lead(problem['label']).text(problem['text'])
        else:
            strip.lead('All is well')
        parts = [f"Battery {system['battery']} %" + (', on power' if system.get('charging') else '')] if system.get('battery') is not None else []
        if system.get('heat'):
            low, high = (round(v) for v in system['heat'])
            parts.append(f'inside {low} °C' if low == high else f'inside {low}–{high} °C')
        if parts:
            strip.text(', '.join(parts))
        if system.get('uptime'):
            strip.text(f"Up without a restart: {span(system['uptime'])}")
    return strip.gap(6).foot(f"Printed {stamp(now)}")


def track(data: dict) -> Strip:
    from . import print_map
    seconds = max(1.0, data['end'] - data['start'])
    start, end = time.localtime(data['start']), time.localtime(data['end'])
    strip = Strip().title(plain(data['name']), 30)
    strip.period(f"{time.strftime('%a %d %b %Y, %H:%M', start)} – {time.strftime('%H:%M' if start[:3] == end[:3] else '%a %d %b, %H:%M', end)}").gap(6)
    strip.picture(print_map.track_map(data.get('map'), data['line'], data.get('marks') or [])).gap(10)
    strip.figures([(km(data['km']), 'distance'), (span(seconds), 'time'),
                   (f"{data['km'] / seconds * 3600:.1f} km/h", 'average speed'), (num(data['points']), 'GPS points')]).rule()
    if data.get('profile'):
        strip.text('Altitude, m', bold=True, gap=0).note('by GPS, roughly').profile(data['profile'], 'km').rule()
    heard = data.get('heard')
    if heard and (heard['sensors'] or heard['bluetooth'] or heard['wifi']):
        strip.text('Found on the way', 16, bold=True, gap=4)
        if heard['sensors']:
            strip.pair('Sensors', num(heard['sensors']), bold=True)
            names = {'tpms': 'in car tyres', 'weather': 'weather', 'security': 'security', 'other': 'other'}
            for kind, n in heard['kinds']:
                strip.pair(f'     {names.get(kind, kind)}', num(n))
        if heard['bluetooth']:
            strip.pair('Bluetooth addresses', num(heard['bluetooth']), bold=True)
        if heard['wifi']:
            strip.pair('Wi-Fi networks', num(heard['wifi']), bold=True)
        strip.gap(4).rule()
    strip.text(f"uConsole Hub, track {data['id']}", 12, align='center')
    if data.get('map'):
        strip.text('Map: © OpenStreetMap', 10, align='center')
    return strip


def coords(at: list) -> str:
    return f'{at[0]:.5f}, {at[1]:.5f}'


def geo(at: list) -> str:
    """A link every phone opens in its own maps, tied to no map service."""
    return f'geo:{at[0]:.5f},{at[1]:.5f}'


def node(data: dict) -> Strip:
    from . import print_map
    name = plain(data.get('long_name') or '') or data['id']
    strip = Strip().title(name, 30)
    if plain(data.get('short_name') or ''):
        strip.subtitle(plain(data['short_name']))
    strip.period(' · '.join(p for p in (data['id'], data.get('hw')) if p))
    strip.head('Heard')
    if data.get('last_heard'):
        strip.lead(f"Last heard {stamp(data['last_heard'])}")
    if data.get('first_seen'):
        strip.pair('First seen', stamp(data['first_seen'], day=True))
    if data.get('hops') is not None:
        strip.pair('Hops away', 'heard directly' if data['hops'] == 0 else str(data['hops']))
    if data.get('direct_time') and data.get('hops'):
        strip.pair('Last heard directly', stamp(data['direct_time']))
    signal = ', '.join(p for p in (f"SNR {data['snr']:g} dB" if data.get('snr') is not None else '', f"RSSI {data['rssi']} dBm" if data.get('rssi') is not None else '') if p)
    if signal:
        strip.pair('Signal', signal)
    strip.pair('Packets', f"{num(data.get('packets') or 0)}, in 24 h {num(data.get('day') or 0)}")
    if data.get('via_mqtt'):
        strip.pair('Comes through', 'MQTT')
    about = [('Role', data.get('role')), ('Hardware', data.get('hw')),
             ('Battery', ('on power' if data['battery'] > 100 else f"{data['battery']} %") + (f", {data['voltage']:.2f} V" if data.get('voltage') else '')
              if data.get('battery') is not None else None),
             ('Up', span(data['uptime']) if data.get('uptime') else None),
             ('Channel busy', f"{data['channel_util']:.1f} %" if data.get('channel_util') is not None else None),
             ('Air time', f"{data['air_util']:.1f} %" if data.get('air_util') is not None else None),
             ('Temperature', f"{data['temperature']:.1f} °C" if data.get('temperature') is not None else None),
             ('Humidity', f"{data['humidity']:.0f} %" if data.get('humidity') is not None else None),
             ('Pressure', f"{data['pressure']:.0f} hPa" if data.get('pressure') is not None else None)]
    _table(strip, 'Node', about)
    if data.get('at'):
        strip.head('Position')
        if data.get('km') is not None:
            strip.pair('From me', km(data['km']), 16, True)
        strip.pair('Coordinates', coords(data['at']))
        if data.get('alt') is not None:
            strip.pair('Altitude', f"{num(data['alt'])} m")
        if data.get('pos_time'):
            strip.pair('Told', stamp(data['pos_time']))
        strip.gap(6).picture(print_map.spot_map(data.get('map'), *data['at'], wide_km=3.2))
        strip.qr(geo(data['at']), 'Its position: scan to open in the maps of a phone')
    return _foot(strip.gap(4), data)


def channel(data: dict) -> Strip:
    """To hang on a wall or hand over: the name, a code as wide as the paper and what to do with it, nothing else
    (the user, 2026-12-29)."""
    strip = Strip().title(plain(data['name']) or f"Channel {data['index']}", 34).gap(6)
    return strip.qr(data['url'], 'Scan with the Meshtastic app to add this channel', full=True)


def aircraft(data: dict) -> Strip:
    from . import print_map
    row, info = data['aircraft'], data.get('info') or {}
    calls = data.get('callsigns') or []
    name = (row.get('callsign') or '').strip() or (calls[0] if calls else '') or info.get('reg') or data['hex'].upper()
    strip = Strip().title(name, 34)
    if info.get('desc') or info.get('type'):
        strip.subtitle(info.get('desc') or info['type'], 22)
    strip.period(' · '.join(p for p in (data['hex'].upper(), data.get('country')) if p))
    about = [('Registration', info.get('reg')), ('Type', info.get('type')), ('Owner', info.get('owner')), ('Built', info.get('year')),
             ('Country', data.get('country')), ('Military', 'yes' if info.get('military') else None)]
    _table(strip, 'Aircraft', about)
    strip.head('Received').lead(f"Last seen {stamp(row['last_seen'])}").pair('First seen', stamp(row['first_seen'], day=True))
    strip.pair('Passes', num(row.get('sightings') or 0)).pair('Messages', num(row.get('messages') or 0))
    for label, key, unit in (('Farthest', 'max_dist', km), ('Nearest', 'min_dist', km), ('Highest', 'max_alt', lambda v: f'{num(v)} ft')):
        if row.get(key) is not None:
            strip.pair(label, unit(row[key]))
    if len(calls) > 1:
        strip.text('Callsigns: ' + ', '.join(calls))
    if data.get('passes'):
        strip.head('Passes')
        for seen in data['passes']:
            words = ', '.join(p for p in ((seen.get('callsign') or '').strip(), f"{num(seen['max_alt'])} ft" if seen.get('max_alt') is not None else '',
                                          km(seen['min_dist']) if seen.get('min_dist') is not None else '') if p)
            strip.pair(time.strftime('%d %b %H:%M', time.localtime(seen['start'])), words)
    if data.get('line'):
        strip.gap(6).note('The way of the last pass that was placed').picture(print_map.path_map(data.get('map'), data['line'], data.get('station')))
    return _foot(strip.gap(4), data)


UNITS = {'C': '°C', 'F': '°F', 'kPa': 'kPa', 'hPa': 'hPa', 'PSI': 'PSI', 'mm': 'mm', 'V': 'V', 'W': 'W', 'kWh': 'kWh', 'lux': 'lux', 'deg': '°'}
SENSOR_KINDS = {'tpms': 'Tyre pressure sensor', 'weather': 'Weather sensor', 'security': 'Security sensor', 'remote': 'Remote control',
                'meter': 'Meter', 'other': 'Sensor'}


def reading(name: str, value) -> tuple[str, str]:
    """('Temperature', '21.4 °C') of a field as rtl_433 names it ('temperature_C')."""
    words = name.split('_')
    unit = ''
    if name.endswith('_km_h'):
        words, unit = words[:-2], 'km/h'
    elif name.endswith('_m_s'):
        words, unit = words[:-2], 'm/s'
    elif len(words) > 1 and words[-1] in UNITS:
        unit, words = UNITS[words[-1]], words[:-1]
    elif name == 'humidity':
        unit = '%'
    text = f'{value:.1f}' if isinstance(value, float) and not value.is_integer() else f'{int(value)}'
    return ' '.join(words).capitalize(), f'{text} {unit}'.strip()


def sensor(data: dict) -> Strip:
    strip = Strip().title(plain(data.get('name') or '') or data['model'], 30)
    strip.subtitle(SENSOR_KINDS.get(data.get('kind') or 'other', 'Sensor'), 22)
    strip.period(' · '.join(p for p in (data['model'] if data.get('name') else '', f"id {data['ident']}" if data.get('ident') not in (None, '') else '',
                                              f"channel {data['channel']}" if data.get('channel') not in (None, '') else '') if p) or data['model'])
    strip.head('Heard').lead(f"Last heard {stamp(data['last'])}").pair('First heard', stamp(data['first'], day=True)).pair('Times heard', num(data.get('count') or 0))
    if data.get('freq'):
        strip.pair('Frequency', f"{data['freq'] / (1e6 if data['freq'] > 1e5 else 1):.3f} MHz")
    signal = ', '.join(p for p in (f"RSSI {data['rssi']:.0f} dB" if data.get('rssi') is not None else '', f"SNR {data['snr']:.0f} dB" if data.get('snr') is not None else '') if p)
    if signal:
        strip.pair('Signal', signal)
    if data.get('values'):
        strip.head('Last values')
        for name, value in data['values'].items():
            strip.pair(*reading(name, value), 16)
    if data.get('series'):
        label, last = reading(data['field'], data['series'][-1][1])
        strip.head(f'{label}, a day').note(f"from {stamp(data['seriesStart'])}; now {last}").profile(data['series'], 'h')
    if data.get('at'):
        strip.head('Place').pair('Coordinates', coords(data['at']))
        strip.note('where it was heard strongest' + (f", ±{data['accuracy']:.0f} m" if data.get('accuracy') is not None else ''))
    return _foot(strip.gap(4), data)


def point(data: dict) -> Strip:
    from . import print_map
    strip = Strip().title(plain(data['name']) or 'Point', 30).gap(6)
    strip.picture(print_map.spot_map(data.get('map'), *data['at'])).gap(8)
    strip.text(coords(data['at']), 20, bold=True, align='center')
    if data.get('address'):
        strip.text(plain(data['address']), 14, align='center')
    if data.get('note'):
        strip.gap(4).rule().text(plain(data['note']))
    strip.gap(4).rule().qr(geo(data['at']), 'Scan to open in the maps of a phone')
    strip.gap(4).rule().text(f"uConsole Hub, printed {stamp(data['time'], day=True)}", 12, align='center')
    if data.get('map'):
        strip.text('Map: © OpenStreetMap', 10, align='center')
    return strip


def sensors(data: dict) -> Strip:
    strip = _head('Sensors', data, data['hours'])
    if not data.get('total'):
        return _foot(strip.gap().lead('No sensor was heard yet'), data)
    if data.get('heard'):
        strip.head('Heard').lead(f"{num(data['heard'])} sensors, {num(data['packets'])} packets").pair('New', num(data['new']))
        if data.get('columns'):
            strip.head('Packets by the hour').columns(data['columns'])
        if data.get('kinds'):
            strip.head('Kinds').bars([(SENSOR_KINDS.get(kind, kind.capitalize()), n, num(n)) for kind, n in data['kinds']])
        if data.get('models'):
            strip.head('Models').bars([(plain(model), n, num(n)) for model, n in data['models']])
    else:
        strip.gap().lead('Nothing was received')
    strip.head('All time').pair('Sensors', num(data['total']), 16, True).pair('Placed on the map', num(data.get('placed') or 0))
    strip.pair('Packets kept', num(data.get('packetsKept') or 0))
    return _foot(strip, data)


PHASES = {'ascent': 'going up', 'descent': 'coming down', 'lost': 'not heard any more'}


def sonde(data: dict) -> Strip:
    from . import print_map
    strip = Strip().title(data['serial'], 32)
    if data.get('model'):
        strip.subtitle(data['model'], 22)
    strip.period(' \u00b7 '.join(p for p in (f"{data['freq'] / 1e6:.3f} MHz" if data.get('freq') else '', PHASES.get(data.get('phase'), '')) if p))
    strip.head('Heard').lead(f"Last heard {stamp(data['last'])}").pair('First heard', stamp(data['first']))
    strip.pair('Frames', num(data.get('frames') or 0))
    if data.get('site'):
        strip.text('Launched from ' + plain(data['site'].split(' (')[0]))
    if data.get('highest') is not None:
        strip.pair('Highest heard', f"{num(data['highest'])} m")
    if burst := data.get('burst'):
        strip.pair('Burst', f"{num(burst['alt'])} m, {time.strftime('%H:%M', time.localtime(burst['time']))}" + ('' if burst.get('heard') else ', worked out'))
    if data.get('farthest') is not None:
        strip.pair('Farthest', km(data['farthest'] / 1000))     # the hub tells metres
    if data.get('profile'):
        strip.head('Altitude, km').profile(data['profile'], 'min')
    forecast, last = data.get('forecast'), data.get('lastPlace')
    if data.get('line'):
        strip.head('Its way')
        strip.picture(print_map.path_map(data.get('map'), data['line'], data.get('station'), [forecast['lat'], forecast['lon']] if forecast else None, 'landing'))
    if forecast or last:
        strip.head('Where to look')
        if forecast:
            strip.lead(coords([forecast['lat'], forecast['lon']]))
            strip.text(f"The landing, worked out from its own drift: about {time.strftime('%H:%M', time.localtime(forecast['time']))}")
        if last:
            strip.pair('Last heard at', coords(last)).pair('at a height of', f'{num(last[2])} m' if last[2] is not None else 'not known')
        at = [forecast['lat'], forecast['lon']] if forecast else last[:2]
        strip.qr(geo(at), ('The landing' if forecast else 'The last place') + ': scan to open in the maps of a phone')
    return _foot(strip.gap(4), data)


def hazard(data: dict) -> Strip:
    if data['kind'] == 'quake':
        from . import print_map
        strip = Strip().title(f"Earthquake M {data['mag']:.1f}", 32).period(stamp(data['at']))
        if data.get('place'):
            strip.text(plain(data['place']), align='center')
        strip.head('What is known')
        if data.get('km') is not None:
            strip.pair('From me', km(data['km']), 16, True)
        if data.get('depth') is not None:
            strip.pair('Depth', f"{data['depth']:.0f} km")
        if data.get('felt'):
            strip.pair('Reports of people who felt it', num(data['felt']))
        if data.get('tsunami'):
            strip.lead('A tsunami message was issued')
        strip.pair('Coordinates', coords([data['lat'], data['lon']])).gap(6)
        strip.picture(print_map.quake_map(data.get('me'), [data], data.get('land') or [], data.get('cities') or []))
        return _foot(strip.gap(4).note('Source: USGS'), data)
    strip = Strip().title(plain(data['title']), 30)
    if data.get('from') and data.get('until'):
        strip.period(f"{moment(data['from'])} \u2013 {moment(data['until'], data['from'])}")
    elif data.get('until'):
        strip.period(f"until {moment(data['until'])}")
    if data.get('headline'):
        strip.gap(6).text(plain(data['headline']), 16, bold=True)
    if data.get('areas'):
        strip.head('Where').text(plain(data['areas']))
    if data.get('text'):
        strip.head('What')
        for part in data['text'].split('\n'):
            strip.text(plain(part), gap=2).gap(6)
    if data.get('what'):
        strip.head('What to do')
        for part in data['what'].split('\n'):
            strip.text(plain(part), gap=2).gap(6)
    strip.head('Source')
    if data['kind'] == 'radio':
        strip.text('Heard on the weather radio' + (f", {data['frequency']:.3f} MHz" if data.get('frequency') else ''))
        if data.get('received'):
            strip.pair('Received', stamp(data['received']))
    else:
        strip.text(plain(data.get('sender') or 'National Weather Service'))
        if data.get('sent'):
            strip.pair('Issued', stamp(data['sent']))
    return _foot(strip.gap(4), data)


def event(data: dict) -> Strip:
    """One event of the teletype: when and from where, what, and its words. Short: paper is spent on every one."""
    strip = Strip().gap(4)
    if data.get('missed'):
        strip.text(f"{num(data['missed'])} not printed before this", 12, align='center').gap(2)
    strip.text(f"{time.strftime('%d %b %H:%M', time.localtime(data['time']))}  \u00b7  {plain(data['source'])}", 12)
    strip.text(plain(data['title']) or '?', 20, bold=True)
    if plain(data.get('text') or ''):
        strip.text(plain(data['text']), 16)
    return strip.gap(4).rule()


KINDS = {'event': event, 'overall': overall, 'mesh': mesh, 'adsb': adsb, 'sensors': sensors, 'summary': summary, 'track': track,
         'node': node, 'channel': channel, 'aircraft': aircraft, 'sensor': sensor, 'point': point, 'sonde': sonde, 'hazard': hazard}


def build(kind: str, data: dict) -> Strip:
    return KINDS[kind](data)


def _selftest() -> None:
    head = {'host': 'uconsole', 'time': 1767268800.0}
    assert (num(1234567), size(1.5e9), span(90000), span(3700), km(16.25), km(239.06)) == ('1 234 567', '1.5 GB', '1 d 1 h', '1 h 1 min', '16.2 km', '239 km')
    empty = {**head, 'uptime': None, 'storage': None, 'mesh': None, 'adsb': None, 'sensors': None, 'sondes': None, 'tracks': None}
    full = {**head, 'uptime': 260000, 'storage': {'total': 125e9, 'free': 98e9, 'hub': 1.4e9},
            'mesh': {'nodes': 1204, 'messages': 3410, 'packets': 120345}, 'adsb': {'aircraft': 507, 'messages': 1234567, 'farthest': 73.53},
            'sensors': {'sensors': 272, 'packets': 9000}, 'sondes': {'sondes': 3, 'frames': 4100, 'highest': 31250.0},
            'tracks': {'tracks': 12, 'metres': 153200.0, 'points': 20000}}
    # a part without data takes no paper
    assert build('overall', empty).image().height < build('overall', full).image().height / 3, 'empty parts take paper'
    busy = {**head, 'hours': 24, 'totals': {'packets': 7358, 'nodes': 705, 'mqtt': 9, 'direct': 13},
            'ports': [['Positions', 2292], ['Node info', 1923]], 'hops': [[0, 13], [1, 675], [7, 413]],
            'talkers': [{'name': 'A node with a very long name \U0001F680 that does not fit the line', 'packets': 256}], 'relays': [],
            'farthestDirect': {'km': 16.25, 'snr': -14.2}, 'farthestHeard': {'km': 239.06, 'hops': 7}, 'channel': {'mean': 2.6, 'peak': 9.1}}
    quiet = {**head, 'hours': 24, 'totals': {'packets': 0, 'nodes': 0}}
    assert build('mesh', quiet).image().height < build('mesh', busy).image().height / 3
    nothing = {**head, 'hours': 24, 'day': None, 'allTime': None}
    past = {**nothing, 'allTime': {'aircraft': 507, 'since': 1766000000.0, 'max_dist': 73.53}}
    day = {**past, 'day': {'aircraft': 40, 'sightings': 55, 'messages': 90000, 'positions': 30000, 'max_dist': 61.2},
           'farthest': [['UAL123', 61.2]], 'highest': [['N123AB', 41000]], 'types': [['B738', 12], ['A320', 9]],
           'operators': [['United Airlines', 14]], 'military': 1, 'emergencies': 0}
    heights = [build('adsb', d).image().height for d in (nothing, past, day)]
    assert heights[0] < heights[1] < heights[2], heights
    night = {**head, 'hours': 24, 'since': head['time'] - 86400, 'alerts': [], 'quakes': None, 'mesh': None, 'adsb': None, 'sensors': None,
             'sondes': None, 'system': {'state': 'ok', 'problems': [], 'battery': 100, 'charging': True, 'heat': [27.2, 30.4], 'uptime': 250000}}
    busy_night = {**night, 'alerts': [{'title': 'High Wind Watch', 'from': head['time'] + 86400, 'until': head['time'] + 180000,
                                       'received': head['time'] - 3600, 'source': 'weather service'}],
                  'quakes': {'near': [{'time': head['time'] - 7200, 'mag': 2.4, 'km': 12.3, 'lat': 10.1, 'lon': 20.1, 'place': ''}], 'all': 31, 'km': 50,
                             'least': 1.5, 'me': [10.0, 20.0], 'land': [[[19.8, 9.8], [20.3, 9.8], [20.3, 10.4], [19.8, 10.4]]], 'cities': [['A town', 10.05, 19.95]]},
                  'mesh': {'packets': 2400, 'nodes': 310, 'new': 12, 'messages': 9, 'by': 'hour', 'columns': [[f'{h:02d}' if h % 3 == 0 else '', 90 + h] for h in range(24)],
                           'texts': [{'time': head['time'] - 600, 'id': '!0000abcd', 'from': 'ABCD', 'text': 'Good morning to everybody on the mesh \U0001F44B'}]},
                  'adsb': {'aircraft': 40, 'farthest': 61.2}, 'sensors': {'sensors': 31, 'packets': 800}, 'sondes': {'sondes': 1, 'highest': 31250.0}}
    heights = [build('summary', d).image().height for d in (night, busy_night)]
    assert 150 < heights[0] < 320 and heights[1] > heights[0] + 500, heights
    walk = {**head, 'id': 7, 'name': 'A walk', 'start': head['time'] - 4400, 'end': head['time'], 'km': 5.2, 'points': 50, 'map': None,
            'line': [[10.0 + i * 0.0004, 20.0 + i * 0.001] for i in range(50)], 'marks': [[10.008, 20.02, '1']], 'profile': [], 'heard': None}
    hills = {**walk, 'profile': [[i / 10, 40 + 30 * (i % 7)] for i in range(52)],
             'heard': {'sensors': 14, 'kinds': [['tpms', 9], ['weather', 5]], 'bluetooth': 212, 'wifi': 0}}
    heights = [build('track', d).image().height for d in (walk, hills)]
    assert 350 < heights[0] < heights[1] - 150, heights
    assert reading('temperature_C', 21.44) == ('Temperature', '21.4 \u00b0C') and reading('wind_avg_km_h', 12.0) == ('Wind avg', '12 km/h')
    assert reading('humidity', 40) == ('Humidity', '40 %') and geo([10.0, -20.5]) == 'geo:10.00000,-20.50000'
    plane = {**head, 'hex': 'a1b2c3', 'country': 'United States', 'callsigns': ['UAL123', 'UAL456'], 'info': {'reg': 'N123AB', 'type': 'B738', 'desc': 'Boeing 737-800', 'owner': 'An airline', 'year': 2015},
             'aircraft': {'callsign': 'UAL123', 'first_seen': head['time'] - 9e5, 'last_seen': head['time'], 'sightings': 4, 'messages': 5200, 'max_dist': 61.2, 'min_dist': 3.4, 'max_alt': 36000},
             'passes': [{'start': head['time'] - 600, 'end': head['time'], 'callsign': 'UAL123', 'max_alt': 36000, 'min_dist': 3.4, 'max_dist': 61.2}],
             'line': walk['line'], 'station': [10.01, 20.0], 'map': None}
    bare = {**plane, 'info': None, 'callsigns': [], 'passes': [], 'line': [], 'station': None, 'aircraft': {**plane['aircraft'], 'callsign': None}}
    heights = [build('aircraft', d).image().height for d in (bare, plane)]
    assert 200 < heights[0] < heights[1] - 300, heights
    weather = {**head, 'id': 3, 'model': 'Acurite-Tower', 'ident': '1234', 'channel': 'A', 'first': head['time'] - 9e5, 'last': head['time'], 'count': 800, 'freq': 433.92,
               'rssi': -8.2, 'snr': 21.0, 'name': 'Garden', 'kind': 'weather', 'values': {'temperature_C': 12.3, 'humidity': 81}, 'field': 'temperature_C',
               'series': [[i / 4, 10 + i % 5] for i in range(96)], 'seriesStart': head['time'] - 86400, 'at': [10.0, 20.0], 'accuracy': 12.0}
    assert build('sensor', {**weather, 'series': [], 'values': {}, 'at': None}).image().height < build('sensor', weather).image().height - 200
    far = {**head, 'id': '!0000abcd', 'long_name': 'A node on a hill', 'short_name': 'HILL', 'hw': 'HELTEC_V3', 'role': 'ROUTER', 'last_heard': head['time'], 'hops': 2,
           'snr': -7.5, 'rssi': -110, 'packets': 400, 'day': 31, 'battery': 101, 'voltage': 4.1, 'at': None, 'km': None, 'map': None}
    spot = {**head, 'id': 5, 'name': 'A spring', 'note': 'Good water, a bench.', 'address': '1 Example Road, A town', 'at': [10.0, 20.0], 'map': None}
    try:
        assert 400 < build('channel', {**head, 'index': 1, 'name': 'Friends \U0001F680', 'url': 'https://meshtastic.org/e/?add=true#' + 'A' * 70}).image().height < 600
        assert build('node', far).image().height < build('node', {**far, 'at': [10.0, 20.0], 'km': 12.3, 'alt': 310}).image().height - 300
        assert build('point', spot).image().height > 450
    except ImportError:
        assert build('node', far).image().height > 250     # no qrcode package here: the cards with a code are checked on the device
    graphic = {**full, 'kept': [['Maps and places', 9e8], ['Mesh', 2e8]], 'load': {'cpu': 12.0, 'memory': 41.0, 'temperature': 48.2, 'battery': 87},
               'health': [{'label': 'SD card', 'state': 'ok', 'text': ''}, {'label': 'Clock', 'state': 'warn', 'text': 'Not set from the network'}]}
    assert build('overall', graphic).image().height > build('overall', full).image().height + 250
    heard = {**head, 'hours': 24, 'total': 272, 'heard': 31, 'new': 4, 'packets': 800, 'packetsKept': 9000, 'placed': 120,
             'kinds': [['tpms', 20], ['weather', 11]], 'models': [['Acurite-Tower', 5]], 'columns': [['00' if h % 3 == 0 else '', h * 3] for h in range(24)]}
    heights = [build('sensors', d).image().height for d in ({**heard, 'total': 0}, {**heard, 'heard': 0}, heard)]
    assert heights[0] < heights[1] < heights[2] - 200, heights
    warning = {**head, 'kind': 'alert', 'title': 'High Wind Warning', 'headline': 'Strong wind tonight', 'text': 'Winds of 60 km/h.\nTrees may fall.',
               'what': 'Stay away from trees.', 'areas': 'A county; another county', 'sender': 'NWS An office', 'from': head['time'], 'until': head['time'] + 9e4, 'sent': head['time']}
    radio = {**head, 'kind': 'radio', 'title': 'Flood Warning', 'areas': 'A county', 'from': None, 'until': head['time'] + 3600, 'received': head['time'], 'frequency': 162.55}
    shake = {**head, 'kind': 'quake', 'mag': 3.4, 'place': '5 km N of A town', 'at': head['time'] - 5000, 'depth': 8.2, 'felt': 120, 'tsunami': False, 'lat': 10.1, 'lon': 20.1, 'km': 12.0,
             'me': [10.0, 20.0], 'land': [], 'cities': []}
    heights = [build('hazard', d).image().height for d in (radio, warning, shake)]
    assert heights[0] < heights[1] and heights[2] > 400, heights
    balloon = {**head, 'id': 3, 'serial': 'X1234567', 'model': 'Vaisala RS41', 'freq': 404000000, 'first': head['time'] - 6000, 'last': head['time'], 'frames': 4100,
               'highest': 31250.0, 'phase': 'lost', 'site': 'A launch site', 'farthest': 152000.0, 'lastPlace': [10.02, 20.05, 1500.0], 'line': walk['line'],
               'profile': [[i, (i if i < 60 else 120 - i) / 2] for i in range(100)], 'burst': {'alt': 31300, 'time': head['time'] - 2000, 'heard': True},
               'forecast': None, 'station': [10.0, 20.0], 'map': None}
    try:
        tall = build('sonde', {**balloon, 'forecast': {'lat': 10.03, 'lon': 20.06, 'time': head['time'] + 600, 'falling': True}}).image().height
    except ImportError:
        tall = build('sonde', {**balloon, 'lastPlace': None}).image().height
    assert tall > 700, tall
    short = build('event', {'time': head['time'], 'source': 'Mesh, LongFast', 'title': 'A node', 'text': 'hello', 'missed': 0}).image().height
    long = build('event', {'time': head['time'], 'source': 'Weather radio', 'title': 'Flood Warning', 'text': 'word ' * 60, 'missed': 3}).image().height
    assert 60 < short < 120 < long, (short, long)
    print('print_strips: ok')


if __name__ == '__main__':
    _selftest()
