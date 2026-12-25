/**
 * Aircraft overhead, live: coloured by altitude, with their trails, airports and range rings. A click picks
 * an aircraft (its figures in the window on the right) or an airport (its frequencies in a popup).
 */
import type { Map as MapLibre, MapMouseEvent } from 'maplibre-gl'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { Icon } from '../../components/Icon'
import { FreqLink } from '../../components/FreqLink'
import { Button, Empty, Tabs } from '../../components/ui'
import { api, type AdsbAirportDetail, type AdsbLive } from '../../lib/api'
import { useHub, useService } from '../../lib/hub'
import { usePoll } from '../../lib/usePoll'
import {
    ADSB_HIT_LAYERS,
    AirportsLayer,
    type MapAirport,
    type MapPlane,
    type MapRunway,
    PlanesLayer,
    RangeLayer,
    type RangeBand,
    RingsLayer,
    RouteLayer,
    type Trail,
    TrailsLayer,
    usePlaneMotion
} from '../../map/adsbLayers'
import { boundsOf, type LngLat } from '../../map/geo'
import { PositionLayer } from '../../map/layers'
import { MapPopup, MapView } from '../../map/MapView'
import { type Origin, PointPlace, PopupHead } from '../map/Popups'
import { useBasemap } from '../map/useBasemaps'
import { AircraftPanel } from './AircraftPanel'
import { useAircraftWindow } from './aircraftContext'
import { useOnlineAircraft, useRoute } from './online'
import {
    ALT_LEGEND,
    altColor,
    aircraftName,
    formatAlt,
    formatDist,
    formatSpeed,
    GROUND_COLOR,
    hasPosition,
    ringSteps,
    type TrailMode,
    type Units,
    useAdsbPrefs
} from './util'
import { LiveGpsControl } from '../../map/LiveGpsControl'
import { TerrainLayer } from '../../map/terrain'

const POLL_MS = 2000
type Panel = 'list' | 'layers' | 'aircraft'
type Sort = 'dist' | 'alt' | 'name' | 'gs' | 'seen'

/** The second line of a label, as on a radar screen: flight level or altitude, then speed. */
const shortAlt = (alt: number | null, ground: boolean, units: Units): string => {
    if (ground) {
        return 'gnd'
    }
    if (alt === null) {
        return ''
    }
    if (units === 'metric') {
        return `${Math.round((alt * 0.3048) / 10) * 10} m`
    }
    return alt >= 18000 ? `FL${Math.round(alt / 100)}` : `${Math.round(alt / 100) * 100} ft`
}

// nothing to draw while airports are off: the same arrays every time, so the layer is not fed again on each render
const NO_AIRPORTS: MapAirport[] = []
const NO_RUNWAYS: MapRunway[] = []

const airportCode = (a: { ident: string; iata: string | null; icao: string | null }) => a.iata || a.icao || a.ident

/** The airport types worth drawing at a zoom: big ones from afar, small ones and heliports close up. */
const airportTypes = (zoom: number): string[] =>
    zoom < 6.5 ? ['large_airport'] : zoom < 8.5 ? ['large_airport', 'medium_airport'] : zoom < 11 ? ['large_airport', 'medium_airport', 'small_airport'] : ['large_airport', 'medium_airport', 'small_airport', 'heliport', 'seaplane_base']

