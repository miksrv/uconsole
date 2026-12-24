import type { SondePhase, SondeSite } from '../../lib/api'
import type { BadgeTone } from '../../components/ui'
import { formatKm } from '../../lib/format'
import { formatBearing as bearingText } from '../../map/geo'

/** A sonde heard within this many seconds is a fresh row */
export const FRESH_SECONDS = 120

/** A height: metres near the ground, kilometres above */
export const formatHeight = (m: number | null | undefined): string =>
    m === null || m === undefined ? '—' : m < 2000 ? `${Math.round(m).toLocaleString()} m` : `${(m / 1000).toFixed(1)} km`

/** Up or down, m/s: "↑ 5.2 m/s" */
export const formatClimb = (ms: number | null | undefined): string =>
    ms === null || ms === undefined ? '—' : `${ms >= 0 ? '↑' : '↓'} ${Math.abs(ms).toFixed(1)} m/s`

export const formatSpeed = (ms: number | null | undefined): string => (ms === null || ms === undefined ? '—' : `${ms.toFixed(1)} m/s`)

export const formatDistance = (m: number | null | undefined): string => (m === null || m === undefined ? '—' : formatKm(m / 1000))

/** A direction: "047° NE" */
export const formatBearing = (degrees: number | null | undefined): string => (degrees === null || degrees === undefined ? '—' : bearingText(degrees))

export const PHASE: Record<SondePhase, { label: string; tone: BadgeTone }> = {
    ascent: { label: 'Rising', tone: 'blue' },
    descent: { label: 'Falling', tone: 'amber' },
    lost: { label: 'Not heard', tone: 'gray' }
}

/** The place's own name of a launch site: "Oakland" of "Oakland, Metro Oakland International Airport (United States)" */
export const siteName = (site: Pick<SondeSite, 'name'>): string => site.name.split(/[,(]/)[0].trim() || site.name

/** Launch hours of a site in the browser's time: the balloon leaves about an hour before the nominal hour */
export const launchTimes = (hours: number[]): string =>
    hours
        .map((hour) => {
            const at = new Date()
            at.setUTCHours(hour, 0, 0, 0)
            at.setTime(at.getTime() - 3600_000)
            return at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        })
        .join(', ')

/** A flight's own page: everything about it */
export const flightHref = (id: number): string => `#/sondes/flight/${id}`

/** Go to a flight's page, from anywhere in the app */
export const openFlight = (id: number): void => {
    window.location.hash = flightHref(id)
}

/** A flight alone on the section's map, among the launch sites and the other flights */
export const flightMapHref = (id: number): string => `#/sondes/map/${id}`
