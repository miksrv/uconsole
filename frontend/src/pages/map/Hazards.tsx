/**
 * Hazards on the map (hub/hazards.py): the areas of weather alerts (from the internet, and the ones heard on the
 * weather radio, drawn from the stored county shapes), the earthquakes of the last week and the wildfires of the
 * state the uConsole is in. The alerts layer is on and empty until there is an alert: its area lights up by itself.
 */
import type * as GeoJSON from 'geojson'
import React, { useEffect, useMemo, useState } from 'react'

import { FreqLink } from '../../components/FreqLink'
import { Icon } from '../../components/Icon'
import { Badge, Button, Switch } from '../../components/ui'
import { PrintButton } from '../../components/PrintButton'
import { useHub } from '../../lib/hub'
import { api, type HazardAlert, type HazardMap, type HazardStatus } from '../../lib/api'
import { dateTime, messageTime, timeAgo } from '../../lib/format'
import { usePoll } from '../../lib/usePoll'
import { COLORS } from '../../map/colors'
import { type Bbox, type CoordFormat, type LngLat } from '../../map/geo'
import { EMPTY, useMap, useMapLayers } from '../../map/MapView'
import { InfoPopup, type Origin, PopupHead } from './Popups'

type HazardLayer = 'alerts' | 'quakes' | 'fires'
export type HazardShow = Record<HazardLayer, boolean>
export const HAZARD_SHOW: HazardShow = { alerts: true, quakes: true, fires: true }

const FONT = ['Noto Sans Medium']
const HOUR = 3600

/** What the hub knows, asked once a minute (the hub answers "the same" until a source changed). */
export const useHazardMap = (): HazardMap | undefined => usePoll(api.hazards.map, 60000).data

type Props = Record<string, unknown>
const propsOf = (feature: GeoJSON.Feature): Props => (feature.properties ?? {}) as Props

/** Every feature with this id (a wildfire is a point and a perimeter). */
const findAll = (data: HazardMap | undefined, id: string): GeoJSON.Feature[] =>
    data ? [data.alerts, data.quakes, data.fires, data.perimeters].flatMap((c) => c.features.filter((f) => propsOf(f).id === id)) : []

const pointsOf = (geometry: GeoJSON.Geometry): LngLat[] => {
    if (geometry.type === 'Point') {
        return [[geometry.coordinates[0], geometry.coordinates[1]]]
    }
    if (geometry.type === 'Polygon') {
        return geometry.coordinates[0] as LngLat[]
    }
    if (geometry.type === 'MultiPolygon') {
        return geometry.coordinates.flatMap((polygon) => polygon[0] as LngLat[])
    }
    return []
}

/** Where a hazard is, for the link `#/map/hazard/<id>`: the box to show and the spot for its popup. */
export const hazardPlace = (data: HazardMap | undefined, id: string): { box: Bbox; at: LngLat; point: boolean } | undefined => {
    const found = findAll(data, id)
    const points = found.flatMap((f) => pointsOf(f.geometry))
    if (!points.length) {
        return undefined
    }
    const box: Bbox = [Infinity, Infinity, -Infinity, -Infinity]
    for (const [lon, lat] of points) {
        box[0] = Math.min(box[0], lon)
        box[1] = Math.min(box[1], lat)
        box[2] = Math.max(box[2], lon)
        box[3] = Math.max(box[3], lat)
    }
    const point = found.find((f) => f.geometry.type === 'Point')
    return {
        box,
        at: point ? (pointsOf(point.geometry)[0] as LngLat) : [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2],
        point: found.every((f) => f.geometry.type === 'Point')
    }
}

// marks: an earthquake is a square, a wildfire a triangle (Map and layers shows the same shapes) -------------

type Mark = 'square' | 'triangle'

/** Signed distance from a point to the shape, in units of its half size (negative inside). */
const DISTANCE: Record<Mark, (x: number, y: number) => number> = {
    square: (x, y) => Math.max(Math.abs(x), Math.abs(y)) - 0.86,
    // equilateral, pointing up (y grows down in the image), its centre of area in the middle
    triangle: (x, y) => {
        const r = 0.6
        return Math.max(y - r, 0.866 * x - 0.5 * y - r, -0.866 * x - 0.5 * y - r)
    }
}

