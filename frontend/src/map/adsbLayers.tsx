/**
 * Aircraft on a MapView: live aircraft coloured by altitude, their trails, airports and runways, range
 * rings around the station, the range reached per direction, and the route of a flight.
 *
 * Colours here are map paint, not page tokens: they must read on any basemap, light, dark or a photo.
 */
import type * as GeoJSON from 'geojson'
import type { Map as MapLibre } from 'maplibre-gl'
import type React from 'react'
import { useEffect, useMemo, useState } from 'react'

import { EMPTY, type OverlayLayer, useMap, useMapLayers } from './MapView'
import { altColor, LOST_COLOR } from './altitude'
import { ADSB_COLORS } from './colors'
import type { LngLat } from './geo'
import { type MovingPlane, PlaneMotion, type PlanePose } from './planeMotion'

const FONT = ['Noto Sans Medium']
const STILL = matchMedia('(prefers-reduced-motion: reduce)')
const edge = (dark: boolean) => (dark ? '#000' : '#fff')

/** Layers a click may land on, most specific first. */
export const ADSB_HIT_LAYERS = ['adsb-aircraft', 'adsb-airports']

// icons: silhouettes pointing up, as SDF images (MapLibre colours and rotates them) ---------------------

type Shape = 'plane' | 'heavy' | 'light' | 'heli' | 'ground' | 'balloon'

const draw = (paint: (c: CanvasRenderingContext2D, size: number) => void, size = 40) => {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = size
    const context = canvas.getContext('2d')
    if (!context) {
        return undefined
    }
    context.fillStyle = '#000'
    context.strokeStyle = '#000'
    paint(context, size)
    return context.getImageData(0, 0, size, size)
}

const polygon = (c: CanvasRenderingContext2D, points: number[][]) => {
    c.beginPath()
    points.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)))
    c.closePath()
    c.fill()
}

// a 32 x 32 airliner, scaled into the canvas
const AIRLINER = [
    [16, 2], [17.4, 3.6], [17.8, 12], [30, 18.5], [30, 21], [17.8, 17.6], [17.4, 25.2], [22, 28.4], [22, 30.4],
    [16, 29], [10, 30.4], [10, 28.4], [14.6, 25.2], [14.2, 17.6], [2, 21], [2, 18.5], [14.2, 12], [14.6, 3.6]
]
// straight wings, small: a light aircraft
const LIGHT = [
    [16, 3], [17.3, 5], [17.4, 11], [30, 12], [30, 15], [17.4, 15.4], [16.9, 25], [21, 26.5], [21, 29], [16, 28.4],
    [11, 29], [11, 26.5], [15.1, 25], [14.6, 15.4], [2, 15], [2, 12], [14.6, 11], [14.7, 5]
]

// a helicopter: the body here, the turning rotor is an image of its own drawn over it. Flat and without an outline,
// as large as the aeroplanes. Sizes in screen pixels from the centre, which is the mast.

type Distance = (x: number, y: number) => number

const HELI_SIZE = 22

const shapeImage = (size: number, distanceTo: Distance): ImageData => {
    const px = size * 2
    const image = new ImageData(px, px)
    for (let i = 0; i < px * px; i++) {
        const d = distanceTo(((i % px) + 0.5 - size) / 2, (Math.floor(i / px) + 0.5 - size) / 2)
        image.data[i * 4 + 3] = Math.max(0, Math.min(255, Math.round(255 * (0.75 - d * 2))))
    }
    return image
}

/** To a line with round ends, as thick as `r1` at one end and `r2` at the other. */
const rod = (x: number, y: number, x1: number, y1: number, x2: number, y2: number, r1: number, r2 = r1): number => {
    const [dx, dy] = [x2 - x1, y2 - y1]
    const t = Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / (dx * dx + dy * dy)))
    return Math.hypot(x - x1 - t * dx, y - y1 - t * dy) - (r1 + (r2 - r1) * t)
}

const heliBody: Distance = (x, y) =>
    Math.min(
        rod(x, y, 0, -3.4, 0, 0.8, 2.7, 2.1), // cabin
        rod(x, y, 0, 2, 0, 9, 1.2, 0.6), // tail boom
        rod(x, y, -2.4, 8.2, 2.4, 8.2, 0.7) // tailplane
    )

