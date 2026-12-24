/** The points, routes and areas of the user on the map. Only the Map page draws them, so the icons load with it alone. */
import type * as GeoJSON from 'geojson'
import React, { useEffect, useMemo, useRef } from 'react'

import { COLORS, inkOn } from './colors'
import { edge, FONT, labelPaint } from './layers'
import { type OverlayLayer, useMap, useMapLayers } from './MapView'
import { PlaceIcon } from './placeIcons'

// the mark of a point: a square with rounded corners in its colour, its icon inside, a white edge -----------

const RATIO = 3 // image pixels to one of the map: sharp on a phone and when the selected one is drawn larger
const EDGE = 1
/** the side of the square without its edge, px */
const SIDE = { icon: 20, plain: 13 }

type Props = GeoJSON.GeoJsonProperties

/** A file may bring any text as a colour: only #rrggbb is painted. */
const paintOf = (props: Props): string => (/^#[0-9a-f]{6}$/i.test(props?.color ?? '') ? props?.color : COLORS.point)

/** One image for each colour and icon in use. */
const markName = (props: Props): string => `place|${paintOf(props)}|${props?.icon ?? ''}`

const numbers = (el: Element, ...names: string[]) => names.map((name) => Number(el.getAttribute(name) ?? 0))

/** The shapes Lucide icons are made of. */
const pathOf = (el: Element): Path2D => {
    const path = new Path2D()
    if (el.tagName === 'path') {
        return new Path2D(el.getAttribute('d') ?? '')
    }
    if (el.tagName === 'circle' || el.tagName === 'ellipse') {
        const [cx, cy, r, rx, ry] = numbers(el, 'cx', 'cy', 'r', 'rx', 'ry')
        path.ellipse(cx, cy, r || rx, r || ry, 0, 0, 2 * Math.PI)
    } else if (el.tagName === 'rect') {
        const [x, y, width, height, rx, ry] = numbers(el, 'x', 'y', 'width', 'height', 'rx', 'ry')
        path.roundRect(x, y, width, height, rx || ry)
    } else if (el.tagName === 'line') {
        const [x1, y1, x2, y2] = numbers(el, 'x1', 'y1', 'x2', 'y2')
        path.moveTo(x1, y1)
        path.lineTo(x2, y2)
    } else {
        const points = (el.getAttribute('points') ?? '').trim()
        return new Path2D(`M${points}${el.tagName === 'polygon' ? 'Z' : ''}`)
    }
    return path
}

const markImage = (color: string, icon: SVGSVGElement | null): ImageData | undefined => {
    const side = icon ? SIDE.icon : SIDE.plain
    const size = side + 2 * EDGE
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = size * RATIO
    const ctx = canvas.getContext('2d')
    if (!ctx) {
        return undefined
    }
    ctx.scale(RATIO, RATIO)
    const square = (inset: number, radius: number, fill: string) => {
        ctx.beginPath()
        ctx.roundRect(inset, inset, size - 2 * inset, size - 2 * inset, radius)
        ctx.fillStyle = fill
        ctx.fill()
    }
    const radius = icon ? 5 : 3.5
    square(0, radius + EDGE, '#fff')
    square(EDGE, radius, color)
    if (icon) {
        const drawn = 14
        ctx.translate((size - drawn) / 2, (size - drawn) / 2)
        ctx.scale(drawn / 24, drawn / 24)
        ctx.strokeStyle = inkOn(color)
        ctx.lineWidth = 2.2
        ctx.lineCap = ctx.lineJoin = 'round'
        for (const shape of icon.children) {
            ctx.stroke(pathOf(shape))
        }
    }
    return ctx.getImageData(0, 0, canvas.width, canvas.height)
}

/** Gives the map the marks its points need. Returns the icons themselves, out of sight: they are copied from the page. */
const useMarks = (data: GeoJSON.FeatureCollection): React.ReactElement => {
    const { map, epoch } = useMap()
    const box = useRef<HTMLDivElement>(null)
    const points = data.features.filter((f) => f.properties?.kind === 'point')
    const icons = [...new Set(points.map((f) => String(f.properties?.icon ?? '')))].filter(Boolean).sort()
    useEffect(() => {
        try {
            for (const { properties } of points) {
                const name = markName(properties)
                if (!map.hasImage(name)) {
                    const at = icons.indexOf(String(properties?.icon ?? ''))
                    const image = markImage(paintOf(properties), box.current?.children[at]?.querySelector('svg') ?? null)
                    if (image) {
                        map.addImage(name, image, { pixelRatio: RATIO })
                    }
                }
            }
        } catch {
            // between two styles
        }
    }, [map, epoch, data]) // eslint-disable-line react-hooks/exhaustive-deps
    return (
        <div
            ref={box}
            hidden
        >
            {icons.map((name) => (
                <span key={name}>
                    <PlaceIcon name={name} />
                </span>
            ))}
        </div>
    )
}

export type FeatureKind = 'point' | 'route' | 'area'

// its own colour, else the colour of its kind
const colorOf = [
    'case',
    ['!=', ['coalesce', ['get', 'color'], ''], ''],
    ['get', 'color'],
    ['match', ['get', 'kind'], 'route', COLORS.route, 'area', COLORS.area, COLORS.point]
] as unknown as string

export const FeaturesLayer: React.FC<{ collection?: GeoJSON.FeatureCollection; hidden?: FeatureKind[]; selected?: number; /** the active route is drawn by its own layer */ without?: number }> = ({
    collection,
    hidden,
    selected,
    without
}) => {
    const data = useMemo<GeoJSON.FeatureCollection>(
        () => ({
            type: 'FeatureCollection',
            features: (collection?.features ?? [])
                .filter((f) => !hidden?.includes(f.properties?.kind) && f.properties?.id !== (without ?? null))
                .map((f) => ({ ...f, properties: { ...f.properties, selected: f.properties?.id === selected, mark: markName(f.properties) } }))
        }),
        [collection, hidden, selected, without]
    )
    const drawing = useMarks(data)
    useMapLayers('features', data, (dark) => [
        {
            id: 'features-area',
            type: 'fill',
            filter: ['==', ['get', 'kind'], 'area'],
            paint: { 'fill-color': colorOf, 'fill-opacity': ['case', ['get', 'selected'], 0.3, 0.15] }
        },
        {
            id: 'features-area-line',
            type: 'line',
            filter: ['==', ['get', 'kind'], 'area'],
            paint: { 'line-color': colorOf, 'line-width': ['case', ['get', 'selected'], 3.5, 2] }
        },
        {
            id: 'features-route-edge',
            type: 'line',
            filter: ['==', ['get', 'kind'], 'route'],
            layout: { 'line-cap': 'round', 'line-join': 'round' },
            paint: { 'line-color': edge(dark), 'line-width': ['case', ['get', 'selected'], 7, 5], 'line-opacity': 0.7 }
        },
        {
            id: 'features-route',
            type: 'line',
            filter: ['==', ['get', 'kind'], 'route'],
            layout: { 'line-cap': 'round', 'line-join': 'round' },
            paint: { 'line-color': colorOf, 'line-width': ['case', ['get', 'selected'], 5, 3], 'line-dasharray': [2, 1.5] }
        },
        {
            id: 'features-point',
            type: 'symbol',
            filter: ['==', ['get', 'kind'], 'point'],
            layout: {
                'icon-image': ['get', 'mark'],
                'icon-size': ['case', ['get', 'selected'], 1.25, 1],
                'icon-allow-overlap': true,
                'icon-ignore-placement': true
            }
        },
        // two layers: where a name stands along a line cannot depend on the data, MapLibre refuses such a layer
        ...(['point', 'line-center'] as const).map(
            (placement): OverlayLayer => ({
                id: `features-label-${placement}`,
                type: 'symbol',
                filter: [placement === 'point' ? '!=' : '==', ['get', 'kind'], 'route'],
                layout: {
                    // the picked point has its name in SelectedPointLayer
                    'text-field': ['case', ['all', ['get', 'selected'], ['==', ['get', 'kind'], 'point']], '', ['get', 'name']],
                    'text-font': FONT,
                    'text-size': 12,
                    'text-offset': [0, 1.3],
                    'text-anchor': 'top',
                    'text-optional': true,
                    'symbol-placement': placement
                },
                paint: labelPaint(dark ? '#f0f0f0' : '#1f2328', dark)
            })
        )
    ])
    return drawing
}

/**
 * The point whose popup is open, once more over everything else: a node or an aircraft on the same spot covers its
 * mark in FeaturesLayer. Mounted when a point is picked, so it lands on top; the marks are made by FeaturesLayer.
 */
export const SelectedPointLayer: React.FC<{ place: GeoJSON.Feature }> = ({ place }) => {
    const data = useMemo<GeoJSON.FeatureCollection>(
        () => ({ type: 'FeatureCollection', features: [{ ...place, properties: { ...place.properties, mark: markName(place.properties) } }] }),
        [place]
    )
    useMapLayers('features-selected', data, (dark) => [
        {
            id: 'features-selected',
            type: 'symbol',
            layout: {
                'icon-image': ['get', 'mark'],
                'icon-size': 1.25,
                'icon-allow-overlap': true,
                'icon-ignore-placement': true,
                'text-field': ['get', 'name'],
                'text-font': FONT,
                'text-size': 12,
                'text-offset': [0, 1.3],
                'text-anchor': 'top',
                'text-allow-overlap': true
            },
            paint: labelPaint(dark ? '#f0f0f0' : '#1f2328', dark)
        }
    ])
    return null
}
