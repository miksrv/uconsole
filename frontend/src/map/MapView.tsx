/**
 * The map as a component, for any page: <MapView basemap={...}> with layers as children.
 *
 *     <MapView basemap={basemap} center={[lon, lat]} zoom={12}>
 *         <NodesLayer nodes={nodes} />
 *         <MapPopup at={[lon, lat]} onClose={...}>…</MapPopup>
 *     </MapView>
 *
 * One MapLibre instance lives as long as the component. A new basemap or theme replaces the style;
 * that wipes every source and layer, so `epoch` in the context goes up and the layer components
 * (useMapLayers) put theirs back, in the order of the children: later children are drawn on top.
 */
import type * as GeoJSON from 'geojson'
import type { GeoJSONSource, GeoJSONSourceSpecification, LayerSpecification, Map as MapLibre } from 'maplibre-gl'
import React, { createContext, useContext, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

import { useTheme } from '../lib/theme'
import { type Basemap, type Flavor, isDark, maplibregl, maxZoomOf, styleOf } from './engine'
import type { LngLat } from './geo'

interface MapContextValue {
    map: MapLibre
    /** Goes up each time the style was replaced: sources and layers must be added again. */
    epoch: number
    /** The basemap is dark: outlines and label halos are picked to stand off it. */
    dark: boolean
}

const MapContext = createContext<MapContextValue | null>(null)

/** The map a layer or popup component is in. */
export const useMap = (): MapContextValue => {
    const value = useContext(MapContext)
    if (!value) {
        throw new Error('Map layers must be inside <MapView>')
    }
    return value
}

interface MapViewProps {
    basemap?: Basemap
    flavor?: Flavor
    /** Where the map opens. Later changes are ignored: move the map through `onMap`. */
    center?: LngLat
    zoom?: number
    /** Zoom buttons and the scale bar. */
    controls?: boolean
    className?: string
    /** The MapLibre instance once it can be used, null when it is gone. */
    onMap?: (map: MapLibre | null) => void
    children?: React.ReactNode
}

export const MapView: React.FC<MapViewProps> = ({ basemap, flavor = 'auto', center, zoom, controls = true, className, onMap, children }) => {
    const theme = useTheme()
    const host = useRef<HTMLDivElement>(null)
    const mapRef = useRef<MapLibre | null>(null)
    const applied = useRef('')
    const [context, setContext] = useState<MapContextValue | null>(null)
    const onMapRef = useRef(onMap)
    onMapRef.current = onMap

    const styleKey = basemap ? `${basemap.id}|${basemap.kind === 'vector' ? basemap.url : basemap.source}|${theme}|${flavor}` : ''

    useEffect(() => {
        if (!host.current || !basemap || applied.current === styleKey) {
            return
        }
        applied.current = styleKey
        const dark = isDark(basemap, theme, flavor)
        const style = styleOf(basemap, theme, flavor)
        let map = mapRef.current
        if (!map) {
            map = new maplibregl.Map({
                container: host.current,
                style,
                center: center ?? [0, 25],
                zoom: zoom ?? 1.4,
                maxZoom: maxZoomOf(basemap),
                // a private map on one's own device: the credits are in README, not on every screen
                attributionControl: false
            })
            if (controls) {
                map.addControl(new maplibregl.NavigationControl({ visualizePitch: false }), 'top-left')
                // The compass: its needle points north, it is lit while the map is turned (right drag or Ctrl + drag),
                // its tooltip says by how much, a click puts north back up.
                const turned = map
                const onRotate = () => {
                    const bearing = Math.round(turned.getBearing())
                    const away = bearing !== 0
                    turned.getContainer().classList.toggle('map-turned', away)
                    const compass = turned.getContainer().querySelector<HTMLButtonElement>('.maplibregl-ctrl-compass')
                    if (compass) {
                        const words = away ? `Map turned ${Math.abs(bearing)}°: click to put north up` : 'North is up'
                        compass.title = words
                        compass.setAttribute('aria-label', words)
                    }
                }
                map.on('rotate', onRotate)
                map.once('load', onRotate)
                map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-right')
            }
            // a tile that is not cached while offline is not an error worth the console
            map.on('error', () => undefined)
            mapRef.current = map
        } else {
            map.setMaxZoom(maxZoomOf(basemap))
            map.setStyle(style, { diff: false })
        }
        const instance = map
        instance.once('style.load', () => {
            if (mapRef.current !== instance) {
                return
            }
            setContext((previous) => ({ map: instance, epoch: (previous?.epoch ?? 0) + 1, dark }))
            onMapRef.current?.(instance)
        })
    }, [styleKey]) // eslint-disable-line react-hooks/exhaustive-deps

    useEffect(
        () => () => {
            onMapRef.current?.(null)
            mapRef.current?.remove()
            mapRef.current = null
            applied.current = ''
        },
        []
    )

    return (
        <div
            ref={host}
            className={`map${className ? ` ${className}` : ''}`}
        >
            {context && <MapContext.Provider value={context}>{children}</MapContext.Provider>}
        </div>
    )
}

/** A layer of an overlay, without its source: useMapLayers fills that in. */
type WithoutSource<T> = T extends { source: string } ? Omit<T, 'source'> : never
export type OverlayLayer = WithoutSource<LayerSpecification>

export const EMPTY: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] }