const BLADE = 9.6
const rotorAt = (angle: number): Distance => {
    const [c, s] = [Math.cos(angle) * BLADE, Math.sin(angle) * BLADE]
    return (x, y) => Math.min(rod(x, y, -c, -s, c, s, 0.55), rod(x, y, s, -c, -s, c, 0.55), Math.hypot(x, y) - 1.2)
}

const ROTOR_FRAMES = 5
const ROTOR_FRAME_MS = 66

/** Four blades look the same after a quarter turn: a few frames of it, painted into the image while it is on the map. */
const rotorImage = () => {
    const frames = Array.from({ length: ROTOR_FRAMES }, (_, i) => shapeImage(HELI_SIZE, rotorAt(((i / ROTOR_FRAMES) * Math.PI) / 2)).data)
    let drawn = 0
    const data = new Uint8ClampedArray(frames[0])
    return {
        width: HELI_SIZE * 2,
        height: HELI_SIZE * 2,
        data,
        render: () => {
            const frame = Math.floor(performance.now() / ROTOR_FRAME_MS) % ROTOR_FRAMES
            if (frame === drawn || STILL.matches) {
                return false
            }
            drawn = frame
            data.set(frames[frame])
            return true
        }
    }
}

const IMAGES: Record<Shape, () => ReturnType<typeof draw>> = {
    plane: () => draw((c, size) => polygon(c, AIRLINER.map(([x, y]) => [(x * size) / 32, (y * size) / 32]))),
    heavy: () => draw((c, size) => polygon(c, AIRLINER.map(([x, y]) => [(x * size) / 32, (y * size) / 32])), 48),
    light: () => draw((c, size) => polygon(c, LIGHT.map(([x, y]) => [(x * size) / 32, (y * size) / 32])), 34),
    heli: () => shapeImage(HELI_SIZE, heliBody),
    ground: () =>
        draw((c, size) => {
            const s = size / 32
            c.beginPath()
            c.roundRect(9 * s, 6 * s, 14 * s, 20 * s, 3 * s)
            c.fill()
        }, 26),
    balloon: () =>
        draw((c, size) => {
            const s = size / 32
            c.beginPath()
            c.arc(16 * s, 13 * s, 10 * s, 0, Math.PI * 2)
            c.fill()
            c.fillRect(13 * s, 25 * s, 6 * s, 5 * s)
        }, 30)
}

const shapeOf = (category: string | null | undefined): Shape => {
    switch (category) {
        case 'A1':
        case 'B1':
        case 'B4':
            return 'light'
        case 'A5':
        case 'A4':
            return 'heavy'
        case 'A7':
            return 'heli'
        case 'B2':
            return 'balloon'
        case 'C1':
        case 'C2':
        case 'C3':
            return 'ground'
        default:
            return 'plane'
    }
}

const useIcons = () => {
    const { map, epoch } = useMap()
    useEffect(() => {
        try {
            for (const [shape, image] of Object.entries(IMAGES)) {
                const name = `ac-${shape}`
                if (!map.hasImage(name)) {
                    const data = image()
                    if (data) {
                        map.addImage(name, data, { sdf: true, pixelRatio: 2 })
                    }
                }
            }
            if (!map.hasImage('ac-rotor')) {
                map.addImage('ac-rotor', rotorImage(), { sdf: true, pixelRatio: 2 })
                map.addImage('ac-rotor-still', shapeImage(HELI_SIZE, rotorAt(Math.PI / 4)), { sdf: true, pixelRatio: 2 })
            }
        } catch {
            // between two styles
        }
    }, [map, epoch])
}

// aircraft ---------------------------------------------------------------------------------------------

export interface MapPlane extends MovingPlane {
    alt: number | null
    category: string | null
    label: string
    /** second line of the label: altitude, speed */
    sub?: string
    emergency?: boolean
}

/** Where the planes are between two answers of the hub, for PlanesLayer and whatever must keep up with it. */
export const usePlaneMotion = (planes: MapPlane[]): PlaneMotion => {
    const [motion] = useState(() => new PlaneMotion())
    // before the layers below draw; the same list again changes nothing
    useMemo(() => motion.feed(planes), [motion, planes])
    return motion
}

const FRAME_MS = 66
/** An icon is moved once it is this many pixels off: seldom on a wide view, often close up. */
const STEP_PX = 0.5

