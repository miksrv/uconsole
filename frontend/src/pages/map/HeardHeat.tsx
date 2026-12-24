/**
 * The heat map of everything heard with a place (prototype, 2026-12-16): Wi-Fi networks and Bluetooth devices
 * from the scans of every track, sensors from the Sensors logger. Colour = how many different ones were heard
 * in a place; from zoom 15 each one is also a dot where it was strongest.
 *
 * The hub counts (hub/heard.py): the page gets at most a few thousand cells for its view, whatever was
 * recorded, and asks again when the view settles.
 */
import type * as GeoJSON from 'geojson'
import type { ExpressionSpecification, GeoJSONSource, Map as MapLibre } from 'maplibre-gl'
import React, { useEffect, useMemo, useRef, useState } from 'react'

import { Switch } from '../../components/ui'
import { api, type HeardHeat, type HeardThing, type HeatKind } from '../../lib/api'
import { bluetoothKind, dateTime, plural } from '../../lib/format'
import { CLUSTER_MIXED, HEARD_COLORS, HEAT_RAMP, HEAT_RAMP_CSS, SENSOR_COLORS } from '../../map/colors'
import { CLUSTERED, clusterLayers, SINGLE } from '../../map/cluster'
import { EMPTY, useMap, useMapLayers } from '../../map/MapView'
import { anchor } from '../../map/terrain'
import { kindLabel, sensorIdentity } from '../sensors/fields'
import type { ClusterRow } from './ClusterPopup'

export type HeatShow = Record<HeatKind, boolean>
export const HEAT_SHOW: HeatShow = { wifi: false, bluetooth: false, sensor: false, tpms: false }

const HEAT_KINDS: { kind: HeatKind; label: string; one: string; color: string }[] = [
    { kind: 'wifi', label: 'Wi-Fi networks', one: 'network', color: HEARD_COLORS.wifi },
    { kind: 'bluetooth', label: 'Bluetooth devices', one: 'device', color: HEARD_COLORS.bluetooth },
    { kind: 'sensor', label: 'Sensors', one: 'sensor', color: SENSOR_COLORS.weather },
    // tire sensors ride around town: their heat follows the roads, not where something is (user's choice 2026-12-21)
    { kind: 'tpms', label: 'Tire sensors', one: 'sensor', color: SENSOR_COLORS.tpms }
]

/** A sensor of any type, tire sensors included. */
export const isSensor = (kind: HeatKind): kind is 'sensor' | 'tpms' => kind === 'sensor' || kind === 'tpms'

const CELLS = 'heat-cells'
const THINGS = 'heat-things'
const REFRESH_MS = 30000

/**
 * The heat of the view the map shows, asked again 250 ms after the view settles, every 30 s (a track may be
 * recording) and at once while the hub is still counting old scans. undefined while every kind is off.
 */
export const useHeardHeat = (map: MapLibre | null, show: HeatShow): HeardHeat | undefined => {
    const [heat, setHeat] = useState<HeardHeat>()
    const kinds = HEAT_KINDS.filter((k) => show[k.kind])
        .map((k) => k.kind)
        .join(',')
    useEffect(() => {
        if (!map || !kinds) {
            setHeat(undefined)
            return
        }
        let gone = false
        let timer = 0
        let seq = 0
        const ask = async () => {
            window.clearTimeout(timer)
            if (document.hidden) {
                timer = window.setTimeout(ask, REFRESH_MS)
                return
            }
            const mine = ++seq
            const b = map.getBounds()
            // a little more than the view, so a short pan has its heat already
            const dx = (b.getEast() - b.getWest()) * 0.15
            const dy = (b.getNorth() - b.getSouth()) * 0.15
            let next = REFRESH_MS
            try {
                const answer = await api.heard.heat(
                    [b.getWest() - dx, b.getSouth() - dy, b.getEast() + dx, b.getNorth() + dy],
                    map.getZoom(),
                    kinds.split(',') as HeatKind[]
                )
                if (gone || mine !== seq) {
                    return
                }
                setHeat(answer)
                next = answer.pending ? 300 : REFRESH_MS
            } catch {
                // the hub is away: the next round asks again
            }
            if (!gone && mine === seq) {
                timer = window.setTimeout(ask, next)
            }
        }
        const moved = () => {
            window.clearTimeout(timer)
            timer = window.setTimeout(ask, 250)
        }
        void ask()
        map.on('moveend', moved)
        return () => {
            gone = true
            window.clearTimeout(timer)
            map.off('moveend', moved)
        }
    }, [map, kinds])
    return kinds ? heat : undefined
}

