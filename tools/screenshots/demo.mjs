// The demo hub's answers: invented people, sensors, aircraft and messages around San Francisco.
// Nothing here comes from a real device: screenshots in the README must never show anyone's place, chats or nodes.
import { readFileSync } from 'node:fs'

export const now = Math.floor(Date.now() / 1000)
export const STATION = { lat: 37.7544, lon: -122.4477 }
const MIN = 60
const HOUR = 3600

let seed = 7
const rnd = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646
const between = (a, b) => a + rnd() * (b - a)
const round = (v, n = 1) => Number(v.toFixed(n))
const rad = Math.PI / 180

const distance = (a, b) => {
    const h = Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lon - a.lon) * rad) / 2) ** 2
    return 12742000 * Math.asin(Math.sqrt(h))
}
const bearing = (a, b) => {
    const y = Math.sin((b.lon - a.lon) * rad) * Math.cos(b.lat * rad)
    const x = Math.cos(a.lat * rad) * Math.sin(b.lat * rad) - Math.sin(a.lat * rad) * Math.cos(b.lat * rad) * Math.cos((b.lon - a.lon) * rad)
    return (Math.atan2(y, x) / rad + 360) % 360
}

const station = { ...STATION, alt: 270, source: 'gps', time: now - 40, accuracy: 4, mode: '3D' }
const fix = {
    ...STATION,
    alt: 270,
    speed: 0,
    track: null,
    climb: 0,
    accuracy: 4,
    eph: 4,
    epv: 7,
    mode: 3,
    time: now,
    satellites: { visible: 21, used: 15 }
}

// services ------------------------------------------------------------------------------------------

const service = (id, name, state, uses = [], extra = {}) => ({
    id,
    name,
    url: `/#/${id === 'meshtastic' ? 'mesh' : id === 'ollama' ? 'ai' : id}`,
    uses,
    restores: state === 'running',
    restore: true,
    fallback: false,
    hidden: false,
    widget: true,
    disabled: false,
    blockedBy: null,
    problem: null,
    state,
    units: [{ name: `uconsole-${id}.service`, active: state === 'running' ? 'active' : 'inactive', sub: state === 'running' ? 'running' : 'dead', enabled: 'static' }],
    ...extra
})

/** `dongle`: which service has the SDR dongle in this picture */
const services = (dongle) => [
    service('meshtastic', 'Mesh', 'running', ['lora']),
    ...[
        ['noaa', 'NOAA'],
        ['adsb', 'ADS-B'],
        ['sdr', 'SDR'],
        ['sensors', 'Sensors'],
        ['sondes', 'Sondes']
    ].map(([id, name]) => service(id, name, id === dongle ? 'running' : 'stopped', ['rtlsdr'])),
    service('ollama', 'Local AI', 'running'),
    service('console', 'Web console', 'stopped', [], { restore: false, widget: false })
]

// system --------------------------------------------------------------------------------------------

const metrics = () => {
    const n = 181
    const t = Array.from({ length: n }, (_, i) => now - (n - 1 - i) * 20)
    const wave = (base, amp, noise, period = 40) => t.map((_, i) => round(base + amp * Math.sin(i / period) + between(-noise, noise), 2))
    const battery = t.map((_, i) => round(84 - i * 0.035, 1))
    return {
        range: '1h',
        step: 20,
        seconds: 3600,
        t,
        cpu: wave(16, 5, 5, 22).map((v, i) => (i % 47 === 0 ? v + 22 : v)),
        memory: wave(27, 1, 0.2, 60),
        temperature: wave(46, 2, 0.4, 50),
        watts: wave(-5.2, 0.4, 0.35),
        battery,
        chip: battery.map((v) => Math.round(v + 3)),
        voltage: t.map((_, i) => round(3.98 - i * 0.0005, 3)),
        rx: wave(9000, 3000, 5000).map((v) => Math.max(400, v)),
        tx: wave(14000, 6000, 9000).map((v) => Math.max(400, v))
    }
}

const journal = [
    [3, 'mesh', 'notice', 'Night Heron replied to you in Bay Mesh', 'Copy, see you at the ferry building.', '#/mesh/chats/ch:0'],
    [18, 'track', 'info', 'Track started', 'Morning ride, with Bluetooth and sensors.', '#/map/tracks'],
    [41, 'adsb', 'info', 'New farthest aircraft: 312 km', 'Heard at 38 000 ft.', '#/adsb/stats'],
    [77, 'noaa', 'info', 'Required Weekly Test', '162.400 MHz, received clearly.', '#/noaa'],
    [125, 'sondes', 'info', 'Weather balloon burst at 31.4 km', 'It comes down in about 40 minutes.', '#/sondes/flight/12'],
    [190, 'power', 'info', 'Charger disconnected', '97 % / 4.12 V.', '#/power'],
    [260, 'hazards', 'notice', 'Earthquake M 3.1, 24 km away', 'Depth 8 km.', '#/map']
].map(([min, source, level, title, text, link], i) => ({ id: 900 - i, time: now - min * MIN, source, level, title, text, link }))

