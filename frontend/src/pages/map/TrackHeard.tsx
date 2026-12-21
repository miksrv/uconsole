/**
 * What was heard along the shown track (prototype, 2026-12-15): sensor transmissions as dots on the line,
 * Bluetooth and Wi-Fi scans as soft circles sized by how many devices each scan saw. Only with a track
 * shown: a tire pressure sensor or a phone means something only as "here, at that moment".
 */
import type * as GeoJSON from 'geojson'
import React, { useMemo, useState } from 'react'

import { Switch } from '../../components/ui'
import type { BtCompanion, BtDescription, HeardScan, HeardTransmission, TrackHeard } from '../../lib/api'
import { bluetoothKind, clockTime, formatDuration, formatMeters, plural } from '../../lib/format'
import { HEARD_COLORS, SENSOR_COLORS } from '../../map/colors'
import { EMPTY, type OverlayLayer, useMapLayers } from '../../map/MapView'
import type { SensorMoment } from './SensorPopup'
import { KINDS, fieldInfo, formatValue, mainValues, sensorIdentity, sensorTitle } from '../sensors/fields'

type HeardKind = 'sensors' | 'bluetooth' | 'wifi'
export type HeardShow = Record<HeardKind, boolean>
export const HEARD_SHOW: HeardShow = {
    sensors: true,
    bluetooth: true,
    wifi: true
}

/** Transmissions of one sensor within a minute are one dot ("x3"). */
interface SensorDot {
    first: HeardTransmission
    last: HeardTransmission
    count: number
}

const sensorDots = (list: HeardTransmission[]): SensorDot[] => {
    const dots: SensorDot[] = []
    const open = new Map<number, SensorDot>()
    for (const t of list) {
        const dot = open.get(t.device)
        if (dot && t.time - dot.last.time < 60) {
            dot.last = t
            dot.count += 1
        } else {
            const fresh = { first: t, last: t, count: 1 }
            dots.push(fresh)
            open.set(t.device, fresh)
        }
    }
    return dots
}

// the sensor's type as the hub gives it (sensorsdb.kind), the legend in the order of KINDS
const sensorColor = (t: HeardTransmission) => SENSOR_COLORS[t.kind] ?? SENSOR_COLORS.other

const placed = <T extends { lon: number | null; lat: number | null }>(items: T[], props: (item: T, index: number) => Record<string, unknown>) => ({
    type: 'FeatureCollection' as const,
    features: items.flatMap((item, index) =>
        item.lon === null || item.lat === null
            ? []
            : [
                  {
                      type: 'Feature' as const,
                      geometry: {
                          type: 'Point' as const,
                          coordinates: [item.lon, item.lat]
                      },
                      properties: props(item, index)
                  }
              ]
    )
})

const scanLayer =
    (id: string, color: string) =>
    (dark: boolean): OverlayLayer[] => [
        {
            id,
            type: 'circle' as const,
            paint: {
                // sqrt-ish: 1 device is a speck, 30 a blob
                'circle-radius': ['interpolate', ['linear'], ['get', 'n'], 0, 2, 3, 5, 10, 9, 30, 16, 80, 24],
                'circle-color': color,
                'circle-opacity': 0.22,
                'circle-stroke-color': color,
                'circle-stroke-width': 1,
                'circle-stroke-opacity': dark ? 0.7 : 0.5
            }
        }
    ]