/** A clock for the gliding icons, as slow as the zoom allows; it stands while the tab is hidden. */
const useGlideClock = (planes: MapPlane[]): number => {
    const { map } = useMap()
    const [now, setNow] = useState(() => performance.now() / 1000)
    useEffect(() => {
        if (STILL.matches || !planes.some((p) => p.gs && p.heading !== null)) {
            return
        }
        let timer = 0
        const next = () => {
            const bounds = map.getBounds()
            let fastest = 0
            for (const p of planes) {
                if (p.gs && bounds.contains([p.lon, p.lat])) {
                    const metresPerPixel = (40075017 * Math.cos(rad(p.lat))) / (512 * 2 ** map.getZoom())
                    fastest = Math.max(fastest, (p.gs * 0.514444) / metresPerPixel)
                }
            }
            timer = window.setTimeout(
                () => {
                    if (document.visibilityState === 'visible') {
                        setNow(performance.now() / 1000)
                    }
                    next()
                },
                Math.max(FRAME_MS, Math.min(1000, (STEP_PX / fastest) * 1000))
            )
        }
        next()
        return () => window.clearTimeout(timer)
    }, [map, planes])
    return now
}

/** Turns the rotors: asks the map for a frame while a flying helicopter is in view. */
const useRotors = (planes: MapPlane[]) => {
    const { map } = useMap()
    useEffect(() => {
        const flying = planes.filter((p) => shapeOf(p.category) === 'heli' && !p.ground)
        if (STILL.matches || !flying.length) {
            return
        }
        const timer = window.setInterval(() => {
            if (document.visibilityState === 'visible') {
                const bounds = map.getBounds()
                if (flying.some((p) => bounds.contains([p.lon, p.lat]))) {
                    map.triggerRepaint()
                }
            }
        }, ROTOR_FRAME_MS)
        return () => window.clearInterval(timer)
    }, [map, planes])
}

const LABEL_SIZE = 10.5

/**
 * Whose labels do not lie on one another, the most important first. MapLibre would sort this out itself, but it
 * knows a label by its place: close up an icon moves so far in a step that its label counts as new and blinks. So
 * the layer shows every label it is given, and the crowded ones are left out here.
 */
const roomyLabels = (map: MapLibre, planes: MapPlane[], poses: Map<string, PlanePose>, order: (p: MapPlane) => number): Set<string> => {
    const taken: [number, number, number, number][] = []
    const out = new Set<string>()
    for (const p of [...planes].sort((a, b) => order(b) - order(a))) {
        const { x, y } = map.project(poses.get(p.hex)?.at ?? [p.lon, p.lat])
        const [left, top] = [x + 1.4 * LABEL_SIZE, y - 13]
        const [right, bottom] = [left + Math.max(p.label.length, p.sub?.length ?? 0) * 6.2, y + 13]
        if (!taken.some(([l, t, r, b]) => left < r && right > l && top < b && bottom > t)) {
            taken.push([left, top, right, bottom])
            out.add(p.hex)
        }
    }
    return out
}

interface PlanesLayerProps {
    planes: MapPlane[]
    motion: PlaneMotion
    selected?: string
    labels?: boolean
    /** The trails drawn by TrailsLayer: their last stretch, up to the moving icon, is drawn here. */
    trails?: Trail[]
}

const NO_TRAILS: Trail[] = []
const NO_PLANES: MapPlane[] = []