// mesh ----------------------------------------------------------------------------------------------

const NODES = [
    ['Fog Station', 'FOGS', 37.7544, -122.4477, 0, 'ROUTER_LATE'],
    ['Night Heron', 'HERN', 37.7955, -122.3937, 1, 'CLIENT'],
    ['Twin Peaks Relay', 'TWPK', 37.7515, -122.4486, 0, 'ROUTER'],
    ['Marin Headlands', 'MARN', 37.8309, -122.5245, 0, 'ROUTER'],
    ['Angel Island', 'ANGL', 37.8609, -122.4326, 1, 'REPEATER'],
    ['Presidio Bike', 'PBIK', 37.7989, -122.4662, 0, 'TRACKER'],
    ['Sutro Tower', 'SUTR', 37.7552, -122.4528, 0, 'ROUTER'],
    ['Dolores', 'DOLO', 37.7596, -122.4269, 0, 'CLIENT'],
    ['Ocean Beach', 'OCBH', 37.7594, -122.5107, 1, 'SENSOR'],
    ['Pier 39 Sea Lion', 'SEAL', 37.8087, -122.4098, 1, 'CLIENT'],
    ['Bernal Hill', 'BERN', 37.743, -122.4147, 0, 'CLIENT'],
    ['Yerba Buena', 'YRBA', 37.8235, -122.3707, 2, 'CLIENT'],
    ['Radio Ridge', 'RRDG', 37.6873, -122.4347, 0, 'ROUTER'],
    ['Oakland Hills', 'OAKH', 37.8116, -122.1806, 1, 'ROUTER'],
    ['Berkeley Marina', 'BKMR', 37.8644, -122.3147, 2, 'CLIENT'],
    ['Alcatraz Light', 'ALCZ', 37.8267, -122.423, 1, 'SENSOR'],
    ['Lands End', 'LEND', 37.7878, -122.5056, 1, 'CLIENT'],
    ['Mission Bay', 'MBAY', 37.7706, -122.3893, 1, 'CLIENT'],
    ['Mount Davidson', 'MTDV', 37.7383, -122.4546, 0, 'ROUTER'],
    ['Sausalito Dock', 'SAUS', 37.8591, -122.4853, 2, 'CLIENT']
]
const nodeId = (i) => `!de${(0x10a0c0 + i * 0x1f3d).toString(16).padStart(6, '0')}`
const nodes = NODES.map(([long_name, short_name, lat, lon, hops, role], i) => {
    const sensor = role === 'SENSOR' || i === 3
    return {
        id: nodeId(i),
        num: 0xde10a0c0 + i * 0x1f3d,
        long_name,
        short_name,
        hw: ['STATION_G2', 'HELTEC_V3', 'RAK4631', 'T_ECHO', 'TBEAM'][i % 5],
        role,
        first_seen: now - 40 * 24 * HOUR,
        last_heard: i ? now - Math.round(between(10, 2400)) : now,
        direct_time: hops === 0 && i ? now - Math.round(between(20, 1500)) : null,
        snr: i ? round(hops ? between(-14, 0) : between(-4, 11), 2) : null,
        rssi: i ? Math.round(between(-118, -72)) : null,
        hops,
        via_mqtt: 0,
        lat,
        lon,
        alt: Math.round(between(5, 280)),
        pos_time: now - Math.round(between(60, 3000)),
        battery: role === 'ROUTER' ? 101 : Math.round(between(42, 98)),
        voltage: round(between(3.7, 4.15), 2),
        channel_util: round(between(6, 19), 1),
        air_util: round(between(0.4, 3), 2),
        uptime: Math.round(between(4, 400)) * HOUR,
        temperature: sensor ? round(between(10, 15)) : null,
        humidity: sensor ? Math.round(between(70, 88)) : null,
        pressure: sensor ? round(between(1014, 1018)) : null,
        env_time: sensor ? now - 300 : null,
        has_key: 1,
        favorite: i === 1 || i === 5 ? 1 : 0,
        ignored: 0,
        packets: Math.round(between(20, 900)),
        last_port: ['TELEMETRY_APP', 'POSITION_APP', 'NODEINFO_APP', 'TEXT_MESSAGE_APP'][i % 4],
        pos_precision: 32
    }
})
const me = { id: nodeId(0), num: nodes[0].num, longName: 'Fog Station', shortName: 'FOGS' }
const mePosition = { ...STATION, alt: 270, source: 'hub' }

