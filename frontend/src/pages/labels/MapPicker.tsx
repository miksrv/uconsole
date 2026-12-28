/** The map a place is chosen on for a label: a click puts the mark. Loaded with MapLibre when it is first opened. */
import React, { useEffect, useRef, useState } from 'react'
import * as maplibregl from 'maplibre-gl'
import type { Map as MapLibre } from 'maplibre-gl'

import { Empty } from '../../components/ui'
import { MapView } from '../../map/MapView'
import { useBasemap } from '../map/useBasemaps'

const MapPicker: React.FC<{ at?: { lat: number; lon: number }; onPick: (lat: number, lon: number) => void }> = ({ at, onPick }) => {
    const { basemap, flavor, ready } = useBasemap()
    const [map, setMap] = useState<MapLibre | null>(null)
    const start = useRef(at)
    const pick = useRef(onPick)
    pick.current = onPick

    useEffect(() => {
        if (!map) {
            return
        }
        map.getCanvas().style.cursor = 'crosshair'
        const click = (e: maplibregl.MapMouseEvent) => pick.current(e.lngLat.lat, e.lngLat.lng)
        map.on('click', click)
        return () => void map.off('click', click)
    }, [map])

    // the mark follows the chosen place
    useEffect(() => {
        if (!map || !at) {
            return
        }
        const dot = document.createElement('div')
        dot.className = 'label-map-dot'
        const marker = new maplibregl.Marker({ element: dot }).setLngLat([at.lon, at.lat]).addTo(map)
        return () => void marker.remove()
    }, [map, at?.lat, at?.lon])

    if (!basemap) {
        return <Empty>{ready ? 'No map is stored and there is no internet.' : 'Loading…'}</Empty>
    }
    return (
        <MapView
            basemap={basemap}
            flavor={flavor}
            className='pass-map'
            center={start.current ? [start.current.lon, start.current.lat] : undefined}
            zoom={start.current ? 13 : undefined}
            onMap={setMap}
        />
    )
}

export default MapPicker
