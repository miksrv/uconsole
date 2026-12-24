/**
 * The Sondes map: the sondes in the air with their paths and where they come down, the launch sites around,
 * and the paths of old flights (where they usually go). `focus` is one flight (`#/sondes/map/<id>`): its
 * whole path, old or not. A click on a sonde or on a path opens a small card of that flight, with the way to
 * its page. Loaded with MapLibre, when the tab is first opened.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react'
import type { Map as MapLibre, MapMouseEvent } from 'maplibre-gl'

import { Icon } from '../../components/Icon'
import { Button, Empty } from '../../components/ui'
import { api, type SondeFlight } from '../../lib/api'
import { formatDuration, messageTime } from '../../lib/format'
import { readPrefs, writePrefs } from '../../lib/prefs'
import { usePoll } from '../../lib/usePoll'
import { boundsOf, type LngLat } from '../../map/geo'
import { PositionLayer } from '../../map/layers'
import { LiveGpsControl } from '../../map/LiveGpsControl'
import { MapPopup, MapView } from '../../map/MapView'
import { type MapSonde, type SondeMark, SondeMarksLayer, SondePathsLayer, SondesLayer } from '../../map/sondeLayers'
import { TerrainLayer } from '../../map/terrain'
import { PopupHead, RouteHere } from '../map/Popups'
import { useBasemap } from '../map/useBasemaps'
import { flightMarks, flightPath, landingLabel } from './mapParts'
import { flightMapHref, formatClimb, formatDistance, formatHeight, PHASE, siteName } from './util'

const KEY = 'hub.sondes.map'
const DEFAULTS = { past: true, sites: true }

const SondeMap: React.FC<{ focus?: number; running: boolean; onOpen: (id: number) => void; onUnfocus: () => void }> = ({
    focus,
    running,
    onOpen,
    onUnfocus
}) => {
    const { basemap, flavor, relief, ready } = useBasemap()
    const [map, setMap] = useState<MapLibre | null>(null)
    const [prefs, setPrefsState] = useState(() => readPrefs(KEY, DEFAULTS))
    const setPrefs = (patch: Partial<typeof DEFAULTS>) => {
        const next = { ...prefs, ...patch }
        setPrefsState(next)
        writePrefs(KEY, next)
    }

    const air = usePoll(api.sondes.air, 5000, 30000)
    const past = usePoll(() => (prefs.past ? api.sondes.paths() : Promise.resolve(undefined)), 120000, undefined, [prefs.past])
    const sites = usePoll(() => api.sondes.settings().then((s) => s.sites), 600000)
    const [slow, setSlow] = useState(false)
    const picked = usePoll(() => (focus === undefined ? Promise.resolve(undefined) : api.sondes.flight(focus)), slow ? 120000 : 10000, undefined, [
        focus,
        slow
    ])
    const flight = picked.data?.id === focus ? picked.data : undefined
    // a flight that is over changes no more: asked for rarely (it may still be heard again)
    const over = flight?.phase === 'lost'
    useEffect(() => setSlow(over), [over])
    const station = air.data?.station
    const inAir = air.data?.sondes ?? []

    const sondes = useMemo<MapSonde[]>(() => {
        const list: MapSonde[] = inAir.map((s) => ({
            id: s.id,
            lat: s.lat,
            lon: s.lon,
            label: `${s.serial}\n${formatHeight(s.alt)} ${formatClimb(s.velV)}`,
            falling: s.phase === 'descent'
        }))
        // the flight looked at, when it is not in the air any more: where it was last heard
        if (flight?.lastPlace && !list.some((s) => s.id === flight.id)) {
            list.push({
                id: flight.id,
                lat: flight.lastPlace.lat,
                lon: flight.lastPlace.lon,
                label: `${flight.serial}\n${formatHeight(flight.lastPlace.alt)}`,
                falling: flight.maxAlt !== null && flight.maxAlt - flight.lastPlace.alt > 300,
                lost: true
            })
        }
        return list
    }, [inAir, flight])

    const focusPath = useMemo(() => (flight ? flightPath(flight) : undefined), [flight])
    // the paths, each with the flight it belongs to (a click on one asks whose it is)
    const line = (f: { id: number; path: [number, number, number][] }) => ({ id: f.id, path: f.path.map((p) => [p[0], p[1]] as LngLat) })
    const main = useMemo(
        // one flight looked at: only its path is drawn in full, the others in the air go with the old ones
        () => (focus !== undefined ? (focusPath ? [{ id: focus, path: focusPath }] : []) : inAir.map(line)),
        [inAir, focus, focusPath]
    )
    const old = useMemo(() => {
        const shown = new Set([...inAir.map((s) => s.id), ...(focus === undefined ? [] : [focus])])
        return [
            ...(focus === undefined ? [] : inAir.filter((s) => s.id !== focus).map(line)),
            ...(prefs.past ? (past.data ?? []).filter((p) => !shown.has(p.id)).map(line) : [])
        ]
    }, [past.data, prefs.past, inAir, focus])
    const mainPaths = useMemo(() => main.map((l) => l.path), [main])
    const mainIds = useMemo(() => main.map((l) => l.id), [main])
    const oldPaths = useMemo(() => old.map((l) => l.path), [old])
    const oldIds = useMemo(() => old.map((l) => l.id), [old])

    const marks = useMemo<SondeMark[]>(() => {
        const list: SondeMark[] = []
        if (prefs.sites) {
            for (const site of sites.data ?? []) {
                list.push({ at: [site.lon, site.lat], kind: 'site', label: siteName(site) })
            }
        }
        for (const s of inAir) {
            if (s.id !== focus && s.forecast) {
                list.push({ at: [s.forecast.lon, s.forecast.lat], kind: 'landing', label: landingLabel(s.forecast, true), from: [s.lon, s.lat] })
            }
        }
        if (flight && focusPath) {
            list.push(...flightMarks(flight, focusPath))
        }
        return list
    }, [prefs.sites, sites.data, inAir, focus, flight, focusPath])

    // a click on a sonde or on a path: a card of that flight, where the click was. The sonde's mark wins
    // over the paths under it, a path looked at over the old ones.
    const [popup, setPopup] = useState<{ id: number; at: LngLat }>()
    useEffect(() => {
        if (!map) return
        // the flight under a point of the screen: the sonde's mark, else a path (the one looked at first)
        const flightAt = ({ x, y }: { x: number; y: number }): number | undefined => {
            const layers = ['sondes', 'sonde-paths'].filter((id) => map.getLayer(id))
            if (!layers.length) return undefined
            const hits = map
                .queryRenderedFeatures(
                    [
                        [x - 8, y - 8],
                        [x + 8, y + 8]
                    ],
                    { layers }
                )
                .filter((f) => Number(f.properties?.id) >= 0)
            const hit = hits.find((f) => f.layer.id === 'sondes') ?? hits.find((f) => f.properties?.past === 0) ?? hits[0]
            return hit ? Number(hit.properties?.id) : undefined
        }
        const click = (e: MapMouseEvent) => {
            const id = flightAt(e.point)
            if (id !== undefined) {
                setPopup({ id, at: [e.lngLat.lng, e.lngLat.lat] })
            }
        }
        // over something a click opens the pointer is a hand, as on the general map; looked up once a frame
        let frame = 0
        const hover = (e: MapMouseEvent) => {
            cancelAnimationFrame(frame)
            frame = requestAnimationFrame(() => {
                map.getCanvas().style.cursor = flightAt(e.point) !== undefined ? 'pointer' : ''
            })
        }
        map.on('click', click)
        map.on('mousemove', hover)
        return () => {
            map.off('click', click)
            map.off('mousemove', hover)
            cancelAnimationFrame(frame)
            map.getCanvas().style.cursor = ''
        }
    }, [map])
    // what is known of the flight clicked: in the air, the one looked at, or an old one
    const live = popup && inAir.find((s) => s.id === popup.id)
    const shown: (Omit<SondeFlight, 'phase'> & { phase?: SondeFlight['phase'] }) | undefined =
        popup && (live ?? (flight?.id === popup.id ? flight : past.data?.find((p) => p.id === popup.id)))

    const fit = (points: LngLat[]) => {
        const box = boundsOf(points)
        if (map && box) {
            map.fitBounds(
                [
                    [box[0], box[1]],
                    [box[2], box[3]]
                ],
                { padding: { top: 110, bottom: 60, left: 70, right: 130 }, maxZoom: 11, duration: 400 }
            )
        }
    }
    const everything = (): LngLat[] => [
        ...mainPaths.flat(),
        ...marks.filter((m) => m.kind !== 'site').map((m) => m.at),
        ...sondes.map((s) => [s.lon, s.lat] as LngLat),
        ...(station ? [[station.lon, station.lat] as LngLat] : [])
    ]

    // the view is set once per thing looked at: the flight asked for, else the first sonde that shows up
    const fitted = useRef<string | undefined>(undefined)
    useEffect(() => {
        const key = focus !== undefined ? (focusPath ? `flight:${focus}` : undefined) : inAir.length ? 'air' : undefined
        if (map && key && fitted.current !== key) {
            fitted.current = key
            fit(focus !== undefined ? [...(focusPath ?? []), ...(station ? [[station.lon, station.lat] as LngLat] : [])] : everything())
        }
    }, [map, focus, focusPath, inAir.length]) // eslint-disable-line react-hooks/exhaustive-deps

    // the map may be made before the station is known: with nothing to fit, it goes there once
    useEffect(() => {
        if (map && station && fitted.current === undefined) {
            fitted.current = 'station'
            map.jumpTo({ center: [station.lon, station.lat], zoom: 8 })
        }
    }, [map, station?.lat, station?.lon]) // eslint-disable-line react-hooks/exhaustive-deps

    const first = inAir[0]
    return (
        <div className='card pad0 fill-card map-page'>
            {basemap ? (
                <MapView
                    basemap={basemap}
                    flavor={flavor}
                    center={station ? [station.lon, station.lat] : undefined}
                    zoom={station ? 8 : undefined}
                    onMap={setMap}
                >
                    <TerrainLayer show={relief} />
                    <PositionLayer
                        station={station}
                        showFix={false}
                    />
                    <SondePathsLayer
                        main={mainPaths}
                        past={oldPaths}
                        mainIds={mainIds}
                        pastIds={oldIds}
                    />
                    <SondeMarksLayer marks={marks} />
                    <SondesLayer
                        sondes={sondes}
                        selected={focus}
                    />
                    {popup && (
                        <MapPopup
                            at={popup.at}
                            onClose={() => setPopup(undefined)}
                        >
                            <div className='popup'>
                                <PopupHead
                                    title={shown?.serial ?? 'Weather balloon'}
                                    onClose={() => setPopup(undefined)}
                                />
                                {live && (
                                    <div>
                                        {PHASE[live.phase].label}, {formatHeight(live.alt)}, {formatClimb(live.velV)}
                                    </div>
                                )}
                                {shown && (
                                    <>
                                        <div>
                                            {[shown.model, shown.site && `from ${siteName(shown.site)}`].filter(Boolean).join(' · ')}
                                        </div>
                                        <div>
                                            {messageTime(shown.first)}, heard for {formatDuration(Math.max(1, shown.last - shown.first))}
                                        </div>
                                        <div className='popup-notes dim small'>
                                            <div>
                                                Up to {formatHeight(shown.maxAlt)}
                                                {!live && shown.lastPlace ? `, last at ${formatHeight(shown.lastPlace.alt)}` : ''}
                                            </div>
                                            <div>
                                                {shown.frames.toLocaleString()} {shown.frames === 1 ? 'frame' : 'frames'}
                                            </div>
                                        </div>
                                    </>
                                )}
                                {!shown && <div className='dim'>No longer on the map</div>}
                                <RouteHere
                                    at={popup.at}
                                    label={shown?.serial ?? 'Weather balloon'}
                                />
                                <div className='popup-actions'>
                                    {focus !== popup.id && (
                                        <Button
                                            icon='eye'
                                            title='Only this flight on the map: its whole path, the burst, where it came down'
                                            onClick={() => {
                                                window.location.hash = flightMapHref(popup.id)
                                                setPopup(undefined)
                                            }}
                                        >
                                            Only this
                                        </Button>
                                    )}
                                    <Button
                                        icon='about'
                                        onClick={() => onOpen(popup.id)}
                                    >
                                        Details
                                    </Button>
                                </div>
                            </div>
                        </MapPopup>
                    )}
                </MapView>
            ) : (
                <div className='intro'>
                    <Empty>{ready ? 'No map is stored on the uConsole and there is no internet. Store one on the Map page.' : 'Loading…'}</Empty>
                </div>
            )}

            <div className='floating map-status'>
                {flight ? (
                    <>
                        <strong>{flight.serial}</strong>
                        <span className='dim'>
                            {PHASE[flight.phase].label.toLowerCase()}
                            {flight.lastPlace ? `, ${formatHeight(flight.lastPlace.alt)}` : ''}
                            {flight.seen ? `, ${formatDistance(flight.seen.dist)} away` : ''}
                        </span>
                        <button
                            type='button'
                            className='plain-btn'
                            onClick={() => onOpen(flight.id)}
                        >
                            Details
                        </button>
                        <button
                            type='button'
                            className='plain-btn'
                            title='Show every sonde again'
                            onClick={onUnfocus}
                        >
                            Close
                        </button>
                    </>
                ) : first ? (
                    <>
                        <strong>{inAir.length === 1 ? first.serial : `${inAir.length} sondes in the air`}</strong>
                        {inAir.length === 1 && (
                            <span className='dim'>
                                {PHASE[first.phase].label.toLowerCase()}, {formatHeight(first.alt)}, {formatClimb(first.velV)}
                            </span>
                        )}
                    </>
                ) : (
                    <>
                        <strong>{running ? 'No sonde heard now' : 'Sondes is off'}</strong>
                        <span
                            className='map-status-icon off'
                            title={running ? 'No sonde heard now' : 'Sondes is off'}
                        >
                            <Icon name='sonde' />
                        </span>
                    </>
                )}
            </div>

            <LiveGpsControl map={map} />

            <div className='map-tools'>
                <Button
                    icon='fit'
                    title='Fit everything shown into the view'
                    aria-label='Fit everything shown into the view'
                    onClick={() => fit(everything())}
                    disabled={!sondes.length && !station}
                />
                <Button
                    icon='location'
                    title='The launch sites around'
                    aria-pressed={prefs.sites}
                    className={prefs.sites ? 'primary' : ''}
                    onClick={() => setPrefs({ sites: !prefs.sites })}
                >
                    <span className='tool-label'>Launch sites</span>
                </Button>
                <Button
                    icon='track'
                    title='The paths of the latest flights: where they usually go'
                    aria-pressed={prefs.past}
                    className={prefs.past ? 'primary' : ''}
                    onClick={() => setPrefs({ past: !prefs.past })}
                >
                    <span className='tool-label'>Old flights</span>
                </Button>
            </div>
        </div>
    )
}

export default SondeMap