const link = (a, b, kind, snr) => ({
    src: nodeId(a),
    dst: nodeId(b),
    kind,
    count: Math.round(between(8, 240)),
    snr,
    snrMin: snr - 4,
    snrMax: snr + 3,
    rssi: Math.round(between(-112, -76)),
    last: now - Math.round(between(20, 3000)),
    first: now - 20 * HOUR
})
const links = [
    ...[2, 3, 5, 6, 7, 10, 12, 18].map((i) => link(i, 0, 'direct', round(between(-6, 10), 1))),
    link(1, 2, 'relay', 4),
    link(4, 3, 'relay', 1.5),
    link(8, 6, 'relay', 3),
    link(9, 2, 'path', 2),
    link(11, 2, 'path', -5),
    link(13, 12, 'path', -7),
    link(14, 13, 'path', 1),
    link(15, 3, 'path', 5),
    link(16, 3, 'relay', 0),
    link(17, 10, 'relay', 6),
    link(19, 3, 'path', 4)
]

const channel = (index, name, extra = {}) => ({
    index,
    name,
    rawName: name,
    primary: index === 0,
    key: index === 0 ? 'default' : 'custom',
    psk: '',
    uplink: false,
    downlink: false,
    precision: index === 0 ? 13 : 32,
    url: 'https://meshtastic.org/e/#demo',
    ...extra
})
const channels = [channel(0, 'Bay Mesh'), channel(1, 'Trail Crew'), channel(2, 'Family')]

let messageId = 100
const message = (conversation, min, node, text, extra = {}) => ({
    id: ++messageId,
    packetId: 70000 + messageId,
    time: now - min * MIN,
    direction: node === 0 ? 'out' : 'in',
    from: nodeId(node),
    fromName: NODES[node][0],
    fromShort: NODES[node][1],
    to: '^all',
    channel: conversation === 'ch:1' ? 1 : 0,
    conversation,
    text,
    snr: node ? round(between(-6, 9), 1) : null,
    rssi: node ? Math.round(between(-110, -76)) : null,
    hops: NODES[node][4],
    viaMqtt: false,
    status: node === 0 ? 'relayed' : null,
    read: true,
    replyId: null,
    reactions: [],
    reply: null,
    ...extra
})
const reaction = (emoji, node) => ({ emoji, from: nodeId(node), mine: node === 0, name: NODES[node][0] })
const messages = {
    'ch:1': [
        message('ch:1', 74, 3, 'Fog is lifting on the headlands. Clear view of the bridge now.', { reactions: [reaction('👍', 5), reaction('🌁', 1)] }),
        message('ch:1', 66, 5, 'Rolling out from the Ferry Building at 10. Anyone for the bridge loop?'),
        message('ch:1', 61, 0, 'In. Route is on the map: 8.7 km, 73 m of climbing.', { reactions: [reaction('🚲', 5)] }),
        message('ch:1', 48, 1, 'No cell signal at Lands End, but the mesh works fine from here.'),
        message('ch:1', 33, 8, 'Ocean Beach: 12.4 °C, 81 %, wind picking up from the west.'),
        message('ch:1', 21, 0, 'Weather radio says small craft advisory until 9 PM.', { status: 'relayed' }),
        message('ch:1', 3, 1, 'Copy, see you at the ferry building.')
    ]
}
messages['ch:1'][6].reply = { id: messages['ch:1'][1].id, from: 'Presidio Bike', text: messages['ch:1'][1].text }
messages['ch:1'][6].replyId = messages['ch:1'][1].packetId
const conversation = (id, title, kind, last, unread = 0) => ({
    id,
    title,
    kind,
    unread,
    mentions: 0,
    firstUnread: null,
    muted: false,
    lastTime: last.time,
    last
})
const conversations = [
    conversation('ch:1', 'Trail Crew', 'channel', messages['ch:1'][6]),
    conversation('ch:0', 'Bay Mesh', 'channel', message('ch:0', 9, 12, 'Good morning from Radio Ridge!'), 2),
    conversation(nodeId(1), 'Night Heron', 'dm', message(nodeId(1), 52, 1, 'Battery at 80 %, good for the day.')),
    conversation(nodeId(5), 'Presidio Bike', 'dm', message(nodeId(5), 95, 0, 'Position received, you are 3.1 km away.')),
    conversation('ch:2', 'Family', 'channel', message('ch:2', 300, 7, 'Home by six.'))
]

// aircraft ------------------------------------------------------------------------------------------

