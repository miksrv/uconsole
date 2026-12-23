/**
 * Altitude colours of aircraft, as on a radar screen: orange low, green at 10 000 ft, blue and purple high.
 * Map paint (they must read on any basemap), also used for the dots in lists and legends. No MapLibre here:
 * pages that are not maps import this.
 */
const HUE_STOPS: [number, number][] = [
    [0, 20],
    [2000, 32],
    [4000, 43],
    [6000, 54],
    [8000, 72],
    [10000, 95],
    [12000, 140],
    [20000, 180],
    [30000, 230],
    [40000, 290],
    [45000, 320]
]

const hsl = (h: number, s: number, l: number): string => {
    const a = (s / 100) * Math.min(l / 100, 1 - l / 100)
    const f = (n: number) => {
        const k = (n + h / 30) % 12
        const c = l / 100 - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))
        return Math.round(c * 255)
            .toString(16)
            .padStart(2, '0')
    }
    return `#${f(0)}${f(8)}${f(4)}`
}

export const GROUND_COLOR = '#7d8590'
const UNKNOWN_ALT_COLOR = '#9a9a9a'
/** An aircraft not heard any more: its place on the map is a guess. */
export const LOST_COLOR = '#8b8f94'

/** The colour of an altitude in feet. */
export const altColor = (ft: number | null | undefined, ground = false): string => {
    if (ground) {
        return GROUND_COLOR
    }
    if (ft === null || ft === undefined) {
        return UNKNOWN_ALT_COLOR
    }
    let hue = HUE_STOPS[HUE_STOPS.length - 1][1]
    for (let i = 1; i < HUE_STOPS.length; i++) {
        const [a0, h0] = HUE_STOPS[i - 1]
        const [a1, h1] = HUE_STOPS[i]
        if (ft <= a1) {
            hue = ft <= a0 ? h0 : h0 + ((h1 - h0) * (ft - a0)) / (a1 - a0)
            break
        }
    }
    return hsl(hue, 85, 47)
}

/** Stops for the legend bar, low to high. */
export const ALT_LEGEND = [0, 4000, 8000, 10000, 20000, 30000, 40000]