/** A cell is 1/2^level of the world, the world 512 px at zoom 0: its size on the screen doubles with every zoom. */
const radius = (level: number): ExpressionSpecification => {
    const atZero = (512 / 2 ** level) * 1.35
    return ['interpolate', ['exponential', 2], ['zoom'], 0, atZero, 24, atZero * 2 ** 24]
}

const thingColor = (t: HeardThing) => (isSensor(t.kind) ? SENSOR_COLORS[t.info.type ?? 'other'] : HEARD_COLORS[t.kind])

const thingName = (t: HeardThing): string =>
    t.kind === 'wifi' ? t.name || '(hidden network)' : t.kind === 'bluetooth' ? t.name || t.key : t.name || t.info.model || 'Sensor'

/** Inside MapView. The heat goes under the map's labels, the dots among the hub's layers. */
export const HeardHeatLayers: React.FC<{ heat?: HeardHeat }> = ({ heat }) => {
    const { map, epoch, dark } = useMap()
    const on = Boolean(heat)
    const latest = useRef(heat)
    latest.current = heat

    const cells = useMemo<GeoJSON.FeatureCollection>(() => {
        if (!heat) {
            return EMPTY
        }
        // a lone network must still show, a hundred must not drown the rest: a log scale up to the view's densest cell
        const top = Math.log1p(Math.max(heat.max, 3))
        return {
            type: 'FeatureCollection',
            features: heat.cells.map(([lon, lat, n]) => ({
                type: 'Feature',
                geometry: { type: 'Point', coordinates: [lon, lat] },
                properties: { w: 0.3 + 0.7 * (Math.log1p(n) / top) }
            }))
        }
    }, [heat])

    useEffect(() => {
        if (!on) {
            return
        }
        try {
            map.addSource(CELLS, { type: 'geojson', data: EMPTY })
            const before = anchor(map)
            map.addLayer(
                {
                    id: CELLS,
                    type: 'heatmap',
                    source: CELLS,
                    paint: {
                        'heatmap-weight': ['get', 'w'],
                        // MapLibre's kernel peaks at 0.4 for a weight of 1: this makes a lone full cell reach the top colour
                        'heatmap-intensity': 2.3,
                        'heatmap-radius': radius(latest.current?.level ?? 16),
                        'heatmap-opacity': dark ? 0.85 : 0.75,
                        'heatmap-color': [
                            'interpolate',
                            ['linear'],
                            ['heatmap-density'],
                            0,
                            'rgba(59,99,235,0)',
                            ...HEAT_RAMP.flat()
                        ] as ExpressionSpecification
                    }
                },
                before && map.getLayer(before) ? before : undefined
            )
        } catch {
            // the style is being replaced: the next epoch adds it
        }
        return () => {
            try {
                if (map.getLayer(CELLS)) {
                    map.removeLayer(CELLS)
                }
                if (map.getSource(CELLS)) {
                    map.removeSource(CELLS)
                }
            } catch {
                // the map is gone
            }
        }
    }, [map, epoch, dark, on])

    useEffect(() => {
        try {
            if (heat && map.getLayer(CELLS)) {
                // the cells and the radius that fits their level change together
                map.setPaintProperty(CELLS, 'heatmap-radius', radius(heat.level))
                ;(map.getSource(CELLS) as GeoJSONSource | undefined)?.setData(cells)
            }
        } catch {
            // between two styles
        }
    }, [map, epoch, dark, on, heat, cells])

    const things = useMemo<GeoJSON.FeatureCollection>(
        () =>
            heat?.things
                ? {
                      type: 'FeatureCollection',
                      features: heat.things.map((t) => ({
                          type: 'Feature',
                          geometry: { type: 'Point', coordinates: [t.lon, t.lat] },
                          // a label only for what has a name: a street of bare addresses says nothing
                          properties: { id: t.id, color: thingColor(t), label: t.name ?? (isSensor(t.kind) ? thingName(t) : '') }
                      }))
                  }
                : EMPTY,
        [heat]
    )
    useMapLayers(
        THINGS,
        things,
        (isDark) => [
            {
                id: THINGS,
                type: 'circle',
                filter: SINGLE,
                paint: {
                    'circle-radius': ['interpolate', ['linear'], ['zoom'], 15, 3, 18, 5.5],
                    'circle-color': ['get', 'color'],
                    'circle-stroke-color': isDark ? '#000' : '#fff',
                    'circle-stroke-width': 1.5
                }
            },
            {
                id: `${THINGS}-label`,
                type: 'symbol',
                minzoom: 17,
                filter: SINGLE,
                layout: {
                    'text-field': ['get', 'label'],
                    'text-font': ['Noto Sans Medium'],
                    'text-size': 10.5,
                    'text-offset': [0, 1.1],
                    'text-optional': true
                },
                paint: {
                    'text-color': isDark ? '#e6edf3' : '#1f2328',
                    'text-halo-color': isDark ? '#000' : '#fff',
                    'text-halo-width': 1.6
                }
            },
            // several on one spot (one router is often several networks): a number, no label, a list on a click;
            // in their colour when they share one
            ...clusterLayers(THINGS, ['case', ['==', ['get', 'color'], 'mixed'], CLUSTER_MIXED, ['get', 'color']], isDark)
        ],
        on,
        THINGS_SOURCE
    )
    return null
}