const AIRCRAFT = [
    ['UAL1482', 'B39M', 'BOEING 737 MAX 9', 'United Airlines', 37.69, -122.27, 4200, 215, 298, -900, 'A3'],
    ['SWA2207', 'B738', 'BOEING 737-800', 'Southwest Airlines', 37.88, -122.19, 9800, 310, 135, 1700, 'A3'],
    ['DAL389', 'A321', 'AIRBUS A-321', 'Delta Air Lines', 37.6, -122.52, 6900, 270, 262, 2100, 'A3'],
    ['ASA1021', 'B739', 'BOEING 737-900', 'Alaska Airlines', 37.98, -122.48, 12800, 335, 176, -1200, 'A3'],
    ['BAW61A', 'A388', 'AIRBUS A-380-800', 'British Airways', 38.02, -122.12, 14500, 360, 228, -1500, 'A5'],
    ['SKW5530', 'E75L', 'EMBRAER ERJ-170-200', 'SkyWest Airlines', 37.52, -122.05, 5600, 240, 305, -800, 'A3'],
    ['FDX1130', 'B763', 'BOEING 767-300', 'FedEx', 37.83, -121.98, 11200, 320, 262, -700, 'A5'],
    ['JBU616', 'A320', 'AIRBUS A-320', 'JetBlue', 37.72, -122.66, 17600, 402, 78, 1900, 'A3'],
    ['UAL872', 'B77W', 'BOEING 777-300ER', 'United Airlines', 37.78, -122.93, 31000, 488, 285, 600, 'A5'],
    ['N58DEM', 'C172', 'CESSNA 172 Skyhawk', null, 37.84, -122.53, 1400, 98, 22, 0, 'A1'],
    ['N71DEM', 'R44', 'ROBINSON R-44', null, 37.806, -122.43, 900, 72, 94, 0, 'A7'],
    ['AAL2391', 'A21N', 'AIRBUS A-321neo', 'American Airlines', 37.44, -122.33, 15400, 372, 340, -1100, 'A3']
]
const adsbLive = () => {
    const trails = {}
    const aircraft = AIRCRAFT.map(([flight, type, desc, owner, lat, lon, alt, gs, track, vrate, category], i) => {
        const hex = `dem${(i + 16).toString(16)}0`.slice(0, 6)
        const steps = 46
        trails[hex] = Array.from({ length: steps }, (_, s) => {
            const back = (steps - 1 - s) * 7
            const turn = track - (back / 320) * (i % 2 ? 42 : -30)
            const d = (gs * 0.5144 * back) / 111320
            return [lon - (Math.sin(turn * rad) * d) / Math.cos(lat * rad), lat - Math.cos(turn * rad) * d, Math.max(300, alt - (vrate * back) / 60), 0]
        })
        const at = { lat, lon }
        return {
            hex,
            flight,
            reg: flight.startsWith('N') ? flight : null,
            type,
            desc,
            owner,
            military: false,
            interesting: false,
            category,
            source: 'adsb',
            alt,
            ground: false,
            altGeom: alt + 150,
            gs,
            ias: null,
            tas: null,
            mach: null,
            track,
            heading: track,
            vrate,
            squawk: String(2000 + i * 111),
            emergency: null,
            navAlt: null,
            navHeading: null,
            navQnh: 1016,
            wind: null,
            oat: null,
            version: 2,
            seen: 0.4,
            seenPos: 0.6,
            posAt: Date.now() / 1000,
            rssi: round(between(-24, -6)),
            messages: Math.round(between(300, 5200)),
            country: { name: 'United States', code: 'US' },
            lat,
            lon,
            dist: round(distance(STATION, at) / 1000),
            dir: Math.round(bearing(STATION, at))
        }
    })
    return { now: Date.now() / 1000, station: STATION, aircraft, trails, rate: 412, daemon: true, online: false }
}

// sensors -------------------------------------------------------------------------------------------

const sensor = (id, model, ident, kind, name, values, freq, agoMin, count) => ({
    id,
    model,
    ident,
    channel: null,
    protocol: 40,
    first: now - 6 * 24 * HOUR,
    last: now - Math.round(agoMin * MIN),
    count,
    freq,
    rssi: round(between(-14, -2)),
    snr: round(between(9, 26)),
    name,
    values,
    event: { model, id: ident, ...values },
    kind,
    places: Math.round(between(0, 9))
})
const sensors = [
    sensor(1, 'Acurite-5n1', '2114', 'weather', 'Roof station', { temperature_C: 12.6, humidity: 82, wind_avg_km_h: 14.2, wind_dir_deg: 270, rain_mm: 3.4, battery_ok: 1 }, 433.92, 0.3, 8412),
    sensor(2, 'LaCrosse-TX141THBv2', '87', 'weather', 'Greenhouse', { temperature_C: 21.3, humidity: 64, battery_ok: 1 }, 433.94, 0.8, 5120),
    sensor(3, 'Oregon-THGR122N', '194', 'weather', null, { temperature_C: 11.9, humidity: 85, battery_ok: 1 }, 433.91, 1.6, 2304),
    sensor(4, 'Honeywell-Security', '512044', 'security', 'Garage door', { state: 1, battery_ok: 1 }, 344.98, 4, 311),
    sensor(5, 'Toyota', 'fd20a1', 'tpms', null, { pressure_kPa: 228, temperature_C: 19 }, 315.02, 6, 14),
    sensor(6, 'Schrader', '1c44b0', 'tpms', null, { pressure_kPa: 241, temperature_C: 23 }, 315.01, 9, 6),
    sensor(7, 'Ambientweather-F007TH', '33', 'weather', 'Basement', { temperature_C: 17.2, humidity: 58, battery_ok: 0 }, 433.92, 2.4, 3977),
    sensor(8, 'Ford', '7e0193', 'tpms', null, { pressure_kPa: 234, temperature_C: 21 }, 314.98, 12, 9),
    sensor(9, 'Fineoffset-WH51', '0c51f2', 'other', 'Tomatoes', { moisture: 41, battery_ok: 1 }, 433.93, 3.1, 1870),
    sensor(10, 'Generic-Remote', '4821', 'remote', null, { cmd: 7 }, 433.88, 31, 42)
]
const kinds = Object.fromEntries(['tpms', 'weather', 'security', 'remote', 'meter', 'other'].map((k) => [k, sensors.filter((s) => s.kind === k).length]))