/**
 * One GeoJSON source and the layers drawn from it. They are added when the component mounts, added
 * again after every style change, and removed with the component. `visible` hides without removing,
 * so the drawing order never changes. `options` go to the source (`CLUSTERED` in map/cluster.ts); read once.
 */
export const useMapLayers = (
    source: string,
    data: GeoJSON.FeatureCollection,
    build: (dark: boolean) => OverlayLayer[],
    visible = true,
    options?: Omit<GeoJSONSourceSpecification, 'type' | 'data'>
): void => {
    const { map, epoch, dark } = useMap()
    const latest = useRef({ data, visible, build, options })
    latest.current = { data, visible, build, options }
    const ids = useRef<string[]>([])

    useEffect(() => {
        const layers = latest.current.build(dark)
        try {
            map.addSource(source, { ...latest.current.options, type: 'geojson', data: latest.current.data })
            for (const layer of layers) {
                map.addLayer({
                    ...layer,
                    source,
                    layout: { ...layer.layout, visibility: latest.current.visible ? 'visible' : 'none' }
                } as LayerSpecification)
            }
            ids.current = layers.map((layer) => layer.id)
        } catch {
            // the style is being replaced: the next epoch adds them
        }
        return () => {
            ids.current = []
            try {
                for (const layer of layers) {
                    if (map.getLayer(layer.id)) {
                        map.removeLayer(layer.id)
                    }
                }
                if (map.getSource(source)) {
                    map.removeSource(source)
                }
            } catch {
                // the map or its style is already gone
            }
        }
    }, [map, epoch, dark, source])

    useEffect(() => {
        try {
            ;(map.getSource(source) as GeoJSONSource | undefined)?.setData(data)
        } catch {
            // between two styles
        }
    }, [map, epoch, source, data])

    useEffect(() => {
        try {
            for (const id of ids.current) {
                if (map.getLayer(id)) {
                    map.setLayoutProperty(id, 'visibility', visible ? 'visible' : 'none')
                }
            }
        } catch {
            // between two styles
        }
    }, [map, epoch, visible])
}

/** Where the pointer is over the map, at most once a frame; undefined while `active` is false or it is outside. */
export const usePointer = (map: MapLibre | null, active = true): LngLat | undefined => {
    const [pointer, setPointer] = useState<LngLat>()
    useEffect(() => {
        if (!map || !active) {
            setPointer(undefined)
            return
        }
        let frame = 0
        let next: LngLat | undefined
        const flush = () => {
            frame = 0
            setPointer(next)
        }
        const move = (e: { lngLat: { lng: number; lat: number } }) => {
            next = [e.lngLat.lng, e.lngLat.lat]
            frame ||= requestAnimationFrame(flush)
        }
        const out = () => {
            next = undefined
            frame ||= requestAnimationFrame(flush)
        }
        map.on('mousemove', move)
        map.on('mouseout', out)
        return () => {
            map.off('mousemove', move)
            map.off('mouseout', out)
            cancelAnimationFrame(frame)
        }
    }, [map, active])
    return pointer
}