export const PlanesLayer: React.FC<PlanesLayerProps> = ({ planes, motion, selected, labels = true, trails = NO_TRAILS }) => {
    const { map } = useMap()
    useIcons()
    useRotors(planes)
    const clock = useGlideClock(planes)
    // a new list is drawn at once, not at the clock's next tick
    const poses = useMemo(
        () =>
            new Map<string, PlanePose>(
                planes.map((p) => {
                    const pose = motion.at(p.hex)
                    return [p.hex, pose && !STILL.matches ? pose : { at: [p.lon, p.lat], heading: p.heading, lost: pose?.lost }]
                })
            ),
        [planes, motion, clock] // eslint-disable-line react-hooks/exhaustive-deps
    )
    const tips = useMemo<GeoJSON.FeatureCollection>(
        () => ({
            type: 'FeatureCollection',
            features: trails.flatMap((trail) => {
                const last = trail.points[trail.points.length - 1]
                const pose = trail.hex ? poses.get(trail.hex) : undefined
                return last && pose ? [trailSegment(last, pose.at, trail.strong, pose.lost)] : []
            })
        }),
        [trails, poses]
    )
    useMapLayers('adsb-tips', tips, (dark) => trailLayers('adsb-tips', dark, 2))
    const data = useMemo<GeoJSON.FeatureCollection>(() => {
        // drawn on top: the selected aircraft, then emergencies, then higher aircraft
        const order = (p: MapPlane) => (p.hex === selected ? 200000 : 0) + (p.emergency ? 100000 : 0) + (p.alt ?? 0)
        const roomy = labels ? roomyLabels(map, planes, poses, order) : undefined
        return {
            type: 'FeatureCollection',
            features: planes.map((p) => {
                const pose = poses.get(p.hex)
                const shape = shapeOf(p.category)
                return {
                    type: 'Feature',
                    geometry: { type: 'Point', coordinates: pose?.at ?? [p.lon, p.lat] },
                    properties: {
                        kind: 'aircraft',
                        hex: p.hex,
                        icon: `ac-${shape}`,
                        rotor: shape !== 'heli' ? '' : p.ground ? 'ac-rotor-still' : 'ac-rotor',
                        // a heading the aircraft does not report: the icon stands upright, its shape still says "aircraft"
                        heading: pose?.heading ?? 0,
                        color: pose?.lost ? LOST_COLOR : altColor(p.alt, p.ground),
                        lost: pose?.lost ? 1 : 0,
                        label: roomy?.has(p.hex) ? (p.sub ? `${p.label}\n${p.sub}` : p.label) : '',
                        selected: p.hex === selected ? 1 : 0,
                        emergency: p.emergency ? 1 : 0,
                        order: order(p)
                    }
                }
            })
        }
    }, [map, planes, poses, selected, labels])
    useMapLayers('adsb-aircraft', data, (dark) => [
        {
            id: 'adsb-aircraft-mark',
            type: 'circle',
            filter: ['any', ['==', ['get', 'selected'], 1], ['==', ['get', 'emergency'], 1]],
            paint: {
                'circle-radius': 17,
                'circle-color': 'transparent',
                'circle-stroke-width': 2.5,
                'circle-stroke-color': ['case', ['==', ['get', 'emergency'], 1], ADSB_COLORS.emergency, dark ? '#fff' : '#1f2328']
            }
        },
        {
            id: 'adsb-aircraft',
            type: 'symbol',
            layout: {
                'icon-image': ['get', 'icon'],
                'icon-rotate': ['get', 'heading'],
                'icon-rotation-alignment': 'map',
                'icon-allow-overlap': true,
                'icon-ignore-placement': true,
                'symbol-sort-key': ['get', 'order'],
                'text-field': ['get', 'label'],
                'text-font': FONT,
                'text-size': LABEL_SIZE,
                'text-line-height': 1.15,
                'text-anchor': 'left',
                'text-offset': [1.4, 0],
                'text-justify': 'left',
                // see roomyLabels; the names of the basemap still make way
                'text-allow-overlap': true
            },
            paint: {
                'icon-color': ['get', 'color'],
                'icon-halo-color': edge(dark),
                'icon-halo-width': 1.6,
                'text-opacity': ['match', ['get', 'lost'], 1, 0.6, 1],
                'text-color': dark ? '#e6edf3' : '#1f2328',
                'text-halo-color': edge(dark),
                'text-halo-width': 1.6
            }
        },
        {
            id: 'adsb-rotor',
            type: 'symbol',
            filter: ['!=', ['get', 'rotor'], ''],
            layout: {
                'icon-image': ['get', 'rotor'],
                'icon-rotate': ['get', 'heading'],
                'icon-rotation-alignment': 'map',
                'icon-allow-overlap': true,
                'icon-ignore-placement': true,
                'symbol-sort-key': ['get', 'order']
            },
            paint: { 'icon-color': ['get', 'color'] }
        }
    ])
    return null
}

// trails ---------------------------------------------------------------------------------------------

/** [lon, lat, alt, ground] */
export type TrailPoint = [number, number, number | null, number]