// sondes --------------------------------------------------------------------------------------------

const SITE = {
    id: '72493',
    name: 'Oakland (United States)',
    lat: 37.7448,
    lon: -122.2235,
    alt: 3,
    models: ['RS41'],
    frequencies: [404000000],
    hours: [0, 12],
    burst: 31000,
    ascent: 5,
    descent: 6,
    dist: 19800,
    bearing: 92
}
const sondeFlight = () => {
    const start = now - 112 * MIN
    const time = []
    const lat = []
    const lon = []
    const alt = []
    const burstAt = 105 * MIN - 8 * MIN
    let y = SITE.lat
    let x = SITE.lon
    for (let s = 0; s <= 110 * MIN; s += 30) {
        const h = s < burstAt ? 50 + s * 5.35 : 50 + burstAt * 5.35 - (s - burstAt) * 27 + (s - burstAt) ** 2 * 0.0095
        const wind = 4 + 26 * Math.exp(-(((h - 11500) / 5200) ** 2))
        const dir = (78 + 22 * Math.sin(h / 9000)) * rad
        y += (Math.cos(dir) * wind * 30) / 111320
        x += (Math.sin(dir) * wind * 30) / 111320 / Math.cos(y * rad)
        time.push(start + s)
        lat.push(round(y, 5))
        lon.push(round(x, 5))
        alt.push(Math.round(h))
    }
    const top = Math.max(...alt)
    const topAt = alt.indexOf(top)
    const dist = lat.map((v, i) => Math.round(distance(STATION, { lat: v, lon: lon[i] })))
    const temp = alt.map((h) => round((h < 11500 ? 13 - h * 0.0062 : -58 + (h - 11500) * 0.0009) + between(-0.4, 0.4)))
    const velV = alt.map((h, i) => round(i ? (h - alt[i - 1]) / 30 + between(-0.4, 0.4) : 5.2))
    const n = alt.length - 1
    const flight = {
        id: 12,
        serial: 'V1234567',
        type: 'RS41',
        subtype: 'RS41-SG',
        model: 'RS41-SG',
        freq: 404000000,
        first: time[0],
        last: now - 2,
        frames: 6480,
        maxAlt: top,
        maxAltTime: time[topAt],
        firstPlace: { lat: lat[0], lon: lon[0], alt: alt[0] },
        lastPlace: { lat: lat[n], lon: lon[n], alt: alt[n] },
        phase: 'descent',
        site: SITE
    }
    const forecast = { lat: lat[n] + 0.045, lon: lon[n] + 0.16, alt: 40, time: now + 21 * MIN, from: now - 2, falling: true, burst: top, rate: 6.1 }
    const seen = { dist: dist[n], bearing: round(bearing(STATION, { lat: lat[n], lon: lon[n] })), elevation: round(Math.atan2(alt[n], dist[n]) / rad), snr: 14.2, level: -31 }
    const detail = {
        ...flight,
        forecast,
        seen,
        farthest: { dist: dist[n], alt: alt[n], elevation: seen.elevation, time: now - 2 },
        burst: { alt: top, time: time[topAt], heard: true },
        samples: [],
        series: {
            time,
            lat,
            lon,
            alt,
            temp,
            humidity: alt.map((h) => round(Math.max(2, 82 * Math.exp(-h / 6500) + between(-3, 3)))),
            pressure: alt.map((h) => round(1016 * Math.exp(-h / 7400))),
            vel_h: alt.map((h) => round(4 + 26 * Math.exp(-(((h - 11500) / 5200) ** 2)) + between(-0.6, 0.6))),
            heading: alt.map((h) => Math.round(78 + 22 * Math.sin(h / 9000))),
            vel_v: velV,
            snr: alt.map((_, i) => round(19 - i * 0.02 + between(-1.6, 1.6))),
            level: alt.map((_, i) => round(-24 - i * 0.03 + between(-1.2, 1.2))),
            dist,
            bearing: lat.map((v, i) => Math.round(bearing(STATION, { lat: v, lon: lon[i] }))),
            elevation: alt.map((h, i) => round(Math.atan2(h, dist[i]) / rad)),
            batt: alt.map((_, i) => round(3 - i * 0.0012, 2)),
            sats: alt.map(() => Math.round(between(8, 12)))
        }
    }
    const path = lat.map((v, i) => [lon[i], v, alt[i]])
    return { flight, detail, path, inAir: { ...flight, lat: lat[n], lon: lon[n], alt: alt[n], velH: 9.2, heading: 84, velV: velV[n], temp: temp[n], humidity: 4, path, forecast } }
}
const sonde = sondeFlight()

