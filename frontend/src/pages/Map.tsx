/**
 * The Map page: one MapView with every layer the hub has, and the tools around it.
 *
 * The map itself is in src/map (MapView, layers, geometry) and can be used by other pages. This
 * file is the page: which basemap and layers are on, what a click does, drawing, and the panels.
 */
import type { Map as MapLibre, MapMouseEvent } from 'maplibre-gl'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { Icon } from '../components/Icon'
import { Badge, Button, Loading, useConfirm, useToast } from '../components/ui'
import { lazyPage } from '../components/PageGuard'
import { api, type FoundPlace, type HubRoute, type Place, type RouteProfile, type Track, type TrackHeard } from '../lib/api'
import { plural, shortAgo } from '../lib/format'
import { useHub, useService } from '../lib/hub'
import { MAP_PREFS_KEY, readPrefs, usePrefs } from '../lib/prefs'
import { usePoll } from '../lib/usePoll'
import { type Basemap, type Flavor, maplibregl } from '../map/engine'
import { COLORS } from '../map/colors'
import { type Bbox, boundsOf, boxOf, COORD_FORMATS, type CoordFormat, formatCoord, formatDistance, type LngLat } from '../map/geo'
import { type CoverageBox, CoverageLayer, HIT_LAYERS, LineLayer, NodesLayer, PositionLayer, RouteEndsLayer, RouteGapLayer, RouteLayer } from '../map/layers'
import { type FeatureKind, FeaturesLayer, SelectedPointLayer } from '../map/placesLayer'
import { MapPopup, MapView, usePointer } from '../map/MapView'
import { DraftLayer, withoutLast } from '../map/draft'
import { leavesOf } from '../map/cluster'
import { ClusterPopup } from './map/ClusterPopup'
import { DrawBar, type Tool } from './map/DrawBar'
import { type LayerKey, LAYERS, LayersPanel } from './map/LayersPanel'
import { OfflinePanel } from './map/OfflinePanel'
import { PlacesPanel } from './map/PlacesPanel'
import { InfoPopup, LocationPopup, type Origin } from './map/Popups'
import { PlacePopup } from './map/PlacePopup'
import { SearchBar, type SearchPick } from './map/SearchBar'
import { RouteBar } from './map/RouteBar'
import { useGuide, useGuideId } from './map/useGuide'
import { profileOf, RouteStartContext, useRoute } from './map/useRoute'
import { LiveGpsControl } from '../map/LiveGpsControl'
import { type MapWeather, WeatherLayer } from '../map/meshLayers'
import { NodePopup } from './mesh/NodePopup'
import { useAircraftWindow } from './adsb/aircraftContext'
import { openFlight } from './sondes/util'
import { flightMapHref, formatClimb, formatHeight, PHASE } from './sondes/util'

// the aircraft layer and its icons load only while ADS-B runs and the layer is on
const MapAircraft = lazyPage(() => import('./map/MapAircraft'))
const MapSondes = lazyPage(() => import('./map/MapSondes'))
import { weatherText } from './mesh/util'
import { HEARD_SHOW, HeardLayers, HeardRows, type HeardPopupInfo, type HeardShow, heardPopup } from './map/TrackHeard'
import { TracksPanel } from './map/TracksPanel'
import { SensorPopup } from './map/SensorPopup'
import { HEAT_SHOW, HeardHeatLayers, HeatRows, type HeatShow, isSensor, thingPopup, thingRows, useHeardHeat } from './map/HeardHeat'
import { HAZARD_SHOW, HazardLayers, hazardPlace, HazardPopup, HazardRows, type HazardShow, useHazardMap } from './map/Hazards'
import { basemapList, fromInternet, pickBasemap } from './map/useBasemaps'
import { TerrainLayer, type TerrainShow } from '../map/terrain'
import { type SensorOnMap, SensorPlacesBar, SensorPlacesLayer, sensorBounds } from './map/SensorPlaces'
import { type RouteTarget, takeRouteTarget, useHashDetail, useSubPage } from '../lib/route'
import { anchorOf, duration, KIND_LABEL, verticesOf } from './map/util'

// what the user chose is kept in the browser: the map opens as it was left

interface Prefs {
    basemap?: string
    flavor: Flavor
    coords: CoordFormat
    show: Record<LayerKey, boolean>
    /** relief over the basemap (map/terrain.tsx): off until switched on */
    relief: TerrainShow
    /** the heat map of what was heard (pages/map/HeardHeat.tsx): off until switched on */
    heat: HeatShow
    /** weather alerts, earthquakes, wildfires (pages/map/Hazards.tsx): on */
    hazards: HazardShow
    view?: { center: LngLat; zoom: number }
}

const DEFAULTS: Prefs = {
    flavor: 'auto',
    coords: 'dd',
    show: Object.fromEntries(LAYERS.map((l) => [l.key, true])) as Record<LayerKey, boolean>,
    relief: { hillshade: false, contours: false, relief: false },
    heat: HEAT_SHOW,
    hazards: HAZARD_SHOW
}

/** A layer added after the choices were stored is on, like the rest. */
const readMapPrefs = (): Prefs => {
    const saved = readPrefs(MAP_PREFS_KEY, DEFAULTS)
    return {
        ...saved,
        show: { ...DEFAULTS.show, ...saved.show },
        relief: { ...DEFAULTS.relief, ...saved.relief },
        heat: { ...DEFAULTS.heat, ...saved.heat },
        hazards: { ...DEFAULTS.hazards, ...saved.hazards }
    }
}

/** The line of the track being recorded is asked for again at most this often. */
const LIVE_LINE_MS = 20000

/** The search is a bar in the same place as the windows: one of them at a time. */
type Pane = 'layers' | 'places' | 'tracks' | 'offline' | 'search'

const PANES: Record<Exclude<Pane, 'search'>, string> = {
    layers: 'Map and layers',
    places: 'Points, routes, areas',
    tracks: 'Tracks',
    offline: 'Offline maps'
}

type Popup =
    | { kind: 'location'; at: LngLat }
    /** an address or a name of the map, from the search */
    | { kind: 'found'; at: LngLat; found: FoundPlace }
    | { kind: 'place'; at: LngLat; id: number }
    | { kind: 'node' | 'aircraft' | 'sonde'; at: LngLat; props: Record<string, unknown> }
    | { kind: 'track'; at: LngLat; live: boolean }
    | { kind: 'heard'; at: LngLat; layer: string; index: number }
    | { kind: 'thing'; at: LngLat; ids: number[] }
    | { kind: 'hazard'; at: LngLat; ids: string[] }
    /** several nodes or things heard on one spot (map/cluster.ts) */
    | { kind: 'cluster'; at: LngLat; source: 'nodes' | 'heat-things'; cluster: number; count: number }

