/**
 * The mesh on a map and as a graph: who hears whom, summed over a time window, and the packets as
 * they arrive. The links are worked out by the mesh daemon while the uConsole listens, so a window
 * of a day shows what the day brought even if nobody watched.
 */
import type { Map as MapLibre, MapMouseEvent } from 'maplibre-gl'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { Icon } from '../../components/Icon'
import { Button, Empty, Tabs } from '../../components/ui'
import { api, type MeshLinkKind, type MeshNode, type MeshPacket } from '../../lib/api'
import { messageTime, shortAgo, timeAgo } from '../../lib/format'
import { MAP_PREFS_KEY, readPrefs, usePrefs } from '../../lib/prefs'
import { usePoll } from '../../lib/usePoll'
import { NODE_COLORS, SIGNAL_COLORS } from '../../map/colors'
import { boundsOf, COORD_FORMATS, type CoordFormat, distance, formatDistance, type LngLat } from '../../map/geo'
import { MapPopup, MapView } from '../../map/MapView'
import { leavesOf } from '../../map/cluster'
import { TerrainLayer } from '../../map/terrain'
import { ClusterPopup } from '../map/ClusterPopup'
import {
    LinksLayer,
    type MapLink,
    type MapMeshNode,
    type MapPulse,
    type MapWeather,
    MESH_HIT_LAYERS,
    MeshNodesLayer,
    ShareCircleLayer,
    type NodeTone,
    PULSE_MS,
    PulseLayer,
    WeatherLayer
} from '../../map/meshLayers'
import { useBasemap } from '../map/useBasemaps'
import type { Origin } from '../map/Popups'
import { Graph, type GraphNode } from './Graph'
import { useNodeWindow } from './nodeContext'
import { NodePopup } from './NodePopup'
import {
    formatSnr,
    hasPosition,
    hopsText,
    indexNodes,
    LINK_KINDS,
    linkLabel,
    nodeName,
    nodeShort,
    type Pair,
    pairLinks,
    portLabel,
    snrTone,
    snrWord,
    weatherText,
    whoIs,
    WINDOWS
} from './util'
import { LiveGpsControl } from '../../map/LiveGpsControl'
import { errorMeters, precisionText } from './PrecisionHelp'

const STORAGE_KEY = 'hub.mesh.map'
const FEED_SIZE = 6
/** A link longer than this is not radio: a made-up position, or a packet that crossed an MQTT bridge. */
const PLAUSIBLE_M = 300_000

interface Prefs {
    hours: number
    view: 'map' | 'graph'
    kinds: MeshLinkKind[]
    /** nodes that have a position but were not heard in the window */
    idle: boolean
    live: boolean
    weather: boolean
    /** where the map was left */
    at?: { center: LngLat; zoom: number }
}

const DEFAULTS: Prefs = { hours: 24, view: 'map', kinds: ['direct', 'relay', 'path', 'neighbor', 'trace'], idle: false, live: true, weather: true }

/** The coordinate format chosen on the Map page. */
const readFormat = (): CoordFormat => {
    const { coords } = readPrefs<{ coords?: CoordFormat }>(MAP_PREFS_KEY, {})
    return COORD_FORMATS.some((f) => f.value === coords) ? coords! : 'dd'
}

const STYLE: Record<MeshLinkKind, MapLink['style']> = { direct: 'solid', relay: 'solid', trace: 'dashed', neighbor: 'dashed', path: 'dotted' }

const TONE_LABEL: Record<NodeTone, string> = {
    me: 'This node',
    direct: 'Heard directly',
    relayed: 'Heard over relays',
    mqtt: 'Heard over MQTT',
    idle: 'Not heard in the window'
}

/** The order of a cluster's list: as the nodes are drawn over each other (MeshNodesLayer). */
const RANK: Record<NodeTone, number> = { me: 3, direct: 2, relayed: 1, mqtt: 1, idle: 0 }