const MARK_PX = 32 // the shape's size in the image; 16 px on the screen at icon-size 1
const MARK_BUFFER = 8

/** A real SDF (MapLibre's scale: the edge at 0.75, 8 px of distance per unit), so the outline stays clean at any size. */
const markImage = (mark: Mark): ImageData => {
    const size = MARK_PX + 2 * MARK_BUFFER
    const image = new ImageData(size, size)
    const half = MARK_PX / 2
    for (let py = 0; py < size; py++) {
        for (let px = 0; px < size; px++) {
            const d = DISTANCE[mark]((px + 0.5 - size / 2) / half, (py + 0.5 - size / 2) / half) * half
            image.data[(py * size + px) * 4 + 3] = Math.round(255 * Math.min(1, Math.max(0, 0.75 - d / 8)))
        }
    }
    return image
}

const useMarks = () => {
    const { map, epoch } = useMap()
    useEffect(() => {
        try {
            for (const mark of ['square', 'triangle'] as Mark[]) {
                if (!map.hasImage(`hazard-${mark}`)) {
                    map.addImage(`hazard-${mark}`, markImage(mark), { sdf: true, pixelRatio: 2 })
                }
            }
        } catch {
            // between two styles
        }
    }, [map, epoch])
}

/** Icon size for a width on the screen in px. */
const iconSize = (stops: [number, number][]): number[] => stops.flatMap(([value, px]) => [value, px / (MARK_PX / 2)])

const levelColor = ['match', ['get', 'level'], 'alert', COLORS.hazardAlert, 'test', COLORS.hazardTest, COLORS.hazardNotice] as unknown as string

