/**
 * The mesh on a MapView: links between nodes, the nodes, and a flash for each packet as it arrives.
 * Like the other layers, each takes plain data.
 *
 * Colours here are map paint (see layers.tsx): a link is coloured by its signal, a node by how it is heard.
 */
import type * as GeoJSON from 'geojson'
import type { ExpressionSpecification } from 'maplibre-gl'
import type React from 'react'
import { useEffect, useMemo, useState } from 'react'

import { NODE_COLORS, PULSE_COLOR, SIGNAL_COLORS, WEATHER_COLOR } from './colors'
import { CLUSTERED, clusterLayer, clusterLayers, SINGLE } from './cluster'
import { EMPTY, useMapLayers } from './MapView'
import type { LngLat } from './geo'

type Signal = keyof typeof SIGNAL_COLORS

const signalOf = (snr: number | null | undefined): Signal =>
    snr === null || snr === undefined ? 'unknown' : snr >= 0 ? 'good' : snr >= -10 ? 'fair' : 'weak'

/** How a node is heard by this one. */
export type NodeTone = keyof typeof NODE_COLORS

const FONT = ['Noto Sans Medium']
const edge = (dark: boolean) => (dark ? '#000' : '#fff')

const match = (property: string, colors: Record<string, string>, fallback: string) =>
    ['match', ['get', property], ...Object.entries(colors).flat(), fallback] as unknown as string

export interface MapLink {
    key: string
    a: LngLat
    b: LngLat
    /** solid: measured by this node; dashed: reported by others; dotted: known only to exist */
    style: 'solid' | 'dashed' | 'dotted'
    snr: number | null
    count: number
    /** 0 (just heard) to 1 (at the far end of the time window) */
    age: number
}

export const MESH_HIT_LAYERS = ['mesh-nodes', clusterLayer('mesh-nodes'), 'mesh-links-solid', 'mesh-links-dashed', 'mesh-links-dotted']

export const LinksLayer: React.FC<{ links: MapLink[]; selected?: string }> = ({ links, selected }) => {
    const data = useMemo<GeoJSON.FeatureCollection>(
        () => ({
            type: 'FeatureCollection',
            features: links.map((link) => ({
                type: 'Feature',
                geometry: { type: 'LineString', coordinates: [link.a, link.b] },
                properties: {
                    key: link.key,
                    kind: 'link',
                    style: link.style,
                    signal: signalOf(link.snr),
                    // more packets, thicker line: 1 -> 1.2 px, 100 -> 2.6 px
                    width: Math.min(1 + Math.log2(1 + link.count) * 0.24, 2.8) + (link.key === selected ? 1.8 : 0),
                    opacity: link.key === selected ? 1 : Math.max(0.3, 0.95 - link.age * 0.6)
                }
            }))
        }),
        [links, selected]
    )
    useMapLayers('mesh-links', data, (dark) => {
        const line = (style: MapLink['style'], dash?: number[]) => ({
            id: `mesh-links-${style}`,
            type: 'line' as const,
            filter: ['==', ['get', 'style'], style] as unknown as boolean,
            layout: { 'line-cap': (dash ? 'butt' : 'round') as 'butt' | 'round' },
            paint: {
                'line-color': match('signal', SIGNAL_COLORS, SIGNAL_COLORS.unknown),
                'line-width': ['get', 'width'] as unknown as number,
                'line-opacity': ['get', 'opacity'] as unknown as number,
                ...(dash ? { 'line-dasharray': dash } : {})
            }
        })
        return [
            {
                id: 'mesh-links-edge',
                type: 'line',
                layout: { 'line-cap': 'round' },
                paint: {
                    'line-color': edge(dark),
                    'line-width': ['+', ['get', 'width'], 1.4] as unknown as number,
                    'line-opacity': ['*', ['get', 'opacity'], 0.35] as unknown as number
                }
            },
            line('dotted', [0.6, 2.2]),
            line('dashed', [3, 2]),
            line('solid')
        ]
    })
    return null
}

export interface MapMeshNode {
    id: string
    lon: number
    lat: number
    label: string
    tone: NodeTone
    /** a router or repeater: drawn larger */
    infra?: boolean
}

