/**
 * "My position, live": the same control on every map, top left under the zoom (`map-draw map-home`).
 * A click turns the live position on (the hub wakes the GPS) and brings the map to the last known position;
 * every new fix then moves the map there, at the zoom the user chose. A drag, or the page bringing the map to
 * something else (a search result, a place), lets the user look elsewhere: the next click comes back, the one
 * after turns live off. While a track records the GPS stays on: a click only comes back and says so.
 */
import type { Map as MapLibre } from 'maplibre-gl'
import React, { useEffect, useRef, useState } from 'react'

import { Icon } from '../components/Icon'
import { Button } from '../components/ui'
import { useGpsLive } from '../lib/useGpsLive'

const CLOSE_ZOOM = 14

export const LiveGpsControl: React.FC<{ map: MapLibre | null }> = ({ map }) => {
    const { state, busy, fix, saved, toggle } = useGpsLive()
    const [centring, setCentring] = useState(false)
    const awake = state === 'on' || state === 'recording'

    /** the map still has to come close: once a click, not at every fix (zooming out is the user's) */
    const closer = useRef(false)
    /** the zoom our own move is on its way to: a fix that comes meanwhile must not stop it half way */
    const target = useRef<number>(undefined)
    /** the map is on its way somewhere else */
    const elsewhere = useRef(false)

    const goTo = (at: { lat: number; lon: number } | null, ease = 600) => {
        if (map && at) {
            const now = target.current ?? map.getZoom()
            const zoom = closer.current ? Math.max(now, CLOSE_ZOOM) : now
            closer.current = false
            map.easeTo({ center: [at.lon, at.lat], zoom, duration: ease }, { live: true })
            target.current = zoom
        }
    }
    const follow = () => {
        closer.current = true
        setCentring(true)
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

    // so does the page when it shows something that leaves the position out of the view
    const fixRef = useRef(fix)
    fixRef.current = fix
    useEffect(() => {
        if (!map) return
        const started = (e: object) => {
            elsewhere.current = !('live' in e)
            if (elsewhere.current) target.current = undefined
        }
        const ended = (e: object) => {
            target.current = undefined
            if ('live' in e) return
            elsewhere.current = false
            const at = fixRef.current
            if (at && !map.getBounds().contains([at.lon, at.lat])) setCentring(false)
        }
        map.on('movestart', started)
        map.on('moveend', ended)
        return () => {
            map.off('movestart', started)
            map.off('moveend', ended)
        }
    }, [map])

    // live went off (here, on another page, or the hub gave up): nothing to follow
    useEffect(() => {
        if (state === 'off') setCentring(false)
    }, [state])

    // every new fix while following
    const received = fix?.received
    useEffect(() => {
        if (centring && fix && state !== 'off' && !elsewhere.current) goTo(fix, 400)
    }, [received, centring]) // eslint-disable-line react-hooks/exhaustive-deps

    const click = async () => {
        if (state === 'recording') {
            follow()
            goTo(fix ?? saved)
            await toggle() // says why it stays on
        } else if (state === 'off') {
            follow()
            goTo(saved)
            await toggle()
        } else if (!centring) {
            follow()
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