export const HazardLayers: React.FC<{ data?: HazardMap; show: HazardShow }> = ({ data, show }) => {
    useMarks()
    // an earthquake's colour is its age: counted when the data comes (once a minute at most)
    const quakes = useMemo<GeoJSON.FeatureCollection>(() => {
        if (!data) {
            return EMPTY
        }
        const now = Date.now() / 1000
        return {
            type: 'FeatureCollection',
            // the strongest last: drawn on top
            features: [...data.quakes.features]
                .sort((a, b) => Number(propsOf(a).mag) - Number(propsOf(b).mag))
                .map((f) => ({
                    ...f,
                    properties: { ...f.properties, hours: (now - Number(propsOf(f).time)) / HOUR, label: `M ${Number(propsOf(f).mag).toFixed(1)}` }
                }))
        }
    }, [data])

    useMapLayers(
        'hazard-alerts',
        data?.alerts ?? EMPTY,
        (dark) => [
            {
                id: 'hazard-alerts',
                type: 'fill',
                // an advisory covers half a state: pale, so the map under it stays readable; where the device is, stronger
                paint: {
                    'fill-color': levelColor,
                    'fill-opacity': ['case', ['==', ['get', 'level'], 'alert'], ['case', ['get', 'near'], 0.22, 0.14], ['get', 'near'], 0.1, 0.05]
                }
            },
            {
                id: 'hazard-alerts-line',
                type: 'line',
                // a thin, faint outline (user's choice 2026-12-16: the areas must not stand out): only a warning is clearer
                paint: {
                    'line-color': levelColor,
                    'line-width': ['case', ['get', 'near'], 1.5, 1],
                    'line-opacity': ['case', ['==', ['get', 'level'], 'alert'], 0.6, ['get', 'near'], 0.4, 0.22]
                }
            },
            {
                id: 'hazard-alerts-label',
                type: 'symbol',
                minzoom: 6,
                filter: ['!=', ['get', 'level'], 'notice'],
                layout: { 'text-field': ['get', 'title'], 'text-font': FONT, 'text-size': 11, 'text-optional': true },
                paint: { 'text-color': dark ? '#fecaca' : '#991b1b', 'text-halo-color': dark ? '#000' : '#fff', 'text-halo-width': 1.6 }
            }
        ],
        show.alerts
    )
    useMapLayers(
        'hazard-perimeters',
        data?.perimeters ?? EMPTY,
        () => [
            { id: 'hazard-fire-areas', type: 'fill', paint: { 'fill-color': COLORS.fire, 'fill-opacity': 0.35 } },
            { id: 'hazard-fire-areas-line', type: 'line', paint: { 'line-color': COLORS.fire, 'line-width': 1.5 } }
        ],
        show.fires
    )
    useMapLayers(
        'hazard-quakes',
        quakes,
        (dark) => [
            {
                id: 'hazard-quakes',
                type: 'symbol',
                layout: {
                    'icon-image': 'hazard-square',
                    'icon-size': [
                        'interpolate',
                        ['linear'],
                        ['get', 'mag'],
                        ...iconSize([
                            [1.5, 6],
                            [3, 11],
                            [4.5, 19],
                            [6, 31],
                            [7.5, 48]
                        ])
                    ],
                    'icon-allow-overlap': true,
                    'icon-ignore-placement': true,
                    // the strongest under the weaker ones, like the circles were
                    'symbol-sort-key': ['-', ['get', 'mag']]
                },
                paint: {
                    // the last hour, the last day, up to a week
                    'icon-color': ['step', ['get', 'hours'], COLORS.quake, 1, COLORS.quakeDay, 24, COLORS.quakeWeek],
                    'icon-opacity': ['step', ['get', 'hours'], 0.85, 1, 0.7, 24, 0.45],
                    'icon-halo-color': dark ? '#000' : '#fff',
                    'icon-halo-width': 1.2
                }
            },
            {
                id: 'hazard-quakes-label',
                type: 'symbol',
                minzoom: 6,
                filter: ['>=', ['get', 'mag'], 3],
                layout: {
                    'text-field': ['get', 'label'],
                    'text-font': FONT,
                    'text-size': 11,
                    'text-offset': [0, 1.3],
                    'text-anchor': 'top',
                    'text-optional': true
                },
                paint: { 'text-color': dark ? '#fecaca' : '#7f1d1d', 'text-halo-color': dark ? '#000' : '#fff', 'text-halo-width': 1.6 }
            }
        ],
        show.quakes
    )
    useMapLayers(
        'hazard-fires',
        data?.fires ?? EMPTY,
        (dark) => [
            {
                id: 'hazard-fires',
                type: 'symbol',
                layout: {
                    'icon-image': 'hazard-triangle',
                    'icon-size': [
                        'interpolate',
                        ['linear'],
                        ['coalesce', ['get', 'acres'], 0],
                        ...iconSize([
                            [0, 11],
                            [100, 14],
                            [1000, 18],
                            [10000, 24],
                            [100000, 32]
                        ])
                    ],
                    'icon-allow-overlap': true,
                    'icon-ignore-placement': true,
                    'symbol-sort-key': ['-', ['coalesce', ['get', 'acres'], 0]]
                },
                paint: {
                    'icon-color': COLORS.fire,
                    'icon-halo-color': dark ? '#000' : '#fff',
                    'icon-halo-width': 1.6
                }
            },
            {
                id: 'hazard-fires-label',
                type: 'symbol',
                minzoom: 7,
                layout: {
                    'text-field': ['get', 'name'],
                    'text-font': FONT,
                    'text-size': 11,
                    'text-offset': [0, 1.2],
                    'text-anchor': 'top',
                    'text-optional': true
                },
                paint: { 'text-color': dark ? '#fed7aa' : '#7c2d12', 'text-halo-color': dark ? '#000' : '#fff', 'text-halo-width': 1.6 }
            }
        ],
        show.fires
    )
    return null
}

// the rows of Map and layers --------------------------------------------------------------------

const ROWS: { key: HazardLayer; label: string; color: string; mark?: Mark; source: 'nws' | 'quakes' | 'fires' }[] = [
    { key: 'alerts', label: 'Weather alerts', color: COLORS.hazardAlert, source: 'nws' },
    { key: 'quakes', label: 'Earthquakes', color: COLORS.quake, mark: 'square', source: 'quakes' },
    { key: 'fires', label: 'Wildfires', color: COLORS.fire, mark: 'triangle', source: 'fires' }
]

const REASON: Partial<Record<NonNullable<HazardStatus['reason']>, string>> = {
    off: 'Asking the internet is off (Settings). Alerts heard on the weather radio are still drawn.',
    offline: 'No internet: shown as it was known last.',
    'no-position': 'The position of the uConsole is not known: nothing is asked.',
    outside: 'Outside the United States: these sources cover the US only.',
    counties: 'The county shapes are not on the uConsole yet: they are downloaded once there is internet.'
}

