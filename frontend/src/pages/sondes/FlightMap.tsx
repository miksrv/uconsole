/** A flight on a map, on its page. Loaded with MapLibre, when it is first shown. */
import React, { useEffect, useMemo, useRef, useState } from 'react'
import type { Map as MapLibre } from 'maplibre-gl'

import { Empty } from '../../components/ui'
import type { SondeFlightDetail } from '../../lib/api'
import { boundsOf, type LngLat } from '../../map/geo'
import { PositionLayer } from '../../map/layers'
import { MapView } from '../../map/MapView'
import { SondeMarksLayer, SondePathsLayer, SondesLayer } from '../../map/sondeLayers'
import { TerrainLayer } from '../../map/terrain'
import { useBasemap } from '../map/useBasemaps'
import { flightMarks, flightPath } from './mapParts'
import { formatHeight } from './util'

const FlightMap: React.FC<{
    flight: SondeFlightDetail
    station?: { lat: number; lon: number } | null
    /** the wheel zooms the map: off where the map sits in a column that scrolls */
    wheel?: boolean
}> = ({ flight, station, wheel }) => {
    const { basemap, flavor, relief, ready } = useBasemap()
    const [map, setMap] = useState<MapLibre | null>(null)
    const path = useMemo(() => flightPath(flight), [flight])
    const marks = useMemo(() => flightMarks(flight, path), [flight, path])
    const sondes = useMemo(
        () =>
            flight.lastPlace
                ? [
                      {
                          id: flight.id,
                          lat: flight.lastPlace.lat,
                          lon: flight.lastPlace.lon,
                          label: formatHeight(flight.lastPlace.alt),
                          falling: flight.phase === 'descent',
                          lost: flight.phase === 'lost'
                      }
                  ]
                : [],
        [flight]
    )

    // in a column that scrolls the wheel scrolls the column: zoom is the buttons (or a pinch)
    useEffect(() => {
        if (!wheel) {
            map?.scrollZoom.disable()
        }
    }, [map, wheel])

    // fitted once: a flight still heard comes again with more points, which must not undo the zoom made since
    const fitted = useRef(false)
    useEffect(() => {
        const points: LngLat[] = [...path, ...marks.map((m) => m.at), ...(station ? [[station.lon, station.lat] as LngLat] : [])]
        const box = boundsOf(points)
        if (map && box && !fitted.current) {
            fitted.current = true
            map.fitBounds(
                [
                    [box[0], box[1]],
                    [box[2], box[3]]
                ],
                { padding: { top: 36, bottom: 40, left: 36, right: 90 }, maxZoom: 12, duration: 0 }
            )
        }
    }, [map, path, marks, station])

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
            <SondePathsLayer main={[path]} />
            <SondeMarksLayer marks={marks} />
            <SondesLayer sondes={sondes} />
        </MapView>
    )
}

export default FlightMap
