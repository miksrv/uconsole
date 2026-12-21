/**
 * What is being drawn on a map right now (a line, an area or a box) and its editing with the mouse.
 *
 * While drawing, a click adds a point at the active end and each leg is labelled with its length and azimuth.
 * A click on the active end stops drawing (on an area, the first point too). Then any point can be dragged, a
 * half transparent point in the middle of a hovered leg makes a new point, and a click on the first or the last
 * point goes on drawing from there. A double click on a point removes it.
 */
import type * as GeoJSON from 'geojson'
import type { MapMouseEvent } from 'maplibre-gl'
import type React from 'react'
import { useEffect, useMemo, useRef, useState } from 'react'

import { useMap, useMapLayers, usePointer } from './MapView'
import { type Bbox, bearing, boxOf, boxRing, distance, formatBearing, formatDistance, type LngLat } from './geo'
import { FONT, labelPaint } from './layers'

import { COLORS } from './colors'

export interface Draft {
    kind: 'line' | 'area' | 'box'
    /** the fixed points */
    points: LngLat[]
    /** a click adds a point; false: the shape is done and only edited */
    drawing: boolean
    /** a line goes on from its first point: new points are put in front */
    atStart?: boolean
}

export type DraftPatch = Partial<Pick<Draft, 'points' | 'drawing' | 'atStart'>>

/** A point under the pointer, or the middle of leg `mid` (from point `mid` to the next one). */
type Hover = { vertex: number } | { mid: number }

const NO_POINTS: LngLat[] = []
/** how near the pointer must be, in pixels */
const VERTEX_PX = 9
const LEG_PX = 7
/** a press that moves less than this is a click, not a drag */
const DRAG_PX = 3
/** two clicks on a point within this many milliseconds remove it */
const DOUBLE_MS = 350

const rad = (d: number) => (d * Math.PI) / 180
const deg = (r: number) => (r * 180) / Math.PI
const mercY = (lat: number) => Math.log(Math.tan(Math.PI / 4 + rad(lat) / 2))
const latOf = (y: number) => deg(2 * Math.atan(Math.exp(y)) - Math.PI / 2)

/** The middle of a leg as it looks on the map (web mercator), whatever the view. */
const middle = (a: LngLat, b: LngLat): LngLat => [(a[0] + b[0]) / 2, latOf((mercY(a[1]) + mercY(b[1])) / 2)]

/** The angle of a leg on a north-up map, clockwise from east, kept between -90 and 90 so its label reads upright. */
const legAngle = (a: LngLat, b: LngLat): number => {
    const angle = deg(Math.atan2(-(mercY(b[1]) - mercY(a[1])), rad(b[0] - a[0])))
    return angle > 90 ? angle - 180 : angle < -90 ? angle + 180 : angle
}

/** The legs that are fixed: [from, to] point indexes. An area that is done also has its closing leg. */
const legsOf = (kind: Draft['kind'], points: LngLat[], drawing: boolean): [number, number][] => {
    const legs: [number, number][] = []
    for (let i = 0; i + 1 < points.length; i++) {
        legs.push([i, i + 1])
    }
    if (kind === 'area' && !drawing && points.length >= 3) {
        legs.push([points.length - 1, 0])
    }
    return legs
}

const toLeg = (p: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }): number => {
    const dx = b.x - a.x
    const dy = b.y - a.y
    const t = dx || dy ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy))) : 0
    return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy)
}

const sameHover = (a?: Hover, b?: Hover) =>
    a === b || (a !== undefined && b !== undefined && ('vertex' in a ? 'vertex' in b && a.vertex === b.vertex : 'mid' in b && a.mid === b.mid))

/** The end new points go to: the first point of a line drawn from its start, else the last. */
const activeEnd = (draft: Draft) => (draft.kind === 'line' && draft.atStart ? 0 : draft.points.length - 1)

const withPoint = (draft: Draft, at: LngLat): LngLat[] =>
    activeEnd(draft) === 0 && draft.points.length > 1 ? [at, ...draft.points] : [...draft.points, at]

/** The draft without the point added last (at the active end). No point left: drawing starts again. */
export const withoutLast = (draft: Draft): Draft => {
    const points = activeEnd(draft) === 0 && draft.points.length > 1 ? draft.points.slice(1) : draft.points.slice(0, -1)
    return { ...draft, points, drawing: draft.drawing || points.length === 0 }
}