export const MeshNodesLayer: React.FC<{ nodes: MapMeshNode[]; selected?: string }> = ({ nodes, selected }) => {
    const data = useMemo<GeoJSON.FeatureCollection>(
        () => ({
            type: 'FeatureCollection',
            features: nodes.map((n) => ({
                type: 'Feature',
                geometry: { type: 'Point', coordinates: [n.lon, n.lat] },
                properties: {
                    id: n.id,
                    kind: 'node',
                    label: n.label,
                    tone: n.tone,
                    radius: (n.tone === 'me' ? 8 : n.infra ? 7 : n.tone === 'idle' ? 4.5 : 5.5) + (n.id === selected ? 3 : 0),
                    // the nodes that matter are drawn over the rest
                    rank: n.tone === 'me' ? 3 : n.tone === 'direct' ? 2 : n.tone === 'idle' ? 0 : 1
                }
            }))
        }),
        [nodes, selected]
    )
    useMapLayers(
        'mesh-nodes',
        data,
        (dark) => [
            {
                id: 'mesh-nodes',
                type: 'circle',
                filter: SINGLE,
                layout: { 'circle-sort-key': ['get', 'rank'] },
                paint: {
                    'circle-radius': ['get', 'radius'],
                    'circle-color': match('tone', NODE_COLORS, NODE_COLORS.idle),
                    'circle-stroke-color': edge(dark),
                    'circle-stroke-width': 1.5
                }
            },
            {
                id: 'mesh-nodes-label',
                type: 'symbol',
                minzoom: 7,
                filter: SINGLE,
                layout: {
                    'text-field': ['get', 'label'],
                    'text-font': FONT,
                    'text-size': 11,
                    'text-offset': [0, 1.2],
                    'text-anchor': 'top',
                    'text-optional': true,
                    'symbol-sort-key': ['-', 3, ['get', 'rank']]
                },
                paint: { 'text-color': dark ? '#e6e4df' : '#1f2328', 'text-halo-color': edge(dark), 'text-halo-width': 1.6 }
            },
            // nodes on one spot (a rough position puts several on the same grid point): a number in the colour of
            // the best heard of them, no label, a list on a click
            ...clusterLayers('mesh-nodes', RANK_COLOR, dark)
        ],
        true,
        NODES_SOURCE
    )
    return null
}

const RANK_COLOR: ExpressionSpecification = ['match', ['get', 'rank'], 3, NODE_COLORS.me, 2, NODE_COLORS.direct, 1, NODE_COLORS.relayed, NODE_COLORS.idle]
const NODES_SOURCE = { ...CLUSTERED, clusterProperties: { rank: ['max', ['get', 'rank']] } }

/** A packet that just arrived: a ring that grows out of its sender, and the hop it came over. */
export interface MapPulse {
    id: number
    at?: LngLat
    line?: [LngLat, LngLat]
    /** performance.now() when it arrived */
    start: number
}

export const PULSE_MS = 1600
const FRAME_MS = 80

