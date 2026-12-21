import type { Place } from '../../lib/api'
import { formatDuration } from '../../lib/format'
import { type CoordFormat, formatArea, formatCoord, formatDistance, type LngLat, pathLength, ringArea } from '../../map/geo'

/** How long a track ran, or has been running when it has no end yet. */
export const duration = (from: number, to?: number | null) => formatDuration((to ?? Date.now() / 1000) - from)

export const slug = (title: string) =>
    title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 40) || `region-${Date.now()}`

/** Where a place is, for flying to it and anchoring its popup. */
export const anchorOf = (place: Place): LngLat => {
    const g = place.geometry
    const first = g.type === 'Point' ? g.coordinates : g.type === 'LineString' ? g.coordinates[0] : g.coordinates[0][0]
    return [first[0], first[1]]
}

export const verticesOf = (place: Place): LngLat[] => {
    const g = place.geometry
    const list = g.type === 'Point' ? [g.coordinates] : g.type === 'LineString' ? g.coordinates : g.coordinates[0]
    return list.map((c) => [c[0], c[1]] as LngLat)
}

/** The figure that matters for a place: where a point is, how long a route is, how large an area is. */
export const measureOf = (place: Place, format: CoordFormat): string => {
    const points = verticesOf(place)
    if (place.geometry.type === 'Point') {
        return formatCoord(points[0][1], points[0][0], format)
    }
    if (place.geometry.type === 'LineString') {
        return `${formatDistance(pathLength(points))} · ${points.length} points`
    }
    return `${formatArea(ringArea(points.slice(0, -1)))} · perimeter ${formatDistance(pathLength(points))}`
}

export const KIND_LABEL = { point: 'Point', route: 'Route', area: 'Area' } as const