export interface Trail {
    /** whose trail it is, while it is in the air: PlanesLayer draws it on to the icon */
    hex?: string
    points: TrailPoint[]
    /** the one looked at: in full colour, the others are pale so the aircraft stand out */
    strong?: boolean
}

const trailSegment = (from: TrailPoint, to: LngLat, strong?: boolean, lost?: boolean): GeoJSON.Feature => ({
    type: 'Feature',
    geometry: { type: 'LineString', coordinates: [[from[0], from[1]], to] },
    properties: { color: lost ? LOST_COLOR : altColor(from[2], from[3] === 1), strong: strong ? 1 : 0 }
})

/** Flat ends: a trail is many short lines, and round ends of see-through lines overlap into beads. */
const trailLayers = (id: string, dark: boolean, width: number): OverlayLayer[] => [
    {
        id: `${id}-edge`,
        type: 'line',
        paint: { 'line-color': edge(dark), 'line-width': width + 1.5, 'line-opacity': ['match', ['get', 'strong'], 1, 0.5, 0.2] }
    },
    {
        id,
        type: 'line',
        paint: { 'line-color': ['get', 'color'], 'line-width': width, 'line-opacity': ['match', ['get', 'strong'], 1, 0.9, 0.45] }
    }
]

/** Each trail as segments coloured by the altitude where they start. */
export const TrailsLayer: React.FC<{ trails: Trail[]; visible?: boolean; width?: number }> = ({ trails, visible = true, width = 2 }) => {
    const data = useMemo<GeoJSON.FeatureCollection>(
        () => ({
            type: 'FeatureCollection',
            features: trails.flatMap(({ points, strong }) =>
                points.slice(1).map((point, i) => trailSegment(points[i], [point[0], point[1]], strong))
            )
        }),
        [trails]
    )
    useMapLayers('adsb-trails', data, (dark) => trailLayers('adsb-trails', dark, width), visible)
    return null
}

/** The start and the end of a stored pass. */
export const EndsLayer: React.FC<{ start?: LngLat; end?: LngLat }> = ({ start, end }) => {
    const data = useMemo<GeoJSON.FeatureCollection>(
        () => ({
            type: 'FeatureCollection',
            features: [
                ...(start ? [{ type: 'Feature' as const, geometry: { type: 'Point' as const, coordinates: start }, properties: { label: 'first' } }] : []),
                ...(end ? [{ type: 'Feature' as const, geometry: { type: 'Point' as const, coordinates: end }, properties: { label: 'last' } }] : [])
            ]
        }),
        [start, end]
    )
    useMapLayers('adsb-ends', data, (dark) => [
        {
            id: 'adsb-ends',
            type: 'circle',
            paint: {
                'circle-radius': 4.5,
                'circle-color': ['match', ['get', 'label'], 'first', edge(!dark), ADSB_COLORS.selected],
                'circle-stroke-color': edge(dark),
                'circle-stroke-width': 1.5
            }
        }
    ])
    return null
}

// airports -------------------------------------------------------------------------------------------

export interface MapAirport {
    ident: string
    type: string
    name: string
    lat: number
    lon: number
    code: string
}

export interface MapRunway {
    a: LngLat
    b: LngLat
}