/** A popup on the map with React content. Closed by its own controls: a click on the map does not close it. */
export const MapPopup: React.FC<{ at: LngLat; onClose: () => void; children: React.ReactNode }> = ({ at, onClose, children }) => {
    const { map } = useMap()
    const [node] = useState(() => document.createElement('div'))
    const onCloseRef = useRef(onClose)
    onCloseRef.current = onClose
    const [lon, lat] = at
    const opened = useRef<{ move: (at: LngLat) => void }>(undefined)

    useEffect(() => {
        // each popup sets its own width (.popup, .hazard-popup...): no cap here
        const popup = new maplibregl.Popup({ closeButton: false, closeOnClick: false, maxWidth: 'none', offset: 12, className: 'map-popup' })
            .setLngLat([lon, lat])
            .setDOMContent(node)
            .addTo(map)
        const closed = () => onCloseRef.current()
        popup.on('close', closed)
        // The content often grows after it opens (it loads). MapLibre picks the side of the point again on every
        // move from the size of that moment, so a popup that opened above its point jumped below it a moment
        // later. The side it opened on stays; if the popup then leaves the map, the map moves under it just enough.
        const keepSide = () => {
            const side = /maplibregl-popup-anchor-([a-z-]+)/.exec(popup.getElement()?.className ?? '')?.[1]
            if (side) {
                popup.options.anchor = side as maplibregl.PositionAnchor
            }
        }
        // opened while the map is on its way to the point: the side is known when it is there
        if (map.isMoving()) {
            map.once('moveend', keepSide)
        } else {
            keepSide()
        }
        let settle = 0
        const fitIn = () => {
            window.clearTimeout(settle)
            settle = window.setTimeout(() => {
                const el = popup.getElement()
                if (!el) {
                    return
                }
                if (map.isMoving()) {
                    // moving it now would stop it half way
                    map.off('moveend', fitIn)
                    map.once('moveend', fitIn)
                    return
                }
                const box = el.getBoundingClientRect()
                const area = map.getContainer().getBoundingClientRect()
                const margin = 10
                // the page's buttons lie over the top of the map, and the search field under them
                const search = map.getContainer().parentElement?.querySelector('.map-search')?.getBoundingClientRect()
                const under = search && box.right > search.left && box.left < search.right ? search.bottom - area.top + margin : 60
                const top = box.height + under + margin < area.height ? under : 60
                // a bar over the bottom (a route) must not cover the popup's buttons, if there is room for both
                const bar = map.getContainer().parentElement?.querySelector('.map-drawbar')?.getBoundingClientRect().top ?? area.bottom
                const bottom = box.height + top + margin < bar - area.top ? Math.min(bar, area.bottom) : area.bottom
                const dy = box.bottom > bottom - margin ? box.bottom - bottom + margin : box.top < area.top + top ? box.top - area.top - top : 0
                const dx = box.right > area.right - margin ? box.right - area.right + margin : box.left < area.left + margin ? box.left - area.left - margin : 0
                if ((dx || dy) && box.height + top + margin < area.height) {
                    map.panBy([dx, dy], { duration: 250 })
                }
            }, 120)
        }
        const watcher = new ResizeObserver(fitIn)
        watcher.observe(node)
        // moved, not made again: a new popup takes the keyboard focus, and an aircraft moves every 3 seconds
        opened.current = {
            move: (to) => {
                const now = popup.getLngLat()
                if (now.lng === to[0] && now.lat === to[1]) {
                    return
                }
                popup.options.anchor = undefined
                popup.setLngLat(to)
                map.off('moveend', keepSide)
                if (map.isMoving()) {
                    map.once('moveend', keepSide)
                } else {
                    keepSide()
                }
                fitIn()
            }
        }
        return () => {
            opened.current = undefined
            watcher.disconnect()
            window.clearTimeout(settle)
            map.off('moveend', keepSide)
            map.off('moveend', fitIn)
            popup.off('close', closed)
            popup.remove()
        }
    }, [map, node]) // eslint-disable-line react-hooks/exhaustive-deps

    useEffect(() => opened.current?.move([lon, lat]), [lon, lat])

    return createPortal(children, node)
}