export const HazardRows: React.FC<{ show: HazardShow; onShow: (key: HazardLayer, on: boolean) => void; data?: HazardMap; status?: HazardStatus }> = ({
    show,
    onShow,
    data,
    status
}) => {
    const counts: Record<HazardLayer, number | undefined> = {
        alerts: data?.alerts.features.filter((f) => propsOf(f).level !== 'test').length,
        quakes: data?.quakes.features.length,
        fires: data?.fires.features.length
    }
    return (
        <>
            {ROWS.map((row) => {
                const time = data?.times[row.source]
                return (
                    <div
                        key={row.key}
                        className='layer-row'
                    >
                        <i
                            className={row.mark ? `dot ${row.mark}` : 'dot'}
                            style={{ background: row.color }}
                        />
                        <span className='grow ellipsis'>
                            {row.label}
                            {counts[row.key] !== undefined && (
                                <span
                                    className='dim small'
                                    title={time ? `As known ${dateTime(time)}` : 'Not asked yet'}
                                >
                                    {' '}
                                    · {counts[row.key]}
                                    {time ? `, ${timeAgo(time, { now: status?.now })}` : ''}
                                </span>
                            )}
                        </span>
                        <Switch
                            on={show[row.key]}
                            onChange={(on) => onShow(row.key, on)}
                            label={row.label}
                        />
                    </div>
                )
            })}
            <div className='pane-body dim small'>
                {(status?.reason && REASON[status.reason]) ||
                    `Everything in ${status?.state ?? 'the state the uConsole is in'}, from the internet. An alert's area is red for a warning that is due now, amber for an advisory or a watch, gray for a radio test. Earthquakes (squares): larger is stronger; red in the last hour, orange in the last day, gray up to a week.`}
            </div>
        </>
    )
}

// popups --------------------------------------------------------------------------------------------

interface PopupProps {
    ids: string[]
    at: LngLat
    data?: HazardMap
    format: CoordFormat
    onFormat: () => void
    origin?: Origin
    onClose: () => void
}

/** NWS text comes wrapped at about 70 columns: one line break is a space, an empty line starts a paragraph. */
const unwrap = (text: string): string => text.replace(/([^\n])\n(?=[^\n])/g, '$1 ')

const acresText = (acres: unknown): string =>
    typeof acres === 'number' ? (acres >= 1 ? `${Math.round(acres).toLocaleString()} acres` : 'Under 1 acre') : 'Size not known'

/** An alert's area: what, until when, where, and the forecaster's text (asked when the popup opens). */
const AlertBody: React.FC<{ props: Props }> = ({ props }) => {
    const id = String(props.id)
    const radio = props.source === 'radio'
    const { printing } = useHub()
    const [detail, setDetail] = useState<HazardAlert>()
    useEffect(() => {
        setDetail(undefined)
        if (radio) {
            return
        }
        let gone = false
        api.hazards.alert(id.slice(2)).then(
            (found) => !gone && setDetail(found),
            () => undefined
        )
        return () => {
            gone = true
        }
    }, [id, radio])
    const until = typeof props.until === 'number' ? props.until : undefined
    return (
        <>
            <div className='row wrap'>
                {props.level === 'alert' ? (
                    <Badge tone='red'>Warning</Badge>
                ) : props.level === 'test' ? (
                    <Badge>Test</Badge>
                ) : (
                    <Badge tone='amber'>Advisory</Badge>
                )}
                {Boolean(props.near) && <Badge tone='red'>Here</Badge>}
                {until && <span className='dim small'>until {messageTime(until)}</span>}
            </div>
            <div className='dim small clamp-2'>{String(props.areas ?? '')}</div>
            {radio ? (
                <div className='dim small'>
                    Heard on the weather radio
                    {typeof props.frequency === 'number' && (
                        <>
                            , <FreqLink mhz={props.frequency} />
                        </>
                    )}
                    . Drawn as the whole counties it named.
                </div>
            ) : (
                detail && (
                    <div className='hazard-text'>
                        {detail.headline && <strong>{detail.headline}</strong>}
                        {detail.description && <p>{unwrap(detail.description)}</p>}
                        {detail.instruction && <p>{unwrap(detail.instruction)}</p>}
                        {detail.sender && <span className='dim small'>{detail.sender}</span>}
                    </div>
                )
            )}
            {(radio || printing) && (
                <div className='popup-actions'>
                    {radio && (
                        <Button
                            icon='noaa'
                            href='#/noaa'
                        >
                            NOAA
                        </Button>
                    )}
                    <PrintButton
                        what={`cards/hazard/${encodeURIComponent(id)}`}
                        title={String(props.title ?? 'Alert')}
                    >
                        Print
                    </PrintButton>
                </div>
            )}
        </>
    )
}

