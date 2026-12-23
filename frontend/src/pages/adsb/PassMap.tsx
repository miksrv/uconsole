/** A stored pass on a small map, inside the aircraft window. Loaded with MapLibre, when it is first shown. */
import React, { useEffect, useMemo, useRef, useState } from 'react'
import type { Map as MapLibre } from 'maplibre-gl'

import { Empty } from '../../components/ui'
import type { AdsbTrackPoint } from '../../lib/api'
import { EndsLayer, type Trail, TrailsLayer } from '../../map/adsbLayers'
import { boundsOf, type LngLat } from '../../map/geo'
import { PositionLayer } from '../../map/layers'
import { MapView } from '../../map/MapView'
import { TerrainLayer } from '../../map/terrain'
import { useBasemap } from '../map/useBasemaps'

const PassMap: React.FC<{ points: AdsbTrackPoint[]; station?: { lat: number; lon: number } | null }> = ({ points, station }) => {
    const { basemap, flavor, relief, ready } = useBasemap()
    const [map, setMap] = useState<MapLibre | null>(null)
    const trails = useMemo<Trail[]>(() => [{ points: points.map((p) => [p.lon, p.lat, p.alt, p.ground]), strong: true }], [points])
    const ends = useMemo(
        () => (points.length ? { start: [points[0].lon, points[0].lat] as LngLat, end: [points[points.length - 1].lon, points[points.length - 1].lat] as LngLat } : {}),
        [points]
    )

    // the map sits in a window that scrolls: the wheel scrolls the window, zoom is the buttons (or a pinch)
    useEffect(() => {
        map?.scrollZoom.disable()
    }, [map])

    // fitted once: the window keys this map by its pass, and a pass still flown comes again with more
    // points every 20 s, which must not undo the zoom and pan made since
    const fitted = useRef(false)
    useEffect(() => {
        const box = boundsOf(points.map((p) => [p.lon, p.lat] as LngLat))
        if (map && box && !fitted.current) {
            fitted.current = true
            map.fitBounds(
                [
                    [box[0], box[1]],
                    [box[2], box[3]]
                ],
                { padding: 36, maxZoom: 12, duration: 0 }
            )
        }
    }, [map, points])

    if (!basemap) {
        return <Empty>{ready ? 'No map is stored and there is no internet.' : 'Loading…'}</Empty>
    }
    return (
        <MapView
            basemap={basemap}
            flavor={flavor}
            className='pass-map'
            onMap={setMap}
        >
            <TerrainLayer show={relief} />
            <PositionLayer
                station={station}
                showFix={false}
            />
            <TrailsLayer
                trails={trails}
                width={2.5}
            />
            <EndsLayer {...ends} />
        </MapView>
    )
}

export default PassMap
