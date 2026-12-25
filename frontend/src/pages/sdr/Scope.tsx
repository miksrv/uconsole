import React, { useEffect, useMemo, useRef } from 'react'

import { Icon } from '../../components/Icon'
import { mhz } from '../../lib/format'
import { BANDS, type Receiver, type Row, type SdrState } from './receiver'

const ROWS = 400 // waterfall history, 20 rows a second
const ROW_MS = 50
const MARK_LANES = 3
export const MAX_ZOOM = 16
const RANGE_DB = 70 // from the noise floor to the brightest colour

/**
 * Waterfall colours, weakest to strongest. Like the paint on the map this is data, not interface:
 * the scope is dark in both themes and the scale has to stay the same on any screen (DESIGN.md, 2).
 */
const PALETTE: Array<[number, number, number]> = [
    [10, 12, 28],
    [22, 32, 90],
    [20, 84, 150],
    [24, 150, 150],
    [120, 190, 90],
    [235, 205, 70],
    [240, 120, 50],
    [250, 240, 235]
]

const COLORS = (() => {
    const table = new Uint32Array(256)
    const view = new DataView(table.buffer)
    for (let i = 0; i < 256; i++) {
        const at = (i / 255) * (PALETTE.length - 1)
        const a = PALETTE[Math.floor(at)]
        const b = PALETTE[Math.min(Math.floor(at) + 1, PALETTE.length - 1)]
        const t = at - Math.floor(at)
        const mix = (k: number) => Math.round(a[k] + (b[k] - a[k]) * t)
        // RGBA bytes in memory order
        view.setUint32(i * 4, (mix(0) << 24) | (mix(1) << 16) | (mix(2) << 8) | 255)
    }
    return table
})()

// The spectrum is painted on every screen frame: the style is read once a second, not five times a frame.
// A theme change shows within that second.
const tokens = new Map<string, string>()
let tokensRead = 0
const token = (name: string, element: Element): string => {
    const now = performance.now()
    if (now - tokensRead > 1000) {
        tokens.clear()
        tokensRead = now
    }
    let value = tokens.get(name)
    if (value === undefined) {
        value = getComputedStyle(element).getPropertyValue(name).trim()
        tokens.set(name, value)
    }
    return value
}

/** Frequencies for the axis: round numbers, about one per 110 px. */
const ticks = (center: number, rate: number, width: number): number[] => {
    const rough = rate / Math.max(width / 110, 2)
    const power = 10 ** Math.floor(Math.log10(rough))
    const step = [1, 2, 5, 10].map((m) => m * power).find((s) => s >= rough) ?? 10 * power
    const result: number[] = []
    for (let f = Math.ceil((center - rate / 2) / step) * step; f <= center + rate / 2; f += step) {
        result.push(f)
    }
    return result
}

/** A bookmark shown over the spectrum. */
export interface ScopeMark {
    key: string
    name: string
    freq: number
    own: boolean
    onPick: () => void
}

interface Props {
    receiver: Receiver
    state: SdrState
    /** Hz to snap a click to */
    snap: number
    /** Hz per wheel notch */
    step: number
    /** Bookmarks: the ones inside the span get a flag over the spectrum */
    marks: ScopeMark[]
    /** 1 shows the whole span, 2 half of it, and so on */
    zoom: number
    onZoom: (zoom: number) => void
    /** Right click: what is at this frequency */
    onIdentify: (hz: number) => void
    /** Floats over the scope (the hint while the browser holds the sound) */
    children?: React.ReactNode
}

/**
 * The spectrum (now) over the waterfall (the last 20 seconds). A click or a drag tunes, the wheel steps,
 * a right click asks what is there.
 * Rows are drawn straight to the canvases, not through React. They arrive 20 times a second and in
 * bursts over Wi-Fi, so they wait in a short queue and the picture is painted on every screen frame:
 * the waterfall slides by a part of a row at a time and the spectrum line eases to its new shape.
 */
