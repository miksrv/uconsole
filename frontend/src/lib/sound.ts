/**
 * The hub's sounds, made in the page, no file to load. They are the desktop widget's sounds sample for sample:
 * the same formulas, rate and level as `SOUNDS` in widget/uconsole-widget.py (change both together), and the
 * same choice of sound per event as `journal._sound`:
 *   message  two rising notes (a mesh message)
 *   mention  three rising notes (a reply to us or our name in a channel)
 *   notice   two falling notes (a lesser hazard, a strong one far away)
 *   warning  two beeps (a journal warning: a service failed, battery low, an aircraft emergency, GPS lost...)
 *   siren    the US emergency alert signal, 4 phrases, 21.5 s (a real NOAA alert, a hazard near the device); closing its notification stops it
 *
 * Browsers start audio only after the user touched the page once, so the context is created and
 * resumed on the first click or key press. Before that a message plays nothing (the notification
 * and the badges still tell). Several tabs of the hub in one browser play one chime per message:
 * the first tab to claim the message id in localStorage plays it.
 */

import { readPref, writePref, writePrefs } from './prefs'

const CLAIM_KEY = 'hub.mesh.sound'

let context: AudioContext | null = null

const audio = (): AudioContext | null => {
    if (!context) {
        const Context = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
        if (!Context) {
            return null
        }
        context = new Context()
    }
    return context
}

if (typeof window !== 'undefined') {
    const unlock = () => {
        const c = audio()
        if (c && c.state === 'suspended') {
            void c.resume()
        }
    }
    window.addEventListener('pointerdown', unlock, { capture: true, passive: true })
    window.addEventListener('keydown', unlock, { capture: true })
}

/** True for the first tab that asks about this message, false for the others. */
const claim = (id: number): boolean => {
    // private mode (nothing is read or kept): every tab plays
    if (Number(readPref(CLAIM_KEY) ?? 0) >= id) {
        return false
    }
    writePref(CLAIM_KEY, String(id))
    return true
}

const RATE = 22050
const LEVEL = 0.7

type SoundName = 'message' | 'mention' | 'notice' | 'warning' | 'siren'

/** Sine notes [frequency, start] that ring out, mixed. */
const notes = (list: [number, number][], length: number): Float32Array<ArrayBuffer> => {
    const out = new Float32Array(Math.floor((Math.max(...list.map(([, start]) => start)) + length) * RATE))
    const n = Math.floor(length * RATE)
    for (const [frequency, start] of list) {
        const first = Math.floor(start * RATE)
        for (let i = 0; i < n; i++) {
            const t = i / RATE
            out[first + i] += LEVEL * Math.min(1, t / 0.01) * Math.exp(-t * 11) * Math.sin(2 * Math.PI * frequency * t)
        }
    }
    return out
}

const beeps = (frequency: number, count: number, length: number, gap: number): Float32Array<ArrayBuffer> => {
    const n = Math.floor(length * RATE)
    const pause = Math.floor(gap * RATE)
    const out = new Float32Array((n + pause) * count)
    for (let k = 0; k < count; k++) {
        for (let i = 0; i < n; i++) {
            const edge = Math.min(1, i / 200, (n - i) / 200)
            out[k * (n + pause) + i] = LEVEL * edge * Math.sin((2 * Math.PI * frequency * i) / RATE)
        }
    }
    return out
}

/**
 * The US emergency alert attention signal (WEA / EAS, 47 CFR 10.520): 853 + 960 Hz together, a phrase of a 2 s tone
 * and two 1 s tones with 0.5 s between them; phrases 0.5 s apart. Both tones sit where the small speakers are loudest.
 */
const siren = (phrases: number): Float32Array<ArrayBuffer> => {
    const gap = Math.floor(0.5 * RATE)
    const tones = [2, 1, 1].map((seconds) => Math.floor(seconds * RATE))
    const phrase = tones.reduce((sum, n) => sum + n, 0) + gap * (tones.length - 1)
    const out = new Float32Array(phrase * phrases + gap * (phrases - 1))
    let at = 0
    for (let k = 0; k < phrases; k++) {
        tones.forEach((n, j) => {
            for (let i = 0; i < n; i++) {
                const edge = Math.min(1, i / 200, (n - i) / 200)
                out[at + i] = (LEVEL * edge * (Math.sin((2 * Math.PI * 853 * i) / RATE) + Math.sin((2 * Math.PI * 960 * i) / RATE))) / 2
            }
            at += n + (j < tones.length - 1 || k < phrases - 1 ? gap : 0)
        })
    }
    return out
}

