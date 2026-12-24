/**
 * Following the active route, from "Go" to its end: what is left, whether one is still on it, "Reroute", arrival.
 * Worked out in the page from the live position; the page's polls keep the GPS awake (`follow`), so it sleeps again
 * by itself once the Map is left. Coming back goes on.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import type { HubRoute, MapLive } from '../../lib/api'
import { readPrefs, writePrefs } from '../../lib/prefs'
import type { LngLat } from '../../map/geo'
import { measured, type Spot, spotOn } from '../../map/guide'
import type { RouteControl } from './useRoute'

type Fix = NonNullable<MapLive['gps']['fix']>

/** Metres from the line that are still on it, over the error the GPS gives; and to the end that are "there". */
const OFF = { foot: 50, bike: 50, car: 100 }
const THERE = { foot: 30, bike: 30, car: 50 }
/** So many positions in a row must be off the line: one alone may be the GPS jumping between houses. */
const MISSES = 3
/** The line is drawn again after so many metres, not at every position. */
const REDRAW = 10

const KEY = 'hub.route.guide'

export interface Guided {
    /** near: not on the line yet, on: along it, off: left it */
    state: 'near' | 'on' | 'off'
    /** metres and seconds still to go; the time as the route was computed */
    left: number
    time: number
    /** metres from the line */
    off: number
}

/** Which route is followed: apart from the rest, as the polls of the position depend on it. */
export const useGuideId = () => {
    const [id, setId] = useState(() => readPrefs<{ id: number | null }>(KEY, { id: null }).id ?? undefined)
    const set = useCallback((next: number | undefined) => {
        writePrefs(KEY, { id: next ?? null })
        setId(next)
    }, [])
    return [id, set] as const
}

export const useGuide = (route: RouteControl, fix: Fix | null | undefined, [id, setId]: ReturnType<typeof useGuideId>) => {
    const active: HubRoute | undefined = route.active
    const on = active !== undefined && id === active.id
    const line = useMemo(() => active && measured(active.coords), [active?.id]) // eslint-disable-line react-hooks/exhaustive-deps
    const [guided, setGuided] = useState<Guided>()
    const [drawn, setDrawn] = useState<Spot>()
    const [arrived, setArrived] = useState<number>()
    const seen = useRef<{ along?: number; misses: number; joined: boolean }>({ misses: 0, joined: false })
    /** a new route from here was asked for: it is followed at once */
    const carry = useRef(false)
    const busy = Boolean(route.pending || route.running)

    // what was known belongs to one route
    useEffect(() => {
        seen.current = { misses: 0, joined: false }
        setGuided(undefined)
        setDrawn(undefined)
    }, [active?.id, on])

    useEffect(() => {
        if (!route.loaded || busy) {
            return
        }
        if (id !== undefined && active?.id !== id) {
            // ended or replaced; after Reroute the new one goes on
            setId(carry.current ? active?.id : undefined)
        }
        carry.current = false
    }, [route.loaded, busy, active?.id, id, setId])

    useEffect(() => {
        if (!on || busy || !fix || !line || line.coords.length < 2) {
            return
        }
        const was = seen.current
        const spot = spotOn(line, [fix.lon, fix.lat], was.along)
        if (!spot) {
            return
        }
        const near = spot.off <= OFF[active.profile] + Math.min(fix.accuracy ?? 0, 50)
        const misses = near ? 0 : was.misses + 1
        const joined = was.joined || near
        seen.current = { along: near ? spot.along : was.along, misses, joined }
        const left = near ? line.length - spot.along : line.length - (was.along ?? 0)
        if (near && left <= THERE[active.profile]) {
            setArrived(active.id)
            setId(undefined)
            return
        }
        if (near) {
            setDrawn((d) => (d && Math.abs(d.along - spot.along) < REDRAW ? d : spot))
        }
        setGuided({
            state: !joined ? 'near' : misses >= MISSES ? 'off' : 'on',
            left,
            time: line.length ? (active.time_s * left) / line.length : 0,
            off: spot.off
        })
    }, [fix?.received, on, busy, line]) // eslint-disable-line react-hooks/exhaustive-deps

    return {
        on,
        guided: on ? guided : undefined,
        /** the way behind: the line fades up to here */
        passed: on ? drawn : undefined,
        arrived: active !== undefined && arrived === active.id,
        /** no position now */
        lost: on && !fix,
        go: () => {
            setArrived(undefined)
            setId(active?.id)
        },
        /** A new route to the same place from where one is. */
        reroute: () => {
            if (active && fix) {
                carry.current = true
                void route.start({ to: active.to as LngLat, label: active.label, profile: active.profile, from: [fix.lon, fix.lat] })
            }
        }
    }
}

export type Guide = ReturnType<typeof useGuide>
