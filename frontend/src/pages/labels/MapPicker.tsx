/** The map a place is chosen on for a label: a click puts the mark. Loaded with MapLibre when it is first opened. */
import React, { useEffect, useRef, useState } from 'react'
import * as maplibregl from 'maplibre-gl'
import type { Map as MapLibre } from 'maplibre-gl'

import { Icon } from '../../components/Icon'
import { Button, Empty } from '../../components/ui'
import { useLocate } from '../../lib/useLocate'
import { MapView } from '../../map/MapView'
import { useBasemap } from '../map/useBasemaps'

import { useAlive } from './controls'

const MapPicker: React.FC<{ at?: { lat: number; lon: number }; locate?: boolean; onPick: (lat: number, lon: number) => void }> = ({
    at,
    locate: canLocate,
    onPick
}) => {
    const { basemap, flavor, ready } = useBasemap()
    const [map, setMap] = useState<MapLibre | null>(null)
    const start = useRef(at)
    const pick = useRef(onPick)
    pick.current = onPick
    const { busy, locate } = useLocate()
    const alive = useAlive()
    const clicks = useRef(0)

    /** The mark goes where the uConsole is. The GPS may take 90 s: by then the window can be closed, or a place clicked. */
    const toMe = async () => {
        const before = clicks.current
        const position = await locate()
        if (map && position && alive.current && clicks.current === before) {
            pick.current(position.lat, position.lon)
            map.easeTo({ center: [position.lon, position.lat], zoom: Math.max(map.getZoom(), 14) })
        }
    }

    useEffect(() => {
        if (!map) {
            return
        }
        map.getCanvas().style.cursor = 'crosshair'
        const click = (e: maplibregl.MapMouseEvent) => {
            clicks.current += 1
            // past the date line MapLibre counts on: 190 is -170
            const { lat, lng } = e.lngLat.wrap()
            pick.current(lat, lng)
        }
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
        <>
            <MapView
                basemap={basemap}
                flavor={flavor}
                className='pass-map'
                center={start.current ? [start.current.lon, start.current.lat] : undefined}
                zoom={start.current ? 13 : undefined}
                onMap={setMap}
            />
            {canLocate && (
                <div className='map-draw map-home'>
                    <Button
                        aria-label='My position'
                        title='Where the uConsole is: asks the GPS, up to 90 seconds'
                        busy={busy}
                        disabled={!map}
                        onClick={() => void toMe()}
                    >
                        <Icon name='locate' />
                    </Button>
                </div>
            )}
        </>
    )
}

export default MapPicker