export const AdsbMap: React.FC<{ focus?: string }> = ({ focus }) => {
    const hub = useHub()
    const { running } = useService('adsb')
    const aircraftWindow = useAircraftWindow()
    const [prefs, setPrefs] = useAdsbPrefs()
    const units = prefs.units
    const { basemap, flavor, relief, ready } = useBasemap()
    const [map, setMap] = useState<MapLibre | null>(null)
    const [selected, setSelected] = useState<string | undefined>(focus)
    const [panel, setPanel] = useState<Panel | null>(focus ? 'aircraft' : null)
    const [following, setFollowing] = useState(false)
    const [sort, setSort] = useState<Sort>('dist')
    const [filter, setFilter] = useState('')
    const [airportPicked, setAirportPicked] = useState<{ at: LngLat; ident: string; detail?: AdsbAirportDetail; error?: string }>()
    const opened = useRef(prefs.at)
    const fitted = useRef(Boolean(prefs.at))

    // what is in the air --------------------------------------------------------------------------

    const selectedRef = useRef(selected)
    selectedRef.current = selected
    const trailMode: TrailMode = prefs.trails
    const live = usePoll<AdsbLive | undefined>(
        () => (running ? api.adsb.live({ trails: trailMode, minutes: prefs.trailMinutes, selected: selectedRef.current }) : Promise.resolve(undefined)),
        POLL_MS,
        undefined,
        [running, trailMode, prefs.trailMinutes, selected]
    )

    const aircraft = useMemo(() => live.data?.aircraft ?? [], [live.data])
    // the station comes as a new object with every answer: the layers get one that changes only when it moves
    // with ADS-B off nothing is polled: the map still opens where the hub is
    const place = usePoll(api.location.get, 600000)
    const stationLat = (live.data?.station ?? place.data?.saved)?.lat
    const stationLon = (live.data?.station ?? place.data?.saved)?.lon
    const station = useMemo(
        () => (stationLat !== undefined && stationLon !== undefined ? { lat: stationLat, lon: stationLon } : null),
        [stationLat, stationLon]
    )
    const stationAt = useMemo<LngLat | undefined>(() => (station ? [station.lon, station.lat] : undefined), [station])
    const origin = useMemo<Origin | undefined>(() => (stationAt ? { at: stationAt, label: 'the station' } : undefined), [stationAt])
    const rings = useMemo(() => ringSteps(units), [units])
    const picked = aircraft.find((a) => a.hex === selected)

    const planes = useMemo<MapPlane[]>(
        () =>
            aircraft.filter(hasPosition).map((a) => ({
                hex: a.hex,
                lat: a.lat,
                lon: a.lon,
                alt: a.alt,
                ground: a.ground,
                heading: a.track ?? a.heading,
                gs: a.gs,
                posAt: a.posAt,
                category: a.category,
                label: aircraftName(a),
                sub: [shortAlt(a.alt, a.ground, units), a.gs !== null && !a.ground ? formatSpeed(a.gs, units).replace(' ', '') : ''].filter(Boolean).join(' '),
                emergency: Boolean(a.emergency)
            })),
        [aircraft, units]
    )

    const motion = usePlaneMotion(planes)

    const trails = useMemo<Trail[]>(() => {
        const out: Trail[] = []
        for (const a of aircraft) {
            const trail = live.data?.trails[a.hex]
            if (!trail?.length || !hasPosition(a)) {
                continue
            }
            // up to the last stored point: PlanesLayer draws the rest, to where the aircraft is now
            out.push({ hex: a.hex, points: trail, strong: a.hex === selected })
        }
        return out
    }, [aircraft, live.data, selected])

    // the picked aircraft: what the internet knows, its route --------------------------------------

    const onlineAllowed = live.data?.online ?? false
    const online = useOnlineAircraft(selected, onlineAllowed && Boolean(picked))
    const route = useRoute(picked?.flight, onlineAllowed && Boolean(picked))
    const routeEnds = useMemo(() => {
        const o = route?.origin
        const d = route?.destination
        return {
            origin: o && o.lat !== null && o.lon !== null ? ([o.lon, o.lat] as LngLat) : undefined,
            destination: d && d.lat !== null && d.lon !== null ? ([d.lon, d.lat] as LngLat) : undefined
        }
    }, [route])
    const pickedLon = picked && hasPosition(picked) ? picked.lon : undefined
    const pickedLat = picked && hasPosition(picked) ? picked.lat : undefined
    const pickedAt = useMemo<LngLat | undefined>(
        () => (pickedLon !== undefined && pickedLat !== undefined ? [pickedLon, pickedLat] : undefined),
        [pickedLon, pickedLat]
    )

    // airports in view ----------------------------------------------------------------------------

    const [airports, setAirports] = useState<{ list: MapAirport[]; runways: MapRunway[]; available: boolean }>({ list: [], runways: [], available: true })
    // The box last asked for (the view and a tenth more on each side) and at which zoom: while the view stays inside
    // it at that zoom, nothing is asked. Following an aircraft moves the map every 2 s, a request each time otherwise.
    const airportsAsked = useRef<{ box: number[]; zoom: number }>(undefined)
    // only the answer to the latest request counts
    const airportsSeq = useRef(0)
    const loadAirports = useCallback(() => {
        if (!map || !prefs.airports) {
            return
        }
        const b = map.getBounds()
        const [west, south, east, north] = [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()]
        const zoom = map.getZoom()
        const had = airportsAsked.current
        if (had && Math.abs(had.zoom - zoom) < 0.05 && west >= had.box[0] && south >= had.box[1] && east <= had.box[2] && north <= had.box[3]) {
            return
        }
        const [padX, padY] = [(east - west) * 0.1, (north - south) * 0.1]
        const box = [west - padX, Math.max(-90, south - padY), east + padX, Math.min(90, north + padY)]
        airportsAsked.current = { box, zoom }
        const mine = ++airportsSeq.current
        void api.adsb
            .airports(box, airportTypes(zoom))
            .then((answer) => {
                if (mine !== airportsSeq.current) {
                    return
                }
                setAirports({
                    list: answer.airports.map((a) => ({ ident: a.ident, type: a.type, name: a.name, lat: a.lat, lon: a.lon, code: airportCode(a) })),
                    runways: answer.runways.map((r) => ({ a: [r.le_lon, r.le_lat], b: [r.he_lon, r.he_lat] })),
                    available: answer.available
                })
            })
            .catch(() => {
                if (mine === airportsSeq.current) {
                    airportsAsked.current = undefined // ask again at the next move
                }
            })
    }, [map, prefs.airports])
    useEffect(() => {
        loadAirports()
    }, [loadAirports])

    // range outline -------------------------------------------------------------------------------

    const coverage = usePoll(() => (prefs.range ? api.adsb.coverage(prefs.rangeDays) : Promise.resolve(undefined)), 60000, undefined, [prefs.range, prefs.rangeDays])
    const bands = useMemo<RangeBand[]>(
        () =>
            (coverage.data?.bands ?? []).map((b) => ({
                band: b.band,
                color: altColor([5000, 17000, 35000][b.band] ?? 35000),
                points: b.points.map((p) => [p.lon, p.lat] as LngLat)
            })),
        [coverage.data]
    )

    // the view ------------------------------------------------------------------------------------

    const fitAll = useCallback(() => {
        const points = aircraft.filter(hasPosition).map((a) => [a.lon, a.lat] as LngLat)
        if (stationAt) {
            points.push(stationAt)
        }
        const box = boundsOf(points)
        if (map && box) {
            map.fitBounds(
                [
                    [box[0], box[1]],
                    [box[2], box[3]]
                ],
                { padding: 70, maxZoom: 10, duration: 300 }
            )
        }
    }, [map, aircraft, stationAt])

    // the first time: the station and what is around it
    useEffect(() => {
        if (!map || fitted.current) {
            return
        }
        if (stationAt) {
            fitted.current = true
            map.jumpTo({ center: stationAt, zoom: 8 })
        } else if (aircraft.some(hasPosition)) {
            fitted.current = true
            fitAll()
        }
    }, [map, stationAt, aircraft, fitAll])

    // a link to one aircraft (`#/adsb/map/a1b2c3`, a notification): pick it and go there, once
    const shown = useRef<string>(undefined)
    useEffect(() => {
        if (!focus || shown.current === focus) {
            return
        }
        const a = aircraft.find((x) => x.hex === focus)
        if (a) {
            shown.current = focus
            setSelected(focus)
            setPanel('aircraft')
            if (map && hasPosition(a)) {
                fitted.current = true
                map.jumpTo({ center: [a.lon, a.lat], zoom: Math.max(map.getZoom(), 9) })
            }
        }
    }, [focus, aircraft, map])

    // following the picked aircraft: the map glides at its speed to where it will be in a moment, over and over, not
    // tied to the hub's answers (a late one would leave the map standing while the icon flies on)
    const reportedAt = useRef(pickedAt)
    reportedAt.current = pickedAt
    useEffect(() => {
        if (!following || !map || !selected) {
            return
        }
        const still = matchMedia('(prefers-reduced-motion: reduce)').matches
        let timer = 0
        const step = () => {
            let ms = 300
            const at = still ? reportedAt.current : motion.at(selected)?.at
            if (at && !map.isZooming()) {
                const [here, middle] = [map.project(at), map.project(map.getCenter())]
                const near = Math.hypot(here.x - middle.x, here.y - middle.y) < 40
                ms = near ? POLL_MS : 600
                const center = still ? at : (motion.at(selected, (performance.now() + ms) / 1000)?.at ?? at)
                map.easeTo({ center, duration: ms, ...(near && { easing: (t: number) => t }) })
            }
            timer = window.setTimeout(step, ms)
        }
        step()
        return () => window.clearTimeout(timer)
    }, [following, map, selected, motion])

    useEffect(() => {
        if (!picked && selected && live.data && !aircraft.some((a) => a.hex === selected)) {
            // it left: stop following, keep the window with its last figures out of the way
            setFollowing(false)
        }
    }, [picked, selected, live.data, aircraft])

    const select = useCallback((hex: string | undefined) => {
        setSelected(hex)
        setFollowing(false)
        setPanel(hex ? 'aircraft' : null)
    }, [])

    useEffect(() => {
        if (!map) {
            return
        }
        const click = (e: MapMouseEvent) => {
            const layers = ADSB_HIT_LAYERS.filter((id) => map.getLayer(id))
            const hits = map.queryRenderedFeatures(
                [
                    [e.point.x - 8, e.point.y - 8],
                    [e.point.x + 8, e.point.y + 8]
                ],
                { layers }
            )
            const plane = hits.find((f) => f.properties?.kind === 'aircraft')
            const airport = hits.find((f) => f.properties?.kind === 'airport')
            if (plane) {
                setAirportPicked(undefined)
                select(String(plane.properties.hex))
            } else if (airport) {
                const geometry = airport.geometry as { coordinates: number[] }
                setAirportPicked({ at: [geometry.coordinates[0], geometry.coordinates[1]], ident: String(airport.properties.ident) })
            } else {
                setAirportPicked(undefined)
            }
        }
        let frame = 0
        let last: MapMouseEvent | undefined
        const hover = (e: MapMouseEvent) => {
            last = e
            frame ||= requestAnimationFrame(() => {
                frame = 0
                if (!last) {
                    return
                }
                const { x, y } = last.point
                const layers = ADSB_HIT_LAYERS.filter((id) => map.getLayer(id))
                const over = layers.length > 0 && map.queryRenderedFeatures([[x - 8, y - 8], [x + 8, y + 8]], { layers }).length > 0
                map.getCanvas().style.cursor = over ? 'pointer' : ''
            })
        }
        const moved = () => {
            const c = map.getCenter()
            const at = { center: [Math.round(c.lng * 1e4) / 1e4, Math.round(c.lat * 1e4) / 1e4] as [number, number], zoom: Math.round(map.getZoom() * 10) / 10 }
            // (a move that ends where it began, a resize: nothing to save)
            const was = opened.current
            if (!was || at.zoom !== was.zoom || at.center[0] !== was.center[0] || at.center[1] !== was.center[1]) {
                opened.current = at
                setPrefs({ at })
            }
            loadAirports()
        }
        // a drag means "let me look myself": stop following
        const dragged = () => setFollowing(false)
        map.on('click', click)
        map.on('mousemove', hover)
        map.on('moveend', moved)
        map.on('dragstart', dragged)
        return () => {
            cancelAnimationFrame(frame)
            map.off('click', click)
            map.off('mousemove', hover)
            map.off('moveend', moved)
            map.off('dragstart', dragged)
        }
    }, [map, select, setPrefs, loadAirports])

    // an airport's frequencies and runways
    useEffect(() => {
        if (!airportPicked || airportPicked.detail || airportPicked.error) {
            return
        }
        const ident = airportPicked.ident
        api.adsb
            .airport(ident)
            .then((detail) => setAirportPicked((current) => (current?.ident === ident ? { ...current, detail } : current)))
            .catch((e: Error) => setAirportPicked((current) => (current?.ident === ident ? { ...current, error: e.message } : current)))
    }, [airportPicked])

    // the list ------------------------------------------------------------------------------------

    const list = useMemo(() => {
        const text = filter.trim().toLowerCase()
        const rows = aircraft.filter(
            (a) =>
                (prefs.listAll || hasPosition(a)) &&
                (!text || [a.hex, a.flight, a.reg, a.type, a.owner, a.squawk].some((v) => v?.toLowerCase().includes(text)))
        )
        const by: Record<Sort, (a: (typeof rows)[number]) => number | string> = {
            dist: (a) => a.dist ?? 1e9,
            alt: (a) => -(a.ground ? 0 : (a.alt ?? -1)),
            name: (a) => aircraftName(a),
            gs: (a) => -(a.gs ?? -1),
            seen: (a) => a.seen
        }
        return [...rows].sort((x, y) => {
            const [a, b] = [by[sort](x), by[sort](y)]
            return a < b ? -1 : a > b ? 1 : 0
        })
    }, [aircraft, filter, sort, prefs.listAll])

    const withPos = aircraft.filter(hasPosition).length
    const emergencies = aircraft.filter((a) => a.emergency)

    const legend = useMemo(() => {
        const stops = ALT_LEGEND.map((alt, i) => `${altColor(alt)} ${(i / (ALT_LEGEND.length - 1)) * 100}%`)
        return `linear-gradient(to right, ${stops.join(', ')})`
    }, [])

    const togglePanel = (next: Panel) => setPanel((current) => (current === next ? (selected && next !== 'aircraft' ? 'aircraft' : null) : next))

    return (
        <div className='card pad0 fill-card map-page adsb-map'>
            {basemap ? (
                <MapView
                    basemap={basemap}
                    flavor={flavor}
                    center={opened.current?.center}
                    zoom={opened.current?.zoom}
                    onMap={setMap}
                >
                    <TerrainLayer show={relief} />
                    <RangeLayer
                        bands={bands}
                        visible={prefs.range}
                    />
                    <RingsLayer
                        center={stationAt}
                        rings={rings}
                        visible={prefs.rings}
                    />
                    <AirportsLayer
                        airports={prefs.airports ? airports.list : NO_AIRPORTS}
                        runways={prefs.airports ? airports.runways : NO_RUNWAYS}
                        visible={prefs.airports}
                    />
                    <PositionLayer
                        station={station}
                        showFix={false}
                    />
                    <RouteLayer
                        origin={picked ? routeEnds.origin : undefined}
                        plane={planes.find((p) => p.hex === selected)}
                        motion={motion}
                        destination={picked ? routeEnds.destination : undefined}
                    />
                    <TrailsLayer
                        trails={trails}
                        visible={trailMode !== 'none'}
                    />
                    <PlanesLayer
                        planes={planes}
                        motion={motion}
                        trails={trailMode === 'none' ? undefined : trails}
                        selected={selected}
                        labels={prefs.labels}
                    />
                    {airportPicked && (
                        <MapPopup
                            at={airportPicked.at}
                            onClose={() => setAirportPicked(undefined)}
                        >
                            <AirportPopup
                                ident={airportPicked.ident}
                                at={airportPicked.at}
                                origin={origin}
                                detail={airportPicked.detail}
                                error={airportPicked.error}
                                units={units}
                                onClose={() => setAirportPicked(undefined)}
                            />
                        </MapPopup>
                    )}
                </MapView>
            ) : (
                <div className='intro'>
                    <Empty>{ready ? 'No map is stored on the uConsole and there is no internet. Store one on the Map page.' : 'Loading…'}</Empty>
                </div>
            )}

            <div className={`floating map-status${running ? '' : ' compact'}`}>
                {running ? (
                    <>
                        <strong>
                            {aircraft.length} aircraft · {withPos} on the map
                        </strong>
                        {hub.adsb?.receiver && <span className='dim'>{Math.round(hub.adsb.receiver.rate)} messages/s</span>}
                        {live.data && !live.data.daemon && <span className='warn-text'>The ADS-B logger is not running: nothing is stored.</span>}
                        {emergencies.map((a) => (
                            <button
                                key={a.hex}
                                type='button'
                                className='plain-btn tone-red'
                                onClick={() => select(a.hex)}
                            >
                                {aircraftName(a)}: {a.emergency}
                            </button>
                        ))}
                        {following && picked && <span className='dim'>following {aircraftName(picked)}</span>}
                    </>
                ) : (
                    <>
                        <strong>ADS-B is off</strong>
                        {/* a phone: a grey plane on the tools' line instead of the words */}
                        <span
                            className='map-status-icon off'
                            title='ADS-B is off'
                        >
                            <Icon name='aircraft' />
                        </span>
                    </>
                )}
            </div>

            <LiveGpsControl map={map} />

            <div className='map-tools'>
                <Button
                    icon='fit'
                    title='Fit every aircraft into the view'
                    aria-label='Fit every aircraft into the view'
                    onClick={fitAll}
                    disabled={!withPos}
                />
                <Button
                    icon='aircraft'
                    aria-label='List'
                    title='List'
                    aria-pressed={panel === 'list'}
                    className={panel === 'list' ? 'primary' : ''}
                    onClick={() => togglePanel('list')}
                >
                    <span className='tool-label'>List</span>
                </Button>
                <Button
                    icon='layers'
                    aria-label='Layers'
                    title='Layers'
                    aria-pressed={panel === 'layers'}
                    className={panel === 'layers' ? 'primary' : ''}
                    onClick={() => togglePanel('layers')}
                >
                    <span className='tool-label'>Layers</span>
                </Button>
            </div>

            {panel === 'aircraft' && selected && (
                <div className='floating map-window ac-window'>
                    <div className='map-window-head'>
                        <Button
                            variant='ghost'
                            className='close-btn'
                            aria-label='Back to the list'
                            title='Back to the list'
                            onClick={() => setPanel('list')}
                        >
                            <Icon name='back' />
                        </Button>
                        <strong>Aircraft</strong>
                        <Button
                            variant='ghost'
                            className='close-btn'
                            aria-label='Close'
                            onClick={() => select(undefined)}
                        >
                            <Icon name='close' />
                        </Button>
                    </div>
                    <div className='pane-body'>
                        {picked ? (
                            <AircraftPanel
                                aircraft={picked}
                                units={units}
                                photo={online.photo}
                                route={route}
                                following={following}
                                onFollow={() => setFollowing(!following)}
                                onDetails={() => aircraftWindow.open(picked.hex)}
                            />
                        ) : (
                            <div className='stack'>
                                <Empty inline>{selected.toUpperCase()} is not heard now.</Empty>
                                <Button
                                    icon='about'
                                    onClick={() => aircraftWindow.open(selected)}
                                >
                                    History
                                </Button>
                            </div>
                        )}
                    </div>
                </div>
            )}

            {panel === 'list' && (
                <div className='floating map-window ac-list-window'>
                    <div className='map-window-head'>
                        <strong>{list.length} aircraft</strong>
                        <Button
                            variant='ghost'
                            className='close-btn'
                            aria-label='Close'
                            onClick={() => setPanel(null)}
                        >
                            <Icon name='close' />
                        </Button>
                    </div>
                    <div className='ac-list-filter'>
                        <input
                            type='search'
                            placeholder='Callsign, registration, type'
                            aria-label='Filter aircraft'
                            value={filter}
                            onChange={(e) => setFilter(e.target.value)}
                        />
                        <select
                            className='filter'
                            aria-label='Sort by'
                            value={sort}
                            onChange={(e) => setSort(e.target.value as Sort)}
                        >
                            <option value='dist'>Nearest</option>
                            <option value='alt'>Highest</option>
                            <option value='gs'>Fastest</option>
                            <option value='name'>Name</option>
                            <option value='seen'>Last heard</option>
                        </select>
                    </div>
                    <div className='rows'>
                        {list.length === 0 && <Empty>{running ? (aircraft.length ? 'No aircraft match' : 'No aircraft heard yet') : 'ADS-B is off'}</Empty>}
                        {list.map((a) => (
                            <button
                                key={a.hex}
                                type='button'
                                className={`ac-row${a.hex === selected ? ' active' : ''}`}
                                onClick={() => {
                                    select(a.hex)
                                    if (map && hasPosition(a)) {
                                        map.easeTo({ center: [a.lon, a.lat], duration: 400 })
                                    }
                                }}
                            >
                                <i
                                    className='dot'
                                    style={{ background: hasPosition(a) ? altColor(a.alt, a.ground) : 'transparent', borderColor: GROUND_COLOR }}
                                />
                                <span className='ac-row-main'>
                                    <span className='ac-row-name'>
                                        {aircraftName(a)}
                                        {a.emergency && <span className='tone-red'> · {a.emergency}</span>}
                                    </span>
                                    <span className='dim'>{[a.type, a.route ? a.route.join('–') : null, a.reg && a.flight ? a.reg : null].filter(Boolean).join(' · ') || a.hex.toUpperCase()}</span>
                                </span>
                                <span className='ac-row-figs'>
                                    <span>{formatAlt(a.alt, units, a.ground)}</span>
                                    <span className='dim'>
                                        {a.dist !== null ? formatDist(a.dist, units) : hasPosition(a) ? formatSpeed(a.gs, units) : 'no position'}
                                    </span>
                                </span>
                            </button>
                        ))}
                    </div>
                </div>
            )}

            {panel === 'layers' && (
                <div className='floating map-window'>
                    <div className='map-window-head'>
                        <strong>Layers and legend</strong>
                        <Button
                            variant='ghost'
                            className='close-btn'
                            aria-label='Close'
                            onClick={() => setPanel(selected ? 'aircraft' : null)}
                        >
                            <Icon name='close' />
                        </Button>
                    </div>
                    <div className='rows'>
                        <div className='pane-body'>
                            <div className='rows-title'>Altitude</div>
                            <div
                                className='alt-legend'
                                style={{ background: legend }}
                            />
                            <div className='alt-legend-labels dim small'>
                                <span>0</span>
                                <span>{units === 'metric' ? '3 000 m' : '10 000 ft'}</span>
                                <span>{units === 'metric' ? '12 000 m' : '40 000 ft'}</span>
                            </div>
                            <div className='legend-row'>
                                <i
                                    className='dot'
                                    style={{ background: GROUND_COLOR }}
                                />
                                On the ground
                            </div>
                        </div>
                        <div className='pane-body'>
                            <div className='rows-title'>Trails</div>
                            <Tabs
                                label='Trails'
                                items={[
                                    { value: 'none', label: 'None' },
                                    { value: 'selected', label: 'Picked' },
                                    { value: 'all', label: 'All' }
                                ]}
                                value={prefs.trails}
                                onChange={(trails) => setPrefs({ trails })}
                            />
                            {prefs.trails === 'all' && (
                                <select
                                    aria-label='Trail length'
                                    value={prefs.trailMinutes}
                                    onChange={(e) => setPrefs({ trailMinutes: Number(e.target.value) })}
                                >
                                    {[2, 5, 10, 30].map((m) => (
                                        <option
                                            key={m}
                                            value={m}
                                        >
                                            Last {m} min (the picked one: its whole pass)
                                        </option>
                                    ))}
                                </select>
                            )}
                        </div>
                        <div className='pane-body'>
                            <div className='rows-title'>On the map</div>
                            <label className='check'>
                                <input
                                    type='checkbox'
                                    checked={prefs.labels}
                                    onChange={(e) => setPrefs({ labels: e.target.checked })}
                                />
                                Labels: callsign, altitude, speed
                            </label>
                            <label className='check'>
                                <input
                                    type='checkbox'
                                    checked={prefs.airports}
                                    onChange={(e) => setPrefs({ airports: e.target.checked })}
                                />
                                Airports and runways
                            </label>
                            {prefs.airports && !airports.available && (
                                <div className='dim small'>
                                    The airports database is not downloaded: <a href='#/adsb/settings'>ADS-B &gt; Settings</a>.
                                </div>
                            )}
                            <label className='check'>
                                <input
                                    type='checkbox'
                                    checked={prefs.rings}
                                    onChange={(e) => setPrefs({ rings: e.target.checked })}
                                />
                                Range rings around the station
                            </label>
                            <label className='check'>
                                <input
                                    type='checkbox'
                                    checked={prefs.range}
                                    onChange={(e) => setPrefs({ range: e.target.checked })}
                                />
                                Range reached: the farthest aircraft in each direction
                            </label>
                            {prefs.range && (
                                <>
                                    <select
                                        aria-label='Range over'
                                        value={prefs.rangeDays}
                                        onChange={(e) => setPrefs({ rangeDays: Number(e.target.value) })}
                                    >
                                        <option value={1}>Today (UTC)</option>
                                        <option value={7}>Last 7 days</option>
                                        <option value={30}>Last 30 days</option>
                                        <option value={0}>Everything heard</option>
                                    </select>
                                    {bands.map((b) => (
                                        <div
                                            key={b.band}
                                            className='legend-row'
                                        >
                                            <i
                                                className='legend-line'
                                                style={{ color: b.color }}
                                            />
                                            {coverage.data?.bands[b.band]?.label}
                                            <span className='dim small'>{b.points.length ? '' : ' · nothing yet'}</span>
                                        </div>
                                    ))}
                                </>
                            )}
                            <label className='check'>
                                <input
                                    type='checkbox'
                                    checked={prefs.listAll}
                                    onChange={(e) => setPrefs({ listAll: e.target.checked })}
                                />
                                List aircraft that send no position
                            </label>
                        </div>
                    </div>
                </div>
            )}
        </div>
    )
}

