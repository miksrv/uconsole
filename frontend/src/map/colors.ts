/**
 * Map paint colours. Kept apart from the layers so that pages outside the maps can use them without loading MapLibre.
 */

/** One colour per kind of thing, far enough apart to tell at a glance on a light, dark or photo map. */
export const COLORS = {
    gps: '#2563eb',
    station: '#d29922',
    node: '#2da44e',
    aircraft: '#0891b2',
    // weather balloons (Sondes): the sonde, its path and its landing forecast
    sonde: '#7a9a01',
    trackLive: '#f0883e',
    track: '#a371f7',
    point: '#e5534b',
    route: '#db2777',
    area: '#8b5e34',
    coverage: '#6e7781',
    draft: '#0969da',
    // the active route (hub/routing.py): thick, on a white edge on every basemap
    navigation: '#4f46e5',
    // hazards (pages/map/Hazards.tsx). The areas of alerts carry their meaning: red for a warning due now, amber for
    // an advisory or a watch, gray for a radio test. An earthquake's colour is its age (hour, day, week).
    hazardAlert: '#dc2626',
    hazardNotice: '#d97706',
    hazardTest: '#6e7781',
    quake: '#be123c',
    quakeDay: '#ea580c',
    quakeWeek: '#78716c',
    fire: '#f97316'
}

/**
 * Colour by height (map/terrain.tsx), metres: lowland green to brown to snow. Under the sea level nothing,
 * so the basemap's own water stays. Drawn half transparent over the map.
 */
export const TERRAIN_COLORS: [number, string][] = [
    [-1, 'rgba(0,0,0,0)'],
    [0, '#4f8f4a'],
    [200, '#8fb35c'],
    [500, '#d6c66f'],
    [1000, '#c98f55'],
    [2000, '#94644a'],
    [3000, '#cfc6bd'],
    [4500, '#ffffff']
]

/** What a point, route or area is drawn with until it is given its own colour. */
export const KIND_COLOR: Record<'point' | 'route' | 'area', string> = { point: COLORS.point, route: COLORS.route, area: COLORS.area }

/** Colours a point, route or area can be given: two full rows of ten (`.swatches`). */
export const FEATURE_COLORS = [
    '#991b1b',
    '#e5534b',
    '#f0883e',
    '#d4a72c',
    '#facc15',
    '#84cc16',
    '#2da44e',
    '#166534',
    '#0f9d8a',
    '#0891b2',
    '#38bdf8',
    '#2563eb',
    '#1e3a8a',
    '#7c3aed',
    '#c084fc',
    '#f9a8d4',
    '#db2777',
    '#8b5e34',
    '#6e7781',
    '#1f2328'
]

/** What is drawn on a mark of that colour (#rrggbb): white, or near black where white would be lost. */
export const inkOn = (color: string): string => {
    const [r, g, b] = [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16))
    return 0.299 * r + 0.587 * g + 0.114 * b > 160 ? '#1f2328' : '#fff'
}

/**
 * One colour per type of sensor (hub/sensorsdb.kind): the dots on the map and the type chips of the
 * Sensors page (table, log, filter). Kept apart from the other layers' colours (DESIGN.md, "Sensor types").
 */
export const SENSOR_COLORS = {
    tpms: '#d4a72c',
    weather: '#c026d3',
    security: '#6366f1',
    remote: '#84cc16',
    meter: '#06b6d4',
    other: '#db2777'
}

/** A mesh link by its signal (map/meshLayers.tsx, the legend of the mesh map). */
export const SIGNAL_COLORS = { good: '#2da44e', fair: '#d4a72c', weak: '#e5534b', unknown: '#6e7781' }

/** A mesh node by how this one hears it. */
export const NODE_COLORS = { me: COLORS.station, direct: COLORS.node, relayed: '#2563eb', mqtt: '#7c3aed', idle: '#6e7781' }

/** The flash of a packet as it arrives. */
export const PULSE_COLOR = '#f0883e'

/** Weather figures of mesh nodes: text on the map, so one per theme. */
export const WEATHER_COLOR = { dark: '#79c0ff', light: '#0969da' }

/** The ADS-B map besides the aircraft themselves (those are coloured by altitude, map/altitude.ts). */
export const ADSB_COLORS = {
    airport: '#5b6b85',
    ring: '#8b949e',
    route: '#db2777',
    selected: '#f0883e',
    emergency: '#e5534b'
}

/** A cluster of marks of different colours (map/cluster.ts). */
export const CLUSTER_MIXED = '#57606a'

/** Scans heard along a track and on the heat map; sensor dots take the colour of their type (SENSOR_COLORS). */
export const HEARD_COLORS = {
    bluetooth: '#2563eb',
    wifi: '#0f9d8a'
}

/** Heat maps, few to many (or weak to strong): readable over a light, a dark and a photo map. The same stops paint the legend. */
export const HEAT_RAMP: [number, string][] = [
    [0.12, 'rgba(59,99,235,0.45)'],
    [0.35, 'rgba(6,182,212,0.6)'],
    [0.55, 'rgba(74,197,94,0.7)'],
    [0.78, 'rgba(250,204,21,0.8)'],
    [1, 'rgba(239,68,68,0.88)']
]
const rampStops = HEAT_RAMP.map(([at, color]) => `${color} ${Math.round(((at - 0.12) / 0.88) * 100)}%`)
export const HEAT_RAMP_CSS = `linear-gradient(90deg, ${rampStops.join(', ')})`
