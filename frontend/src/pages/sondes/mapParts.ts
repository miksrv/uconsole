import type { SondeFlightDetail, SondeForecast } from '../../lib/api'
import { clockTime } from '../../lib/format'
import type { LngLat } from '../../map/geo'
import type { SondeMark } from '../../map/sondeLayers'
import { formatHeight } from './util'

/** The frames of a flight as a line on a map */
export const flightPath = (flight: SondeFlightDetail): LngLat[] => {
    const { lat, lon } = flight.series
    const path: LngLat[] = []
    for (let i = 0; i < lat.length; i++) {
        if (lat[i] !== null && lon[i] !== null) {
            path.push([lon[i] as number, lat[i] as number])
        }
    }
    return path
}

/** "lands 16:42" for a flight still heard, "landed about 16:42" for one that is not */
export const landingLabel = (forecast: SondeForecast, heard: boolean): string =>
    `${heard && forecast.time > Date.now() / 1000 ? 'lands' : 'landed about'} ${clockTime(forecast.time)}`

/** The points of a flight: where it was first heard, its highest point, where it comes down */
export const flightMarks = (flight: SondeFlightDetail, path: LngLat[]): SondeMark[] => {
    const marks: SondeMark[] = []
    if (path.length) {
        marks.push({ at: path[0], kind: 'first', label: flight.site ? '' : 'first heard' })
    }
    const { alt, lat, lon } = flight.series
    // the burst: the highest point, when the sonde was heard falling after it
    const last = alt[alt.length - 1]
    if (flight.maxAlt !== null && last !== null && flight.maxAlt - last > 300) {
        let top = 0
        for (let i = 1; i < alt.length; i++) {
            if ((alt[i] ?? -1) > (alt[top] ?? -1)) top = i
        }
        if (lat[top] !== null && lon[top] !== null) {
            // the top itself not heard: the mark is the highest frame, the height the one worked out
            const label = flight.burst && !flight.burst.heard ? `burst about ${formatHeight(flight.burst.alt)}` : `burst ${formatHeight(flight.maxAlt)}`
            marks.push({ at: [lon[top] as number, lat[top] as number], kind: 'burst', label })
        }
    }
    if (flight.forecast && path.length) {
        marks.push({
            at: [flight.forecast.lon, flight.forecast.lat],
            kind: 'landing',
            label: landingLabel(flight.forecast, flight.phase !== 'lost'),
            from: path[path.length - 1]
        })
    }
    return marks
}