export const AirportsLayer: React.FC<{ airports: MapAirport[]; runways: MapRunway[]; visible?: boolean }> = ({ airports, runways, visible = true }) => {
    const points = useMemo<GeoJSON.FeatureCollection>(
        () => ({
            type: 'FeatureCollection',
            features: airports.map((a) => ({
                type: 'Feature',
                geometry: { type: 'Point', coordinates: [a.lon, a.lat] },
                properties: {
                    kind: 'airport',
                    ident: a.ident,
                    code: a.code,
                    name: a.name,
                    rank: a.type === 'large_airport' ? 0 : a.type === 'medium_airport' ? 1 : 2
                }
            }))
        }),
        [airports]
    )
    const lines = useMemo<GeoJSON.FeatureCollection>(
        () => ({
            type: 'FeatureCollection',
            features: runways.map((r) => ({ type: 'Feature', geometry: { type: 'LineString', coordinates: [r.a, r.b] }, properties: {} }))
        }),
        [runways]
    )
    useMapLayers(
        'adsb-runways',
        lines,
        (dark) => [
            {
                id: 'adsb-runways-edge',
                type: 'line',
                minzoom: 9,
                paint: { 'line-color': edge(dark), 'line-width': ['interpolate', ['linear'], ['zoom'], 9, 3, 14, 12], 'line-opacity': 0.7 }
            },
            {
                id: 'adsb-runways',
                type: 'line',
                minzoom: 9,
                paint: { 'line-color': ADSB_COLORS.airport, 'line-width': ['interpolate', ['linear'], ['zoom'], 9, 1.5, 14, 9] }
            }
        ],
        visible
    )
    useMapLayers(
        'adsb-airports',
        points,
        (dark) => [
            {
                id: 'adsb-airports',
                type: 'circle',
                paint: {
                    'circle-radius': ['match', ['get', 'rank'], 0, 5.5, 1, 4.5, 3.5],
                    'circle-color': ADSB_COLORS.airport,
                    'circle-stroke-color': edge(dark),
                    'circle-stroke-width': 1.5
                }
            },
            {
                id: 'adsb-airports-label',
                type: 'symbol',
                minzoom: 6,
                layout: {
                    'text-field': ['step', ['zoom'], ['get', 'code'], 10, ['concat', ['get', 'code'], '\n', ['get', 'name']]],
                    'text-font': FONT,
                    'text-size': 10.5,
                    'text-offset': [0, 0.9],
                    'text-anchor': 'top',
                    'text-optional': true,
                    'symbol-sort-key': ['get', 'rank']
                },
                paint: { 'text-color': dark ? '#c9d1d9' : '#3b4252', 'text-halo-color': edge(dark), 'text-halo-width': 1.6 }
            }
        ],
        visible
    )
    return null
}

// geometry helpers --------------------------------------------------------------------------------------

const R = 6371.0088
const rad = (d: number) => (d * Math.PI) / 180
const deg = (r: number) => (r * 180) / Math.PI

/** The point `km` away from `from` along a bearing. */
const destination = (from: LngLat, km: number, bearingDeg: number): LngLat => {
    const [lon1, lat1] = [rad(from[0]), rad(from[1])]
    const d = km / R
    const b = rad(bearingDeg)
    const lat2 = Math.asin(Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(b))
    const lon2 = lon1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(lat1), Math.cos(d) - Math.sin(lat1) * Math.sin(lat2))
    return [((deg(lon2) + 540) % 360) - 180, deg(lat2)]
}

