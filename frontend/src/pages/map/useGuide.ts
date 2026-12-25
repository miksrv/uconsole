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

interface Kept {
    id: number | null
    /** metres along the line: which leg of a way there and back one is on, after a reload too */
    along?: number
}
const kept = () => readPrefs<Kept>(KEY, { id: null })

/** Which route is followed: apart from the rest, as the polls of the position depend on it. */
export const useGuideId = () => {
    const [id, setId] = useState(() => kept().id ?? undefined)
    /** a new route from here to this place was asked for (Reroute): it is followed at once */
    const carry = useRef<string>(undefined)
    const now = useRef(id)
    now.current = id
    const set = useCallback((next: number | undefined) => {
        // another window of this browser may follow a newer route by now: what it keeps stays
        if (next !== undefined || kept().id === now.current) {
            writePrefs(KEY, { id: next ?? null })
        }
        setId(next)
    }, [])
    return { id, set, carry }
}

export const useGuide = (route: RouteControl, fix: Fix | null | undefined, { id, set: setId, carry }: ReturnType<typeof useGuideId>) => {
    const active: HubRoute | undefined = route.active
    const on = active !== undefined && id === active.id
    const line = useMemo(() => active && measured(active.coords), [active?.id]) // eslint-disable-line react-hooks/exhaustive-deps
    const [guided, setGuided] = useState<Guided>()
    const [drawn, setDrawn] = useState<Spot>()
    const [arrived, setArrived] = useState<number>()
    const seen = useRef<{ along?: number; misses: number; joined: boolean }>({ misses: 0, joined: false })
    const busy = Boolean(route.pending || route.running)

    // what was known belongs to one route
    useEffect(() => {
        const was = kept()
        seen.current = { along: on && was.id === active?.id ? was.along : undefined, misses: 0, joined: false }
        setGuided(undefined)
        setDrawn(undefined)
    }, [active?.id, on])
    // opened again later it is a new ride
    useEffect(() => setArrived(undefined), [active?.id])

    useEffect(() => {
        if (!route.loaded || busy) {
            return
        }
        if (id !== undefined && active?.id !== id) {
            // ended or replaced; after Reroute the new one goes on
            setId(active && carry.current === active.to.join() ? active.id : undefined)
        }
        // a failed one may be tried again
        if (!route.failed) {
            carry.current = undefined
        }
    }, [route.loaded, busy, active?.id, id, setId, route.failed]) // eslint-disable-line react-hooks/exhaustive-deps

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
        // how far aside counts too: past the end every place is "0 m left"
        if (near && left + spot.off <= THERE[active.profile] + Math.min(fix.accuracy ?? 0, 20)) {
            setArrived(active.id)
            setId(undefined)
            return
        }
        if (near && !(drawn && Math.abs(drawn.along - spot.along) < REDRAW)) {
            setDrawn(spot)
            writePrefs(KEY, { id: active.id, along: Math.round(spot.along) })
        }
        setGuided({
            state: !joined ? 'near' : misses >= MISSES ? 'off' : 'on',
            left,
            time: line.length ? (active.time_s * left) / line.length : 0,
            off: spot.off
        })
    }, [fix?.received, on, busy, line]) // eslint-disable-line react-hooks/exhaustive-deps

    /** A new route to the same place from where one is. */
    const reroute = () => {
        if (active && fix) {
            carry.current = active.to.join()
            void route.start({ to: active.to as LngLat, label: active.label, profile: active.profile, from: [fix.lon, fix.lat] })
        }
    }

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
        reroute,
        /** After a failure: a Reroute goes from where one is now, any other route as it was asked for. */
        retry: () => (carry.current && active && fix ? reroute() : route.retry())
    }
}

export type Guide = ReturnType<typeof useGuide>