// map -----------------------------------------------------------------------------------------------

const route = JSON.parse(readFileSync(new URL('route.json', import.meta.url), 'utf8'))
const place = (id, name, lon, lat, icon, color, address, note = '') => ({
    type: 'Feature',
    id,
    geometry: { type: 'Point', coordinates: [lon, lat] },
    properties: { id, kind: 'point', name, note, color, icon, address, route: null, created: now - id * 24 * HOUR, updated: now - id * 24 * HOUR }
})
const places = [
    place(1, 'Ferry Building', -122.3937, 37.7955, 'building', '#cf222e', '1 Ferry Building, San Francisco, CA'),
    place(2, 'Coit Tower', -122.4058, 37.8024, 'star', '#8250df', '1 Telegraph Hill Blvd, San Francisco, CA'),
    place(3, 'Lands End lookout', -122.5056, 37.7878, 'mountain', '#1a7f37', '680 Point Lobos Ave, San Francisco, CA'),
    place(4, 'Water refill', -122.4483, 37.8021, 'droplet', '#0969da', 'Marina Blvd, San Francisco, CA')
]
const COMPUTED = { ...route, id: 41, created: now - 3 * MIN, outside: false }

const satellites = Array.from({ length: 21 }, (_, i) => {
    const gnssid = i < 9 ? 0 : i < 16 ? 6 : 3
    return { PRN: i + 1, svid: i + 1, gnssid, el: Math.round(between(8, 84)), az: Math.round((i * 137.5) % 360), ss: i < 15 ? Math.round(between(24, 45)) : Math.round(between(0, 17)), used: i < 15 }
})

const gps = {
    state: 'following',
    heldBy: [],
    live: { on: true, since: now - 900, gotFix: true, failed: null },
    recording: false,
    connected: true,
    mode: '3D',
    fix,
    searching: null,
    lastRequest: null,
    error: null
}

const FM = { nfm: { bw: 12500, min: 5000, max: 30000 }, am: { bw: 8000, min: 4000, max: 20000 }, usb: { bw: 2800, min: 1000, max: 6000 }, lsb: { bw: 2800, min: 1000, max: 6000 }, wfm: { bw: 200000, min: 100000, max: 240000 } }
/** What the receiver says of itself; the waterfall rows are made in the page (shoot.mjs) */
export const sdrState = {
    center: 162_475_000,
    rate: 1_024_000,
    freq: 162_400_000,
    mode: 'nfm',
    bw: 12500,
    squelch: -70,
    gain: null,
    bookmarks: [
        { id: 1, name: 'Weather radio', freq: 162_400_000, mode: 'nfm', bw: 12500 },
        { id: 2, name: 'Marine 16', freq: 156_800_000, mode: 'nfm', bw: 12500 },
        { id: 3, name: 'Air emergency', freq: 121_500_000, mode: 'am', bw: 8000 },
        { id: 4, name: '2 m calling', freq: 146_520_000, mode: 'nfm', bw: 12500 }
    ],
    seq: 1,
    streaming: true,
    error: null,
    load: { cpu: 31, samples: 100 },
    recording: null,
    scan: null,
    decode: null,
    modes: FM,
    rates: [256000, 1024000, 2048000, 2400000],
    bins: 1024,
    audioRate: 32000,
    dbFloor: -130,
    dbStep: 0.5,
    minFreq: 24_000_000,
    maxFreq: 1_766_000_000,
    maxGain: 49.6,
    listeners: 1
}

const alertsStatus = (watching) => ({
    watching,
    frequency: 162.4,
    scan: { time: now - 5 * HOUR, channels: [162.4, 162.425, 162.45, 162.475, 162.5, 162.525, 162.55].map((frequency, i) => ({ frequency, snr: [31, 12, 4, 6, 9, 3, 18][i] })) },
    unread: 0,
    unreadTests: 0,
    fresh: [],
    active: [],
    lastHeader: { time: now - 77 * MIN, raw: 'ZCZC-WXR-RWT-006075+0030-KMTR/NWS-' },
    lastTest: { name: 'Required Weekly Test', time: now - 77 * MIN },
    startedAt: now - 9 * HOUR,
    reception: watching ? { state: 'clear', quality: 0.9, rms: 0.2 } : null,
    listeners: 0,
    total: 14
})

const none = { type: 'FeatureCollection', features: [] }
const GB = 1024 ** 3