const THINGS_SOURCE = {
    ...CLUSTERED,
    // one colour while all share it, else 'mixed'
    clusterProperties: {
        color: [
            ['case', ['==', ['accumulated'], ['get', 'color']], ['accumulated'], 'mixed'],
            ['get', 'color']
        ]
    }
}

/** The rows of a cluster's popup: what was heard on that spot, in the hub's order (the most seen first). */
export const thingRows = (heat: HeardHeat | undefined, ids: number[]): ClusterRow[] =>
    ids.flatMap((id) => {
        const t = heat?.things?.find((thing) => thing.id === id)
        return t
            ? [
                  {
                      id: String(t.id),
                      name: thingName(t),
                      note: isSensor(t.kind) ? kindLabel(t.info.type ?? 'other') : t.kind === 'wifi' ? 'Wi-Fi' : 'Bluetooth',
                      color: thingColor(t)
                  }
              ]
            : []
    })

// the panel -------------------------------------------------------------------------------------------

export const HeatRows: React.FC<{ show: HeatShow; onShow: (kind: HeatKind, on: boolean) => void; heat?: HeardHeat }> = ({ show, onShow, heat }) => {
    const any = HEAT_KINDS.some((k) => show[k.kind])
    return (
        <>
            {HEAT_KINDS.map((k) => (
                <div
                    key={k.kind}
                    className='layer-row'
                >
                    <i
                        className='dot'
                        style={{ background: k.color }}
                    />
                    <span className='grow ellipsis'>
                        {k.label}
                        {heat && show[k.kind] && (
                            <span
                                className='dim small'
                                title={`${(heat.inView[k.kind] ?? 0).toLocaleString()} in this view, ${heat.total[k.kind].toLocaleString()} in all`}
                            >
                                {' '}
                                · {(heat.inView[k.kind] ?? 0).toLocaleString()} here
                            </span>
                        )}
                    </span>
                    <Switch
                        on={show[k.kind]}
                        onChange={(on) => onShow(k.kind, on)}
                        label={k.label}
                    />
                </div>
            ))}
            <div className='pane-body dim small'>
                {any && heat ? (
                    <>
                        <div className='heat-legend'>
                            <span>1</span>
                            <i style={{ background: HEAT_RAMP_CSS }} />
                            <span>{Math.max(heat.max, 3).toLocaleString()}</span>
                        </div>
                        Different ones heard in one spot of the map; the scale follows the view.{' '}
                        {heat.pending > 0
                            ? `Still counting: ${plural(heat.pending, 'scan')} to go.`
                            : heat.things
                              ? heat.more
                                  ? 'Too many for dots here: the most seen are shown, zoom in for the rest.'
                                  : 'Each dot is one of them, where it was strongest.'
                              : 'Zoom in to see each one where it was strongest.'}
                    </>
                ) : (
                    'A heat map of what was heard on the way: Wi-Fi and Bluetooth from the scans of your tracks (switched on in a track’s settings), sensors from the Sensors logger. Tire sensors ride around town, so they have a switch of their own; along a track they are shown in any case.'
                )}
            </div>
        </>
    )
}