const SOUNDS: Record<SoundName, () => Float32Array<ArrayBuffer>> = {
    message: () =>
        notes(
            [
                [880, 0],
                [1319, 0.11]
            ],
            0.4
        ),
    mention: () =>
        notes(
            [
                [784, 0],
                [1047, 0.11],
                [1319, 0.22]
            ],
            0.4
        ),
    notice: () =>
        notes(
            [
                [659, 0],
                [494, 0.2]
            ],
            0.62
        ),
    warning: () => beeps(740, 2, 0.22, 0.13),
    siren: () => siren(4)
}

const made = new Map<SoundName, AudioBuffer>()

/**
 * Plays a sound; returns what stops it (closing a siren's notification). The clock of a page nobody touched yet
 * stands still: what is started there would wait, and all of it would sound at the first click. So a sound is
 * started only if the page may play it now.
 */
const play = (name: SoundName): (() => void) => {
    const c = audio()
    if (!c) {
        return () => undefined
    }
    if (c.state === 'running') {
        return start(c, name)
    }
    const asked = Date.now()
    let stop: (() => void) | undefined
    let closed = false
    c.resume().then(
        () => {
            if (!closed && Date.now() - asked < 1000) {
                stop = start(c, name)
            }
        },
        () => undefined
    )
    return () => {
        closed = true
        stop?.()
    }
}

const start = (c: AudioContext, name: SoundName): (() => void) => {
    let buffer = made.get(name)
    if (!buffer) {
        const samples = SOUNDS[name]()
        // every sound peaks at the same level (overlapping notes and the siren's two tones add up)
        const scale = LEVEL / samples.reduce((peak, v) => Math.max(peak, Math.abs(v)), 0)
        for (let i = 0; i < samples.length; i++) {
            samples[i] = Math.max(-1, Math.min(1, samples[i] * scale))
        }
        buffer = c.createBuffer(1, samples.length, RATE)
        buffer.copyToChannel(samples, 0)
        made.set(name, buffer)
    }
    const source = c.createBufferSource()
    const gain = c.createGain()
    source.buffer = buffer
    source.connect(gain).connect(c.destination)
    source.start(c.currentTime + 0.02)
    let stopped = false
    return () => {
        if (stopped) {
            return
        }
        stopped = true
        try {
            gain.gain.setValueAtTime(gain.gain.value, c.currentTime)
            gain.gain.exponentialRampToValueAtTime(0.0001, c.currentTime + 0.15)
            source.stop(c.currentTime + 0.2)
        } catch {
            // it ended by itself
        }
    }
}

/** A mesh message: two rising notes; three for a reply to us or our name in a channel. */
export const playMessageSound = (id: number, mention = false): void => {
    if (claim(id)) {
        play(mention ? 'mention' : 'message')
    }
}

const EVENT_CLAIM_KEY = 'hub.hazard.sound'

/** True for the first tab that asks about this event (a hazard, a NOAA alert, a journal warning). */
const claimEvent = (id: string): boolean => {
    let told: string[] = []
    try {
        const saved: unknown = JSON.parse(readPref(EVENT_CLAIM_KEY) ?? '[]')
        told = Array.isArray(saved) ? (saved as string[]) : []
    } catch {
        // not a list: start again
    }
    if (told.includes(id)) {
        return false
    }
    // private mode (nothing is kept): every tab plays
    writePrefs(EVENT_CLAIM_KEY, [...told.slice(-40), id])
    return true
}

/** The sound of an event other than a mesh message, once per event across the tabs. Returns what stops it. */
export const playEventSound = (id: string, name: SoundName): (() => void) => (claimEvent(id) ? play(name) : () => undefined)