export const HeardLayers: React.FC<{
    heard?: TrackHeard
    show: HeardShow
    visible: boolean
}> = ({ heard, show, visible }) => {
    const dots = useMemo(() => sensorDots(heard?.sensors ?? []), [heard])
    const sensors = useMemo<GeoJSON.FeatureCollection>(
        () =>
            heard
                ? placed(
                      dots.map((d) => ({ ...d, lon: d.first.lon, lat: d.first.lat })),
                      (d, index) => ({
                          index,
                          color: sensorColor(d.first),
                          label: d.count > 1 ? `${d.first.type || d.first.model} ×${d.count}` : d.first.type || d.first.model
                      })
                  )
                : EMPTY,
        [heard, dots]
    )
    const bluetooth = useMemo(
        () =>
            heard
                ? placed(
                      // a scan that heard only the user's own devices has nothing to draw
                      heard.bluetooth.map((s) => (s.n > 0 ? s : { ...s, lon: null, lat: null })),
                      (s, index) => ({ index, n: s.n })
                  )
                : EMPTY,
        [heard]
    )
    const wifi = useMemo(() => (heard ? placed(heard.wifi, (s, index) => ({ index, n: s.n })) : EMPTY), [heard])

    useMapLayers('heard-wifi', wifi, scanLayer('heard-wifi', HEARD_COLORS.wifi), visible && show.wifi)
    useMapLayers('heard-bluetooth', bluetooth, scanLayer('heard-bluetooth', HEARD_COLORS.bluetooth), visible && show.bluetooth)
    useMapLayers(
        'heard-sensors',
        sensors,
        (dark) => [
            {
                id: 'heard-sensors',
                type: 'circle',
                paint: {
                    'circle-radius': 6.5,
                    'circle-color': ['get', 'color'],
                    'circle-stroke-color': dark ? '#000' : '#fff',
                    'circle-stroke-width': 2
                }
            },
            {
                id: 'heard-sensors-label',
                type: 'symbol',
                minzoom: 13,
                layout: {
                    'text-field': ['get', 'label'],
                    'text-font': ['Noto Sans Medium'],
                    'text-size': 11,
                    'text-offset': [0, 1.3],
                    'text-optional': true
                },
                paint: {
                    'text-color': ['get', 'color'],
                    'text-halo-color': dark ? '#000' : '#fff',
                    'text-halo-width': 1.6
                }
            }
        ],
        visible && show.sensors
    )
    return null
}

// the panel: one row per kind under the shown track ------------------------------------------------

const unplaced = (items: Array<{ lon: number | null }>) => items.filter((i) => i.lon === null).length

export const HeardRows: React.FC<{
    heard?: TrackHeard
    show: HeardShow
    onShow: (kind: HeardKind, on: boolean) => void
}> = ({ heard, show, onShow }) => {
    if (!heard) {
        return <div className='dim small heard-rows'>Reading what was heard…</div>
    }
    // sensors (not transmissions) of each kind heard on this track
    const sensorLegend = KINDS.map((k) => ({
        kind: k.value,
        label: k.label,
        count: new Set(heard.sensors.filter((t) => t.kind === k.value).map((t) => t.device)).size
    })).filter((k) => k.count > 0)
    const devices = (scans: HeardScan[]) => new Set(scans.flatMap((s) => s.items.map((i) => String(i[0])))).size
    const rows: Array<{
        kind: HeardKind
        label: string
        color: string
        note: string
        detail: string
        total: number
        off: number
    }> = [
        {
            kind: 'sensors',
            label: 'Sensors',
            color:
                sensorLegend.length === 1
                    ? SENSOR_COLORS[sensorLegend[0].kind]
                    : `conic-gradient(${sensorLegend.map((k, i) => `${SENSOR_COLORS[k.kind]} ${(i * 360) / sensorLegend.length}deg ${((i + 1) * 360) / sensorLegend.length}deg`).join(', ')})`,
            total: heard.sensors.length,
            off: unplaced(heard.sensors),
            note: `${new Set(heard.sensors.map((s) => s.device)).size}`,
            detail: `${new Set(heard.sensors.map((s) => s.device)).size} sensors, ${heard.sensors.length} transmissions`
        },
        {
            kind: 'bluetooth',
            label: 'Bluetooth',
            color: HEARD_COLORS.bluetooth,
            total: heard.bluetooth.length,
            off: unplaced(heard.bluetooth),
            note: `${devices(heard.bluetooth)}`,
            detail: `${devices(heard.bluetooth)} devices in ${heard.bluetooth.length} scans`
        },
        {
            kind: 'wifi',
            label: 'Wi-Fi',
            color: HEARD_COLORS.wifi,
            total: heard.wifi.length,
            off: unplaced(heard.wifi),
            note: `${devices(heard.wifi)}`,
            detail: `${devices(heard.wifi)} networks in ${heard.wifi.length} scans`
        }
    ]
    return (
        <div className='heard-rows'>
            {rows
                .filter((r) => r.total > 0)
                .map((r) => (
                    <React.Fragment key={r.kind}>
                        <div className='layer-row'>
                            <i
                                className='dot'
                                style={{ background: r.color }}
                            />
                            <span
                                className='grow ellipsis'
                                title={`${r.detail}${r.off > 0 ? `; ${r.off} heard without a GPS fix are not on the map` : ''}`}
                            >
                                {r.label}
                                <span className='dim small'>
                                    {' '}
                                    · {r.note}
                                    {r.off > 0 && ` · ${r.total - r.off}/${r.total} on map`}
                                </span>
                            </span>
                            <Switch
                                on={show[r.kind]}
                                onChange={(on) => onShow(r.kind, on)}
                                label={r.label}
                            />
                        </div>
                        {r.kind === 'bluetooth' && heard.companions.length > 0 && <Companions list={heard.companions} />}
                        {r.kind === 'sensors' && show.sensors && (
                            <div className='heard-legend dim small'>
                                {sensorLegend.map((k) => (
                                    <span key={k.kind}>
                                        <i
                                            className='dot'
                                            style={{ background: SENSOR_COLORS[k.kind] }}
                                        />
                                        {k.label} {k.count}
                                    </span>
                                ))}
                            </div>
                        )}
                    </React.Fragment>
                ))}
            {rows.every((r) => r.total === 0) && <div className='dim small'>Nothing else was recorded with this track.</div>}
        </div>
    )
}