/** An airport: what it is and the frequencies to listen to. */
const AirportPopup: React.FC<{
    ident: string
    at: LngLat
    origin?: Origin
    detail?: AdsbAirportDetail
    error?: string
    units: Units
    onClose: () => void
}> = ({
    ident,
    at,
    origin,
    detail,
    error,
    units,
    onClose
}) => (
    <div className='popup'>
        <PopupHead
            title={detail ? detail.name : ident}
            onClose={onClose}
        />
        {!detail && <div className='dim'>{error ?? 'Loading…'}</div>}
        {detail && (
            <>
                <div className='dim small'>
                    {[detail.iata, detail.icao ?? detail.gps, detail.city, detail.country].filter(Boolean).join(' · ')}
                    {detail.elev !== null ? ` · elevation ${formatAlt(detail.elev, units)}` : ''}
                </div>
                {detail.runways.length > 0 && (
                    <div className='small'>
                        Runways:{' '}
                        {detail.runways
                            .filter((r) => !r.closed)
                            .map((r) => `${r.le_ident ?? '?'}/${r.he_ident ?? '?'}${r.length ? ` ${formatAlt(r.length, units)}` : ''}`)
                            .join(', ')}
                    </div>
                )}
                {detail.frequencies.length > 0 ? (
                    <div className='freq-list'>
                        {detail.frequencies.map((f) => (
                            <div
                                key={`${f.type}${f.mhz}${f.description}`}
                                className='freq-row'
                            >
                                <strong>{f.type}</strong>
                                {/* (the span is the grid cell: the link itself stays inline, at the left) */}
                                <span>{f.mhz ? <FreqLink mhz={f.mhz} /> : null}</span>
                                <span className='dim ellipsis'>{f.description}</span>
                            </div>
                        ))}
                    </div>
                ) : (
                    <div className='dim small'>No radio frequencies listed.</div>
                )}
            </>
        )}
        <PointPlace
            at={at}
            format='dd'
            origin={origin}
            label={detail?.name ?? ident}
        />
    </div>
)
