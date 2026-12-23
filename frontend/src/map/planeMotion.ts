/**
 * Where an aircraft is between two reports: dead reckoning from its last position, course, speed and turn.
 *
 * The list comes every 2 to 3 s, so drawn as reported the icons jump. Here each one flies on from its last fix,
 * and when the next fix says otherwise the difference melts away in about a second instead of a jump. No map
 * library here. What is drawn is an estimate: figures and stored tracks stay as reported.
 */
import { distance, type LngLat } from './geo'

export interface MovingPlane {
    hex: string
    lat: number
    lon: number
    ground: boolean
    /** course over the ground, degrees */
    heading: number | null
    /** knots */
    gs: number | null
    /** when the position was heard, seconds of the uConsole's clock */
    posAt: number | null
}

export interface PlanePose {
    at: LngLat
    heading: number | null
    /** no position for a while: where it is drawn is only a guess */
    lost?: boolean
}

const KNOT = 0.514444
const M_PER_DEG = 111195
/** It flies on until the hub drops it from the list, a minute after its last position (and a little for a slow link). */
const AIR_SECONDS = 75
/** No position for this long: lost, drawn gray. Shorter gaps are usual with a weak signal. */
const LOST_SECONDS = 15
const GROUND_SECONDS = 4
/** A turn is carried on for this long, then the flight is straight. */
const TURN_SECONDS = 6
const MAX_TURN = 4
/** How fast the difference between the guess and the next report melts away. */
const EASE_SECONDS = 1.2
/** Farther off than this is not a correction: draw it where it is. */
const JUMP_M = 3000

const rad = (deg: number) => (deg * Math.PI) / 180
/** An angle as -180..180. */
const wrap = (deg: number) => ((((deg + 180) % 360) + 360) % 360) - 180

interface Track {
    plane: MovingPlane
    posAt: number
    /** degrees a second, right is positive */
    turn: number
    /** what was drawn minus the new guess when the last report came (lon, lat, heading), and when that was */
    off: [number, number, number]
    since: number
}

const nowSeconds = () => performance.now() / 1000

export class PlaneMotion {
    private tracks = new Map<string, Track>()
    /**
     * This page's clock minus the uConsole's. A phone's clock may be minutes off, so it is measured: the least
     * delay seen between "heard" and "here".
     */
    private offset = Infinity

    feed(planes: MovingPlane[], now = nowSeconds()): void {
        // as drawn until now, before the clocks are compared again
        const drawn = new Map(planes.map((p) => [p.hex, this.at(p.hex, now)]))
        for (const p of planes) {
            if (p.posAt !== null) {
                this.offset = Math.min(this.offset, now - p.posAt)
            }
        }
        const next = new Map<string, Track>()
        for (const plane of planes) {
            const old = this.tracks.get(plane.hex)
            const same = old && old.plane.lat === plane.lat && old.plane.lon === plane.lon
            const track: Track = {
                plane,
                posAt: same ? old.posAt : (plane.posAt ?? now - (Number.isFinite(this.offset) ? this.offset : 0)),
                turn: 0,
                off: [0, 0, 0],
                since: now
            }
            if (same) {
                track.turn = old.turn
            } else if (old && old.plane.heading !== null && plane.heading !== null && !plane.ground) {
                const seconds = track.posAt - old.posAt
                if (seconds > 0.5 && seconds < 10) {
                    track.turn = Math.max(-MAX_TURN, Math.min(MAX_TURN, wrap(plane.heading - old.plane.heading) / seconds))
                }
            }
            const was = drawn.get(plane.hex)
            if (was) {
                const guess = this.guess(track, now)
                if (distance(was.at, guess.at) < JUMP_M) {
                    track.off = [
                        was.at[0] - guess.at[0],
                        was.at[1] - guess.at[1],
                        was.heading !== null && guess.heading !== null ? wrap(was.heading - guess.heading) : 0
                    ]
                }
            }
            next.set(plane.hex, track)
        }
        this.tracks = next
    }

    /** Where to draw it at `now` (seconds of performance.now()). */
    at(hex: string, now = nowSeconds()): PlanePose | undefined {
        const track = this.tracks.get(hex)
        if (!track) {
            return undefined
        }
        const { at, heading } = this.guess(track, now)
        const left = Math.exp(-Math.max(0, now - track.since) / EASE_SECONDS)
        const [lon, lat, turn] = track.off
        return {
            at: [at[0] + lon * left, at[1] + lat * left],
            heading: heading === null ? null : (heading + turn * left + 360) % 360,
            lost: Number.isFinite(this.offset) && now - track.posAt - this.offset > LOST_SECONDS
        }
    }

    private guess({ plane, posAt, turn }: Track, now: number): PlanePose {
        const { lat, lon, heading, gs, ground } = plane
        if (heading === null || !gs) {
            return { at: [lon, lat], heading }
        }
        const offset = Number.isFinite(this.offset) ? this.offset : 0
        const age = Math.max(0, Math.min(ground ? GROUND_SECONDS : AIR_SECONDS, now - posAt - offset))
        const speed = gs * KNOT
        // the chord of the arc flown while turning, then straight on
        const turning = Math.min(age, TURN_SECONDS)
        const turned = turn * turning
        const half = rad(turned / 2)
        const chord = speed * turning * (Math.abs(half) < 1e-6 ? 1 : Math.sin(half) / half)
        const straight = speed * (age - turning)
        const [a, b] = [rad(heading + turned / 2), rad(heading + turned)]
        const north = chord * Math.cos(a) + straight * Math.cos(b)
        const east = chord * Math.sin(a) + straight * Math.sin(b)
        return {
            at: [lon + east / (M_PER_DEG * Math.max(0.01, Math.cos(rad(lat)))), lat + north / M_PER_DEG],
            heading: heading + turned
        }
    }
}