/** The Bluetooth devices kept off this track's map: the user's own and whatever moved with the user. */
const Companions: React.FC<{ list: BtCompanion[] }> = ({ list }) => {
    const [open, setOpen] = useState(false)
    const moving = list.filter((c) => c.why === 'moving').length
    const own = list.length - moving
    return (
        <div className='heard-legend heard-companions dim small'>
            <button
                type='button'
                className='link'
                aria-expanded={open}
                onClick={() => setOpen(!open)}
            >
                {[own ? `${own} yours` : '', moving ? `${moving} moved with you` : ''].filter(Boolean).join(', ')}: not on the map
            </button>
            {open &&
                list.map((c) => (
                    <div
                        key={c.address}
                        className='ellipsis'
                        title={c.address}
                    >
                        {c.name || bluetoothKind({ ...c, own: false }) || c.address}
                        {' · '}
                        {c.why === 'moving' && c.meters !== undefined
                            ? `${formatMeters(c.meters)}, ${formatDuration(c.seconds ?? 0)}`
                            : c.why === 'paired'
                              ? 'paired with the uConsole'
                              : 'in My devices'}
                    </div>
                ))}
        </div>
    )
}

// popups ---------------------------------------------------------------------------------------------

export interface HeardPopupInfo {
    title: string
    lines: string[]
    /** gray lines under them */
    notes?: string[]
    sensor?: number
    /** what the sensor said at this dot (pages/map/SensorPopup.tsx) */
    moment?: SensorMoment
}

const MAX_LIST = 8

export const heardPopup = (heard: TrackHeard, layer: string, index: number): HeardPopupInfo | undefined => {
    if (layer === 'heard-sensors') {
        const dot = sensorDots(heard.sensors)[index]
        if (!dot) {
            return undefined
        }
        const t = dot.last
        const when = dot.count > 1 ? `${clockTime(dot.first.time, true)} – ${clockTime(t.time, true)}, ${dot.count} times` : clockTime(t.time, true)
        return {
            title: sensorTitle(t),
            sensor: t.device,
            moment: { values: t.values, when, rssi: t.rssi, snr: t.snr },
            lines: [
                [t.type, sensorIdentity(t, Boolean(t.name))].filter(Boolean).join(' · '),
                `Heard ${when}`,
                mainValues(t.values)
                    .filter(([k]) => fieldInfo(k).unit) // a bare number (state, flags) says nothing here
                    .slice(0, 4)
                    .map(([k, v]) => formatValue(k, v))
                    .join(' · '),
                t.rssi !== null ? `Signal ${t.rssi.toFixed(1)} dB${t.snr !== null ? `, SNR ${t.snr.toFixed(0)} dB` : ''}` : '',
                t.heardBefore > dot.count ? `Heard ${t.heardBefore} times in all` : 'Heard only on this trip'
            ].filter(Boolean)
        }
    }
    const scans = layer === 'heard-bluetooth' ? heard.bluetooth : heard.wifi
    const scan = scans[index]
    if (!scan) {
        return undefined
    }
    const bt = layer === 'heard-bluetooth'
    const list = scan.items
        .slice(0, MAX_LIST)
        .map((i) =>
            bt
                ? [i[1] ?? i[0], bluetoothKind(i[3] as BtDescription | undefined), i[2] !== null ? `${i[2]} dBm` : ''].filter(Boolean).join(' · ')
                : `${i[1] || '(hidden)'}  ch ${i[2] ?? '?'} · ${i[3]}%`
        )
    return {
        title: `${bt ? 'Bluetooth' : 'Wi-Fi'}: ${plural(scan.n, bt ? 'device' : 'network')}`,
        lines: list,
        notes: [`Scan at ${clockTime(scan.time, true)}`, scan.n > MAX_LIST ? `and ${scan.n - MAX_LIST} more` : ''].filter(Boolean)
    }
}
