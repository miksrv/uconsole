/**
 * What can be drawn on a MapView. Each layer is a component that takes plain data, so any page can
 * compose its own map: <MapView><NodesLayer nodes={...} /></MapView>.
 *
 * Colours here are map paint, not page tokens: they must read on any basemap, light, dark or a photo.
 */
import type * as GeoJSON from 'geojson'
import type React from 'react'
import { useMemo } from 'react'

import { CLUSTERED, clusterLayers, SINGLE } from './cluster'
import { EMPTY, useMapLayers } from './MapView'
import { type Bbox, boxRing } from './geo'

import { COLORS } from './colors'

export const FONT = ['Noto Sans Medium']

const edge = (dark: boolean) => (dark ? '#000' : '#fff')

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

// points, routes and areas of the user -----------------------------------------------------

export type FeatureKind = 'point' | 'route' | 'area'

// its own colour, else the colour of its kind
const colorOf = [
    'case',
    ['!=', ['coalesce', ['get', 'color'], ''], ''],
    ['get', 'color'],
    ['match', ['get', 'kind'], 'route', COLORS.route, 'area', COLORS.area, COLORS.point]
] as unknown as string

export const FeaturesLayer: React.FC<{ collection?: GeoJSON.FeatureCollection; hidden?: FeatureKind[]; selected?: number }> = ({
    collection,
    hidden,
    selected
}) => {
    const data = useMemo<GeoJSON.FeatureCollection>(
        () => ({
            type: 'FeatureCollection',
            features: (collection?.features ?? [])
                .filter((f) => !hidden?.includes(f.properties?.kind))
                .map((f) => ({ ...f, properties: { ...f.properties, selected: f.properties?.id === selected } }))
        }),
        [collection, hidden, selected]
    )
    useMapLayers('features', data, (dark) => [
        {
            id: 'features-area',
            type: 'fill',
            filter: ['==', ['get', 'kind'], 'area'],
            paint: { 'fill-color': colorOf, 'fill-opacity': ['case', ['get', 'selected'], 0.3, 0.15] }
        },
        {
            id: 'features-area-line',
            type: 'line',
            filter: ['==', ['get', 'kind'], 'area'],
            paint: { 'line-color': colorOf, 'line-width': ['case', ['get', 'selected'], 3.5, 2] }
        },
        {
            id: 'features-route-edge',
            type: 'line',
            filter: ['==', ['get', 'kind'], 'route'],
            layout: { 'line-cap': 'round', 'line-join': 'round' },
            paint: { 'line-color': edge(dark), 'line-width': ['case', ['get', 'selected'], 7, 5], 'line-opacity': 0.7 }
        },
        {
            id: 'features-route',
            type: 'line',
            filter: ['==', ['get', 'kind'], 'route'],
            layout: { 'line-cap': 'round', 'line-join': 'round' },
            paint: { 'line-color': colorOf, 'line-width': ['case', ['get', 'selected'], 5, 3], 'line-dasharray': [2, 1.5] }
        },
        {
            id: 'features-point',
            type: 'circle',
            filter: ['==', ['get', 'kind'], 'point'],
            paint: {
                'circle-radius': ['case', ['get', 'selected'], 9, 6.5],
                'circle-color': colorOf,
                'circle-stroke-color': '#fff',
                'circle-stroke-width': 2
            }
        },
        {
            id: 'features-label',
            type: 'symbol',
            layout: {
                'text-field': ['get', 'name'],
                'text-font': FONT,
                'text-size': 12,
                'text-offset': [0, 1.2],
                'text-anchor': 'top',
                'text-optional': true,
                'symbol-placement': ['case', ['==', ['get', 'kind'], 'route'], 'line-center', 'point'] as unknown as 'point'
            },
            paint: labelPaint(dark ? '#f0f0f0' : '#1f2328', dark)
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