type Picked =
    | { kind: 'node'; id: string }
    | { kind: 'link'; key: string }
    /** several nodes on one spot (map/cluster.ts) */
    | { kind: 'cluster'; at: LngLat; cluster: number; count: number }

export const MeshMap: React.FC<{ /** a node to show: its id */ focus?: string; view?: Prefs['view'] }> = ({ focus, view }) => {
    const onNode = useNodeWindow().open
    // `#/mesh/map/graph` opens the graph, also when the link arrives while the map is open; the Map / Graph
    // tabs write the address. `#/mesh/map` alone opens the view used last.
    const [prefs, update] = usePrefs(STORAGE_KEY, DEFAULTS, () => ({ ...readPrefs(STORAGE_KEY, DEFAULTS), ...(view ? { view } : {}) }))
    useEffect(() => {
        if (view) {
            update({ view })
        }
    }, [view, update])
    const { basemap, flavor, relief, ready } = useBasemap()
    const graph = usePoll(() => api.mesh.graph(prefs.hours), 15000, undefined, [prefs.hours])
    const [map, setMap] = useState<MapLibre | null>(null)
    const [picked, setPicked] = useState<Picked>()
    const [legend, setLegend] = useState(false)
    const [feed, setFeed] = useState<MeshPacket[]>([])
    const [pulses, setPulses] = useState<MapPulse[]>([])
    const lastPacket = useRef<number>(undefined)
    const fitted = useRef(false)
    const shown = useRef<string>(undefined)
    const opened = useRef(prefs.at)
    const [format] = useState<CoordFormat>(readFormat)

    // what is drawn --------------------------------------------------------------------------

    const data = graph.data
    const me = data?.me ?? undefined
    const names = useMemo(() => indexNodes(data?.nodes), [data])
    const kinds = useMemo(() => new Set(prefs.kinds), [prefs.kinds])
    const pairs = useMemo(() => pairLinks(data?.links ?? [], kinds), [data, kinds])

    const where = useCallback(
        (id: string): LngLat | undefined => {
            if (id === me && data?.mePosition) {
                return [data.mePosition.lon, data.mePosition.lat]
            }
            const node = names.get(id)
            return hasPosition(node) ? [node.lon, node.lat] : undefined
        },
        [me, data, names]
    )

    const toneOf = useCallback(
        (node: MeshNode): NodeTone => {
            const since = prefs.hours ? Date.now() / 1000 - prefs.hours * 3600 : 0
            if (node.id === me) {
                return 'me'
            }
            if ((node.last_heard ?? 0) < since) {
                return 'idle'
            }
            if (node.via_mqtt) {
                return 'mqtt'
            }
            return (node.direct_time ?? 0) >= Math.max(since, 1) ? 'direct' : 'relayed'
        },
        [prefs.hours, me]
    )

    const origin = useMemo<Origin | undefined>(
        () => (data?.mePosition ? { at: [data.mePosition.lon, data.mePosition.lat], label: 'this node' } : undefined),
        [data]
    )

    // how the others see this node: its position goes out cut to the precision of one channel
    const share = data?.meShare
    const shareRadius = share && share.precision > 0 && share.precision < 32 ? errorMeters(share.precision) : undefined
    const shareText = !share
        ? undefined
        : !share.precision
          ? 'Others get no position from this node'
          : share.precision >= 32
            ? `Others see this node exactly (${share.channel})`
            : `Others see this node ${precisionText(share.precision)} off (${share.channel})`

    const whereRef = useRef(where)
    whereRef.current = where
    const meRef = useRef(me)
    meRef.current = me

    const linked = useMemo(() => new Set(pairs.flatMap((p) => [p.a, p.b])), [pairs])

    const mapNodes = useMemo<MapMeshNode[]>(() => {
        const list: MapMeshNode[] = []
        for (const node of data?.nodes ?? []) {
            const at = where(node.id)
            const tone = toneOf(node)
            if (!at || (tone === 'idle' && !prefs.idle && !linked.has(node.id))) {
                continue
            }
            list.push({ id: node.id, lon: at[0], lat: at[1], label: nodeShort(node), tone, infra: /ROUTER|REPEATER/.test(node.role ?? '') })
        }
        return list
    }, [data, where, toneOf, prefs.idle, linked])

    const mapLinks = useMemo<MapLink[]>(() => {
        const now = Date.now() / 1000
        const span = (prefs.hours || 720) * 3600
        return pairs.flatMap((pair) => {
            const [a, b] = [where(pair.a), where(pair.b)]
            return a && b && distance(a, b) <= PLAUSIBLE_M
                ? [{ key: pair.key, a, b, style: STYLE[pair.kind], snr: pair.snr, count: pair.count, age: Math.min(1, Math.max(0, (now - pair.last) / span)) }]
                : []
        })
    }, [pairs, where, prefs.hours])

    const weather = useMemo<MapWeather[]>(
        () =>
            mapNodes.flatMap((n) => {
                const node = names.get(n.id)
                const text = node && weatherText(node)
                return text ? [{ id: n.id, lon: n.lon, lat: n.lat, text }] : []
            }),
        [mapNodes, names]
    )

    const graphNodes = useMemo<GraphNode[]>(
        () =>
            [...linked].map((id) => {
                const node = names.get(id)
                return { id, label: nodeShort(node, id), title: nodeName(node, id), tone: node ? toneOf(node) : 'idle' }
            }),
        [linked, names, toneOf]
    )

    const summary = useMemo(() => {
        let longest = 0
        for (const link of mapLinks) {
            longest = Math.max(longest, distance(link.a, link.b))
        }
        const heard = (data?.nodes ?? []).filter((n) => n.id !== me && toneOf(n) !== 'idle').length
        return { heard, links: pairs.length, drawn: mapLinks.length, longest }
    }, [mapLinks, pairs, data, me, toneOf])

    // the view -------------------------------------------------------------------------------

    const fitAll = useCallback(() => {
        // nodes with a made-up position on another continent do not get to zoom the map out
        const home = meRef.current ? whereRef.current(meRef.current) : undefined
        const points = mapNodes
            .filter((n) => n.tone !== 'idle')
            .map((n) => [n.lon, n.lat] as LngLat)
            .filter((point) => !home || distance(home, point) <= PLAUSIBLE_M)
        const box = boundsOf(points.length ? points : mapNodes.map((n) => [n.lon, n.lat] as LngLat))
        if (map && box) {
            map.fitBounds(
                [
                    [box[0], box[1]],
                    [box[2], box[3]]
                ],
                { padding: 70, maxZoom: 13, duration: 0 }
            )
        }
    }, [map, mapNodes])

    useEffect(() => {
        if (!map || !mapNodes.length) {
            return
        }
        // "Show on map" from the node window: go to that node, once per request
        const at = focus && shown.current !== focus ? whereRef.current(focus) : undefined
        if (focus && at) {
            shown.current = focus
            fitted.current = true
            map.jumpTo({ center: at, zoom: Math.max(map.getZoom(), 11) })
            setPicked({ kind: 'node', id: focus })
        } else if (!fitted.current) {
            fitted.current = true
            // the map opens where it was left; the first time it shows everything
            if (!opened.current) {
                fitAll()
            }
        }
    }, [map, mapNodes, focus, fitAll])

    // a node asked for while the graph is open is shown on the map
    useEffect(() => {
        if (focus) {
            update({ view: 'map' })
        }
    }, [focus, update])

    useEffect(() => {
        if (!map) {
            fitted.current = false
            return
        }
        const click = (e: MapMouseEvent) => {
            // thin lines are hard to hit: look a few pixels around the pointer
            const hits = map.queryRenderedFeatures(
                [
                    [e.point.x - 6, e.point.y - 6],
                    [e.point.x + 6, e.point.y + 6]
                ],
                { layers: MESH_HIT_LAYERS.filter((id) => map.getLayer(id)) }
            )
            const hit = hits.find((f) => f.properties?.kind === 'node' || f.properties?.cluster) ?? hits[0]
            const props = hit?.properties
            setPicked(
                !hit
                    ? undefined
                    : props?.cluster && hit.geometry.type === 'Point'
                      ? {
                            kind: 'cluster',
                            at: [hit.geometry.coordinates[0], hit.geometry.coordinates[1]],
                            cluster: Number(props.cluster_id),
                            count: Number(props.point_count)
                        }
                      : props?.kind === 'node'
                        ? { kind: 'node', id: props.id }
                        : { kind: 'link', key: props?.key }
            )
        }
        // over a node or a link the pointer becomes a hand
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
                const layers = MESH_HIT_LAYERS.filter((id) => map.getLayer(id))
                const over = layers.length > 0 && map.queryRenderedFeatures([[x - 6, y - 6], [x + 6, y + 6]], { layers }).length > 0
                map.getCanvas().style.cursor = over ? 'pointer' : ''
            })
        }
        const moved = () => {
            const c = map.getCenter()
            const at = { center: [Math.round(c.lng * 1e5) / 1e5, Math.round(c.lat * 1e5) / 1e5] as LngLat, zoom: Math.round(map.getZoom() * 10) / 10 }
            opened.current = at
            update({ at })
        }
        map.on('click', click)
        map.on('mousemove', hover)
        map.on('moveend', moved)
        return () => {
            cancelAnimationFrame(frame)
            map.off('click', click)
            map.off('mousemove', hover)
            map.off('moveend', moved)
        }
    }, [map, update])

    // packets as they arrive -----------------------------------------------------------------

    useEffect(() => {
        if (!prefs.live) {
            lastPacket.current = undefined
            setFeed([])
            setPulses([])
            return
        }
        let gone = false
        // one request at a time: two with the same `after` would bring the same packets twice
        let flying = false
        const timers = new Set<number>()
        const poll = async () => {
            if (flying || document.visibilityState !== 'visible') {
                return
            }
            flying = true
            const first = lastPacket.current === undefined
            const rows = await api.mesh.packets(first ? { limit: FEED_SIZE } : { after: lastPacket.current, limit: 50 }).catch(() => null)
            flying = false
            // a request that failed changes nothing: the first one that works is still "what was there
            // before", not new packets to flash
            if (gone || !rows) {
                return
            }
            if (!rows.length) {
                lastPacket.current ??= 0
                return
            }
            lastPacket.current = rows[0].id
            setFeed((previous) => [...rows, ...previous].slice(0, FEED_SIZE))
            if (first) {
                return
            }
            const start = performance.now()
            const fresh: MapPulse[] = rows
                .filter((p) => p.direction === 'in')
                .map((p) => {
                    const at = p.from_id ? whereRef.current(p.from_id) : undefined
                    // the hop the packet reached us over: from its last relay, or from the sender itself
                    const last = p.relay ?? (p.hops === 0 && !p.via_mqtt ? p.from_id : null)
                    const [a, b] = [last ? whereRef.current(last) : undefined, meRef.current ? whereRef.current(meRef.current) : undefined]
                    return { id: p.id, at, line: a && b ? ([a, b] as [LngLat, LngLat]) : undefined, start }
                })
                .filter((pulse) => pulse.at || pulse.line)
            if (fresh.length) {
                setPulses((previous) => [...previous.filter((pulse) => start - pulse.start < PULSE_MS), ...fresh])
                const prune = window.setTimeout(() => {
                    timers.delete(prune)
                    setPulses((previous) => previous.filter((pulse) => performance.now() - pulse.start < PULSE_MS))
                }, PULSE_MS + 100)
                timers.add(prune)
            }
        }
        void poll()
        const timer = window.setInterval(() => void poll(), 2500)
        return () => {
            gone = true
            window.clearInterval(timer)
            timers.forEach((prune) => window.clearTimeout(prune))
        }
    }, [prefs.live])

    // popups ---------------------------------------------------------------------------------

    const pickedNode = picked?.kind === 'node' ? names.get(picked.id) : undefined
    const pickedPair = picked?.kind === 'link' ? pairs.find((p) => p.key === picked.key) : undefined
    const close = () => setPicked(undefined)

    const nodeCard = pickedNode && where(pickedNode.id) && (
        <NodePopup
            node={pickedNode}
            at={where(pickedNode.id)!}
            mine={pickedNode.id === me}
            format={format}
            origin={origin}
            note={
                `${TONE_LABEL[toneOf(pickedNode)]} · ${pairs.filter((p) => p.a === pickedNode.id || p.b === pickedNode.id).length} links in this window` +
                (pickedNode.id === me && shareText ? `. ${shareText}${shareRadius ? ': the circle' : ''}.` : '')
            }
            onClose={close}
        />
    )

    const pairCard = (pair: Pair) => {
        const [a, b] = [where(pair.a), where(pair.b)]
        return (
            <div className='popup'>
                <div className='popup-head'>
                    <strong className='ellipsis grow'>
                        {whoIs(names, pair.a)} ⇄ {whoIs(names, pair.b)}
                    </strong>
                    <Button
                        variant='ghost'
                        className='close-btn'
                        aria-label='Close'
                        onClick={close}
                    >
                        <Icon name='close' />
                    </Button>
                </div>
                <div className='dim small'>
                    {a && b ? `${formatDistance(distance(a, b))} · ` : ''}last heard {timeAgo(pair.last)}
                </div>
                {pair.links.map((link) => (
                    <div
                        key={`${link.src}${link.kind}`}
                        className='link-line'
                    >
                        <span>
                            <strong>{whoIs(names, link.dst)}</strong> hears <strong>{whoIs(names, link.src)}</strong>
                            <span className='dim'> · {linkLabel(link.kind).toLowerCase()}</span>
                        </span>
                        <span className='dim small'>
                            {link.snr !== null ? (
                                <>
                                    <span className={`tone-${snrTone(link.snr)}`}>
                                        {formatSnr(link.snr)}, {snrWord(link.snr)}
                                    </span>
                                    {link.snrMin !== link.snrMax ? ` (${link.snrMin} to ${link.snrMax})` : ''}
                                    {link.rssi !== null ? ` · ${link.rssi} dBm` : ''} ·{' '}
                                </>
                            ) : (
                                ''
                            )}
                            {link.count}×
                        </span>
                    </div>
                ))}
                <div className='row'>
                    <Button
                        size='sm'
                        onClick={() => onNode(pair.a)}
                    >
                        {whoIs(names, pair.a)}
                    </Button>
                    <Button
                        size='sm'
                        onClick={() => onNode(pair.b)}
                    >
                        {whoIs(names, pair.b)}
                    </Button>
                </div>
            </div>
        )
    }

    const pairAnchor = (pair: Pair): LngLat | undefined => {
        const [a, b] = [where(pair.a), where(pair.b)]
        return a && b ? [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] : undefined
    }

    const toggleKind = (kind: MeshLinkKind) => update({ kinds: kinds.has(kind) ? prefs.kinds.filter((k) => k !== kind) : [...prefs.kinds, kind] })
    const noPosition = data && !data.mePosition

    return (
        <div className='card pad0 fill-card map-page mesh-map'>
            {prefs.view === 'graph' ? (
                <Graph
                    nodes={graphNodes}
                    pairs={pairs}
                    selected={picked?.kind === 'node' ? picked.id : undefined}
                    loading={!data}
                    onNode={(id) => {
                        setPicked({ kind: 'node', id })
                        onNode(id)
                    }}
                />
            ) : basemap ? (
                <MapView
                    basemap={basemap}
                    flavor={flavor}
                    center={opened.current?.center}
                    zoom={opened.current?.zoom}
                    onMap={setMap}
                >
                    <TerrainLayer show={relief} />
                    <LinksLayer
                        links={mapLinks}
                        selected={picked?.kind === 'link' ? picked.key : undefined}
                    />
                    <ShareCircleLayer
                        at={origin?.at}
                        radius={shareRadius}
                    />
                    <MeshNodesLayer
                        nodes={mapNodes}
                        selected={picked?.kind === 'node' ? picked.id : undefined}
                    />
                    <WeatherLayer
                        items={weather}
                        visible={prefs.weather}
                    />
                    <PulseLayer pulses={prefs.live ? pulses : []} />
                    {pickedNode && nodeCard && (
                        <MapPopup
                            at={where(pickedNode.id)!}
                            onClose={close}
                        >
                            {nodeCard}
                        </MapPopup>
                    )}
                    {picked?.kind === 'cluster' && map && (
                        <MapPopup
                            at={picked.at}
                            onClose={close}
                        >
                            <ClusterPopup
                                id={`${picked.cluster}:${picked.at.join(',')}`}
                                count={picked.count}
                                title={`${picked.count} nodes here`}
                                load={async () =>
                                    (await leavesOf(map, 'mesh-nodes', picked.cluster))
                                        .flatMap((f) => names.get(String(f.properties?.id)) ?? [])
                                        // the best heard first, then the one heard last
                                        .sort((a, b) => RANK[toneOf(b)] - RANK[toneOf(a)] || (b.last_heard ?? 0) - (a.last_heard ?? 0))
                                        .map((node) => ({
                                            id: node.id,
                                            name: nodeName(node),
                                            note: node.last_heard ? shortAgo(node.last_heard) : undefined,
                                            color: NODE_COLORS[toneOf(node)]
                                        }))
                                }
                                onPick={(id) => setPicked({ kind: 'node', id })}
                                onClose={close}
                            />
                        </MapPopup>
                    )}
                    {pickedPair && pairAnchor(pickedPair) && (
                        <MapPopup
                            at={pairAnchor(pickedPair)!}
                            onClose={close}
                        >
                            {pairCard(pickedPair)}
                        </MapPopup>
                    )}
                </MapView>
            ) : (
                <div className='intro'>
                    <Empty>{ready ? 'No map is stored on the uConsole and there is no internet. Store one on the Map page, or use the graph.' : 'Loading…'}</Empty>
                </div>
            )}

            <div className='floating map-status'>
                {data ? (
                    <>
                        <strong>{summary.heard} nodes heard</strong>
                        <span>
                            {summary.links} links
                            {prefs.view === 'map' && summary.drawn < summary.links ? `, ${summary.drawn} on the map` : ''}
                        </span>
                        {summary.longest > 0 && <span className='dim desktop-only'>longest {formatDistance(summary.longest)}</span>}

                        {noPosition && <span className='warn-text'>This node has no position: save a location in Settings to see its links.</span>}
                    </>
                ) : graph.error ? (
                    <span className='error'>{graph.error.message}</span>
                ) : (
                    <span className='dim'>Loading…</span>
                )}
            </div>

            {prefs.view === 'map' && <LiveGpsControl map={map} />}

            <div className='map-tools'>
                <Tabs
                    label='View'
                    items={[
                        { value: 'map', label: 'Map' },
                        { value: 'graph', label: 'Graph' }
                    ]}
                    value={prefs.view}
                    onChange={(view) => {
                        setPicked(undefined)
                        update({ view })
                        window.location.hash = view === 'graph' ? '#/mesh/map/graph' : '#/mesh/map'
                    }}
                />
                <select
                    className='filter'
                    aria-label='Time window'
                    title='Time window: links heard within it'
                    value={prefs.hours}
                    onChange={(e) => update({ hours: Number(e.target.value) })}
                >
                    {WINDOWS.map((w) => (
                        <option
                            key={w.hours}
                            value={w.hours}
                        >
                            {w.hours ? `Last ${w.label}` : 'All kept (90 d)'}
                        </option>
                    ))}
                </select>
                {prefs.view === 'map' && (
                    <Button
                        icon='fit'
                        title='Fit the mesh into the view'
                        aria-label='Fit the mesh into the view'
                        onClick={fitAll}
                    />
                )}
                <Button
                    icon='layers'
                    aria-pressed={legend}
                    className={legend ? 'primary' : ''}
                    title='Links, nodes and what is drawn on the map'
                    onClick={() => setLegend(!legend)}
                >
                    {/* a phone: the icon only, on the line of the other tools */}
                    <span className='tool-label'>Layers</span>
                </Button>
            </div>

            {legend && (
                <div className='floating map-window'>
                    <div className='map-window-head'>
                        <strong>Layers and legend</strong>
                        <Button
                            variant='ghost'
                            className='close-btn'
                            aria-label='Close'
                            onClick={() => setLegend(false)}
                        >
                            <Icon name='close' />
                        </Button>
                    </div>
                    <div className='rows'>
                        <div className='pane-body'>
                            <div className='rows-title'>Links</div>
                            {LINK_KINDS.map((k) => (
                                <label
                                    key={k.kind}
                                    className='check legend-row'
                                    title={k.note}
                                >
                                    <input
                                        type='checkbox'
                                        checked={kinds.has(k.kind)}
                                        onChange={() => toggleKind(k.kind)}
                                    />
                                    <i className={`legend-line ${STYLE[k.kind]}`} />
                                    <span className='grow'>{k.label}</span>
                                    <span className='dim small'>{(data?.links ?? []).filter((l) => l.kind === k.kind).length}</span>
                                </label>
                            ))}
                        </div>
                        <div className='pane-body'>
                            <div className='rows-title'>Signal (SNR) of a link</div>
                            {(
                                [
                                    ['good', '0 dB and up: good'],
                                    ['fair', '-10 to 0 dB: fair'],
                                    ['weak', 'below -10 dB: weak'],
                                    ['unknown', 'not measured']
                                ] as const
                            ).map(([signal, label]) => (
                                <div
                                    key={signal}
                                    className='legend-row'
                                >
                                    <i
                                        className='legend-line'
                                        style={{ color: SIGNAL_COLORS[signal] }}
                                    />
                                    {label}
                                </div>
                            ))}
                            <div className='dim small'>Thicker: more packets. Paler: heard longer ago.</div>
                        </div>
                        <div className='pane-body'>
                            <div className='rows-title'>Nodes</div>
                            {(Object.keys(NODE_COLORS) as NodeTone[]).map((tone) => (
                                <div
                                    key={tone}
                                    className='legend-row'
                                >
                                    <i
                                        className='dot'
                                        style={{ background: NODE_COLORS[tone] }}
                                    />
                                    {TONE_LABEL[tone]}
                                </div>
                            ))}
                            <label className='check'>
                                <input
                                    type='checkbox'
                                    checked={prefs.weather}
                                    onChange={(e) => update({ weather: e.target.checked })}
                                />
                                Weather the nodes report
                            </label>
                            <label className='check'>
                                <input
                                    type='checkbox'
                                    checked={prefs.idle}
                                    onChange={(e) => update({ idle: e.target.checked })}
                                />
                                Show nodes not heard in the window
                            </label>
                            <label className='check'>
                                <input
                                    type='checkbox'
                                    checked={prefs.live}
                                    onChange={(e) => update({ live: e.target.checked })}
                                />
                                Show packets as they arrive
                            </label>
                        </div>
                    </div>
                </div>
            )}

            {prefs.live && feed.length > 0 && (
                <div
                    className='floating mesh-feed'
                    aria-live='off'
                >
                    {feed.map((p) => (
                        <div
                            key={p.id}
                            className='ellipsis'
                        >
                            <span className='dim'>{messageTime(p.time)}</span> <strong>{whoIs(names, p.from_id)}</strong>
                            <span className='dim'> → {whoIs(names, p.to_id)}</span> {portLabel(p.port)}
                            <span className='dim'>
                                {p.direction === 'out' ? ' · sent' : p.via_mqtt ? ' · MQTT' : p.hops !== null ? ` · ${hopsText(p.hops)}` : ''}
                                {p.relay ? ` via ${whoIs(names, p.relay)}` : ''}
                            </span>
                        </div>
                    ))}
                </div>
            )}
        </div>
    )
}
