import { useCallback, useState } from 'react'

import { useNotify } from '../components/ui'
import { api, type LocationState, type StationLocation } from './api'
import { timeAgo } from './format'

/**
 * "Where am I": asks the hub, which wakes the GPS for up to 90 s. The button shows it is busy meanwhile;
 * the answer comes as a notification: a fresh GPS position, or the last known one when the sky gave none.
 */
export const useLocate = (onDone?: (state: LocationState, position: StationLocation | null) => void) => {
    const notify = useNotify()
    const [busy, setBusy] = useState(false)
    const locate = useCallback(async (): Promise<StationLocation | null> => {
        setBusy(true)
        try {
            const answer = await api.location.request()
            const p = answer.position
            if (answer.precise && p) {
                notify({
                    tone: 'ok',
                    icon: 'locate',
                    title: 'Position from the GPS',
                    text: `${p.lat.toFixed(5)}, ${p.lon.toFixed(5)}${p.accuracy ? ` · ±${Math.round(p.accuracy)} m` : ''}`
                })
            } else if (p) {
                notify({
                    tone: 'info',
                    icon: 'locate',
                    title: 'No GPS fix in 90 seconds',
                    text: `Showing the last known position (${p.source === 'gps' ? 'GPS' : 'entered by hand'}, ${timeAgo(p.time)}). Indoors the GPS rarely gets one: try near a window.`
                })
            } else {
                notify({ tone: 'error', icon: 'locate', title: 'No position yet', text: 'The GPS got no fix and none was entered by hand.' })
            }
            onDone?.(answer, p)
            return p
        } catch (e) {
            notify({ tone: 'error', icon: 'locate', title: 'Could not ask the GPS', text: (e as Error).message })
            return null
        } finally {
            setBusy(false)
        }
    }, [notify, onDone])
    return { busy, locate }
}
