/**
 * What can be drawn on a MapView. Each layer is a component that takes plain data, so any page can
 * compose its own map: <MapView><NodesLayer nodes={...} /></MapView>.
 *
 * Colours here are map paint, not page tokens: they must read on any basemap, light, dark or a photo.
 */
import type * as GeoJSON from 'geojson'
import type { FilterSpecification } from 'maplibre-gl'
import type React from 'react'
import { useEffect, useMemo } from 'react'

import { CLUSTERED, clusterLayers, SINGLE } from './cluster'
import { EMPTY, useMap, useMapLayers } from './MapView'
import { anchor } from './terrain'
import { type Bbox, boxRing, distance, type LngLat } from './geo'

import { COLORS } from './colors'
import type { Spot } from './guide'

export const FONT = ['Noto Sans Medium']

export const edge = (dark: boolean) => (dark ? '#000' : '#fff')

export const labelPaint = (color: string, dark: boolean) => ({
    'text-color': color,
    'text-halo-color': edge(dark),
    'text-halo-width': 1.6
})

const pointsOf = <T extends { lon: number; lat: number }>(items: T[]): GeoJSON.FeatureCollection => ({
    type: 'FeatureCollection',
    features: items.map(({ lon, lat, ...properties }) => ({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [lon, lat] },
        properties
    }))
})

/** Layers a click may land on, most specific first. See hitAt in pages/Map.tsx. */
export const HIT_LAYERS = [
    'features-point',
    'nodes',
    'nodes-cluster',
    'adsb-aircraft',
    'sondes',
    'heard-sensors',
    'heard-bluetooth',
    'heard-wifi',
    'heat-things',
    'heat-things-cluster',
    'hazard-fires',
    'hazard-quakes',
    'features-route',
    'track-live',
    'track-saved',
    'features-area',
    // the areas of fires and alerts last: whatever stands on them is clicked first
    'hazard-fire-areas',
    'hazard-alerts'
]

// position ---------------------------------------------------------------------------

export interface Position {
    lat: number
    lon: number
    /** metres; drawn as a circle of that radius */
    accuracy?: number | null
}

/** The device: the GPS fix with its accuracy, and the saved station location. */
export const PositionLayer: React.FC<{ fix?: Position | null; station?: Position | null; showFix?: boolean; showStation?: boolean }> = ({
    fix,
    station,
    showFix = true,
    showStation = true
}) => {
    // `radius`: the accuracy in pixels at zoom 22 at the latitude of the fix (the world is 2^zoom * 512 px wide).
    // Worked out here, with the data: the layers below are built once, often before there is a fix.
    const fixData = useMemo(
        () =>
            fix
                ? pointsOf([
                      {
                          lon: fix.lon,
                          lat: fix.lat,
                          radius: ((fix.accuracy ?? 0) * 2 ** 22 * 512) / (40075016.686 * Math.cos((fix.lat * Math.PI) / 180))
                      }
                  ])
                : EMPTY,
        [fix]
    )
    const stationData = useMemo(() => (station ? pointsOf([{ lon: station.lon, lat: station.lat }]) : EMPTY), [station])
    useMapLayers(
        'station',
        stationData,
        () => [
            {
                id: 'station',
                type: 'circle',
                paint: { 'circle-radius': 6, 'circle-color': 'transparent', 'circle-stroke-color': COLORS.station, 'circle-stroke-width': 2.5 }
            }
        ],
        showStation
    )
    useMapLayers(
        'gps',
        fixData,
        () => [
            {
                id: 'gps-accuracy',
                type: 'circle',
                paint: {
                    'circle-radius': ['interpolate', ['exponential', 2], ['zoom'], 0, 0, 22, ['get', 'radius']],
                    'circle-color': COLORS.gps,
                    'circle-opacity': 0.12,
                    'circle-stroke-color': COLORS.gps,
                    'circle-stroke-opacity': 0.4,
                    'circle-stroke-width': 1
                }
            },
            {
                id: 'gps',
                type: 'circle',
                paint: { 'circle-radius': 7, 'circle-color': COLORS.gps, 'circle-stroke-color': '#fff', 'circle-stroke-width': 2 }
            }
        ],
        showFix
    )
    return null
}

// mesh nodes and aircraft ------------------------------------------------------------

interface MapNode {
    id: string
    lat: number
    lon: number
    short_name?: string | null
    long_name?: string | null
    last_heard?: number | null
}

