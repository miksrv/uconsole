import { useCallback, useEffect, useRef, useState } from 'react'

import { useNotify } from '../components/ui'
import { api, type LocationState } from './api'
import { timeAgo } from './format'
import { usePoll } from './usePoll'

/**
 * The live position: one state on the hub, the same for every map and the Overview card.
 * - off: the GPS sleeps (others may still wake it: a track, ADS-B, a "where am I")
 * - waking: turned on, no fix yet. The hub gives up after 90 s without one and says so (a notification here)
 * - on: the GPS is awake, every good fix goes on the position bus (the maps, ADS-B and the mesh read it there)
 * - recording: a track keeps the GPS awake. Live cannot be turned off then: only stopping the track does it
 */
export type GpsLiveState = 'off' | 'waking' | 'on' | 'recording'

// one notification per failure, however many buttons are on the screen
let failureShown = 0

export const useGpsLive = () => {
    const notify = useNotify()
    const poll = usePoll(api.location.get, 2000, 30000)
    const [busy, setBusy] = useState(false)
    const opened = useRef(Date.now() / 1000)
    const data: LocationState | undefined = poll.data
    const gps = data?.gps
    const state: GpsLiveState = gps?.recording ? 'recording' : gps?.live.on ? (gps.live.gotFix ? 'on' : 'waking') : 'off'

    // the hub turned live off for want of a fix: said once, only for a failure seen while this page was open
    const failed = gps?.live.failed ?? 0
    useEffect(() => {
        if (failed > opened.current && failed > failureShown) {
            failureShown = failed
            const saved = data?.saved
            notify({
                tone: 'info',
                icon: 'locate',
                title: 'No GPS fix in 90 seconds',
                text: saved
                    ? `The GPS sleeps again. The map shows the last known position (${saved.source === 'gps' ? 'GPS' : 'entered by hand'}, ${timeAgo(saved.time)}). Indoors the GPS rarely gets one: try near a window.`
                    : 'The GPS sleeps again. Indoors it rarely gets a fix: try near a window.'
            })
        }
    }, [failed]) // eslint-disable-line react-hooks/exhaustive-deps

    /** Turn live on or off. While a track records it stays on: the answer is a notification. Returns the new state. */
    const toggle = useCallback(async (): Promise<GpsLiveState> => {
        if (state === 'recording') {
            notify({
                tone: 'info',
                icon: 'track',
                title: 'A track is recording',
                text: 'The GPS stays awake while it records. Stop the track to let it sleep.'
            })
            return state
        }
        const on = state === 'off'
        setBusy(true)
        try {
            poll.setData(await api.location.live(on))
            return on ? 'waking' : 'off'
        } catch (e) {
            notify({ tone: 'error', icon: 'locate', title: 'Could not reach the GPS', text: (e as Error).message })
            return state
        } finally {
            setBusy(false)
        }
    }, [state, notify, poll])

    // `poll`: the whole location state, for the Overview card that shows it (one poll for both)
    return { state, busy, fix: gps?.fix ?? null, saved: data?.saved ?? null, toggle, poll }
}