// the popup -------------------------------------------------------------------------------------------

const signal = (t: HeardThing): string =>
    t.best === null
        ? ''
        : t.kind === 'wifi'
          ? `Strongest here: ${t.best} %`
          : `Strongest here: ${t.best.toFixed(isSensor(t.kind) ? 1 : 0)} ${t.kind === 'bluetooth' ? 'dBm' : 'dB'}`

const seen = (t: HeardThing): string => {
    const times = isSensor(t.kind) ? plural(t.seen, 'transmission') : `in ${plural(t.seen, 'scan')}`
    return t.last - t.first < 60 ? `Heard ${times}, ${dateTime(t.last)}` : `Heard ${times}, ${dateTime(t.first)} to ${dateTime(t.last)}`
}

interface ThingPopupInfo {
    title: string
    lines: string[]
    /** gray lines under them */
    notes?: string[]
    /** the sensor's id on the Sensors page */
    sensor?: number
}

const MAX_OTHERS = 6

/** The thing under the pointer, and the names of the others on the same spot (one router is often several networks). */
export const thingPopup = (heat: HeardHeat | undefined, ids: number[]): ThingPopupInfo | undefined => {
    const found = ids.flatMap((id) => heat?.things?.find((t) => t.id === id) ?? [])
    const t = found[0]
    if (!t) {
        return undefined
    }
    const others = found.slice(1)
    const what =
        t.kind === 'wifi'
            ? ['Wi-Fi', t.info.channel ? `channel ${t.info.channel}` : '', t.info.security || 'open'].filter(Boolean).join(' · ')
            : t.kind === 'bluetooth'
              ? ['Bluetooth', bluetoothKind(t.info)].filter(Boolean).join(' · ')
              : [
                    kindLabel(t.info.type ?? 'other'),
                    sensorIdentity({ model: t.info.model ?? '', ident: t.info.ident ?? null, channel: null }, Boolean(t.name))
                ]
                    .filter(Boolean)
                    .join(' · ')
    return {
        title: thingName(t),
        sensor: isSensor(t.kind) ? Number(t.key) : undefined,
        lines: [what, signal(t)].filter(Boolean),
        notes: [
            !isSensor(t.kind) && thingName(t) !== t.key ? t.key : '',
            t.kind === 'bluetooth' && t.info.changing ? 'Its address changes: the same device comes back under another one' : '',
            seen(t),
            others.length
                ? `Also here: ${others.slice(0, MAX_OTHERS).map(thingName).join(', ')}${others.length > MAX_OTHERS ? ` and ${others.length - MAX_OTHERS} more` : ''}`
                : ''
        ].filter(Boolean)
    }
}
