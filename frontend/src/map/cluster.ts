/**
 * Points on one spot or a few pixels apart (mesh nodes with a rough position fall on the same grid point,
 * sensors and networks heard at one place): one round mark with their number, no label; a click lists them.
 *
 *     useMapLayers('nodes', data, (dark) => [...clusterLayers('nodes', color, dark), { ...dot, filter: SINGLE }], visible, CLUSTERED)
 *
 * The click side: a hit on `<id>-cluster` carries `cluster_id`; `leavesOf` gives the points inside.
 */
import type * as GeoJSON from 'geojson'
import type { ExpressionSpecification, FilterSpecification, GeoJSONSource, GeoJSONSourceSpecification, Map as MapLibre } from 'maplibre-gl'

import type { OverlayLayer } from './MapView'

/** Source options. Clustered up to the deepest zoom: two nodes on the very same point never come apart. */
export const CLUSTERED: Omit<GeoJSONSourceSpecification, 'type' | 'data'> = {
    cluster: true,
    // about the size of a mark: what would overlap is one
    clusterRadius: 14,
    clusterMaxZoom: 22,
    maxzoom: 23
}

export const IS_CLUSTER: FilterSpecification = ['has', 'point_count']
export const SINGLE: FilterSpecification = ['!', ['has', 'point_count']]

/** The layer a click on a cluster lands on. */
export const clusterLayer = (id: string) => `${id}-cluster`

/** The mark of a cluster: a disc in the colour of what it holds, a little larger with more, and the number. */
export const clusterLayers = (id: string, color: string | ExpressionSpecification, dark: boolean): OverlayLayer[] => [
    {
        id: clusterLayer(id),
        type: 'circle',
        filter: IS_CLUSTER,
        paint: {
            'circle-radius': ['interpolate', ['linear'], ['get', 'point_count'], 2, 9, 10, 11, 50, 13],
            'circle-color': color,
            'circle-stroke-color': dark ? '#000' : '#fff',
            'circle-stroke-width': 1.5
        }
    },
    {
        id: `${id}-cluster-count`,
        type: 'symbol',
        filter: IS_CLUSTER,
        layout: {
            'text-field': ['get', 'point_count_abbreviated'],
            'text-font': ['Noto Sans Medium'],
            'text-size': 10.5,
            'text-allow-overlap': true,
            'text-ignore-placement': true
        },
        paint: { 'text-color': '#fff', 'text-halo-color': 'rgba(0, 0, 0, 0.45)', 'text-halo-width': 1 }
    }
]

/** The points inside a cluster (at most `limit`). */
export const leavesOf = async (map: MapLibre, source: string, cluster: number, limit = 200): Promise<GeoJSON.Feature[]> => {
    const found = map.getSource(source) as GeoJSONSource | undefined
    return found ? found.getClusterLeaves(cluster, limit, 0) : []
}
