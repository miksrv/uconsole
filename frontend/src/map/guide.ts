/** Where one is on a route: the nearest spot of its line, how far off it, how much is left. Plain geometry. */
import { distance, type LngLat } from './geo'

export interface Line {
    coords: LngLat[]
    /** metres from the start to each point */
    at: number[]
    length: number
}

export interface Spot {
    /** the spot lies between the points `index` and `index + 1` */
    index: number
    point: LngLat
    /** metres from the start, along the line */
    along: number
    /** metres from the line */
    off: number
}

export const measured = (coords: LngLat[]): Line => {
    const at = [0]
    for (let i = 1; i < coords.length; i++) {
        at.push(at[i - 1] + distance(coords[i - 1], coords[i]))
    }
    return { coords, at, length: at[at.length - 1] }
}

/** Looked at first after a known spot: the line may cross itself or come back along the same street. */
const BEHIND = 300
const AHEAD = 3000
const NEAR_ENOUGH = 100

/**
 * The spot for a position. `last`: metres along the line at the previous position. Of two legs side by side the one
 * that goes on from there is taken, going back costs more than going on; far from both the whole line is searched.
 */
export const spotOn = (line: Line, [lon, lat]: LngLat, last?: number): Spot | undefined => {
    const ky = 111195
    const kx = ky * Math.cos((lat * Math.PI) / 180)
    // a round trip: its end lies beside its start, the way there must not be taken for the way back
    const loop = distance(line.coords[0], line.coords[line.coords.length - 1]) < NEAR_ENOUGH
    const search = (from: number, to: number, cost: (off: number, along: number) => number): Spot | undefined => {
        let best: Spot | undefined
        let least = Infinity
        for (let i = 0; i < line.coords.length - 1; i++) {
            if (line.at[i + 1] < from || line.at[i] > to) {
                continue
            }
            const [a, b] = [line.coords[i], line.coords[i + 1]]
            const [ax, ay] = [(a[0] - lon) * kx, (a[1] - lat) * ky]
            const [dx, dy] = [(b[0] - a[0]) * kx, (b[1] - a[1]) * ky]
            const size = dx * dx + dy * dy
            const t = size ? Math.min(1, Math.max(0, -(ax * dx + ay * dy) / size)) : 0
            const off = Math.hypot(ax + t * dx, ay + t * dy)
            const along = line.at[i] + t * (line.at[i + 1] - line.at[i])
            const price = cost(off, along)
            if (price < least) {
                least = price
                best = { index: i, point: [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])], along, off }
            }
        }
        return best
    }
    if (last !== undefined) {
        const near = search(last - BEHIND, last + (loop ? Math.min(AHEAD, line.length / 2) : AHEAD), (off, along) => off + (along < last ? 0.2 * (last - along) : 0.02 * (along - last)))
        if (near && near.off <= NEAR_ENOUGH) {
            return near
        }
    }
    if (loop && last === undefined) {
        const early = search(-1, line.length / 2, (off) => off)
        if (early && early.off <= NEAR_ENOUGH) {
            return early
        }
    }
    // of equal spots the first
    return search(-1, Infinity, (off, along) => off + (along / (line.length || 1)) * 5)
}