export const NodesLayer: React.FC<{ nodes: MapNode[]; visible?: boolean }> = ({ nodes, visible = true }) => {
    const data = useMemo(() => pointsOf(nodes.map((n) => ({ ...n, kind: 'node', label: n.short_name ?? n.id }))), [nodes])
    useMapLayers(
        'nodes',
        data,
        (dark) => [
            {
                id: 'nodes',
                type: 'circle',
                filter: SINGLE,
                paint: { 'circle-radius': 5.5, 'circle-color': COLORS.node, 'circle-stroke-color': edge(dark), 'circle-stroke-width': 1.5 }
            },
            {
                id: 'nodes-label',
                type: 'symbol',
                minzoom: 8,
                filter: SINGLE,
                layout: { 'text-field': ['get', 'label'], 'text-font': FONT, 'text-size': 11, 'text-offset': [0, 1.2], 'text-optional': true },
                paint: labelPaint(dark ? '#7ee787' : '#1a7f37', dark)
            },
            // nodes on one spot (a rough position puts several on the same grid point): a number, no label
            ...clusterLayers('nodes', COLORS.node, dark)
        ],
        visible,
        CLUSTERED
    )
    return null
}

// lines: tracks ----------------------------------------------------------------------

export const LineLayer: React.FC<{ id: string; coordinates?: number[][]; color: string; width?: number; visible?: boolean }> = ({
    id,
    coordinates,
    color,
    width = 3,
    visible = true
}) => {
    const data = useMemo<GeoJSON.FeatureCollection>(
        () =>
            coordinates && coordinates.length > 1
                ? { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'LineString', coordinates }, properties: {} }] }
                : EMPTY,
        [coordinates]
    )
    useMapLayers(
        id,
        data,
        (dark) => [
            {
                id: `${id}-edge`,
                type: 'line',
                layout: { 'line-cap': 'round', 'line-join': 'round' },
                paint: { 'line-color': edge(dark), 'line-width': width + 2, 'line-opacity': 0.7 }
            },
            { id, type: 'line', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': color, 'line-width': width } }
        ],
        visible
    )
    return null
}

// the active route ----------------------------------------------------------------------

/**
 * The route one follows: a thick line under the names of the basemap (its ends are a RouteEndsLayer). `under`: what
 * else lies under the names (relief, heat); when it changes the line is put back on top of it. `faded`: another
 * route is being made, this one waits. `passed`: where one is on it, the way behind is faded.
 */
export const RouteLayer: React.FC<{ coordinates?: LngLat[]; under?: string; faded?: boolean; passed?: Spot }> = ({
    coordinates,
    under,
    faded,
    passed
}) => {
    const { map, epoch } = useMap()
    const line = useMemo<GeoJSON.FeatureCollection>(() => {
        if (!coordinates || coordinates.length < 2) {
            return EMPTY
        }
        const part = (coords: LngLat[], opacity: number): GeoJSON.Feature => ({
            type: 'Feature',
            geometry: { type: 'LineString', coordinates: coords },
            properties: { opacity }
        })
        if (faded || !passed || passed.index >= coordinates.length - 1) {
            return { type: 'FeatureCollection', features: [part(coordinates, faded ? 0.35 : 1)] }
        }
        return {
            type: 'FeatureCollection',
            features: [
                part([...coordinates.slice(0, passed.index + 1), passed.point], 0.35),
                part([passed.point, ...coordinates.slice(passed.index + 1)], 1)
            ]
        }
    }, [coordinates, faded, passed])
    useMapLayers('route', line, () => [
        {
            id: 'route-edge',
            type: 'line',
            layout: { 'line-cap': 'round', 'line-join': 'round' },
            paint: { 'line-color': '#fff', 'line-width': 8, 'line-opacity': ['*', 0.9, ['get', 'opacity']] }
        },
        {
            id: 'route',
            type: 'line',
            layout: { 'line-cap': 'round', 'line-join': 'round' },
            paint: { 'line-color': COLORS.navigation, 'line-width': 5, 'line-opacity': ['get', 'opacity'] }
        }
    ])
    useEffect(() => {
        try {
            let before = anchor(map)
            // on a raster map there are no labels to stay under: over the relief, not under it
            const ids = map.getStyle().layers.map((l) => l.id)
            for (let i = ids.indexOf(before ?? ''); i >= 0 && before && /^(terrain-|heat-)/.test(before); i++) {
                before = ids[i + 1]
            }
            if (before && !before.startsWith('route')) {
                map.moveLayer('route-edge', before)
                map.moveLayer('route', before)
            }
        } catch {
            // between two styles
        }
    }, [map, epoch, under])
    return null
}

/** A shorter one is only the width of a street or a yard. */
const GAP_M = 25

