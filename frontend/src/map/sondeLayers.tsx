/**
 * Weather balloons on a map (Sondes): the sondes in the air, their paths, old flights, the landing forecast
 * and the launch sites. One colour for all of it (`COLORS.sonde`): what differs is the shape.
 */
import React, { useMemo } from 'react'

import { COLORS } from './colors'
import type { LngLat } from './geo'
import { FONT } from './layers'
import { useMapLayers } from './MapView'

const edge = (dark: boolean) => (dark ? '#000' : '#fff')
const ink = (dark: boolean) => (dark ? '#e6edf3' : '#1f2328')

export interface MapSonde {
    id: number
    lat: number
    lon: number
    /** drawn next to it: the serial, the height */
    label: string
    /** falling: the mark is hollow */
    falling?: boolean
    /** not heard for a while: dimmed */
    lost?: boolean
}

/** The sondes themselves. The layer `sondes` is the one a click lands on (`HIT_LAYERS`). */
export const SondesLayer: React.FC<{ sondes: MapSonde[]; selected?: number }> = ({ sondes, selected }) => {
    const data = useMemo<GeoJSON.FeatureCollection>(
        () => ({
            type: 'FeatureCollection',
            features: sondes.map((s) => ({
                type: 'Feature',
                geometry: { type: 'Point', coordinates: [s.lon, s.lat] },
                properties: { kind: 'sonde', id: s.id, label: s.label, falling: s.falling ? 1 : 0, lost: s.lost ? 1 : 0, selected: s.id === selected ? 1 : 0 }
            }))
        }),
        [sondes, selected]
    )
    useMapLayers(
        'sondes',
        data,
        (dark) => [
            {
                id: 'sondes-mark',
                type: 'circle',
                filter: ['==', ['get', 'selected'], 1],
                paint: { 'circle-radius': 14, 'circle-color': 'transparent', 'circle-stroke-width': 2.5, 'circle-stroke-color': ink(dark) }
            },
            {
                id: 'sondes',
                type: 'circle',
                paint: {
                    'circle-radius': 7,
                    'circle-color': ['case', ['==', ['get', 'falling'], 1], edge(dark), COLORS.sonde],
                    'circle-stroke-color': ['case', ['==', ['get', 'falling'], 1], COLORS.sonde, edge(dark)],
                    'circle-stroke-width': ['case', ['==', ['get', 'falling'], 1], 3, 2],
                    'circle-opacity': ['case', ['==', ['get', 'lost'], 1], 0.55, 1],
                    'circle-stroke-opacity': ['case', ['==', ['get', 'lost'], 1], 0.55, 1]
                }
            },
            {
                id: 'sondes-label',
                type: 'symbol',
                layout: {
                    'text-field': ['get', 'label'],
                    'text-font': FONT,
                    'text-size': 10.5,
                    'text-line-height': 1.15,
                    'text-anchor': 'left',
                    'text-offset': [1.2, 0],
                    'text-justify': 'left',
                    'text-allow-overlap': true
                },
                paint: { 'text-color': ink(dark), 'text-halo-color': edge(dark), 'text-halo-width': 1.6 }
            }
        ]
    )
    return null
}

/**
 * Paths: `main` the flights looked at (full width), `past` the old ones (thin, half transparent).
 * `mainIds` / `pastIds`: whose path each is, in the same order, for a map where a click on a path asks
 * (the lines are the layer `sonde-paths`, the flight is the feature's `id`).
 */
