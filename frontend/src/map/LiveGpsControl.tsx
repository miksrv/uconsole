/**
 * "My position, live": the same control on every map, top left under the zoom (`map-draw map-home`).
 * A click turns the live position on (the hub wakes the GPS) and brings the map to the last known position;
 * every new fix then moves the map there. A drag lets the user look elsewhere: the next click comes back,
 * the one after turns live off. While a track records the GPS stays on: a click only comes back and says so.
 */
import type { Map as MapLibre } from 'maplibre-gl'
import React, { useEffect, useState } from 'react'

import { Icon } from '../components/Icon'
import { Button } from '../components/ui'
import { useGpsLive } from '../lib/useGpsLive'

const CLOSE_ZOOM = 14

export const LiveGpsControl: React.FC<{ map: MapLibre | null }> = ({ map }) => {
    const { state, busy, fix, saved, toggle } = useGpsLive()
    const [centring, setCentring] = useState(false)
    const awake = state === 'on' || state === 'recording'

    const goTo = (at: { lat: number; lon: number } | null, ease = 600) => {
        if (map && at) {
            map.easeTo({ center: [at.lon, at.lat], zoom: Math.max(map.getZoom(), CLOSE_ZOOM), duration: ease })
        }
    }

    // a drag means "let me look myself"
    useEffect(() => {
        if (!map) return
        const dragged = () => setCentring(false)
        map.on('dragstart', dragged)
        return () => {
            map.off('dragstart', dragged)
        }
    }, [map])

    // live went off (here, on another page, or the hub gave up): nothing to follow
    useEffect(() => {
        if (state === 'off') setCentring(false)
    }, [state])

    // every new fix while following
    const received = fix?.received
    useEffect(() => {
        if (centring && fix && state !== 'off') goTo(fix, 400)
    }, [received, centring]) // eslint-disable-line react-hooks/exhaustive-deps

    const click = async () => {
        if (state === 'recording') {
            setCentring(true)
            goTo(fix ?? saved)
            await toggle() // says why it stays on
        } else if (state === 'off') {
            setCentring(true)
            goTo(saved)
            await toggle()
        } else if (!centring) {
            setCentring(true)
            goTo(fix ?? saved)
        } else {
            setCentring(false)
            await toggle()
        }
    }

    const title =
        state === 'recording'
            ? 'A track is recording: the GPS is live until it stops'
            : state === 'waking'
              ? 'Waking the GPS: up to 90 seconds for a fix. Click to stop.'
              : state === 'on'
                ? centring
                    ? 'Live: the map follows the uConsole. Click to let the GPS sleep.'
                    : 'Live: back to the uConsole'
                : 'Live position: wake the GPS and follow the uConsole'

    return (
        <div className='map-draw map-home'>
            <Button
                variant={awake ? 'primary' : undefined}
                aria-pressed={state !== 'off'}
                aria-label='Live position'
                title={title}
                busy={state === 'waking' || busy}
                disabled={!map}
                onClick={() => void click()}
            >
                <Icon name='locate' />
            </Button>
        </div>
    )
}