/** The popup of whatever hazard was clicked. Several alerts over one spot are leafed through. */
export const HazardPopup: React.FC<PopupProps> = ({ ids, at, data, format, onFormat, origin, onClose }) => {
    const [index, setIndex] = useState(0)
    const { printing } = useHub()
    useEffect(() => setIndex(0), [ids.join(',')]) // eslint-disable-line react-hooks/exhaustive-deps
    const id = ids[Math.min(index, ids.length - 1)]
    const feature = findAll(data, id)[0]
    if (!feature) {
        return (
            <InfoPopup
                title='No longer there'
                lines={['This alert or event is no longer in what the hub knows.']}
                at={at}
                format={format}
                onFormat={onFormat}
                origin={origin}
                onClose={onClose}
            />
        )
    }
    const props = propsOf(feature)
    if (id.startsWith('q-')) {
        const time = Number(props.time)
        return (
            <InfoPopup
                title={`Earthquake M ${Number(props.mag).toFixed(1)}`}
                lines={[String(props.place ?? ''), timeAgo(time), Boolean(props.tsunami) && 'Tsunami information was issued']}
                notes={[
                    dateTime(time),
                    typeof props.depth === 'number' && `Depth ${props.depth.toFixed(0)} km`,
                    typeof props.felt === 'number' && props.felt > 0 && `Felt: ${props.felt.toLocaleString()} reports`
                ]}
                at={at}
                format={format}
                onFormat={onFormat}
                origin={origin}
                onClose={onClose}
            >
                <div
                    className='popup-actions'
                    hidden={typeof props.url !== 'string' && !printing}
                >
                    {typeof props.url === 'string' && (
                        <Button
                            icon='external'
                            href={props.url}
                            external
                        >
                            USGS
                        </Button>
                    )}
                    <PrintButton
                        what={`cards/hazard/${encodeURIComponent(id)}`}
                        title={`Earthquake M ${Number(props.mag).toFixed(1)}`}
                    >
                        Print
                    </PrintButton>
                </div>
            </InfoPopup>
        )
    }
    if (id.startsWith('f-')) {
        return (
            <InfoPopup
                title={`Wildfire ${String(props.name ?? '')}`}
                lines={[
                    [acresText(props.acres), typeof props.contained === 'number' && `${props.contained} % contained`].filter(Boolean).join(' · '),
                    typeof props.county === 'string' && `${props.county} County`
                ]}
                notes={[
                    typeof props.discovered === 'number' && `Discovered ${dateTime(props.discovered)}`,
                    typeof props.modified === 'number' && `Updated ${timeAgo(props.modified)}`
                ]}
                at={at}
                format={format}
                onFormat={onFormat}
                origin={origin}
                onClose={onClose}
            />
        )
    }
    return (
        <div className='popup hazard-popup'>
            <PopupHead
                title={String(props.title ?? 'Alert')}
                onClose={onClose}
            />
            <AlertBody
                key={id}
                props={props}
            />
            {ids.length > 1 && (
                <div className='row hazard-pager'>
                    <Button
                        size='sm'
                        aria-label='Previous alert here'
                        disabled={index === 0}
                        onClick={() => setIndex(index - 1)}
                    >
                        <Icon name='back' />
                    </Button>
                    <span className='dim small'>
                        {index + 1} of {ids.length} alerts here
                    </span>
                    <Button
                        size='sm'
                        aria-label='Next alert here'
                        disabled={index >= ids.length - 1}
                        onClick={() => setIndex(index + 1)}
                    >
                        <Icon name='forward' />
                    </Button>
                </div>
            )}
        </div>
    )
}