export const PulseLayer: React.FC<{ pulses: MapPulse[] }> = ({ pulses }) => {
    const [now, setNow] = useState(() => performance.now())
    const still = useMemo(() => matchMedia('(prefers-reduced-motion: reduce)').matches, [])

    // the clock runs only while something is on the screen: it stops by itself when the last pulse
    // has faded, whether or not the page takes the old pulses out of the list
    useEffect(() => {
        if (!pulses.length) {
            return
        }
        const end = Math.max(...pulses.map((pulse) => pulse.start)) + PULSE_MS
        setNow(performance.now())
        if (still || performance.now() >= end) {
            return
        }
        const timer = window.setInterval(() => {
            const time = performance.now()
            setNow(time)
            if (time >= end) {
                window.clearInterval(timer)
            }
        }, FRAME_MS)
        return () => window.clearInterval(timer)
    }, [pulses, still])

    const data = useMemo<GeoJSON.FeatureCollection>(() => {
        if (!pulses.length) {
            return EMPTY
        }
        const features: GeoJSON.Feature[] = []
        for (const pulse of pulses) {
            const p = still ? 0.35 : Math.min(1, Math.max(0, (now - pulse.start) / PULSE_MS))
            if (p >= 1) {
                continue
            }
            if (pulse.line) {
                features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: pulse.line }, properties: { p } })
            }
            if (pulse.at) {
                features.push({ type: 'Feature', geometry: { type: 'Point', coordinates: pulse.at }, properties: { p } })
            }
        }
        return { type: 'FeatureCollection', features }
    }, [pulses, now, still])

    useMapLayers('mesh-pulses', data, () => [
        {
            id: 'mesh-pulse-line',
            type: 'line',
            filter: ['==', ['geometry-type'], 'LineString'],
            layout: { 'line-cap': 'round' },
            paint: { 'line-color': PULSE_COLOR, 'line-width': 3, 'line-opacity': ['-', 1, ['get', 'p']] }
        },
        {
            id: 'mesh-pulse',
            type: 'circle',
            filter: ['==', ['geometry-type'], 'Point'],
            paint: {
                'circle-radius': ['+', 7, ['*', 20, ['get', 'p']]],
                'circle-color': PULSE_COLOR,
                'circle-opacity': ['*', 0.25, ['-', 1, ['get', 'p']]],
                'circle-stroke-color': PULSE_COLOR,
                'circle-stroke-width': 2,
                'circle-stroke-opacity': ['-', 1, ['get', 'p']]
            }
        }
    ])
    return null
}

export interface MapWeather {
    id: string
    lon: number
    lat: number
    /** "18.5 °C · 62%" */
    text: string
}

/** What nodes report about the weather, written above each of them. */
export const WeatherLayer: React.FC<{ items: MapWeather[]; visible?: boolean }> = ({ items, visible = true }) => {
    const data = useMemo<GeoJSON.FeatureCollection>(
        () => ({
            type: 'FeatureCollection',
            features: items.map((item) => ({
                type: 'Feature',
                geometry: { type: 'Point', coordinates: [item.lon, item.lat] },
                properties: { id: item.id, text: item.text }
            }))
        }),
        [items]
    )
    useMapLayers(
        'mesh-weather',
        data,
        (dark) => [
            {
                id: 'mesh-weather',
                type: 'symbol',
                layout: {
                    'text-field': ['get', 'text'],
                    'text-font': FONT,
                    'text-size': 11.5,
                    'text-offset': [0, -1.3],
                    'text-anchor': 'bottom',
                    'text-allow-overlap': false
                },
                paint: { 'text-color': dark ? WEATHER_COLOR.dark : WEATHER_COLOR.light, 'text-halo-color': edge(dark), 'text-halo-width': 1.8 }
            }
        ],
        visible
    )
    return null
}

/**
 * How the other nodes see this one: a circle as wide as the error of the channel its position goes out on
 * (they get the position cut to that precision). `radius` in metres; none for an exact position.
 */
export const ShareCircleLayer: React.FC<{ at?: LngLat; radius?: number }> = ({ at, radius }) => {
    // the radius in pixels at zoom 22 at that latitude (the world is 2^zoom * 512 px wide), scaled down by zoom
    const data = useMemo<GeoJSON.FeatureCollection>(
        () =>
            at && radius
                ? {
                      type: 'FeatureCollection',
                      features: [
                          {
                              type: 'Feature',
                              geometry: { type: 'Point', coordinates: at },
                              properties: { px: (radius * 2 ** 22 * 512) / (40075016.686 * Math.cos((at[1] * Math.PI) / 180)) }
                          }
                      ]
                  }
                : EMPTY,
        [at, radius]
    )
    useMapLayers('mesh-share', data, () => [
        {
            id: 'mesh-share',
            type: 'circle',
            paint: {
                'circle-radius': ['interpolate', ['exponential', 2], ['zoom'], 0, 0, 22, ['get', 'px']],
                'circle-color': NODE_COLORS.me,
                'circle-opacity': 0.08,
                'circle-stroke-color': NODE_COLORS.me,
                'circle-stroke-opacity': 0.6,
                'circle-stroke-width': 1.5
            }
        }
    ])
    return null
}