/** What is under the pointer: a saved place, a mesh node, an aircraft or a track. */
const hitAt = (map: MapLibre, e: Pick<MapMouseEvent, 'point' | 'lngLat'>): Popup | undefined => {
    const layers = HIT_LAYERS.filter((id) => map.getLayer(id))
    if (!layers.length) {
        return undefined
    }
    const { x, y } = e.point
    const found = map.queryRenderedFeatures(
        [
            [x - 7, y - 7],
            [x + 7, y + 7]
        ],
        { layers }
    )
    // the most specific layer wins, whatever is drawn on top
    const hit = found.sort((a, b) => HIT_LAYERS.indexOf(a.layer.id) - HIT_LAYERS.indexOf(b.layer.id))[0]
    if (!hit) {
        return undefined
    }
    const props = (hit.properties ?? {}) as Record<string, unknown>
    const at: LngLat = hit.geometry.type === 'Point' ? [hit.geometry.coordinates[0], hit.geometry.coordinates[1]] : [e.lngLat.lng, e.lngLat.lat]
    if (hit.layer.id === 'nodes-cluster' || hit.layer.id === 'heat-things-cluster') {
        const source = hit.layer.id === 'nodes-cluster' ? 'nodes' : 'heat-things'
        return { kind: 'cluster', at, source, cluster: Number(props.cluster_id), count: Number(props.point_count) }
    }
    if (hit.layer.id.startsWith('features')) {
        return { kind: 'place', at, id: Number(props.id) }
    }
    if (hit.layer.id.startsWith('hazard-')) {
        // every alert whose area holds the spot (an advisory and a warning often overlap); a point is itself
        const ids = found.filter((f) => f.layer.id === hit.layer.id).map((f) => String(f.properties?.id))
        return { kind: 'hazard', at, ids: [...new Set(hit.geometry.type === 'Point' ? [String(props.id)] : ids)].reverse() }
    }
    if (hit.layer.id === 'heat-things') {
        // everything on that spot: one router is often several networks
        const ids = found.filter((f) => f.layer.id === 'heat-things').map((f) => Number(f.properties?.id))
        return { kind: 'thing', at, ids: [...new Set(ids)] }
    }
    if (hit.layer.id.startsWith('heard-')) {
        return {
            kind: 'heard',
            at,
            layer: hit.layer.id,
            index: Number(props.index)
        }
    }
    if (hit.layer.id.startsWith('track')) {
        return { kind: 'track', at, live: hit.layer.id === 'track-live' }
    }
    if (hit.layer.id === 'sondes') {
        return { kind: 'sonde', at, props }
    }
    return { kind: hit.layer.id === 'nodes' ? 'node' : 'aircraft', at, props }
}

/** A whole route in the part of the map its bar and an open window leave free. */
const fitRoute = (map: MapLibre | null, box?: Bbox) => {
    if (!map || !box) {
        return
    }
    const area = map.getContainer().getBoundingClientRect()
    const pane = map.getContainer().parentElement?.querySelector('.map-window')?.getBoundingClientRect()
    // a phone's window is a sheet over the lower part, elsewhere it stands on the right
    const sheet = pane && pane.width > area.width * 0.9
    map.fitBounds(
        [
            [box[0], box[1]],
            [box[2], box[3]]
        ],
        {
            padding: { top: 70, left: 60, right: pane && !sheet ? pane.width + 40 : 60, bottom: sheet ? pane.height + 20 : Math.min(180, area.height / 4) },
            maxZoom: 16
        }
    )
}

/** What the search found, as the mark of a point that is not saved. */
const foundMark = (found: FoundPlace): GeoJSON.Feature => ({
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [found.lon, found.lat] },
    properties: { kind: 'point', name: '', color: COLORS.draft, icon: '' }
})

const fit = (map: MapLibre | null, box?: Bbox) => {
    if (map && box) {
        map.fitBounds(
            [
                [box[0], box[1]],
                [box[2], box[3]]
            ],
            { padding: 60, maxZoom: 16 }
        )
    }
}

const PointerReadout: React.FC<{
    map: MapLibre | null
    format: CoordFormat
}> = ({ map, format }) => {
    const pointer = usePointer(map)
    return pointer ? <span className='dim mono map-readout'>{formatCoord(pointer[1], pointer[0], format)}</span> : null
}

