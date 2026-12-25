/** Routes (hub/routes_api.py): the active one, the one being computed, the last ones, and what can be done with them. */
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react'

import type { IconName } from '../../components/Icon'
import { useNotify, useToast } from '../../components/ui'
import { api, type HubRoute, type RouteProfile, type RouteRequest, type RouteSummary } from '../../lib/api'
import { formatDuration, formatMeters } from '../../lib/format'
import { routeHref, type RouteTarget } from '../../lib/route'
import { usePoll } from '../../lib/usePoll'
import { bearing, distance, type LngLat } from '../../map/geo'

export const PROFILES: { value: RouteProfile; label: string; icon: IconName }[] = [
    { value: 'foot', label: 'On foot', icon: 'foot' },
    { value: 'bike', label: 'Bike', icon: 'bike' },
    { value: 'car', label: 'Car', icon: 'car' }
]

export const profileOf = (value: string) => PROFILES.find((p) => p.value === value) ?? PROFILES[0]

/** "12 km · 2 h 30 min" */
export const routeFigures = (route: RouteSummary): string => `${formatMeters(route.length_m)} · ${formatDuration(route.time_s)}`

/** "2 h 30 min · climb 475 m" */
export const timeAndClimb = ({ time_s, ascend_m }: { time_s: number; ascend_m: number }): string =>
    `${formatDuration(time_s)} · climb ${ascend_m.toLocaleString()} m`

/** What is left from the end of the line to the place itself, where no road leads; none when it is next to it. */
export const routeGap = ({ coords, to }: HubRoute): { metres: number; bearing: number } | undefined => {
    const end = coords[coords.length - 1]
    const metres = end ? distance(end, to) : 0
    return metres >= 100 ? { metres, bearing: bearing(end, to) } : undefined
}

type Start = (target: RouteTarget, profile: RouteProfile) => void

/** The Map page starts a route in place; without it (a popup on another page) the Map page is opened with the target. */
export const RouteStartContext = createContext<Start>((target, profile) => (window.location.hash = routeHref(target, profile)))

export const useStartRoute = (): Start => useContext(RouteStartContext)

/** With nothing running the hub is asked once a minute: a route may be made or ended in another window. */
const IDLE_MS = 60000

/** `onReady`: a route asked for here is there: the view goes to it. Not called for the one found when the page opens. */
export const useRoute = (onReady: (route: HubRoute) => void) => {
    const toast = useToast()
    const notify = useNotify()
    const [interval, setIntervalMs] = useState(IDLE_MS)
    const { data, refresh } = usePoll(api.route.get, interval)
    /** sent, not answered yet */
    const [pending, setPending] = useState<RouteRequest>()
    /** no GPS fix, or another start is wanted: waits for a click on the map, the start */
    const [picking, setPicking] = useState<RouteRequest>()
    const last = useRef<RouteRequest>(undefined)
    const awaited = useRef(false)
    const onReadyRef = useRef(onReady)
    onReadyRef.current = onReady

    const job = data?.job ?? undefined
    const active = data?.active ?? undefined
    const running = job?.state === 'running'
    // the ends of a new route, from the click until its line is there; the start only once it is known
    const next = picking ?? pending ?? (running || job?.state === 'failed' ? job : undefined)

    // every second at first, then every three: the answer carries the whole line of the active route
    useEffect(() => setIntervalMs(running ? (job.elapsed < 15 ? 1000 : 3000) : IDLE_MS), [running, running && job.elapsed < 15]) // eslint-disable-line react-hooks/exhaustive-deps

    useEffect(() => {
        if (awaited.current && !pending && job && job.state !== 'running') {
            awaited.current = false
            if (job.state === 'done' && active) {
                onReadyRef.current(active)
            }
        }
    }, [job, active, pending])

    const start = useCallback(
        async (body: RouteRequest) => {
            last.current = body
            setPicking(undefined)
            setPending(body)
            try {
                await api.route.start(body)
                awaited.current = true
                await refresh()
            } catch (e) {
                if ((e as Error).message === 'no_fix') {
                    setPicking(body)
                } else {
                    toast((e as Error).message, 'error')
                }
            } finally {
                setPending(undefined)
            }
        },
        [refresh, toast]
    )

    /** An action of the hub, then its new state; a failure is told. */
    const act = async <T>(action: () => Promise<T>): Promise<T | undefined> => {
        try {
            const answer = await action()
            await refresh()
            return answer
        } catch (e) {
            toast((e as Error).message, 'error')
            void refresh() // what is shown may be old: another window ended it
            return undefined
        }
    }

    const reopen = (id: RouteSummary['id']) => act(() => api.route.open(id))

    return {
        /** the hub has answered: no active route means there is none */
        loaded: data !== undefined,
        active,
        /** the last ones in the order they were made, the active one among them; without those saved to Places */
        history: data?.history ?? [],
        refresh,
        pending,
        picking,
        running: running ? job : undefined,
        failed: job?.state === 'failed' ? job : undefined,
        /** where the new route is to lead while it is being made, and where from once that is known */
        next: next?.to,
        nextFrom: next?.from,
        start,
        /** The start picked on the map. */
        startFrom: (from: LngLat) => picking && void start({ ...picking, from }),
        /** The route on the map from another start: picked like one without a GPS fix; Cancel leaves the route as it is. */
        changeStart: () => active && setPicking({ to: active.to, label: active.label, profile: active.profile }),
        cancelPicking: () => setPicking(undefined),
        /** Stops the computation; a failed one is put away. The route on the map stays either way. */
        cancel: () => act(api.route.cancel),
        retry: () => {
            // after a reload only what the hub keeps of the job is known: it starts from the GPS position again
            // (or one that another window asked for)
            const mine = last.current && (!job || (last.current.to.join() === job.to.join() && last.current.profile === job.profile))
            const again = mine ? last.current : job && { to: job.to, label: job.label, profile: job.profile }
            if (again) {
                void start(again)
            }
        },
        end: async () => {
            const ended = await act(api.route.end)
            if (ended) {
                notify({ text: 'Route ended', key: 'route-ended', action: { label: 'Undo', onClick: () => void reopen(ended.id) } })
            }
        },
        /** A route saved in Places, as it was saved. */
        follow: (place: number, profile?: RouteProfile) => act(() => api.route.follow(place, profile)),
        open: async (route: RouteSummary) => {
            await reopen(route.id)
        }
    }
}

export type RouteControl = ReturnType<typeof useRoute>