/** Where no road leads: straight dashes between the ends of the line and the places that were asked for. */
export const RouteGapLayer: React.FC<{ coordinates?: LngLat[]; from?: LngLat; to?: LngLat; faded?: boolean }> = ({
    coordinates,
    from,
    to,
    faded = false
}) => {
    const data = useMemo<GeoJSON.FeatureCollection>(() => {
        const ends = coordinates?.length ? [from && [from, coordinates[0]], to && [coordinates[coordinates.length - 1], to]] : []
        return {
            type: 'FeatureCollection',
            features: ends.flatMap((gap) =>
                gap && distance(gap[0], gap[1]) > GAP_M
                    ? [{ type: 'Feature', geometry: { type: 'LineString', coordinates: gap }, properties: { opacity: faded ? 0.35 : 1 } }]
                    : []
            )
        }
    }, [coordinates, from, to, faded])
    useMapLayers('gap', data, () => [
        {
            id: 'gap-edge',
            type: 'line',
            layout: { 'line-cap': 'round' },
            paint: { 'line-color': '#fff', 'line-width': 6, 'line-opacity': ['*', 0.9, ['get', 'opacity']] }
        },
        {
            id: 'gap',
            type: 'line',
            paint: { 'line-color': COLORS.navigation, 'line-width': 3, 'line-dasharray': [2, 1.5], 'line-opacity': ['get', 'opacity'] }
        }
    ])
    return null
}

const START = ['==', ['get', 'kind'], 'start'] as unknown as FilterSpecification
const TARGET = ['==', ['get', 'kind'], 'target'] as unknown as FilterSpecification

/**
 * The ends of a route in its colour: an open circle where it starts, a larger ring with a dot where it leads. Each is
 * there from the moment it is picked. `labels` while there is no line between them yet; they stand over the marks, the
 * names of nodes and places stand under theirs.
 */
export const RouteEndsLayer: React.FC<{ from?: LngLat; to?: LngLat; labels?: boolean }> = ({ from, to, labels = false }) => {
    const key = JSON.stringify([from, to])
    const data = useMemo(
        () =>
            pointsOf([
                ...(from ? [{ lon: from[0], lat: from[1], kind: 'start', label: labels ? 'Start' : '' }] : []),
                ...(to ? [{ lon: to[0], lat: to[1], kind: 'target', label: labels ? 'Destination' : '' }] : [])
            ]),
        [key, labels] // eslint-disable-line react-hooks/exhaustive-deps
    )
    useMapLayers('target', data, (dark) => [
        {
            id: 'target-start-edge',
            type: 'circle',
            filter: START,
            paint: { 'circle-radius': 9, 'circle-color': edge(dark) }
        },
        {
            id: 'target-start',
            type: 'circle',
            filter: START,
            paint: { 'circle-radius': 4.5, 'circle-color': edge(dark), 'circle-stroke-color': COLORS.navigation, 'circle-stroke-width': 3 }
        },
        {
            id: 'target-edge',
            type: 'circle',
            filter: TARGET,
            paint: { 'circle-radius': 12, 'circle-color': edge(dark) }
        },
        {
            id: 'target-ring',
            type: 'circle',
            filter: TARGET,
            paint: { 'circle-radius': 8, 'circle-color': edge(dark), 'circle-stroke-color': COLORS.navigation, 'circle-stroke-width': 2.5 }
        },
        {
            id: 'target',
            type: 'circle',
            filter: TARGET,
            paint: { 'circle-radius': 4, 'circle-color': COLORS.navigation }
        },
        {
            id: 'target-label',
            type: 'symbol',
            layout: {
                'text-field': ['get', 'label'],
                'text-font': FONT,
                'text-size': 12,
                'text-anchor': 'bottom',
                'text-offset': [0, -1.2],
                'text-allow-overlap': true
            },
            paint: labelPaint(dark ? '#a5b4fc' : '#4338ca', dark)
        }
    ])
    return null
}

// what is stored for offline use, and the area being picked -----------------------------------

export interface CoverageBox {
    bbox: Bbox
    title: string
}

const boxesOf = (boxes: CoverageBox[]): GeoJSON.FeatureCollection => ({
    type: 'FeatureCollection',
    features: boxes.map((box) => ({
        type: 'Feature',
        geometry: { type: 'Polygon', coordinates: [boxRing(box.bbox)] },
        properties: { title: box.title }
    }))
})

/** Outlines of the areas stored on the device. */
export const CoverageLayer: React.FC<{ boxes: CoverageBox[]; visible?: boolean }> = ({ boxes, visible = true }) => {
    const data = useMemo(() => boxesOf(boxes), [boxes])
    useMapLayers(
        'coverage',
        data,
        (dark) => [
            { id: 'coverage-fill', type: 'fill', paint: { 'fill-color': COLORS.coverage, 'fill-opacity': 0.05 } },
            { id: 'coverage', type: 'line', paint: { 'line-color': COLORS.coverage, 'line-width': 1.5, 'line-dasharray': [3, 2] } },
            {
                id: 'coverage-label',
                type: 'symbol',
                layout: { 'text-field': ['get', 'title'], 'text-font': FONT, 'text-size': 11, 'symbol-placement': 'line', 'text-offset': [0, -0.9] },
                paint: labelPaint(dark ? '#c9d1d9' : '#424a53', dark)
            }
        ],
        visible
    )
    return null
}