export const MapPage: React.FC = () => {
    const hub = useHub()
    const aircraftWindow = useAircraftWindow()
    const toast = useToast()
    const confirm = useConfirm()
    const [prefs, update] = usePrefs(MAP_PREFS_KEY, DEFAULTS, readMapPrefs)
    const [pane, setPane] = useState<Pane>()
    const [map, setMap] = useState<MapLibre | null>(null)
    const [shownTrack, setShownTrack] = useState<Track>()
    const [tool, setTool] = useState<Tool>()
    const [popup, setPopup] = useState<Popup>()
    const [box, setBox] = useState<Bbox>()
    const [tracksVersion, setTracksVersion] = useState(0)
    // the line of the shown track, the track it was asked for and the one the view was fitted to
    const [savedLine, setSavedLine] = useState<{ id: number; coordinates: number[][] }>()
    const lineFor = useRef<number>(undefined)
    const fittedTrack = useRef<number>(undefined)
    const fileInput = useRef<HTMLInputElement>(null)
    // `#/map/sensor/<id>` (Sensors window > Where > Map): one sensor's places, the view fitted to them
    const [sub] = useSubPage()
    const detail = useHashDetail()
    const sensorId = sub === 'sensor' && detail && /^\d+$/.test(detail) ? Number(detail) : undefined
    const [sensorShown, setSensorShown] = useState<SensorOnMap>()
    // `#/map/tracks` opens the Tracks window, `#/map/track/<id>` also shows that track (the Track card of the Overview)
    const trackId = sub === 'track' && detail && /^\d+$/.test(detail) ? Number(detail) : undefined
    useEffect(() => {
        if (sub === 'tracks' || trackId !== undefined) {
            setPane('tracks')
        }
        if (trackId === undefined) {
            return
        }
        // the answer carries the line too: it is taken here, not asked for again when the track is shown
        let gone = false
        api.tracks.get(trackId).then(
            (t) => {
                if (!gone) {
                    lineFor.current = t.id
                    setSavedLine({ id: t.id, coordinates: t.coordinates })
                    setShownTrack(t)
                }
            },
            () => !gone && toast('This track is no longer on the uConsole.', 'error')
        )
        return () => {
            gone = true
        }
    }, [sub, trackId]) // eslint-disable-line react-hooks/exhaustive-deps
    const [sensorLoading, setSensorLoading] = useState(false)
    // `#/map/hazard/<id>` (a notification, the Overview banner, the journal): that alert, earthquake or fire
    const hazardId = sub === 'hazard' && detail ? detail : undefined
    const hazards = useHazardMap()
    const centered = useRef(Boolean(prefs.view) || sensorId !== undefined || hazardId !== undefined)
    const opened = useRef(prefs.view)

    // while the offline panel is open a download may be running: follow it
    const slow = pane === 'offline' ? 2500 : 30000
    const maps = usePoll(api.maps.list, slow)
    const tiles = usePoll(api.tiles.list, slow)
    // the map never wakes the GPS by itself: the live position control does (map/LiveGpsControl.tsx), and "Go" on a
    // route (`follow`). Then also while the window is hidden: 30 s without a poll and the GPS sleeps
    const guideId = useGuideId()
    const guiding = guideId.id !== undefined
    const live = usePoll(() => api.map.live(guiding), guiding ? 2000 : 3000, guiding ? 6000 : undefined, [guiding])
    const places = usePoll(api.places.list, 60000)

    const regions = useMemo(() => maps.data?.regions ?? [], [maps.data])
    const sources = useMemo(() => tiles.data?.sources ?? [], [tiles.data])
    const areas = useMemo(() => tiles.data?.areas ?? [], [tiles.data])
    const online = maps.data?.online ?? null
    const ready = Boolean((maps.data || maps.error) && (tiles.data || tiles.error))

    const refreshStored = useCallback(() => {
        void maps.refresh()
        void tiles.refresh()
    }, [maps.refresh, tiles.refresh]) // eslint-disable-line react-hooks/exhaustive-deps

    // basemaps -----------------------------------------------------------------------------

    // one vector map (online, else stored: Offline maps holds the stored ones) and the raster maps; picked
    // near where the map opened (its last view), else the latest stored one
    const near = opened.current?.center
    const basemaps = useMemo<Basemap[]>(() => basemapList(online, regions, sources, near), [online, regions, sources, near])

    // the chosen map if it is still there; else the vector map, any stored raster
    const basemap = useMemo(() => (ready ? pickBasemap(basemaps, prefs.basemap, sources) : undefined), [ready, basemaps, prefs.basemap, sources])

    // what is drawn ------------------------------------------------------------------------

    const data = live.data
    const meshMe = hub.mesh?.me?.id
    const weather = useMemo<MapWeather[]>(
        () =>
            (data?.nodes ?? []).flatMap((n) => {
                const text = weatherText(n)
                return text ? [{ id: n.id, lon: n.lon, lat: n.lat, text }] : []
            }),
        [data]
    )
    const fix = data?.gps.fix
    const show = prefs.show
    const origin = useMemo<Origin | undefined>(
        () =>
            fix
                ? { at: [fix.lon, fix.lat], label: 'me' }
                : data?.station
                  ? {
                        at: [data.station.lon, data.station.lat],
                        label: 'the saved location'
                    }
                  : undefined,
        [fix, data?.station]
    )
    const hidden = useMemo<FeatureKind[]>(
        () => [!show.points && 'point', !show.routes && 'route', !show.areas && 'area'].filter(Boolean) as FeatureKind[],
        [show.points, show.routes, show.areas]
    )
    const coverage = useMemo<CoverageBox[]>(
        () => [
            ...regions.filter((r) => r.bbox).map((r) => ({ bbox: r.bbox, title: r.title ?? r.name })),
            // the heights stored with a map are part of it: no outline of their own
            ...areas.filter((a) => a.source !== 'terrain').map((a) => ({ bbox: a.bbox, title: a.title }))
        ],
        [regions, areas]
    )

    useEffect(() => {
        setSensorShown(undefined)
        if (sensorId === undefined) {
            return
        }
        centered.current = true
        let gone = false
        setSensorLoading(true)
        Promise.all([api.sensors.places(sensorId), api.sensors.device(sensorId, 1)])
            .then(([places, sensor]) => !gone && setSensorShown({ id: sensorId, places, sensor }))
            .catch(() => undefined)
            .finally(() => !gone && setSensorLoading(false))
        return () => {
            gone = true
        }
    }, [sensorId])
    // fitted once per sensor, when both the map and its places are there
    const fittedSensor = useRef<number>(undefined)
    useEffect(() => {
        if (map && sensorShown && fittedSensor.current !== sensorShown.id) {
            fittedSensor.current = sensorShown.id
            setAway(true)
            fit(map, sensorBounds(sensorShown.places))
        }
    }, [map, sensorShown])

    // shown once per link, when both the map and the hazards are there: its layer on, the view on it, its popup
    const shownHazard = useRef<string>(undefined)
    useEffect(() => {
        if (!map || !hazards || !hazardId || shownHazard.current === hazardId) {
            return
        }
        shownHazard.current = hazardId
        const place = hazardPlace(hazards, hazardId)
        if (!place) {
            toast('This alert or event is no longer in effect.', 'error')
            return
        }
        const layer = hazardId.startsWith('q-') ? 'quakes' : hazardId.startsWith('f-') ? 'fires' : 'alerts'
        if (!prefs.hazards[layer]) {
            update({ hazards: { ...prefs.hazards, [layer]: true } })
        }
        setAway(true)
        if (place.point) {
            map.easeTo({ center: place.at, zoom: Math.max(map.getZoom(), 9), duration: 600 })
        } else {
            fit(map, place.box)
        }
        setPopup({ kind: 'hazard', at: place.at, ids: [hazardId] })
    }, [map, hazards, hazardId]) // eslint-disable-line react-hooks/exhaustive-deps

    // the first look: where the device is (GPS, else the saved station), close enough to read the map
    useEffect(() => {
        if (!map) {
            return
        }
        if (!centered.current && origin) {
            centered.current = true
            map.jumpTo({ center: origin.at, zoom: Math.max(map.getZoom(), 11) })
        }
    }, [map, origin])

    // tracks: the one being recorded and a saved one
    const recordingId = data?.gps.recording?.id
    const recordingPoints = data?.gps.recording?.points
    const [liveLine, setLiveLine] = useState<number[][]>()
    // The hub sends every coordinate of the track each time, and a point may come every 3 s: the line is asked
    // for when the recording starts, then at most every 20 s, and once more after the last point.
    const liveAsked = useRef<{ id?: number; at: number }>({ at: 0 })
    const recordingRef = useRef(recordingId)
    recordingRef.current = recordingId
    useEffect(() => {
        if (!recordingId) {
            liveAsked.current = { at: 0 }
            setLiveLine(undefined)
            return
        }
        const load = () => {
            liveAsked.current = { id: recordingId, at: Date.now() }
            api.tracks
                .get(recordingId)
                .then((t) => recordingRef.current === recordingId && setLiveLine(t.coordinates))
                .catch(() => undefined) // asked again with the next points; a hub that is away is told by the page itself
        }
        const wait = liveAsked.current.id === recordingId ? LIVE_LINE_MS - (Date.now() - liveAsked.current.at) : 0
        if (wait <= 0) {
            load()
            return
        }
        const timer = window.setTimeout(load, wait)
        return () => window.clearTimeout(timer)
    }, [recordingId, recordingPoints])
    const heat = useHeardHeat(map, prefs.heat)
    // what was heard along the shown track: sensors, Bluetooth, Wi-Fi
    const [heard, setHeard] = useState<TrackHeard>()
    const [heardShow, setHeardShow] = useState<HeardShow>(HEARD_SHOW)
    const shownTrackId = shownTrack?.id
    useEffect(() => {
        setHeard(undefined)
        if (shownTrackId === undefined) {
            return
        }
        let gone = false
        api.tracks.heard(shownTrackId).then(
            (answer) => !gone && setHeard(answer),
            (e: Error) => !gone && toast(e.message, 'error')
        )
        return () => {
            gone = true
        }
    }, [shownTrackId]) // eslint-disable-line react-hooks/exhaustive-deps
    // the line of the shown track: asked for once (a track from the address came with it), a late answer for
    // the track shown before is dropped
    useEffect(() => {
        if (shownTrackId === undefined) {
            lineFor.current = undefined
            fittedTrack.current = undefined
            setSavedLine(undefined)
            return
        }
        if (lineFor.current === shownTrackId) {
            return
        }
        lineFor.current = shownTrackId
        setSavedLine(undefined)
        let gone = false
        let done = false
        api.tracks.get(shownTrackId).then(
            (t) => {
                done = true
                if (!gone) {
                    setSavedLine({ id: t.id, coordinates: t.coordinates })
                }
            },
            (e: Error) => {
                if (!gone) {
                    lineFor.current = undefined
                    toast(e.message, 'error')
                }
            }
        )
        return () => {
            gone = true
            if (!done && lineFor.current === shownTrackId) {
                lineFor.current = undefined // dropped on its way: showing this track again asks again
            }
        }
    }, [shownTrackId]) // eslint-disable-line react-hooks/exhaustive-deps
    // fitted once per shown track, when both the map and its line are there (a track from the address comes before the map)
    useEffect(() => {
        if (map && savedLine && fittedTrack.current !== savedLine.id) {
            fittedTrack.current = savedLine.id
            setAway(true)
            fit(map, boundsOf(savedLine.coordinates as LngLat[]))
        }
    }, [map, savedLine])

    // routes ---------------------------------------------------------------------------------

    const mapRef = useRef(map)
    mapRef.current = map
    // after Reroute the map stays on the position: no jump to the whole of the new one
    const route = useRoute((ready) => guideId.carry.current !== ready.to.join() && fitRoute(mapRef.current, boundsOf([ready.from, ...ready.coords, ready.to])))
    const guide = useGuide(route, fix, guideId)
    const [away, setAway] = useState(false)
    useEffect(() => {
        setAway(false)
        if (!map || !guide.on) {
            return
        }
        const dragged = () => setAway(true)
        map.on('dragstart', dragged)
        return () => {
            map.off('dragstart', dragged)
        }
    }, [map, guide.on])
    const closeUp = useRef(false)
    useEffect(() => {
        if (!guide.on) {
            closeUp.current = false
        } else if (map && fix && !away) {
            // near once, then the zoom is the user's
            const zoom = closeUp.current ? map.getZoom() : Math.max(map.getZoom(), route.active?.profile === 'car' ? 15 : 16)
            closeUp.current = true
            map.easeTo({ center: [fix.lon, fix.lat], zoom, duration: 1000 })
        }
    }, [map, guide.on, fix?.received, away]) // eslint-disable-line react-hooks/exhaustive-deps
    const pickingStart = Boolean(route.picking)
    const startRoute = useCallback(
        (target: RouteTarget, profile: RouteProfile) => {
            setPopup(undefined)
            setTool(undefined)
            void route.start({ ...target, profile })
            // the places of one sensor have the bar under the map: they give way
            if (window.location.hash.startsWith('#/map/sensor/')) {
                window.location.hash = '#/map'
            }
        },
        [route.start]
    )
    // `#/map/route/<target>`: "Route here" in a popup of another page
    useEffect(() => {
        const target = takeRouteTarget()
        if (target) {
            const { profile, ...point } = target
            centered.current = true
            startRoute(point, profileOf(profile).value)
        }
    }, [sub, detail]) // eslint-disable-line react-hooks/exhaustive-deps

    // a target picked on another page may be out of the view: the map goes to it once, then it is the user's to move
    const nextAt = route.next?.join()
    useEffect(() => {
        // the target of the route on the map is known already: another start or Reroute moves nothing
        if (map && route.next && nextAt !== route.active?.to.join() && !map.getBounds().contains(route.next)) {
            map.easeTo({ center: route.next })
        }
    }, [map, nextAt]) // eslint-disable-line react-hooks/exhaustive-deps

    /** Offline maps, with the view on the part of the route no stored vector map covers. */
    const showOutside = ({ coords }: HubRoute) => {
        const outside = coords.filter(([lon, lat]) => !regions.some(({ bbox: b }) => lon >= b[0] && lat >= b[1] && lon <= b[2] && lat <= b[3]))
        setPane('offline')
        setAway(true)
        // once the window is there: the view leaves room for it
        window.setTimeout(() => fitRoute(mapRef.current, boundsOf(outside.length ? outside : coords)), 50)
    }

    // clicks, drawing ----------------------------------------------------------------------

    const onClick = useRef<(e: MapMouseEvent) => void>(() => undefined)
    onClick.current = (e) => {
        if (!map) {
            return
        }
        const at: LngLat = [e.lngLat.lng, e.lngLat.lat]
        if (route.picking) {
            // on a saved point or a node: from it, not from beside it
            const hit = hitAt(map, e)
            route.startFrom(hit?.kind === 'place' || hit?.kind === 'node' ? hit.at : at)
        } else if (tool?.kind === 'box') {
            if (tool.points.length) {
                setBox(boxOf(tool.points[0], at))
                setTool(undefined)
                setPane('offline')
            } else {
                setTool({ kind: 'box', points: [at], drawing: true })
            }
        } else if (tool) {
            // a line or an area: DraftLayer takes the clicks
        } else {
            // a left click opens what is under it; on the bare map it only closes the popup
            setPopup(hitAt(map, e))
            // one sensor's places are shown (`#/map/sensor/<id>`): a click anywhere but on them puts them away
            if (sensorId !== undefined) {
                const { x, y } = e.point
                const own = ['sensor-places', 'sensor-heat'].filter((id) => map.getLayer(id))
                const onPlaces =
                    own.length > 0 &&
                    map.queryRenderedFeatures(
                        [
                            [x - 7, y - 7],
                            [x + 7, y + 7]
                        ],
                        { layers: own }
                    ).length > 0
                if (!onPlaces) {
                    window.location.hash = '#/map'
                }
            }
        }
    }

    /** A right click: the popup of what is under it, or of the spot itself. */
    const onContext = useRef<(e: Pick<MapMouseEvent, 'point' | 'lngLat'>) => void>(() => undefined)
    onContext.current = (e) => {
        if (map && !tool && !route.picking) {
            setPopup(hitAt(map, e) ?? { kind: 'location', at: [e.lngLat.lng, e.lngLat.lat] })
        }
    }

    useEffect(() => {
        if (!map) {
            return
        }
        // press and hold on a touch screen does what the right button does; the click that some browsers send
        // when the finger goes up must not close the popup it opened
        let hold = 0
        let heldAt = 0
        const click = (e: MapMouseEvent) => {
            if (Date.now() - heldAt > 700) {
                onClick.current(e)
            }
        }
        const moved = () => {
            const c = map.getCenter()
            update({
                view: {
                    center: [Math.round(c.lng * 1e5) / 1e5, Math.round(c.lat * 1e5) / 1e5],
                    zoom: Math.round(map.getZoom() * 10) / 10
                }
            })
        }
        // over something that can be clicked the crosshair becomes a hand; not while drawing
        let frame = 0
        let last: MapMouseEvent | undefined
        const hover = (e: MapMouseEvent) => {
            last = e
            frame ||= requestAnimationFrame(() => {
                frame = 0
                if (last && !drawingRef.current) {
                    map.getCanvas().style.cursor = hitAt(map, last) ? 'pointer' : ''
                }
            })
        }
        // right button: down and up on the same spot (a right drag rotates the map, no popup then)
        const canvas = map.getCanvasContainer()
        let down: { x: number; y: number } | undefined
        let finger: { x: number; y: number } | undefined
        let held = false
        const openAt = (x: number, y: number) => {
            const rect = canvas.getBoundingClientRect()
            const point = new maplibregl.Point(x - rect.left, y - rect.top)
            onContext.current({ point, lngLat: map.unproject(point) })
        }
        const pointerDown = (e: PointerEvent) => {
            window.clearTimeout(hold)
            down = e.button === 2 ? { x: e.clientX, y: e.clientY } : undefined
            // a second finger is a zoom; a finger on a popup or a button is theirs
            if (e.pointerType !== 'mouse' && e.isPrimary && e.button === 0 && e.target === map.getCanvas()) {
                finger = { x: e.clientX, y: e.clientY }
                hold = window.setTimeout(() => {
                    held = true
                    openAt(e.clientX, e.clientY)
                }, 500)
            }
        }
        const pointerMove = (e: PointerEvent) => {
            if (finger && Math.hypot(e.clientX - finger.x, e.clientY - finger.y) > 8) {
                pointerGone()
            }
        }
        const pointerGone = () => {
            window.clearTimeout(hold)
            finger = undefined
        }
        const pointerUp = (e: PointerEvent) => {
            pointerGone()
            if (held) {
                held = false
                heldAt = Date.now()
            }
            if (e.button !== 2 || !down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) {
                return
            }
            down = undefined
            openAt(e.clientX, e.clientY)
        }
        const noMenu = (e: Event) => e.preventDefault()
        canvas.addEventListener('pointerdown', pointerDown)
        canvas.addEventListener('pointermove', pointerMove)
        canvas.addEventListener('pointercancel', pointerGone)
        canvas.addEventListener('pointerup', pointerUp)
        canvas.addEventListener('contextmenu', noMenu)
        map.on('click', click)
        map.on('moveend', moved)
        map.on('mousemove', hover)
        return () => {
            cancelAnimationFrame(frame)
            canvas.removeEventListener('pointerdown', pointerDown)
            window.clearTimeout(hold)
            canvas.removeEventListener('pointermove', pointerMove)
            canvas.removeEventListener('pointercancel', pointerGone)
            canvas.removeEventListener('pointerup', pointerUp)
            canvas.removeEventListener('contextmenu', noMenu)
            map.off('click', click)
            map.off('moveend', moved)
            map.off('mousemove', hover)
        }
    }, [map, update])

    // Escape closes the popup
    const popupOpen = Boolean(popup)
    const placesOpen = sensorId !== undefined
    useEffect(() => {
        if (!popupOpen && !placesOpen && !pickingStart) {
            return
        }
        // Escape closes the popup first, then puts away the places of the one sensor shown
        const key = (e: KeyboardEvent) => {
            if (e.key !== 'Escape' || e.defaultPrevented) {
                return
            }
            if (popupOpen) {
                setPopup(undefined)
            } else if (pickingStart) {
                route.cancelPicking()
            } else {
                window.location.hash = '#/map'
            }
        }
        window.addEventListener('keydown', key)
        return () => window.removeEventListener('keydown', key)
    }, [popupOpen, placesOpen, pickingStart]) // eslint-disable-line react-hooks/exhaustive-deps

    // "/" opens the search, or goes back to its field
    const [searchAsked, setSearchAsked] = useState(0)
    useEffect(() => {
        const key = (e: KeyboardEvent) => {
            const typing = e.target instanceof HTMLElement && (e.target.isContentEditable || e.target.closest('input, textarea, select, dialog'))
            if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey && !typing) {
                e.preventDefault()
                setPane('search')
                setSearchAsked((n) => n + 1)
            }
        }
        window.addEventListener('keydown', key)
        return () => window.removeEventListener('keydown', key)
    }, [])

    // with a tool: no zoom on a double click, Escape takes back a point while drawing. The cursor of a line or an
    // area is set by DraftLayer (crosshair, a hand over a point that takes a click), of a box here.
    const toolKind = tool?.kind
    const drawingRef = useRef(Boolean(toolKind))
    drawingRef.current = Boolean(toolKind) || pickingStart
    useEffect(() => {
        if (!map || !toolKind) {
            return
        }
        if (toolKind === 'box') {
            map.getCanvas().style.cursor = 'crosshair'
        }
        map.doubleClickZoom.disable()
        // Escape takes back the last point (a slip of the finger must not wipe a long measure); with no point left it gives up.
        // A finished shape stays as it is: Escape does nothing to it.
        const key = (e: KeyboardEvent) => {
            if (e.key !== 'Escape' || (e.target instanceof HTMLElement && e.target.closest('input, textarea, select'))) {
                return
            }
            setTool((t) => (!t || t.kind === 'box' || t.points.length === 0 ? undefined : t.drawing ? withoutLast(t) : t))
        }
        window.addEventListener('keydown', key)
        return () => {
            window.removeEventListener('keydown', key)
            try {
                map.getCanvas().style.cursor = ''
                map.doubleClickZoom.enable()
            } catch {
                // the map is gone
            }
        }
    }, [map, toolKind])

    const startTool = (kind: Tool['kind'], points: LngLat[] = []) => {
        setPopup(undefined)
        route.cancelPicking()
        setTool(tool?.kind === kind && !points.length ? undefined : { kind, points, drawing: true })
    }

    const showPlace = (place: Place) => {
        const at = anchorOf(place)
        setAway(true) // while a route is followed: the button in its bar brings the map back
        setPopup({ kind: 'place', at, id: place.id })
        if (place.geometry.type === 'Point') {
            map?.easeTo({ center: at, zoom: Math.max(map.getZoom(), 13) })
        } else {
            fit(map, boundsOf(verticesOf(place)))
        }
    }

    const showFound = (pick: SearchPick) => {
        const go = (at: LngLat, zoom: number) => map?.easeTo({ center: at, zoom: Math.max(map.getZoom(), zoom), duration: 600 })
        if (pick.kind === 'place') {
            const place = places.data?.features.find((f) => f.id === pick.id)
            if (place && route.picking && place.geometry.type === 'Point') {
                route.startFrom(place.geometry.coordinates as LngLat)
            } else if (place) {
                const layer = `${place.properties.kind}s` as 'points' | 'routes' | 'areas'
                update({ show: { ...show, [layer]: true } })
                showPlace(place)
            }
            return
        }
        setAway(true)
        if (pick.kind === 'sensor') {
            if (map && sensorShown?.id === pick.id) {
                fit(map, sensorBounds(sensorShown.places)) // shown already: back to it
            }
            window.location.hash = `#/map/sensor/${pick.id}`
        } else if (pick.kind === 'track') {
            update({ show: { ...show, tracks: true } })
            if (map && savedLine?.id === pick.track.id) {
                fit(map, boundsOf(savedLine.coordinates as LngLat[]))
            }
            setShownTrack(pick.track)
        } else {
            const at: LngLat = pick.kind === 'found' ? [pick.found.lon, pick.found.lat] : pick.at
            if (route.picking) {
                // a start is being picked: what was found is one too
                route.startFrom(at)
                return
            }
            if (pick.kind === 'location') {
                go(at, 15)
                setPopup({ kind: 'location', at })
            } else if (pick.kind === 'found') {
                const { found } = pick
                if (found.box) {
                    fit(map, found.box)
                } else {
                    // a city is looked at whole, also from a street close by
                    if (found.kind === 'city') {
                        map?.easeTo({ center: at, zoom: 12, duration: 600 })
                    } else {
                        go(at, 16)
                    }
                }
                setPopup({ kind: 'found', at, found })
            } else {
                const layer = { node: 'nodes', aircraft: 'aircraft', sonde: 'sondes' } as const
                update({ show: { ...show, [layer[pick.kind]]: true } })
                go(at, pick.kind === 'node' ? 14 : 10)
                setPopup({ kind: pick.kind, at, props: pick.kind === 'aircraft' ? { hex: pick.id } : { id: pick.id } })
            }
        }
    }

    const saving = useRef(false)
    const savePoint = async (at: LngLat, name: string) => {
        if (saving.current) {
            return // a double tap is one point
        }
        saving.current = true
        try {
            const place = await api.places.create({
                kind: 'point',
                name: name || 'Point',
                geometry: { type: 'Point', coordinates: at }
            })
            await places.refresh()
            update({ show: { ...show, points: true } })
            setPopup({ kind: 'place', at, id: place.id })
        } catch (e) {
            toast((e as Error).message, 'error')
        } finally {
            saving.current = false
        }
    }

    const saveDrawing = async (name: string) => {
        if (!tool || tool.kind === 'box') {
            return
        }
        const route = tool.kind === 'line'
        try {
            const place = await api.places.create({
                kind: route ? 'route' : 'area',
                name: name || (route ? 'Route' : 'Area'),
                geometry: route
                    ? { type: 'LineString', coordinates: tool.points }
                    : {
                          type: 'Polygon',
                          coordinates: [[...tool.points, tool.points[0]]]
                      }
            })
            await places.refresh()
            update({ show: { ...show, [route ? 'routes' : 'areas']: true } })
            setTool(undefined)
            setPopup({ kind: 'place', at: tool.points[0], id: place.id })
            toast(`${route ? 'Route' : 'Area'} saved`)
        } catch (e) {
            toast((e as Error).message, 'error')
        }
    }

    const importFile = async (file: File) => {
        try {
            const r = await api.places.importFile(file)
            const parts = [
                r.point && plural(r.point, 'point'),
                r.route && plural(r.route, 'route'),
                r.area && plural(r.area, 'area'),
                r.tracks && plural(r.tracks, 'track')
            ].filter(Boolean)
            toast(
                parts.length ? `Imported ${parts.join(', ')}${r.skipped ? `; ${r.skipped} skipped` : ''}` : 'Nothing to import in this file',
                parts.length ? 'ok' : 'error'
            )
            void places.refresh()
            setTracksVersion((v) => v + 1)
        } catch (e) {
            toast(`Import failed: ${(e as Error).message}`, 'error')
        }
    }

    // texts ----------------------------------------------------------------------------------

    const { running: adsb } = useService('adsb')
    const { running: sondesOn } = useService('sondes')
    const count = (kind: FeatureKind) => places.data?.features.filter((f) => f.properties.kind === kind).length ?? 0
    const notes: Partial<Record<LayerKey, string>> = {
        gps: fix ? `GPS, ±${Math.round(fix.accuracy ?? 0)} m` : 'GPS, no fix',
        station: data?.station ? 'set in Settings' : 'not set',
        nodes: `${data?.nodes.length ?? 0}`,
        aircraft: adsb ? `${data?.aircraft.length ?? 0}` : 'ADS-B is off',
        sondes: sondesOn ? `${data?.sondes.length ?? 0}` : 'Sondes is off',
        tracks: data?.gps.recording ? 'recording' : undefined,
        points: `${count('point')}`,
        routes: `${count('route')}`,
        areas: `${count('area')}`
    }
    const gpsText = fix
        ? `GPS ${fix.mode === 3 ? '3D' : '2D'} ±${Math.round(fix.accuracy ?? 0)} m${fix.speed ? ` · ${(fix.speed * 3.6).toFixed(1)} km/h` : ''}`
        : data?.gps.connected
          ? 'GPS: waiting for a fix'
          : `GPS: ${data?.gps.error ?? 'starting'}`
    // a stored vector map works offline; the online one and raster tiles fetched now need internet
    const mapOnline = fromInternet(basemap, online)
    const nextFormat = () =>
        update({
            coords: COORD_FORMATS[(COORD_FORMATS.findIndex((f) => f.value === prefs.coords) + 1) % COORD_FORMATS.length].value
        })
    const toggle = (name: Pane) => setPane(pane === name ? undefined : name)
    const shownPlace = popup?.kind === 'place' ? places.data?.features.find((f) => f.id === popup.id) : undefined

    const popupProps = {
        format: prefs.coords,
        onFormat: nextFormat,
        origin,
        onClose: () => setPopup(undefined)
    }

    const page = (
        <div className='map-page'>
            {basemap ? (
                <MapView
                    basemap={basemap}
                    flavor={prefs.flavor}
                    center={opened.current?.center}
                    zoom={opened.current?.zoom}
                    onMap={setMap}
                >
                    <TerrainLayer show={prefs.relief} />
                    <CoverageLayer
                        boxes={coverage}
                        // the outlines of stored maps: only while the Offline maps window is open
                        visible={pane === 'offline'}
                    />
                    <HazardLayers
                        data={hazards}
                        show={prefs.hazards}
                    />
                    {/* one sensor's own heat is shown (`#/map/sensor/<id>`): the heat of everything waits behind it */}
                    <HeardHeatLayers heat={sensorId !== undefined ? undefined : heat} />
                    <RouteLayer
                        coordinates={route.active?.coords}
                        faded={Boolean(route.next)}
                        passed={guide.passed}
                        under={`${JSON.stringify(prefs.relief)} ${Boolean(heat) && sensorId === undefined}`}
                    />
                    <FeaturesLayer
                        collection={places.data}
                        hidden={hidden}
                        without={route.active?.place}
                        selected={popup?.kind === 'place' ? popup.id : undefined}
                    />
                    <LineLayer
                        id='track-saved'
                        coordinates={savedLine?.coordinates}
                        color={COLORS.track}
                        visible={show.tracks}
                    />
                    <HeardLayers
                        heard={shownTrack && heard?.track === shownTrack.id ? heard : undefined}
                        show={heardShow}
                        visible={show.tracks}
                    />
                    <LineLayer
                        id='track-live'
                        coordinates={liveLine}
                        color={COLORS.trackLive}
                        width={4}
                        visible={show.tracks}
                    />
                    <NodesLayer
                        nodes={data?.nodes ?? []}
                        visible={show.nodes}
                    />
                    <WeatherLayer
                        items={weather}
                        visible={show.nodes && show.weather}
                    />
                    {show.aircraft && adsb && Boolean(data?.aircraft.length) && (
                        <React.Suspense fallback={null}>
                            <MapAircraft aircraft={data?.aircraft ?? []} />
                        </React.Suspense>
                    )}
                    {show.sondes && Boolean(data?.sondes.length) && (
                        <React.Suspense fallback={null}>
                            <MapSondes sondes={data?.sondes ?? []} />
                        </React.Suspense>
                    )}
                    <RouteGapLayer
                        coordinates={route.active?.coords}
                        from={route.active?.from}
                        to={route.active?.to}
                        faded={Boolean(route.next)}
                    />
                    <RouteEndsLayer
                        from={route.next ? route.nextFrom : route.active?.from}
                        to={route.next ?? route.active?.to}
                        labels={Boolean(route.next)}
                    />
                    <PositionLayer
                        fix={fix}
                        station={data?.station}
                        showFix={show.gps}
                        showStation={show.station}
                    />
                    <SensorPlacesLayer shown={sensorId !== undefined ? sensorShown : undefined} />
                    {popup?.kind === 'place' && shownPlace?.properties.kind === 'point' && !hidden.includes('point') && (
                        <SelectedPointLayer
                            key={shownPlace.id}
                            place={shownPlace}
                        />
                    )}
                    <DraftLayer
                        draft={tool}
                        box={pane === 'offline' || tool?.kind === 'box' ? box : undefined}
                        onChange={(patch) => setTool((t) => t && { ...t, ...patch })}
                    />
                    {popup?.kind === 'location' && (
                        <MapPopup
                            at={popup.at}
                            onClose={popupProps.onClose}
                        >
                            <LocationPopup
                                key={popup.at.join(',')}
                                at={popup.at}
                                {...popupProps}
                                onSave={(name) => savePoint(popup.at, name)}
                                onMeasure={() => startTool('line', [popup.at])}
                            />
                        </MapPopup>
                    )}
                    {popup?.kind === 'found' && (
                        <>
                            <SelectedPointLayer
                                key={popup.at.join(',')}
                                place={foundMark(popup.found)}
                            />
                            <MapPopup
                                at={popup.at}
                                onClose={popupProps.onClose}
                            >
                                <InfoPopup
                                    title={popup.found.name}
                                    lines={[popup.found.detail]}
                                    notes={[popup.found.approx && 'Approximate: the house is not on the map']}
                                    at={popup.at}
                                    {...popupProps}
                                >
                                    <Button
                                        icon='save'
                                        onClick={() => void savePoint(popup.at, popup.found.name)}
                                    >
                                        Save point
                                    </Button>
                                </InfoPopup>
                            </MapPopup>
                        </>
                    )}
                    {popup?.kind === 'place' && shownPlace && (
                        <MapPopup
                            at={popup.at}
                            onClose={popupProps.onClose}
                        >
                            <PlacePopup
                                key={shownPlace.id}
                                place={shownPlace}
                                at={popup.at}
                                {...popupProps}
                                onChange={async (patch) => {
                                    try {
                                        await api.places.update(shownPlace.id, patch)
                                        await places.refresh()
                                    } catch (e) {
                                        toast((e as Error).message, 'error')
                                    }
                                }}
                                onRefresh={() => void places.refresh()}
                                onFollow={async (profile) => {
                                    if (await route.follow(shownPlace.id, profile)) {
                                        setPopup(undefined)
                                        // a phone's window lies over the bar with "Go"
                                        setPane(undefined)
                                        fitRoute(map, boundsOf(verticesOf(shownPlace)))
                                    }
                                }}
                                onDelete={async () => {
                                    const kind = KIND_LABEL[shownPlace.properties.kind].toLowerCase()
                                    if (
                                        await confirm({
                                            title: `Delete this ${kind}?`,
                                            message: `"${shownPlace.properties.name}" is removed from the uConsole.`,
                                            confirm: 'Delete',
                                            danger: true,
                                            icon: 'delete'
                                        })
                                    ) {
                                        try {
                                            await api.places.remove(shownPlace.id)
                                            setPopup(undefined)
                                            void places.refresh()
                                            void route.refresh() // a saved route deleted comes back to the last ones
                                        } catch (e) {
                                            toast((e as Error).message, 'error')
                                        }
                                    }
                                }}
                            />
                        </MapPopup>
                    )}
                    {popup?.kind === 'node' &&
                        (() => {
                            const node = data?.nodes.find((n) => n.id === popup.props.id)
                            return node ? (
                                <MapPopup
                                    at={[node.lon, node.lat]}
                                    onClose={popupProps.onClose}
                                >
                                    <NodePopup
                                        node={node}
                                        at={[node.lon, node.lat]}
                                        mine={node.id === meshMe}
                                        format={popupProps.format}
                                        origin={popupProps.origin}
                                        onClose={popupProps.onClose}
                                    />
                                </MapPopup>
                            ) : null
                        })()}
                    {popup?.kind === 'track' &&
                        (() => {
                            const track = popup.live ? data?.gps.recording : shownTrack
                            return track ? (
                                <MapPopup
                                    at={popup.at}
                                    onClose={popupProps.onClose}
                                >
                                    <InfoPopup
                                        title={track.name}
                                        lines={[
                                            `${formatDistance(track.distance)} · ${duration(track.started, track.ended)}`,
                                            popup.live && 'Recording now'
                                        ]}
                                        notes={[`Track · ${track.points} points`]}
                                        at={popup.at}
                                        {...popupProps}
                                    >
                                        <Button
                                            href={`/api/tracks/${track.id}/gpx`}
                                            icon='download'
                                        >
                                            GPX
                                        </Button>
                                    </InfoPopup>
                                </MapPopup>
                            ) : null
                        })()}
                    {(popup?.kind === 'thing' || popup?.kind === 'heard') &&
                        (() => {
                            // a dot of the heat map, or a dot along the shown track
                            const info =
                                popup.kind === 'thing' ? thingPopup(heat, popup.ids) : heard ? heardPopup(heard, popup.layer, popup.index) : undefined
                            if (!info) {
                                return null
                            }
                            return (
                                <MapPopup
                                    at={popup.at}
                                    onClose={popupProps.onClose}
                                >
                                    {info.sensor !== undefined ? (
                                        <SensorPopup
                                            id={info.sensor}
                                            at={popup.at}
                                            where={popup.kind === 'thing' ? 'Strongest' : 'Place'}
                                            moment={(info as HeardPopupInfo).moment}
                                            format={prefs.coords}
                                            origin={origin}
                                            onClose={popupProps.onClose}
                                        />
                                    ) : (
                                        <InfoPopup
                                            title={info.title}
                                            lines={info.lines}
                                            notes={info.notes}
                                            at={popup.at}
                                            {...popupProps}
                                        />
                                    )}
                                </MapPopup>
                            )
                        })()}
                    {popup?.kind === 'cluster' && map && (
                        <MapPopup
                            at={popup.at}
                            onClose={popupProps.onClose}
                        >
                            <ClusterPopup
                                id={`${popup.source}:${popup.cluster}:${popup.at.join(',')}`}
                                count={popup.count}
                                title={popup.source === 'nodes' ? `${plural(popup.count, 'node')} here` : `${popup.count} heard here`}
                                load={async () => {
                                    const ids = (await leavesOf(map, popup.source, popup.cluster)).map((f) => f.properties?.id)
                                    if (popup.source === 'heat-things') {
                                        return thingRows(heat, ids.map(Number))
                                    }
                                    // the one heard last first
                                    return (data?.nodes ?? [])
                                        .filter((n) => ids.includes(n.id))
                                        .sort((a, b) => (b.last_heard ?? 0) - (a.last_heard ?? 0))
                                        .map((n) => ({
                                            id: n.id,
                                            name: n.long_name || n.short_name || n.id,
                                            note: n.last_heard ? shortAgo(n.last_heard) : undefined,
                                            color: COLORS.node
                                        }))
                                }}
                                onPick={(id) => {
                                    if (popup.source === 'nodes') {
                                        const node = data?.nodes.find((n) => n.id === id)
                                        setPopup(node ? { kind: 'node', at: [node.lon, node.lat], props: { id } } : undefined)
                                    } else {
                                        const thing = heat?.things?.find((t) => t.id === Number(id))
                                        setPopup(thing ? { kind: 'thing', at: [thing.lon, thing.lat], ids: [thing.id] } : undefined)
                                    }
                                }}
                                onClose={popupProps.onClose}
                            />
                        </MapPopup>
                    )}
                    {popup?.kind === 'hazard' && (
                        <MapPopup
                            at={popup.at}
                            onClose={popupProps.onClose}
                        >
                            <HazardPopup
                                ids={popup.ids}
                                at={popup.at}
                                data={hazards}
                                {...popupProps}
                            />
                        </MapPopup>
                    )}
                    {popup?.kind === 'sonde' &&
                        (() => {
                            const id = Number(popup.props.id)
                            const s = data?.sondes.find((x) => x.id === id)
                            return (
                                <MapPopup
                                    at={s ? [s.lon, s.lat] : popup.at}
                                    onClose={popupProps.onClose}
                                >
                                    <InfoPopup
                                        title={s?.serial ?? 'Weather balloon'}
                                        lines={[
                                            s && `${PHASE[s.phase].label}, ${formatHeight(s.alt)}`,
                                            s && s.velV !== null && formatClimb(s.velV),
                                            !s && 'No longer heard'
                                        ]}
                                        notes={[['Weather balloon', s?.model ?? ''].filter(Boolean).join(' · ')]}
                                        at={s ? [s.lon, s.lat] : popup.at}
                                        {...popupProps}
                                    >
                                        <div className='popup-actions'>
                                            <Button
                                                icon='map'
                                                onClick={() => (window.location.hash = flightMapHref(id))}
                                            >
                                                Sondes map
                                            </Button>
                                            <Button
                                                icon='about'
                                                onClick={() => openFlight(id)}
                                            >
                                                Details
                                            </Button>
                                        </div>
                                    </InfoPopup>
                                </MapPopup>
                            )
                        })()}
                    {popup?.kind === 'aircraft' &&
                        (() => {
                            // the layer carries only what it draws: the rest comes from the live list, fresh each poll
                            const hex = String(popup.props.hex)
                            const a = data?.aircraft.find((x) => x.hex === hex)
                            return (
                                <MapPopup
                                    at={a ? [a.lon, a.lat] : popup.at}
                                    onClose={popupProps.onClose}
                                >
                                    <InfoPopup
                                        title={a?.flight || a?.reg || hex.toUpperCase()}
                                        lines={[
                                            a?.emergency ? `Emergency: ${a.emergency}` : undefined,
                                            a?.ground ? 'On the ground' : typeof a?.alt === 'number' && `Altitude ${a.alt.toLocaleString()} ft`,
                                            typeof a?.speed === 'number' && `Speed ${Math.round(a.speed)} kt`,
                                            typeof a?.track === 'number' && `Heading ${Math.round(a.track)}°`,
                                            !a && 'No longer heard'
                                        ]}
                                        notes={[[`Aircraft ${hex.toUpperCase()}`, a?.reg ?? '', a?.type ?? ''].filter(Boolean).join(' · ')]}
                                        at={a ? [a.lon, a.lat] : popup.at}
                                        {...popupProps}
                                    >
                                        <div className='popup-actions'>
                                            <Button
                                                icon='map'
                                                onClick={() => (window.location.hash = `#/adsb/map/${hex}`)}
                                            >
                                                ADS-B map
                                            </Button>
                                            <Button
                                                icon='about'
                                                onClick={() => aircraftWindow.open(hex)}
                                            >
                                                Details
                                            </Button>
                                        </div>
                                    </InfoPopup>
                                </MapPopup>
                            )
                        })()}
                </MapView>
            ) : (
                <Loading pane />
            )}

            <div className='map-status floating compact'>
                <strong>{basemap?.title ?? 'Map'}</strong>
                <span className='dim'>{gpsText}</span>
                <PointerReadout
                    map={map}
                    format={prefs.coords}
                />
                {/* a phone: the same as two status icons (no pointer there, so no coordinates): green works, amber trying, red error, grey off / offline */}
                <span
                    className={`map-status-icon ${mapOnline ? 'good' : 'off'}`}
                    title={`${basemap?.title ?? 'Map'}: ${mapOnline ? 'online' : 'offline'}`}
                >
                    <Icon name={mapOnline ? 'globe' : 'disk'} />
                </span>
                <span
                    className={`map-status-icon ${fix ? 'good' : data?.gps.error ? 'bad' : data?.gps.connected ? 'warn' : 'off'}`}
                    title={gpsText}
                >
                    <Icon name='satellite' />
                </span>
            </div>

            <LiveGpsControl map={map} />

            <div className='map-draw'>
                <Button
                    variant={tool?.kind === 'line' ? 'primary' : undefined}
                    aria-pressed={tool?.kind === 'line'}
                    aria-label='Measure a distance or draw a route'
                    title='Measure: distance and azimuth. Save it as a route.'
                    disabled={!map}
                    onClick={() => startTool('line')}
                >
                    <Icon name='ruler' />
                </Button>
                <Button
                    variant={tool?.kind === 'area' ? 'primary' : undefined}
                    aria-pressed={tool?.kind === 'area'}
                    aria-label='Measure or draw an area'
                    title='Area: size and perimeter. Save it as an area.'
                    disabled={!map}
                    onClick={() => startTool('area')}
                >
                    <Icon name='area' />
                </Button>
            </div>

            <div className='map-tools'>
                <Button
                    variant={pane === 'search' ? 'primary' : undefined}
                    icon='search'
                    aria-pressed={pane === 'search'}
                    title='Search: addresses, places, nodes, sensors, aircraft ( / )'
                    onClick={() => toggle('search')}
                >
                    <span className='tool-label'>Search</span>
                </Button>
                <Button
                    variant={pane === 'layers' ? 'primary' : undefined}
                    icon='layers'
                    aria-pressed={pane === 'layers'}
                    title='Which map is shown and what is drawn on it'
                    onClick={() => toggle('layers')}
                >
                    <span className='tool-label'>Layers</span>
                </Button>
                <Button
                    variant={pane === 'places' ? 'primary' : undefined}
                    icon='location'
                    aria-pressed={pane === 'places'}
                    title='Saved points, routes and areas; import and export'
                    onClick={() => toggle('places')}
                >
                    <span className='tool-label'>Places</span>
                </Button>
                <Button
                    variant={pane === 'tracks' ? 'primary' : undefined}
                    icon='track'
                    aria-pressed={pane === 'tracks'}
                    title='Tracks'
                    onClick={() => toggle('tracks')}
                >
                    <span className='tool-label'>Tracks</span>
                    {data?.gps.recording && <i className='dot rec' />}
                </Button>
                <Button
                    variant={pane === 'offline' ? 'primary' : undefined}
                    icon='download'
                    aria-pressed={pane === 'offline'}
                    title='Store maps on the uConsole for use without internet'
                    onClick={() => toggle('offline')}
                >
                    <span className='tool-label'>Offline</span>
                </Button>
            </div>

            {sensorId !== undefined && !tool && !route.picking && (
                <SensorPlacesBar
                    shown={sensorShown}
                    loading={sensorLoading}
                    onClose={() => (window.location.hash = '#/map')}
                />
            )}

            {/* while a start is picked the next click on the map is one: the bar that says so stays */}
            {!tool && (sensorId === undefined || route.picking) && (
                <RouteBar
                    route={route}
                    guide={guide}
                    here={fix ? [fix.lon, fix.lat] : undefined}
                    onChangeStart={() => {
                        setPopup(undefined)
                        setTool(undefined)
                        route.changeStart()
                    }}
                    onBack={away ? () => setAway(false) : undefined}
                    station={data?.station}
                    online={Boolean(online)}
                    onOffline={showOutside}
                />
            )}

            {tool && (
                <DrawBar
                    key={tool.kind}
                    map={map}
                    tool={tool}
                    onUndo={() => setTool(withoutLast(tool))}
                    onCancel={() => setTool(undefined)}
                    onSave={saveDrawing}
                />
            )}

            {pane === 'search' && (
                <SearchBar
                    places={places.data}
                    live={data}
                    format={prefs.coords}
                    center={() => {
                        const c = map?.getCenter()
                        return c ? [c.wrap().lng, c.lat] : [0, 0]
                    }}
                    origin={origin?.at}
                    asked={searchAsked}
                    onPick={showFound}
                    onClose={() => setPane(undefined)}
                />
            )}

            {pane && pane !== 'search' && (
                <section
                    className='map-window floating'
                    role='dialog'
                    aria-label={PANES[pane]}
                >
                    <header className='map-window-head'>
                        <strong>{PANES[pane]}</strong>
                        {pane === 'tracks' &&
                            (data?.gps.recording ? (
                                <Badge
                                    tone='red'
                                    pulse
                                >
                                    Recording
                                </Badge>
                            ) : (
                                <Badge>Not recording</Badge>
                            ))}
                        <Button
                            variant='ghost'
                            className='close-btn'
                            aria-label='Close'
                            title='Close'
                            onClick={() => setPane(undefined)}
                        >
                            <Icon name='close' />
                        </Button>
                    </header>
                    {pane === 'layers' && (
                        <LayersPanel
                            basemaps={basemaps}
                            current={basemap?.id}
                            onPick={(id) => update({ basemap: id })}
                            flavor={prefs.flavor}
                            onFlavor={(flavor) => update({ flavor })}
                            show={show}
                            onShow={(key, on) => update({ show: { ...show, [key]: on } })}
                            notes={notes}
                            coords={prefs.coords}
                            onCoords={(coords) => update({ coords })}
                            sources={sources}
                            onSourcesChanged={refreshStored}
                            relief={prefs.relief}
                            onRelief={(key, on) => update({ relief: { ...prefs.relief, [key]: on } })}
                            hazards={
                                <HazardRows
                                    show={prefs.hazards}
                                    onShow={(key, on) => update({ hazards: { ...prefs.hazards, [key]: on } })}
                                    data={hazards}
                                    status={hub.hazards}
                                />
                            }
                            heat={
                                <HeatRows
                                    show={prefs.heat}
                                    onShow={(kind, on) => {
                                        update({ heat: { ...prefs.heat, [kind]: on } })
                                        // the sensors are switched off: the places of the one shown go too
                                        if (isSensor(kind) && !on && sensorId !== undefined) {
                                            window.location.hash = '#/map'
                                        }
                                    }}
                                    heat={heat}
                                />
                            }
                        />
                    )}
                    {pane === 'places' && (
                        <PlacesPanel
                            collection={places.data}
                            selected={popup?.kind === 'place' ? popup.id : route.active?.place}
                            format={prefs.coords}
                            onSelect={(place) =>
                                // a start is being picked: a point of the list is one too
                                route.picking && place.geometry.type === 'Point' ? route.startFrom(place.geometry.coordinates as LngLat) : showPlace(place)
                            }
                            onChanged={() => {
                                void places.refresh()
                                // a route saved leaves the last ones, one deleted comes back
                                void route.refresh()
                            }}
                            onImport={() => fileInput.current?.click()}
                            history={route.history}
                            active={route.active?.id}
                            onOpenRoute={async (r) => {
                                await route.open(r)
                                fitRoute(map, boundsOf([r.from, r.to]))
                            }}
                        />
                    )}
                    {pane === 'tracks' && (
                        <TracksPanel
                            live={data}
                            shown={shownTrack?.id}
                            onShow={setShownTrack}
                            heard={
                                <HeardRows
                                    heard={heard?.track === shownTrack?.id ? heard : undefined}
                                    show={heardShow}
                                    onShow={(kind, on) => setHeardShow((v) => ({ ...v, [kind]: on }))}
                                />
                            }
                            version={tracksVersion}
                            onImport={() => fileInput.current?.click()}
                        />
                    )}
                    {pane === 'offline' && (
                        <OfflinePanel
                            map={map}
                            box={box}
                            onBox={setBox}
                            onPick={() => startTool('box')}
                            picking={tool?.kind === 'box'}
                            here={origin?.at}
                            regions={regions}
                            vectorJob={maps.data?.download ?? null}
                            sources={sources}
                            areas={areas}
                            rasterJob={tiles.data?.download ?? null}
                            onChanged={refreshStored}
                            onShow={(bbox) => {
                                setAway(true)
                                fit(map, bbox)
                            }}
                        />
                    )}
                </section>
            )}

            <input
                ref={fileInput}
                type='file'
                hidden
                accept='.gpx,.kml,.geojson,.json,application/gpx+xml,application/geo+json'
                onChange={(e) => {
                    const file = e.target.files?.[0]
                    e.target.value = ''
                    if (file) {
                        void importFile(file)
                    }
                }}
            />
        </div>
    )

    // the popups start a route right here; on other pages they open this one
    return <RouteStartContext.Provider value={startRoute}>{page}</RouteStartContext.Provider>
}