export const SondePathsLayer: React.FC<{ main: LngLat[][]; past?: LngLat[][]; mainIds?: number[]; pastIds?: number[] }> = ({
    main,
    past,
    mainIds,
    pastIds
}) => {
    const data = useMemo<GeoJSON.FeatureCollection>(
        () => ({
            type: 'FeatureCollection',
            features: [
                ...(past ?? []).map((coordinates, i) => ({
                    type: 'Feature' as const,
                    geometry: { type: 'LineString' as const, coordinates },
                    properties: { past: 1, id: pastIds?.[i] ?? -1 }
                })),
                ...main.map((coordinates, i) => ({
                    type: 'Feature' as const,
                    geometry: { type: 'LineString' as const, coordinates },
                    properties: { past: 0, id: mainIds?.[i] ?? -1 }
                }))
            ].filter((f) => f.geometry.coordinates.length > 1)
        }),
        [main, past, mainIds, pastIds]
    )
    useMapLayers(
        'sonde-paths',
        data,
        (dark) => [
            {
                id: 'sonde-paths-edge',
                type: 'line',
                filter: ['==', ['get', 'past'], 0],
                layout: { 'line-cap': 'round', 'line-join': 'round' },
                paint: { 'line-color': edge(dark), 'line-width': 5, 'line-opacity': 0.6 }
            },
            {
                id: 'sonde-paths',
                type: 'line',
                layout: { 'line-cap': 'round', 'line-join': 'round' },
                paint: {
                    'line-color': COLORS.sonde,
                    'line-width': ['case', ['==', ['get', 'past'], 1], 1.5, 3],
                    'line-opacity': ['case', ['==', ['get', 'past'], 1], 0.5, 1]
                }
            }
        ]
    )
    return null
}

export interface SondeMark {
    at: LngLat
    /** landing: where it comes down (forecast, with a dashed line from `from`); burst: its highest point;
     * first: where it was first heard; site: a launch site */
    kind: 'landing' | 'burst' | 'first' | 'site'
    label?: string
    from?: LngLat
}

/** The points of a flight (first heard, burst, the forecast landing) and the launch sites. */
export const SondeMarksLayer: React.FC<{ marks: SondeMark[] }> = ({ marks }) => {
    const data = useMemo<GeoJSON.FeatureCollection>(
        () => ({
            type: 'FeatureCollection',
            features: [
                ...marks.filter((m) => m.from).map((m) => ({
                    type: 'Feature' as const,
                    geometry: { type: 'LineString' as const, coordinates: [m.from as LngLat, m.at] },
                    properties: { kind: 'line' }
                })),
                ...marks.map((m) => ({
                    type: 'Feature' as const,
                    geometry: { type: 'Point' as const, coordinates: m.at },
                    properties: { kind: m.kind, label: m.label ?? '' }
                }))
            ]
        }),
        [marks]
    )
    useMapLayers(
        'sonde-marks',
        data,
        (dark) => [
            {
                id: 'sonde-marks-line',
                type: 'line',
                filter: ['==', ['get', 'kind'], 'line'],
                paint: { 'line-color': COLORS.sonde, 'line-width': 2, 'line-dasharray': [2, 2] }
            },
            {
                id: 'sonde-marks-site',
                type: 'circle',
                filter: ['==', ['get', 'kind'], 'site'],
                paint: { 'circle-radius': 4, 'circle-color': edge(dark), 'circle-stroke-color': ink(dark), 'circle-stroke-width': 1.5 }
            },
            {
                id: 'sonde-marks',
                type: 'circle',
                filter: ['in', ['get', 'kind'], ['literal', ['landing', 'burst', 'first']]],
                paint: {
                    'circle-radius': ['match', ['get', 'kind'], 'landing', 7, 4.5],
                    'circle-color': ['match', ['get', 'kind'], 'first', edge(!dark), 'landing', 'transparent', COLORS.sonde],
                    'circle-stroke-color': ['match', ['get', 'kind'], 'landing', COLORS.sonde, edge(dark)],
                    'circle-stroke-width': ['match', ['get', 'kind'], 'landing', 3, 1.5]
                }
            },
            {
                id: 'sonde-marks-label',
                type: 'symbol',
                filter: ['!=', ['get', 'kind'], 'line'],
                layout: {
                    'text-field': ['get', 'label'],
                    'text-font': FONT,
                    'text-size': 10.5,
                    'text-anchor': 'top',
                    'text-offset': [0, 0.9],
                    'text-optional': true
                },
                paint: { 'text-color': ink(dark), 'text-halo-color': edge(dark), 'text-halo-width': 1.6 }
            }
        ]
    )
    return null
}