interface Props {
    draft?: Draft
    /** an area already picked, shown while nothing is drawn */
    box?: Bbox
    /** changes made with the mouse; without it the draft is only shown */
    onChange?: (patch: DraftPatch) => void
}

export const DraftLayer: React.FC<Props> = ({ draft, box, onChange }) => {
    const { map } = useMap()
    const kind = draft?.kind
    const points = draft?.points ?? NO_POINTS
    const drawing = Boolean(draft?.drawing)
    const editable = Boolean(onChange) && (kind === 'line' || kind === 'area')
    const [hover, setHover] = useState<Hover>()
    const [dragging, setDragging] = useState(false)
    const pointer = usePointer(map, drawing && !dragging)

    const latest = useRef({ draft, onChange })
    latest.current = { draft, onChange }

    // the mouse: hover, drag, clicks on points and on the map
    useEffect(() => {
        if (!editable) {
            setHover(undefined)
            return
        }
        const canvas = map.getCanvas()
        let drag: { hover: Hover; index: number; x: number; y: number; moved: boolean; points: LngLat[] } | undefined
        // a press on a point or a leg: the click MapLibre sends after it is not a new point
        let handled = false
        // the last click on a point: a second one there soon after is a double click
        let lastClick: { time: number; x: number; y: number; vertex: number; draft: Draft } | undefined
        let frame = 0

        const hitTest = (x: number, y: number): Hover | undefined => {
            const d = latest.current.draft
            if (!d) {
                return undefined
            }
            const px = d.points.map((p) => map.project(p))
            let best = -1
            let bestPx = VERTEX_PX
            px.forEach((p, i) => {
                const away = Math.hypot(p.x - x, p.y - y)
                if (away <= bestPx) {
                    best = i
                    bestPx = away
                }
            })
            if (best >= 0) {
                return { vertex: best }
            }
            const leg = legsOf(d.kind, d.points, d.drawing).find(([a, b]) => toLeg({ x, y }, px[a], px[b]) <= LEG_PX)
            return leg && { mid: leg[0] }
        }

        const cursorFor = (h: Hover | undefined): string => {
            const d = latest.current.draft
            if (!d) {
                return ''
            }
            if (h && 'vertex' in h) {
                const n = d.points.length
                const end = h.vertex === 0 || h.vertex === n - 1
                // the active end stops drawing, an end of a finished shape goes on: both are clicks
                return d.drawing
                    ? h.vertex === activeEnd(d) || (d.kind === 'area' && h.vertex === 0)
                        ? 'pointer'
                        : 'grab'
                    : end
                      ? 'pointer'
                      : 'grab'
            }
            if (h) {
                return 'pointer'
            }
            return d.drawing ? 'crosshair' : ''
        }

        const show = (h: Hover | undefined) => {
            setHover((prev) => (sameHover(prev, h) ? prev : h))
            canvas.style.cursor = cursorFor(h)
        }

        const move = (e: MapMouseEvent) => {
            if (!drag) {
                show(hitTest(e.point.x, e.point.y))
            }
        }

        const out = () => {
            if (!drag) {
                setHover(undefined)
            }
        }

        /** A click on a point or on the middle of a leg, without a drag. A second click on the same point soon after removes it. */
        const clickOn = (h: Hover, x: number, y: number) => {
            const d = latest.current.draft
            const change = latest.current.onChange
            if (!d || !change) {
                return
            }
            const now = performance.now()
            const first = lastClick
            lastClick = undefined
            if ('vertex' in h && first && now - first.time < DOUBLE_MS && Math.hypot(x - first.x, y - first.y) <= VERTEX_PX) {
                // a double click: the point goes, and what the first click did is taken back
                const before = first.draft
                const points = before.points.filter((_, i) => i !== first.vertex)
                change({ points, drawing: before.drawing || points.length === 0, atStart: before.atStart })
                return
            }
            if ('vertex' in h) {
                lastClick = { time: now, x, y, vertex: h.vertex, draft: d }
            }
            if ('mid' in h) {
                const next = [...d.points]
                next.splice(h.mid + 1, 0, middle(d.points[h.mid], d.points[(h.mid + 1) % d.points.length]))
                change({ points: next })
                return
            }
            const n = d.points.length
            if (d.drawing) {
                if (h.vertex === activeEnd(d) || (d.kind === 'area' && h.vertex === 0)) {
                    change({ drawing: false })
                } else {
                    // another point: a new point right on it (a line may come back to where it started)
                    change({ points: withPoint(d, d.points[h.vertex]) })
                }
            } else if (h.vertex === n - 1) {
                change({ drawing: true, atStart: false })
            } else if (h.vertex === 0) {
                change({ drawing: true, atStart: d.kind === 'line' })
            }
        }

        const dragMove = (ev: MouseEvent) => {
            if (!drag) {
                return
            }
            const rect = canvas.getBoundingClientRect()
            const x = ev.clientX - rect.left
            const y = ev.clientY - rect.top
            if (!drag.moved) {
                if (Math.hypot(x - drag.x, y - drag.y) < DRAG_PX) {
                    return
                }
                drag.moved = true
                setDragging(true)
                canvas.style.cursor = 'grabbing'
                if ('mid' in drag.hover) {
                    // the middle of a leg becomes a new point, dragged from there
                    drag.index = drag.hover.mid + 1
                    drag.points.splice(drag.index, 0, drag.points[drag.hover.mid])
                }
            }
            const at = map.unproject([x, y])
            drag.points[drag.index] = [at.lng, at.lat]
            frame ||= requestAnimationFrame(() => {
                frame = 0
                if (drag) {
                    latest.current.onChange?.({ points: [...drag.points] })
                }
            })
        }

        const dragEnd = (ev: MouseEvent) => {
            document.removeEventListener('mousemove', dragMove)
            document.removeEventListener('mouseup', dragEnd)
            const done = drag
            drag = undefined
            if (!done) {
                return
            }
            cancelAnimationFrame(frame)
            frame = 0
            if (done.moved) {
                latest.current.onChange?.({ points: done.points })
                setDragging(false)
                const rect = canvas.getBoundingClientRect()
                show(hitTest(ev.clientX - rect.left, ev.clientY - rect.top))
            } else {
                clickOn(done.hover, done.x, done.y)
            }
        }

        const down = (e: MapMouseEvent) => {
            handled = false
            const d = latest.current.draft
            if (e.originalEvent.button !== 0 || !d) {
                return
            }
            const h = hitTest(e.point.x, e.point.y)
            if (!h) {
                return
            }
            handled = true
            e.preventDefault() // no pan: the point moves instead
            drag = { hover: h, index: 'vertex' in h ? h.vertex : -1, x: e.point.x, y: e.point.y, moved: false, points: [...d.points] }
            document.addEventListener('mousemove', dragMove)
            document.addEventListener('mouseup', dragEnd)
        }

        const click = (e: MapMouseEvent) => {
            if (handled) {
                handled = false
                return
            }
            const d = latest.current.draft
            if (d?.drawing) {
                latest.current.onChange?.({ points: withPoint(d, [e.lngLat.lng, e.lngLat.lat]) })
            }
        }

        canvas.style.cursor = cursorFor(undefined)
        map.on('mousemove', move)
        map.on('mouseout', out)
        map.on('mousedown', down)
        map.on('click', click)
        return () => {
            cancelAnimationFrame(frame)
            document.removeEventListener('mousemove', dragMove)
            document.removeEventListener('mouseup', dragEnd)
            map.off('mousemove', move)
            map.off('mouseout', out)
            map.off('mousedown', down)
            map.off('click', click)
            try {
                canvas.style.cursor = ''
            } catch {
                // the map is gone
            }
        }
    }, [map, editable])

    // drawing stopped or started: the cursor over the spot where it is now
    useEffect(() => {
        if (editable && !hover) {
            map.getCanvas().style.cursor = drawing ? 'crosshair' : ''
        }
    }, [map, editable, drawing]) // eslint-disable-line react-hooks/exhaustive-deps

    const data = useMemo<GeoJSON.FeatureCollection>(() => {
        const features: GeoJSON.Feature[] = []
        const live = drawing && pointer && kind && kind !== 'box'
        const end = draft ? activeEnd(draft) : -1
        // the shape with the rubber band to the pointer
        const all = !live ? points : end === 0 && points.length > 1 ? [pointer, ...points] : [...points, pointer]
        const boxAll = kind === 'box' && pointer ? [...points, pointer] : points
        const shown = kind === 'box' && boxAll.length === 2 ? boxOf(boxAll[0], boxAll[1]) : box
        if (shown) {
            features.push({ type: 'Feature', geometry: { type: 'Polygon', coordinates: [boxRing(shown)] }, properties: {} })
        }
        if (kind === 'area' && all.length >= 3) {
            features.push({ type: 'Feature', geometry: { type: 'Polygon', coordinates: [[...all, all[0]]] }, properties: {} })
        } else if ((kind === 'line' || kind === 'area') && all.length >= 2) {
            features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: all }, properties: {} })
        }
        // while drawing, each leg says how long it is; the leg being pulled to the pointer also where it points
        if (drawing && (kind === 'line' || kind === 'area')) {
            const legs: { a: LngLat; b: LngLat; pulled?: boolean }[] = []
            for (let i = 0; i + 1 < points.length; i++) {
                legs.push({ a: points[i], b: points[i + 1] })
            }
            if (live && points.length) {
                legs.push({ a: points[end], b: pointer, pulled: true })
                if (kind === 'area' && points.length >= 2) {
                    legs.push({ a: pointer, b: points[0] })
                }
            }
            for (const { a, b, pulled } of legs) {
                const length = distance(a, b)
                if (length > 0) {
                    features.push({
                        type: 'Feature',
                        geometry: { type: 'Point', coordinates: middle(a, b) },
                        properties: {
                            role: 'label',
                            text: pulled ? `${formatDistance(length)} · ${formatBearing(bearing(a, b))}` : formatDistance(length),
                            angle: legAngle(a, b)
                        }
                    })
                }
            }
        }
        if (hover && 'mid' in hover && hover.mid < points.length && !dragging) {
            features.push({
                type: 'Feature',
                geometry: { type: 'Point', coordinates: middle(points[hover.mid], points[(hover.mid + 1) % points.length]) },
                properties: { role: 'mid' }
            })
        }
        points.forEach((point, i) => {
            const role = hover && 'vertex' in hover && hover.vertex === i ? 'hover' : drawing && i === end ? 'end' : 'vertex'
            features.push({ type: 'Feature', geometry: { type: 'Point', coordinates: point }, properties: { role } })
        })
        return { type: 'FeatureCollection', features }
    }, [kind, points, drawing, draft, pointer, box, hover, dragging])

    useMapLayers('draft', data, (dark) => [
        { id: 'draft-fill', type: 'fill', filter: ['==', ['geometry-type'], 'Polygon'], paint: { 'fill-color': COLORS.draft, 'fill-opacity': 0.12 } },
        {
            id: 'draft-line',
            type: 'line',
            filter: ['!=', ['geometry-type'], 'Point'],
            layout: { 'line-cap': 'round', 'line-join': 'round' },
            paint: { 'line-color': COLORS.draft, 'line-width': 2.5 }
        },
        {
            id: 'draft-labels',
            type: 'symbol',
            filter: ['==', ['get', 'role'], 'label'],
            layout: {
                'text-field': ['get', 'text'],
                'text-font': FONT,
                'text-size': 11.5,
                'text-rotate': ['get', 'angle'],
                'text-rotation-alignment': 'map',
                'text-offset': [0, -0.95],
                'text-allow-overlap': true,
                'text-ignore-placement': true
            },
            paint: labelPaint(dark ? '#9ecbff' : '#0550ae', dark)
        },
        {
            id: 'draft-mid',
            type: 'circle',
            filter: ['==', ['get', 'role'], 'mid'],
            paint: {
                'circle-radius': 4.5,
                'circle-color': '#fff',
                'circle-opacity': 0.55,
                'circle-stroke-color': COLORS.draft,
                'circle-stroke-width': 2,
                'circle-stroke-opacity': 0.55
            }
        },
        {
            id: 'draft-points',
            type: 'circle',
            filter: ['in', ['get', 'role'], ['literal', ['vertex', 'end', 'hover']]],
            paint: {
                'circle-radius': ['match', ['get', 'role'], 'hover', 6.5, 'end', 5.5, 4.5],
                'circle-color': ['match', ['get', 'role'], 'end', COLORS.draft, '#fff'],
                'circle-stroke-color': ['match', ['get', 'role'], 'end', '#fff', COLORS.draft],
                'circle-stroke-width': 2.5
            }
        }
    ])
    return null
}