export const Scope: React.FC<Props> = ({ receiver, state, snap, step, marks, zoom, onZoom, onIdentify, children }) => {
    const box = useRef<HTMLDivElement>(null)
    const spectrum = useRef<HTMLCanvasElement>(null)
    const waterfall = useRef<HTMLCanvasElement>(null)
    const cursor = useRef<HTMLDivElement>(null)
    const latest = useRef(state)
    latest.current = state
    // a new run of the receiver counts `seq` from 0 again: the old picture may be of another band
    const restarted = useRef(false)
    useEffect(() => {
        if (!state.off) {
            restarted.current = true
        }
    }, [state.off])
    const [width, setWidth] = React.useState(900)

    // The view: the part of the span on the screen. It follows the tuned frequency when that leaves it.
    const [wanted, setWanted] = React.useState(state.freq)
    const viewSpan = state.rate / zoom
    const room = (state.rate - viewSpan) / 2
    const viewCenter = Math.min(Math.max(wanted, state.center - room), state.center + room)
    const viewStart = viewCenter - viewSpan / 2
    const view = useRef({ from: 0, part: 1 }) // as parts of the span, for the painter
    view.current = { from: (viewStart - (state.center - state.rate / 2)) / state.rate, part: 1 / zoom }
    useEffect(() => {
        setWanted((now) => (Math.abs(state.freq - now) > (state.rate / zoom) * 0.42 ? state.freq : now))
    }, [state.freq, state.rate, state.center, zoom])
    const zoomTo = (next: number) => {
        setWanted(state.freq) // zoom around what is listened to
        onZoom(Math.min(Math.max(next, 1), MAX_ZOOM))
    }
    /** Left / right: move the view inside the span while it can, then the span itself. */
    const pan = (direction: number) => {
        const next = viewCenter + (direction * viewSpan) / 2
        if (zoom > 1 && Math.abs(next - state.center) <= room + 1) {
            setWanted(next)
        } else {
            setWanted(next + (direction * state.rate) / 2)
            receiver.send({ center: state.center + (direction * state.rate) / 2 })
        }
    }

    useEffect(() => {
        const element = box.current
        if (!element) {
            return
        }
        const observer = new ResizeObserver(() => setWidth(element.clientWidth))
        observer.observe(element)
        return () => observer.disconnect()
    }, [])

    useEffect(() => {
        const fall = waterfall.current
        const line = spectrum.current
        if (!fall || !line) {
            return
        }
        const bins = latest.current.bins
        fall.width = bins
        fall.height = ROWS
        // The history is a ring in a canvas off the screen: a new row replaces the oldest one, and the
        // visible canvas is painted from its two halves. (Scrolling a canvas by drawing it onto itself
        // leaves stale strips in Chromium.)
        const store = document.createElement('canvas')
        store.width = bins
        store.height = ROWS
        const scratch = document.createElement('canvas')
        scratch.width = bins
        scratch.height = ROWS
        const fallContext = fall.getContext('2d', { alpha: false })
        const storeContext = store.getContext('2d', { alpha: false })
        const scratchContext = scratch.getContext('2d', { alpha: false })
        const lineContext = line.getContext('2d')
        if (!fallContext || !lineContext || !storeContext || !scratchContext) {
            return
        }
        storeContext.fillStyle = `rgb(${PALETTE[0].join(',')})`
        storeContext.fillRect(0, 0, bins, ROWS)
        let head = 0 // the store row that holds the newest line
        const image = storeContext.createImageData(bins, 1)
        const pixels = new Uint32Array(image.data.buffer)
        const target = new Float32Array(bins) // the spectrum the line is moving to
        const drawn = new Float32Array(bins)
        const counts = new Uint32Array(256)
        let floor: number | undefined // waterfall bytes: follows the noise level slowly
        let shown = { seq: -1, center: 0, rate: 0 }
        const queue: Array<{ row: Row; center: number; rate: number; dbStep: number }> = []
        let slide = 0 // how far the picture has moved towards the next row, in rows
        let last = performance.now()
        let frame = 0
        let still = false // nothing moved since the last paint
        let lineSpan = RANGE_DB / latest.current.dbStep // height of the spectrum scale, in waterfall bytes

        const write = (item: (typeof queue)[number]) => {
            const { row } = item
            if (restarted.current) {
                restarted.current = false
                shown = { seq: -1, center: 0, rate: 0 }
            }
            if (row.seq !== shown.seq) {
                // the span moved: slide the history with it, or start again when its width changed
                if (shown.rate === item.rate && shown.seq >= 0) {
                    const dx = Math.round(((shown.center - item.center) / item.rate) * bins)
                    scratchContext.drawImage(store, 0, 0)
                    storeContext.fillRect(0, 0, bins, ROWS)
                    storeContext.drawImage(scratch, dx, 0)
                } else {
                    storeContext.fillRect(0, 0, bins, ROWS)
                }
                shown = { seq: row.seq, center: item.center, rate: item.rate }
                target.set(row.bins)
                drawn.set(row.bins)
                floor = undefined
            }
            // noise floor: the level a quarter of the bins are below
            counts.fill(0)
            for (let i = 0; i < bins; i++) {
                counts[row.bins[i]]++
            }
            let below = 0
            let quarter = 0
            while (quarter < 255 && below + counts[quarter] < bins / 4) {
                below += counts[quarter++]
            }
            floor = floor === undefined ? quarter : floor + (quarter - floor) * 0.05
            const low = floor - 6 / item.dbStep
            const scale = 255 / (RANGE_DB / item.dbStep)
            for (let i = 0; i < bins; i++) {
                const value = row.bins[i]
                target[i] += (value - target[i]) * 0.5
                const index = (value - low) * scale
                pixels[i] = COLORS[index < 0 ? 0 : index > 255 ? 255 : index | 0]
            }
            head = (head + ROWS - 1) % ROWS
            storeContext.putImageData(image, 0, head)
        }

        const paint = (ease: number) => {
            // waterfall: newest on top, pushed down by the part of a row already slid in
            const y = Math.min(slide, 1)
            const sx = view.current.from * bins
            const sw = view.current.part * bins
            fallContext.drawImage(store, sx, head, sw, ROWS - head, 0, y, bins, ROWS - head)
            if (head > 0) {
                fallContext.drawImage(store, sx, 0, sw, head, 0, y + ROWS - head, bins, head)
            }
            if (y > 0) {
                fallContext.drawImage(store, sx, head, sw, 1, 0, 0, bins, y) // the strip above it: the newest row again
            }
            // spectrum
            const ratio = window.devicePixelRatio || 1
            const w = Math.round(line.clientWidth * ratio)
            const h = Math.round(line.clientHeight * ratio)
            if (line.width !== w || line.height !== h) {
                line.width = w
                line.height = h
            }
            const low = floor ?? 0
            // the scale of the line: from just under the noise to a little over the strongest signal in view,
            // at least 30 dB, so a quiet band is not a flat line at the bottom
            let strongest = 0
            for (let i = Math.max(Math.floor(sx), 0); i < Math.min(Math.ceil(sx + sw), bins); i++) {
                strongest = Math.max(strongest, target[i])
            }
            const wantedSpan = Math.max(strongest - low + 8 / latest.current.dbStep, 30 / latest.current.dbStep)
            lineSpan += (wantedSpan - lineSpan) * Math.min(ease, 0.1)
            const span = lineSpan
            const at = (value: number) => h - 2 - ((value - low + 10) / (span + 10)) * (h - 6)
            lineContext.clearRect(0, 0, w, h)
            // level lines every 10 or 20 dB, labelled on the right
            const { dbFloor, dbStep } = latest.current
            const bottom = dbFloor + (low - 10) * dbStep
            lineContext.font = `${10.5 * ratio}px ${token('--mono', line)}`
            lineContext.textAlign = 'right'
            lineContext.textBaseline = 'bottom'
            lineContext.fillStyle = token('--text-dim', line)
            lineContext.strokeStyle = token('--border-strong', line)
            lineContext.lineWidth = 1
            const every = span * dbStep > 50 ? 20 : 10
            for (let db = Math.ceil(bottom / every) * every; db < bottom + (span + 10) * dbStep; db += every) {
                const yLine = Math.round(at((db - dbFloor) / dbStep)) + 0.5
                if (yLine < 14 * ratio) {
                    continue
                }
                lineContext.beginPath()
                lineContext.moveTo(0, yLine)
                lineContext.lineTo(w, yLine)
                lineContext.stroke()
                lineContext.fillText(`${db} dB`, w - 4 * ratio, yLine - 1)
            }
            const first = Math.max(Math.floor(sx) - 1, 0)
            const end = Math.min(Math.ceil(sx + sw) + 1, bins)
            const xOf = (i: number) => ((i + 0.5 - sx) / sw) * w
            for (let i = 0; i < bins; i++) {
                drawn[i] += (target[i] - drawn[i]) * ease
            }
            lineContext.beginPath()
            lineContext.moveTo(xOf(first), h)
            for (let i = first; i < end; i++) {
                lineContext.lineTo(xOf(i), at(drawn[i]))
            }
            lineContext.lineTo(xOf(end - 1), h)
            lineContext.closePath()
            lineContext.fillStyle = token('--sky-bg', line)
            lineContext.fill()
            lineContext.beginPath()
            for (let i = first; i < end; i++) {
                if (i === first) {
                    lineContext.moveTo(xOf(i), at(drawn[i]))
                } else {
                    lineContext.lineTo(xOf(i), at(drawn[i]))
                }
            }
            lineContext.strokeStyle = token('--sky', line)
            lineContext.lineWidth = ratio
            lineContext.stroke()
        }

        const tick = (now: number) => {
            frame = requestAnimationFrame(tick)
            const dt = Math.min(now - last, 250)
            last = now
            if (queue.length > 12) {
                // far behind (the tab was hidden, the network stalled): catch up at once
                while (queue.length > 2) {
                    write(queue.shift()!)
                }
            }
            if (!queue.length && slide >= 1) {
                if (!still) {
                    paint(1)
                    still = true
                }
                return // waiting for a row: the picture rests
            }
            still = false
            // a little faster while rows wait, so the delay stays near two rows
            slide += (dt / ROW_MS) * (queue.length > 3 ? 1.4 : queue.length > 2 ? 1.1 : queue.length ? 1 : 0.9)
            while (slide >= 1 && queue.length) {
                write(queue.shift()!)
                slide -= 1
            }
            paint(1 - Math.exp(-dt / 70))
        }
        frame = requestAnimationFrame(tick)

        const stop = receiver.onRow((row) => {
            const now = latest.current
            if (row.seq === now.seq && row.bins.length === bins) {
                // a row from before the span moved is dropped; the rest remember where they were heard
                if (queue.length >= ROWS) {
                    // nobody paints in a hidden tab: keep no more than the waterfall shows
                    queue.shift()
                }
                queue.push({ row, center: now.center, rate: now.rate, dbStep: now.dbStep })
            }
        })
        return () => {
            stop()
            cancelAnimationFrame(frame)
        }
    }, [receiver, state.bins])

    // pointer: where on the span, snapped to the channel grid
    const frequencyAt = (clientX: number, grid: number): number => {
        const rect = box.current!.getBoundingClientRect()
        const part = Math.min(Math.max((clientX - rect.left) / rect.width, 0), 1)
        const now = latest.current
        const shown = view.current
        return Math.round((now.center + (shown.from + part * shown.part - 0.5) * now.rate) / grid) * grid
    }
    const dragging = useRef(false)
    // what this press asked for last: the state answers later, the pointer moves meanwhile
    const sent = useRef<number | undefined>(undefined)
    const tune = (clientX: number) => {
        const freq = frequencyAt(clientX, snap)
        if (freq !== latest.current.freq && freq !== sent.current) {
            sent.current = freq
            receiver.send({ tune: freq })
        }
    }
    // the frequency under the pointer, written straight to the element: it follows every move
    const point = (e: React.PointerEvent) => {
        const label = cursor.current
        if (!label || e.pointerType === 'touch') {
            return
        }
        const rect = box.current!.getBoundingClientRect()
        const x = e.clientX - rect.left
        label.textContent = mhz(frequencyAt(e.clientX, snap), snap < 1000 ? 4 : 3)
        label.style.left = `${Math.min(Math.max(x, 34), rect.width - 34)}px`
        label.hidden = false
    }

    const zoomRef = useRef((_factor: number) => {})
    zoomRef.current = (factor) => zoomTo(zoom * factor)
    useEffect(() => {
        const element = box.current
        if (!element) {
            return
        }
        // not passive: the page must not scroll while the wheel tunes
        const onWheel = (e: WheelEvent) => {
            e.preventDefault()
            if (e.shiftKey || e.ctrlKey) {
                zoomRef.current(e.deltaY < 0 || e.deltaX < 0 ? 2 : 0.5) // Shift turns the wheel sideways in some browsers
            } else {
                receiver.send({ tune: latest.current.freq + (e.deltaY < 0 ? step : -step) })
            }
        }
        element.addEventListener('wheel', onWheel, { passive: false })
        return () => element.removeEventListener('wheel', onWheel)
    }, [receiver, step])

    // bands that show in the view, cut to it
    const plan = BANDS.filter((b) => b.to > viewStart && b.from < viewStart + viewSpan).map((b) => ({
        name: b.name,
        band: b,
        from: Math.max((b.from - viewStart) / viewSpan, 0),
        to: Math.min((b.to - viewStart) / viewSpan, 1)
    }))
    const part = (hz: number) => (hz - viewStart) / viewSpan
    const left = (hz: number) => `${part(hz) * 100}%`
    const passband =
        state.mode === 'usb' ? [100, 100 + state.bw] : state.mode === 'lsb' ? [-100 - state.bw, -100] : [-state.bw / 2, state.bw / 2]

    // flags of the bookmarks in the span; neighbours that would overlap go one line lower
    const flags = useMemo(() => {
        const ends: number[] = new Array(MARK_LANES).fill(-Infinity)
        return marks
            .filter((m) => Math.abs(m.freq - viewCenter) < viewSpan / 2)
            .sort((a, b) => a.freq - b.freq)
            .map((m) => {
                const x = part(m.freq) * width
                const size = Math.min(m.name.length, 16) * 6.6 + 14
                let lane = ends.findIndex((end) => end <= x)
                if (lane < 0) {
                    lane = ends.indexOf(Math.min(...ends))
                }
                ends[lane] = x + size
                return { ...m, lane }
            })
    }, [marks, viewCenter, viewSpan, width]) // eslint-disable-line react-hooks/exhaustive-deps

    return (
        <div className='sdr-scope dark-scope'>
            <div
                ref={box}
                className='sdr-view'
                onPointerDown={(e) => {
                    if (e.button !== 0) {
                        return // the right button asks what is there, it does not tune
                    }
                    dragging.current = true
                    sent.current = undefined
                    e.currentTarget.setPointerCapture(e.pointerId)
                    tune(e.clientX)
                }}
                onPointerMove={(e) => {
                    point(e)
                    if (dragging.current) {
                        tune(e.clientX)
                    }
                }}
                onPointerLeave={() => cursor.current && (cursor.current.hidden = true)}
                onPointerUp={() => (dragging.current = false)}
                onPointerCancel={() => (dragging.current = false)}
                onContextMenu={(e) => {
                    e.preventDefault()
                    onIdentify(frequencyAt(e.clientX, 100))
                }}
            >
                <canvas
                    ref={spectrum}
                    className='sdr-spectrum'
                />
                <div className='sdr-axis'>
                    {ticks(viewCenter, viewSpan, width).map((f) => (
                        <span
                            key={f}
                            style={{ left: left(f) }}
                        >
                            {mhz(f, viewSpan < 100000 ? 4 : viewSpan < 500000 ? 3 : 2)}
                        </span>
                    ))}
                </div>
                <div className='sdr-plan'>
                    {plan.map((b) => (
                        <span
                            key={b.name}
                            style={{ left: `${b.from * 100}%`, width: `${(b.to - b.from) * 100}%` }}
                            title={`${b.name}: ${mhz(b.band.from, 3)} to ${mhz(b.band.to, 3)} MHz`}
                        >
                            {b.name}
                        </span>
                    ))}
                </div>
                <canvas
                    ref={waterfall}
                    className='sdr-waterfall'
                />
                <div
                    className='sdr-band'
                    style={{ left: left(state.freq + passband[0]), width: `${((passband[1] - passband[0]) / viewSpan) * 100}%` }}
                />
                <div
                    className='sdr-tuned'
                    style={{ left: left(state.freq) }}
                />
                {flags.map((m) => (
                    <button
                        key={m.key}
                        type='button'
                        className={`sdr-flag${m.own ? ' own' : ''}${m.freq === state.freq ? ' active' : ''}`}
                        style={{ left: left(m.freq), top: 4 + m.lane * 19 }}
                        title={`${m.name}: ${mhz(m.freq)} MHz`}
                        // a flag is not the scope under it: the press must not tune to where it sits
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={m.onPick}
                    >
                        {m.name}
                    </button>
                ))}
                <div
                    ref={cursor}
                    className='sdr-cursor'
                    hidden
                />
            </div>
            <div className='sdr-zoom'>
                <button
                    type='button'
                    aria-label='Zoom in'
                    title='Zoom in (+, or Shift and the wheel)'
                    disabled={zoom >= MAX_ZOOM}
                    onClick={() => zoomTo(zoom * 2)}
                >
                    <Icon
                        name='add'
                        size={15}
                    />
                </button>
                <button
                    type='button'
                    aria-label='Zoom out'
                    title={zoom > 1 ? `Zoom out (now x${zoom})` : 'Zoom out'}
                    disabled={zoom <= 1}
                    onClick={() => zoomTo(zoom / 2)}
                >
                    <Icon
                        name='minus'
                        size={15}
                    />
                </button>
            </div>
            <button
                type='button'
                className='sdr-pan left'
                aria-label='Lower frequencies'
                title='Lower frequencies'
                onClick={() => pan(-1)}
            >
                <Icon
                    name='back'
                    size={15}
                />
            </button>
            <button
                type='button'
                className='sdr-pan right'
                aria-label='Higher frequencies'
                title='Higher frequencies'
                onClick={() => pan(1)}
            >
                <Icon
                    name='forward'
                    size={15}
                />
            </button>
            {children}
        </div>
    )
}