/** The answer to a GET, or undefined: the caller says 404 and prints the path, so a new page's needs show at once. */
export const answer = (path, query, { dongle, route: withRoute }) => {
    const get = {
        '/api/me': () => ({ ok: true, local: true, session: true }),
        '/api/about': () => ({ hostname: 'uconsole', model: 'Raspberry Pi Compute Module 4', os: 'Debian GNU/Linux 12', kernel: '6.12', python: '3.11', cores: 4, hubStarted: now - 9 * HOUR, storage: { total: 119 * GB, free: 88 * GB, hub: GB, items: [] } }),
        '/api/system': () => ({
            hostname: 'uconsole',
            time: now,
            uptime: 2 * 24 * HOUR + 3 * HOUR,
            load: [0.6, 0.5, 0.4],
            cpu: 14,
            cores: 4,
            temperature: 46.2,
            throttled: [],
            memory: { total: 8 * GB, available: 5.8 * GB },
            disk: { total: 119 * GB, free: 88 * GB },
            battery: { percent: 78, status: 'Discharging', voltage: 3.89, current: -1.32, acOnline: false },
            network: { interfaces: [{ name: 'wlan0', up: true, addresses: ['192.168.4.20'] }], wifi: { ssid: 'field-kit', signal: -58 }, rx: 9200, tx: 14800 }
        }),
        '/api/services': () => services(dongle),
        '/api/metrics': metrics,
        '/api/maps': undefined, // the stored maps are the hub's own: shoot.mjs asks it for the list
        '/api/map/live': () => ({
            gps: { connected: true, mode: 3, fix, error: null, recording: null },
            station,
            nodes: nodes.map(({ id, long_name, short_name, lat, lon, alt, last_heard, hops, snr, via_mqtt, role, temperature, humidity, pressure, env_time }) => ({ id, long_name, short_name, lat, lon, alt, last_heard, hops, snr, via_mqtt, role, temperature, humidity, pressure, env_time })),
            aircraft: [],
            sondes: []
        }),
        '/api/route': () => ({ active: withRoute ? COMPUTED : null, job: null, history: [] }),
        '/api/features': () => ({ type: 'FeatureCollection', features: places }),
        '/api/tracks': () => [],
        '/api/tracks/current': () => null,
        '/api/health': () => ({
            state: 'ok',
            checks: [
                ['power', 'Power supply', 'Steady', '#/power'],
                ['sd', 'SD card', 'No file system errors', null],
                ['clock', 'Clock', 'Synced', null],
                ['lora', 'LoRa radio', 'Node connected', '#/mesh'],
                ['sdr', 'SDR dongle', 'Receiving', '#/sdr'],
                ['gps', 'GPS receiver', '15 satellites used', '#/gps'],
                ['shutdown', 'Last shutdown', 'Clean', '#/journal/system']
            ].map(([id, label, text, link]) => ({ id, label, state: 'ok', text, link }))
        }),
        '/api/journal': () => ({ rows: journal, total: journal.length }),
        '/api/journal/status': () => ({ seen: 900, last: 900, seenAt: now, warnings: 0, alerts: 0, new: {} }),
        '/api/journal/news': () => ({ last: 900, events: [], passingLast: 0 }),
        '/api/hazards/status': () => ({
            settings: { online: true, quakeMagnitude: 3, quakeKm: 100, fireKm: 50 },
            reason: null,
            state: 'CA',
            counties: true,
            sources: Object.fromEntries(['nws', 'quakes', 'fires'].map((k) => [k, { time: now - 120, count: 0, error: null }])),
            near: [],
            news: [],
            now
        }),
        '/api/hazards/map': () => ({ alerts: none, quakes: none, fires: none, perimeters: none, times: { nws: now, quakes: now, fires: now }, counties: true }),
        '/api/alerts': () => ({ status: alertsStatus(dongle === 'noaa'), alerts: [] }),
        '/api/alerts/status': () => alertsStatus(dongle === 'noaa'),
        '/api/sdr/recordings': () => [],
        '/api/llm/models': () => [{ name: 'gemma3:1b', size: 815e6 }],
        '/api/power': () => ({
            battery: { percent: 78, chipPercent: 81, status: 'Discharging', acOnline: false, voltage: 3.89, current: -1.32, watts: -5.1, wattsAverage: -5.2, energyWh: 19.3, capacityWh: 24.8, hoursLeft: 3.6, hoursToFull: null, warning: false, warnPercent: 15, shutdownPercent: 5, warnVolts: 3.55, shutdownVolts: 3.42, shuttingDown: false },
            saver: { on: false, governor: 'ondemand', bluetooth: true, screen: true, screenOffAfter: 5, lockAfter: 0 }
        }),
        '/api/hotspot': () => ({ available: true, on: false, ssid: 'uconsole', password: 'demo-password', address: null, clients: 0 }),
        '/api/display': () => ({ on: true, brightness: 5, max: 9, idleMinutes: 5, lockMinutes: 0 }),
        '/api/audio': () => ({ volume: 0.7, muted: false }),
        '/api/location': () => ({ saved: station, gps, consumers: ['ADS-B (readsb)'] }),
        '/api/bluetooth/mine': () => ({ devices: [], suggested: [], lastTrack: null, rule: { meters: 500, scans: 5, share: 0.8, tracks: 2 } }),
        '/api/gps/debug': () => ({
            now,
            connected: true,
            connectedAt: now - 900,
            error: null,
            device: { path: '/dev/ttyS0', driver: 'NMEA0183', bps: 9600, cycle: 1 },
            tpv: { mode: 3, time: new Date(now * 1000).toISOString(), lat: fix.lat, lon: fix.lon, alt: 270, altMSL: 270, altHAE: 238, speed: 0, track: 0, climb: 0, eph: 4, epv: 7, eps: 0.4, ept: 0.005, epx: 2.8, epy: 3.1, received: now },
            sky: { hdop: 0.8, vdop: 1.2, pdop: 1.4, tdop: 0.7, gdop: 1.6, nSat: 21, uSat: 15, satellites, received: now },
            sentences: {},
            lastNmea: now,
            seq: 0,
            lines: [],
            recording: false
        }),
        '/api/adsb/status': () => ({ daemon: dongle === 'adsb', feed: true, rate: 412, heartbeat: now, readsb: true, aircraft: AIRCRAFT.length, positions: AIRCRAFT.length, receiver: { gain: 40.2, signal: -14, noise: -31, peak: -2, strong: 1, rate: 412, withPos: 12, withoutPos: 3, maxDistance: 312 }, emergencies: [], station: true }),
        '/api/adsb/live': adsbLive,
        '/api/adsb/coverage': () => ({ bands: [] }),
        '/api/adsb/airports': undefined, // public data: shoot.mjs asks the hub
        '/api/adsb/settings': () => ({ settings: { gain: 'auto', ppm: 0, keepDays: 90, online: false }, gains: [], data: {}, download: null, packetsHours: 3 }),
        '/api/sensors/status': () => ({ now, live: true, status: { since: now - 5 * HOUR, frequencies: [433920000, 315000000], hop: 60, freq: 433920000, tuned: now - 20, packets: 1284, last: now - 18, heartbeat: now, error: null }, devices: sensors.length, recent: 7, hour: 9, session: 10, latest: { id: 1, model: 'Acurite-5n1', name: 'Roof station', last: now - 18 } }),
        '/api/sensors/devices-page': () => ({ rows: [...sensors].sort((a, b) => b.last - a.last), total: sensors.length, kinds }),
        '/api/sensors/settings': () => ({ settings: { frequencies: [433920000, 315000000], hop: 60, keepDays: 90 }, presets: [], minFreq: 24e6, maxFreq: 1766e6 }),
        '/api/sondes/status': () => ({ now, live: true, status: { since: now - 3 * HOUR, frequencies: [404000000], scan: false, gain: 40, mode: 'track', freq: 404000000, frames: 6480, last: now - 1, sonde: { serial: 'V1234567', type: 'RS41', freq: 404000000, lat: sonde.inAir.lat, lon: sonde.inAir.lon, alt: sonde.inAir.alt, vel_v: sonde.inAir.velV, frame: 6480 }, level: -31, noise: -45, peaks: [], swept: null, detected: null, heartbeat: now, error: null }, flights: 12, air: 1, frames: 71200, latest: sonde.flight }),
        '/api/sondes/flights-page': () => ({ rows: [sonde.flight], total: 1 }),
        '/api/sondes/flights/12': () => sonde.detail,
        '/api/sondes/air': () => ({ station, sondes: [sonde.inAir] }),
        '/api/sondes/paths': () => [],
        '/api/sondes/settings': () => ({ settings: { frequencies: [404000000], scan: false, gain: 40, keepSamples: false }, minFreq: 400e6, maxFreq: 406e6, maxFrequencies: 5, sites: [SITE], located: true, sitesTotal: 800, sitesUpdated: now }),
        '/api/sondes/samples': () => [],
        '/api/mesh/status': () => ({ daemon: true, connected: true, me, channels, unread: 2, unreadAll: 2, last: messages['ch:1'][6], attention: null, requests: [] }),
        '/api/mesh/conversations': () => conversations,
        '/api/mesh/senders': () => [],
        '/api/mesh/messages': () => messages[query.get('conversation')] ?? [],
        '/api/mesh/nodes': () => ({ nodes, me: mePosition }),
        '/api/mesh/nodes-page': () => ({ nodes, total: nodes.length, all: nodes.length, me: mePosition }),
        '/api/mesh/graph': () => ({ hours: 24, me: me.id, mePosition, meShare: null, links, nodes }),
        '/api/mesh/packets': () => []
    }[path]
    return get?.()
}