/** Points along the great circle from a to b. */
const greatCircle = (a: LngLat, b: LngLat, steps = 48): LngLat[] => {
    const [l1, p1, l2, p2] = [rad(a[0]), rad(a[1]), rad(b[0]), rad(b[1])]
    const d = 2 * Math.asin(Math.sqrt(Math.sin((p2 - p1) / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin((l2 - l1) / 2) ** 2))
    if (d < 1e-9) {
        return [a, b]
    }
    const out: LngLat[] = []
    for (let i = 0; i <= steps; i++) {
        const f = i / steps
        const A = Math.sin((1 - f) * d) / Math.sin(d)
        const B = Math.sin(f * d) / Math.sin(d)
        const x = A * Math.cos(p1) * Math.cos(l1) + B * Math.cos(p2) * Math.cos(l2)
        const y = A * Math.cos(p1) * Math.sin(l1) + B * Math.cos(p2) * Math.sin(l2)
        const z = A * Math.sin(p1) + B * Math.sin(p2)
        out.push([deg(Math.atan2(y, x)), deg(Math.atan2(z, Math.sqrt(x * x + y * y)))])
    }
    // keep the line continuous across the antimeridian
    for (let i = 1; i < out.length; i++) {
        while (out[i][0] - out[i - 1][0] > 180) out[i][0] -= 360
        while (out[i][0] - out[i - 1][0] < -180) out[i][0] += 360
    }
    return out
}

// range rings, range outline, route ----------------------------------------------------------------------

export const RingsLayer: React.FC<{ center?: LngLat; rings: { km: number; label: string }[]; visible?: boolean }> = ({ center, rings, visible = true }) => {
    const data = useMemo<GeoJSON.FeatureCollection>(() => {
        if (!center) {
            return EMPTY
        }
        return {
            type: 'FeatureCollection',
            features: rings.flatMap((ring) => {
                const line = Array.from({ length: 121 }, (_, i) => destination(center, ring.km, i * 3))
                return [
                    { type: 'Feature', geometry: { type: 'LineString', coordinates: line }, properties: {} },
                    { type: 'Feature', geometry: { type: 'Point', coordinates: destination(center, ring.km, 0) }, properties: { label: ring.label } }
                ] as GeoJSON.Feature[]
            })
        }
    }, [center, rings])
    useMapLayers(
        'adsb-rings',
        data,
        (dark) => [
            {
                id: 'adsb-rings',
                type: 'line',
                filter: ['==', ['geometry-type'], 'LineString'],
                paint: { 'line-color': ADSB_COLORS.ring, 'line-width': 1, 'line-dasharray': [3, 3], 'line-opacity': 0.8 }
            },
            {
                id: 'adsb-rings-label',
                type: 'symbol',
                filter: ['==', ['geometry-type'], 'Point'],
                layout: { 'text-field': ['get', 'label'], 'text-font': FONT, 'text-size': 10, 'text-allow-overlap': true },
                paint: { 'text-color': dark ? '#adbac7' : '#57606a', 'text-halo-color': edge(dark), 'text-halo-width': 1.6 }
            }
        ],
        visible
    )
    return null
}

export interface RangeBand {
    band: number
    /** a closed outline: the farthest point heard in each direction */
    points: LngLat[]
    color: string
}

export const RangeLayer: React.FC<{ bands: RangeBand[]; visible?: boolean }> = ({ bands, visible = true }) => {
    const data = useMemo<GeoJSON.FeatureCollection>(
        () => ({
            type: 'FeatureCollection',
            features: bands
                .filter((b) => b.points.length >= 3)
                .map((b) => ({
                    type: 'Feature',
                    geometry: { type: 'Polygon', coordinates: [[...b.points, b.points[0]]] },
                    properties: { color: b.color, band: b.band }
                }))
        }),
        [bands]
    )
    useMapLayers(
        'adsb-range',
        data,
        () => [
            { id: 'adsb-range-fill', type: 'fill', paint: { 'fill-color': ['get', 'color'], 'fill-opacity': 0.06 } },
            { id: 'adsb-range', type: 'line', paint: { 'line-color': ['get', 'color'], 'line-width': 1.8, 'line-opacity': 0.9 } }
        ],
        visible
    )
    return null
}

/** The flight's route: from its origin to where it is now, dashed on to its destination. */
export const RouteLayer: React.FC<{ origin?: LngLat; plane?: MapPlane; motion: PlaneMotion; destination?: LngLat }> = ({
    origin,
    plane,
    motion,
    destination: dest
}) => {
    const flying = useMemo(() => (plane && (origin || dest) ? [plane] : NO_PLANES), [plane, origin, dest])
    const clock = useGlideClock(flying)
    const data = useMemo<GeoJSON.FeatureCollection>(() => {
        const at: LngLat | undefined = plane && ((!STILL.matches && motion.at(plane.hex)?.at) || [plane.lon, plane.lat])
        const features: GeoJSON.Feature[] = []
        if (origin && at) {
            features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: greatCircle(origin, at) }, properties: { leg: 'done' } })
        }
        if (dest && at) {
            features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: greatCircle(at, dest) }, properties: { leg: 'ahead' } })
        }
        for (const point of [origin, dest]) {
            if (point) {
                features.push({ type: 'Feature', geometry: { type: 'Point', coordinates: point }, properties: {} })
            }
        }
        return { type: 'FeatureCollection', features }
    }, [origin, plane, motion, dest, clock]) // eslint-disable-line react-hooks/exhaustive-deps
    useMapLayers('adsb-route', data, (dark) => [
        {
            id: 'adsb-route',
            type: 'line',
            filter: ['==', ['geometry-type'], 'LineString'],
            paint: {
                'line-color': ADSB_COLORS.route,
                'line-width': 1.6,
                'line-opacity': ['match', ['get', 'leg'], 'done', 0.5, 0.9],
                'line-dasharray': [2, 2]
            }
        },
        {
            id: 'adsb-route-ends',
            type: 'circle',
            filter: ['==', ['geometry-type'], 'Point'],
            paint: { 'circle-radius': 4, 'circle-color': ADSB_COLORS.route, 'circle-stroke-color': edge(dark), 'circle-stroke-width': 1.5 }
        }
    ])
    return null
}
