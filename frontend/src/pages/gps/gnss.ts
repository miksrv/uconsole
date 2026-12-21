import { useEffect, useRef, useState } from 'react'

import { api, type GpsDebug, type GpsLine, type GpsSatellite } from '../../lib/api'

/** Satellite systems by gpsd's `gnssid`, with the letter used before the number (G7, R14) and a chart colour. */
export const SYSTEMS: Record<number, { name: string; letter: string; color: string }> = {
    0: { name: 'GPS', letter: 'G', color: 'var(--chart-1)' },
    6: { name: 'GLONASS', letter: 'R', color: 'var(--chart-3)' },
    2: { name: 'Galileo', letter: 'E', color: 'var(--chart-2)' },
    3: { name: 'BeiDou', letter: 'C', color: 'var(--chart-8)' },
    1: { name: 'SBAS', letter: 'S', color: 'var(--chart-4)' },
    5: { name: 'QZSS', letter: 'J', color: 'var(--chart-7)' },
    7: { name: 'NavIC', letter: 'I', color: 'var(--chart-5)' }
}
const OTHER = { name: 'Other', letter: '?', color: 'var(--chart-5)' }

export const systemOf = (sat: GpsSatellite) => SYSTEMS[sat.gnssid ?? -1] ?? OTHER

/** "G7", "R14": the system letter and the satellite's number in its own system. */
export const satName = (sat: GpsSatellite): string => `${systemOf(sat).letter}${sat.svid ?? sat.PRN}`

/** Satellites in a fixed order: by system (GPS first), then number. */
export const sortSatellites = (sats: GpsSatellite[]): GpsSatellite[] => {
    const order = Object.keys(SYSTEMS).map(Number)
    const rank = (s: GpsSatellite) => {
        const i = order.indexOf(s.gnssid ?? -1)
        return i < 0 ? order.length : i
    }
    return [...sats].sort((a, b) => rank(a) - rank(b) || (a.svid ?? a.PRN) - (b.svid ?? b.PRN))
}

/** The usual words for a dilution of precision, and a tone for them. */
export const dopWord = (value: number | undefined): { word: string; tone: 'green' | 'amber' | 'red' } | null => {
    if (value === undefined || value >= 99) {
        return null
    }
    if (value <= 1) return { word: 'ideal', tone: 'green' }
    if (value <= 2) return { word: 'excellent', tone: 'green' }
    if (value <= 5) return { word: 'good', tone: 'green' }
    if (value <= 10) return { word: 'moderate', tone: 'amber' }
    if (value <= 20) return { word: 'fair', tone: 'amber' }
    return { word: 'poor', tone: 'red' }
}

export const FIX_NAMES: Record<number, string> = { 0: 'Unknown', 1: 'No fix', 2: '2D fix', 3: '3D fix' }

const STREAM_KEEP = 400

/**
 * The GPS page's poll: once a second while the tab is visible. Each poll keeps the GPS awake on the hub
 * (like a map that follows the uConsole); the stream lines add up here, the hub sends only the new ones.
 */
export const useGpsDebug = () => {
    const [data, setData] = useState<GpsDebug>()
    const [lines, setLines] = useState<GpsLine[]>([])
    const [error, setError] = useState<string>()
    const seq = useRef(0)

    useEffect(() => {
        let gone = false
        let timer = 0
        const tick = async () => {
            if (document.visibilityState === 'visible') {
                try {
                    const answer = await api.gps.debug(seq.current)
                    if (gone) {
                        return
                    }
                    if (answer.seq < seq.current) {
                        // the hub restarted: its numbering starts again
                        setLines([])
                    } else if (answer.lines.length) {
                        setLines((previous) => [...previous, ...answer.lines].slice(-STREAM_KEEP))
                    }
                    seq.current = answer.seq
                    setData(answer)
                    setError(undefined)
                } catch (e) {
                    if (!gone) {
                        setError((e as Error).message)
                    }
                }
            }
            if (!gone) {
                timer = window.setTimeout(tick, 1000)
            }
        }
        void tick()
        return () => {
            gone = true
            window.clearTimeout(timer)
        }
    }, [])

    return { data, lines, error }
}

/** What each NMEA sentence carries, for the stream's table. */
export const SENTENCES: Record<string, string> = {
    GGA: 'fix: position, altitude, satellites used, HDOP',
    RMC: 'minimum: position, speed, course, date',
    GSA: 'satellites used and the DOPs',
    GSV: 'satellites in view: elevation, azimuth, signal',
    VTG: 'course and speed over ground',
    GLL: 'position',
    ZDA: 'date and time (UTC)',
    TXT: 'text from the receiver',
    GST: 'position error estimates',
    GNS: 'fix data for several systems'
}
