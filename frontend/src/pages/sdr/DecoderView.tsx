/**
 * The Decoder: what a decoder sees and what it made of it. One tool for every place that decodes: a panel next
 * to the waterfall of the SDR page (`DecoderView`), a window on the Sondes and Sensors pages (`DecoderDialog`).
 * Nothing here is drawn for show: the wave, the bits and the frame marks are computed from the samples
 * (hub/sdr_scope.py), the last frame is what was stored. A place shows what it has:
 * - sondes: the wave of the tuned channel (noise is fuzz, a digital signal two flat levels), its bits as a
 *   picture with a second in 20 rows (a sonde repeats its frame every second, so its header stands as a
 *   column), the steps of the decoding, the last frame;
 * - sensors on the SDR page: the strength of the whole span over the last seconds (a transmission is a short
 *   spike) and the last transmission decoded;
 * - the Sensors service: rtl_433 holds the dongle itself and gives only what it decoded, so no picture.
 * Closing it stops the pictures, never the decoder.
 */
import React, { useEffect, useRef, useState } from 'react'

import { Icon } from '../../components/Icon'
import { Dialog } from '../../components/ui'
import { clockTime, mhz, signedDb, timeAgo } from '../../lib/format'
import { fieldInfo, formatValue, mainValues, sensorTitle } from '../sensors/fields'
import { formatClimb, formatHeight } from '../sondes/util'
import { isFrame } from './receiver'
import type { DecodedFrame, DecodedPacket, Receiver, ScopeData, SdrState } from './receiver'

export interface LastFrame {
    serial: string
    model: string | null
    frame: number
    time: number
    alt: number
    velV: number | null
    lat: number
    lon: number
    temp: number | null
    humidity: number | null
}

export interface LastSensor {
    title: string
    time: number
    /** MHz */
    freq: number | null
    rssi: number | null
    /** what it said: a name and a value each */
    fields: Array<[string, string]>
}

export interface DecoderProps {
    kind: 'sondes' | 'sensors'
    /** the pictures, while this is on the screen; none where the service does not see the signal itself */
    onScope?: (watcher: (data: ScopeData) => void) => () => void
    /** a new value: what was drawn belongs to another signal */
    resetKey: string
    /** what the service does now, when it is not decoding one frequency (looking through the band) */
    note?: string
    /** `fresh`: one was decoded a moment ago, by the clock of the place that knows it */
    sonde?: { snr: number | null; model: string | null; count: number; fresh: boolean; last?: LastFrame }
    sensor?: { count: number; fresh: boolean; last?: LastSensor }
}

/** Rows of bits kept on the screen */
const BIT_ROWS = 100
/** Bits of a frame header marked before the place it ended */
const HEADER_BITS = 64
/** The strength of the span: this many seconds, a millisecond a value */
const SPAN_SECONDS = 8
/** A header seen within this many seconds: frames are starting */
const SYNC_FRESH_MS = 2500

const token = (name: string): string => getComputedStyle(document.documentElement).getPropertyValue(name).trim()

// a CSS colour as the four bytes of a pixel (asked once per colour)
const pixels = new Map<string, [number, number, number]>()
const rgb = (color: string): [number, number, number] => {
    let found = pixels.get(color)
    if (!found) {
        const ctx = document.createElement('canvas').getContext('2d')!
        ctx.fillStyle = color
        ctx.fillRect(0, 0, 1, 1)
        const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data
        found = [r, g, b]
        pixels.set(color, found)
    }
    return found
}

const Step: React.FC<{ on: boolean; label: string; value?: string; title: string }> = ({ on, label, value, title }) => (
    <div
        className={`sdr-dv-step${on ? ' on' : ''}`}
        title={title}
    >
        <i />
        <span>{label}</span>
        {value && <strong>{value}</strong>}
    </div>
)

/** The Decoder itself, without a frame around it. */
export const DecoderBody: React.FC<DecoderProps> = ({ kind, onScope, resetKey, note, sonde, sensor }) => {
    const sondes = kind === 'sondes'
    const waveRef = useRef<HTMLCanvasElement>(null)
    const bitsRef = useRef<HTMLCanvasElement>(null)
    // what the pictures are drawn from: kept outside React, a block comes ten or twenty times a second
    const data = useRef({ bits: new Uint8Array(0), marks: [] as number[], total: 0, width: 0, span: new Uint8Array(SPAN_SECONDS * 1000), syncAt: 0, syncs: 0 })
    const [baud, setBaud] = useState(0)
    const [sync, setSync] = useState({ count: 0, fresh: false })
    // "a moment ago" goes stale by itself
    const [, tick] = useState(0)
    useEffect(() => {
        const timer = window.setInterval(() => tick((n) => n + 1), 1000)
        return () => window.clearInterval(timer)
    }, [])

    useEffect(() => {
        const d = data.current
        // a new decoder or frequency: what was drawn is of another signal
        d.bits = new Uint8Array(0)
        d.marks = []
        d.total = 0
        d.width = 0
        d.span.fill(255)
        d.syncs = 0
        d.syncAt = 0
        setSync({ count: 0, fresh: false })
        setBaud(0)
        const wave = waveRef.current
        wave?.getContext('2d')?.clearRect(0, 0, wave.width, wave.height)
    }, [kind, resetKey])

    // the pictures, while this is on the screen (one subscription: a new frequency only clears them)
    useEffect(() => {
        const d = data.current
        // the canvas has the pixels of its box, so the picture is sharp in the panel, the window and on a phone
        const sized = (canvas: HTMLCanvasElement | null) => {
            const ctx = canvas?.getContext('2d')
            if (!canvas || !ctx) return undefined
            const ratio = window.devicePixelRatio || 1
            const w = Math.round(canvas.clientWidth * ratio)
            const h = Math.round(canvas.clientHeight * ratio)
            if (w && h && (canvas.width !== w || canvas.height !== h)) {
                canvas.width = w
                canvas.height = h
            }
            return { ctx, width: canvas.width, height: canvas.height, ratio }
        }

        const drawWave = (wave: Int8Array) => {
            const box = sized(waveRef.current)
            if (!box) return
            const { ctx, width, height, ratio } = box
            ctx.clearRect(0, 0, width, height)
            ctx.lineWidth = ratio
            ctx.strokeStyle = token('--border')
            ctx.beginPath()
            ctx.moveTo(0, height / 2)
            ctx.lineTo(width, height / 2)
            ctx.stroke()
            ctx.strokeStyle = token('--green')
            ctx.lineWidth = 1.5 * ratio
            ctx.beginPath()
            for (let i = 0; i < wave.length; i++) {
                const x = (i / (wave.length - 1)) * width
                const y = height / 2 - (wave[i] / 127) * (height / 2 - 2)
                if (i) ctx.lineTo(x, y)
                else ctx.moveTo(x, y)
            }
            ctx.stroke()
        }

        const drawSpan = () => {
            const box = sized(waveRef.current)
            if (!box) return
            const { ctx, width, height } = box
            const span = d.span
            // the quietest of what is shown is the floor: the picture is what stands over it, 40 dB to the top
            let floor = 0
            for (let i = 0; i < span.length; i++) {
                if (span[i] !== 255 && span[i] > floor) floor = span[i]
            }
            ctx.clearRect(0, 0, width, height)
            ctx.fillStyle = token('--green')
            const per = span.length / width
            for (let x = 0; x < width; x++) {
                let loudest = 255
                for (let i = Math.floor(x * per); i < Math.floor((x + 1) * per); i++) {
                    if (span[i] < loudest) loudest = span[i]
                }
                if (loudest === 255) continue
                const over = Math.min(1, (floor - loudest) / 80)
                const h = Math.max(1, over * (height - 2))
                ctx.fillRect(x, height - h, 1, h)
            }
        }

        const drawBits = () => {
            const canvas = bitsRef.current
            const ctx = canvas?.getContext('2d')
            if (!canvas || !ctx || !d.width) return
            if (canvas.width !== d.width) {
                canvas.width = d.width
                canvas.height = BIT_ROWS
            }
            const image = ctx.createImageData(d.width, BIT_ROWS)
            const one = rgb(token('--text'))
            const mark = rgb(token('--amber'))
            // the rows are whole numbers of bits since the start, so a thing that repeats stays in its column
            const first = d.total - d.bits.length
            const top = Math.floor(d.total / d.width) - BIT_ROWS + 1
            const marked = new Set<number>()
            for (const end of d.marks) {
                for (let i = end - HEADER_BITS; i < end; i++) marked.add(i)
            }
            for (let i = 0; i < d.bits.length; i++) {
                const at = first + i
                const row = Math.floor(at / d.width) - top
                if (row < 0) continue
                const header = marked.has(at)
                if (!d.bits[i] && !header) continue
                const color = header ? mark : one
                const p = (row * d.width + (at % d.width)) * 4
                image.data[p] = color[0]
                image.data[p + 1] = color[1]
                image.data[p + 2] = color[2]
                image.data[p + 3] = header ? (d.bits[i] ? 255 : 110) : 200
            }
            ctx.putImageData(image, 0, 0)
        }

        const take = (scope: ScopeData) => {
            if (scope.kind === 'span') {
                const levels = scope.levels.subarray(-d.span.length)
                d.span.copyWithin(0, levels.length)
                d.span.set(levels, d.span.length - levels.length)
                drawSpan()
                return
            }
            drawWave(scope.wave)
            if (!scope.baud) {
                if (d.width) {
                    // another model on the same frequency, one whose bits are not cut
                    d.width = 0
                    d.bits = new Uint8Array(0)
                    d.marks = []
                    setBaud(0)
                }
                return
            }
            if (d.width !== scope.baud / 20) {
                d.width = scope.baud / 20 // twenty rows a second
                d.bits = new Uint8Array(0)
                d.marks = []
                d.total = 0
                setBaud(scope.baud)
            }
            const keep = d.width * (BIT_ROWS + 1)
            const joined = new Uint8Array(Math.min(keep, d.bits.length + scope.bits.length))
            const all = d.bits.length + scope.bits.length
            const old = d.bits.subarray(Math.max(0, all - keep))
            joined.set(old)
            joined.set(scope.bits.subarray(Math.max(0, scope.bits.length - keep)), old.length)
            if (scope.sync >= 0) {
                d.marks.push(d.total + scope.sync)
                d.syncs += 1
                d.syncAt = Date.now()
            }
            d.bits = joined
            d.total += scope.bits.length
            d.marks = d.marks.filter((end) => end > d.total - keep)
            drawBits()
        }
        const off = onScope ? onScope(take) : () => undefined
        // the steps are words: told to React a few times a second, not per block
        const timer = window.setInterval(() => {
            const fresh = Date.now() - d.syncAt < SYNC_FRESH_MS
            setSync((now) => (now.count === d.syncs && now.fresh === fresh ? now : { count: d.syncs, fresh }))
        }, 400)
        return () => {
            off()
            window.clearInterval(timer)
        }
    }, [onScope])

    const lastFrame = sonde?.last
    const lastPacket = sensor?.last
    const signal = sonde && sonde.snr !== null && sonde.snr >= 3

    return (
        <div className='sdr-dv-body'>
            {note && <div className='sdr-dv-note'>{note}</div>}
            {onScope && (
                <>
                    <div className='sdr-dv-label'>{sondes ? 'Signal on the tuned frequency' : `Strength of the span, the last ${SPAN_SECONDS} s`}</div>
                    <canvas
                        ref={waveRef}
                        className='sdr-dv-wave'
                        role='img'
                        aria-label={sondes ? 'The signal on the tuned frequency' : 'The strength of the span over the last seconds'}
                    />
                    <div className='dim small'>
                        {sondes
                            ? 'A hundredth of a second of it. Noise fills the height. A sonde is a line that jumps between two flat levels.'
                            : 'A transmission is a short spike: a sensor speaks for a tenth of a second, about once a minute. Weak ones do not show here and may still decode.'}
                    </div>
                </>
            )}
            {!onScope && !sondes && (
                <div className='dim small'>
                    The Sensors service gives the dongle to its decoder (rtl_433) whole, so there is no picture of the signal here: only what was
                    decoded. The SDR page shows the signal while it decodes.
                </div>
            )}

            {sondes && (
                <>
                    {onScope && (
                        <>
                            <div className='sdr-dv-label'>{baud ? `Bits at ${baud} baud, a second in 20 rows` : 'Bits'}</div>
                            {baud ? (
                                <canvas
                                    ref={bitsRef}
                                    className='sdr-dv-bits'
                                    role='img'
                                    aria-label='The bits of the signal, the newest row at the bottom'
                                />
                            ) : (
                                <div className='dim small'>Not cut for this model yet: only RS41. Its frames still decode.</div>
                            )}
                            {baud > 0 && (
                                <div className='dim small'>
                                    Noise is even speckle. A sonde repeats its frame every second: the start of each frame is marked, and the marks
                                    stand in a column.
                                </div>
                            )}
                        </>
                    )}
                    <div className='sdr-dv-label'>Steps</div>
                    <div className='sdr-dv-steps'>
                        <Step
                            on={Boolean(signal)}
                            label='Signal'
                            value={sonde && sonde.snr !== null ? signedDb(sonde.snr) : undefined}
                            title='The tuned channel is 3 dB or more over its own noise'
                        />
                        <Step
                            on={Boolean(sonde?.model)}
                            label='Model'
                            value={sonde?.model ?? undefined}
                            title='What kind of sonde the signal looks like (the type detector), or the model of the frames'
                        />
                        {baud > 0 && (
                            <Step
                                on={sync.fresh}
                                label='Frame start'
                                value={sync.count ? String(sync.count) : undefined}
                                title='The header a frame begins with was found in the bits (up to four wrong bits let through); counted on this frequency since the view was opened'
                            />
                        )}
                        <Step
                            on={Boolean(sonde?.fresh)}
                            label='Frame decoded'
                            value={sonde?.count ? sonde.count.toLocaleString() : undefined}
                            title='A whole frame passed its checks and was stored: it is on the Sondes page'
                        />
                    </div>
                    <div className='sdr-dv-label'>Last frame</div>
                    {lastFrame ? (
                        <dl className='sdr-dv-fields'>
                            <dt>Sonde</dt>
                            <dd>
                                {lastFrame.serial} <span className='dim'>{lastFrame.model}</span>
                            </dd>
                            <dt>Frame</dt>
                            <dd>
                                {lastFrame.frame} <span className='dim'>at {clockTime(lastFrame.time, true)}</span>
                            </dd>
                            <dt>Height</dt>
                            <dd>
                                {formatHeight(lastFrame.alt)} <span className='dim'>{formatClimb(lastFrame.velV)}</span>
                            </dd>
                            <dt>Position</dt>
                            <dd>
                                {lastFrame.lat.toFixed(5)}, {lastFrame.lon.toFixed(5)}
                            </dd>
                            {lastFrame.temp !== null && (
                                <>
                                    <dt>Air</dt>
                                    <dd>
                                        {lastFrame.temp.toFixed(1)} °C{lastFrame.humidity !== null ? `, ${lastFrame.humidity.toFixed(0)} %` : ''}
                                    </dd>
                                </>
                            )}
                        </dl>
                    ) : (
                        <div className='dim small'>None yet.</div>
                    )}
                </>
            )}

            {!sondes && (
                <>
                    <div className='sdr-dv-label'>Steps</div>
                    <div className='sdr-dv-steps'>
                        <Step
                            on={Boolean(sensor?.fresh)}
                            label='Transmission decoded'
                            value={sensor?.count ? sensor.count.toLocaleString() : undefined}
                            title='rtl_433 recognised a transmission and it was stored: it is on the Sensors page'
                        />
                    </div>
                    <div className='sdr-dv-label'>Last transmission</div>
                    {lastPacket ? (
                        <dl className='sdr-dv-fields'>
                            <dt>Sensor</dt>
                            <dd>{lastPacket.title}</dd>
                            <dt>Heard</dt>
                            <dd>
                                {timeAgo(lastPacket.time)}
                                {lastPacket.freq ? <span className='dim'> on {lastPacket.freq.toFixed(2)} MHz</span> : null}
                                {lastPacket.rssi !== null ? <span className='dim'>, {lastPacket.rssi.toFixed(0)} dB</span> : null}
                            </dd>
                            {lastPacket.fields.map(([name, value], i) => (
                                <React.Fragment key={i}>
                                    <dt>{name}</dt>
                                    <dd>{value}</dd>
                                </React.Fragment>
                            ))}
                        </dl>
                    ) : (
                        <div className='dim small'>None yet.</div>
                    )}
                </>
            )}
        </div>
    )
}

/** The Decoder as a window, for a page of a service (Sondes, Sensors). Closing it does not stop the service. */
export const DecoderDialog: React.FC<DecoderProps & { about: string; onClose: () => void }> = ({ about, onClose, ...decoder }) => (
    <Dialog
        title='Decoder'
        icon='decode'
        aside={<span className='dim small'>{about}</span>}
        onClose={onClose}
        foot={<span className='dim small grow'>Closing this window does not stop the decoder.</span>}
    >
        <div className='modal-body sdr-dv-modal'>
            <DecoderBody {...decoder} />
        </div>
    </Dialog>
)

/** The Decoder next to the waterfall of the SDR page: what the receiver's own decoder sees. */
export const DecoderView: React.FC<{
    receiver: Receiver
    state: SdrState
    packets: (DecodedPacket | DecodedFrame)[]
    onClose: () => void
}> = ({ receiver, state, packets, onClose }) => {
    const decode = state.decode
    const [onScope] = useState(() => (watcher: (data: ScopeData) => void) => receiver.onScope(watcher))
    if (!decode) {
        return null
    }
    const sondes = decode.kind === 'sondes'
    const frame = packets.find(isFrame)
    const packet = packets.find((p): p is DecodedPacket => !isFrame(p))
    return (
        <aside
            className='sdr-dv'
            aria-label='Decoder'
        >
            <div className='sdr-dv-head'>
                <strong>Decoder</strong>
                <span className='dim grow'>{sondes ? `sondes · ${mhz(decode.sonde?.freq ?? state.freq, 3)} MHz` : 'sensors · the whole span'}</span>
                <button
                    type='button'
                    className='plain-btn'
                    aria-label='Close the decoder view'
                    title='Close: the decoder goes on'
                    onClick={onClose}
                >
                    <Icon
                        name='close'
                        size={14}
                    />
                </button>
            </div>
            <DecoderBody
                kind={decode.kind}
                onScope={onScope}
                resetKey={`${decode.kind}|${decode.sonde?.freq}|${state.center}|${state.rate}`}
                sonde={sondes ? { snr: decode.sonde?.snr ?? null, model: decode.sonde?.model ?? null, count: decode.count, fresh: frame !== undefined && Date.now() / 1000 - frame.time < 5, last: frame } : undefined}
                sensor={
                    sondes
                        ? undefined
                        : {
                              count: decode.count,
                              fresh: packet !== undefined && Date.now() / 1000 - packet.time < 10,
                              last: packet && {
                                  title: sensorTitle(packet),
                                  time: packet.time,
                                  freq: packet.freq,
                                  rssi: packet.rssi,
                                  fields: mainValues(packet.values).map(([key, value]) => [fieldInfo(key).label, formatValue(key, value)] as [string, string])
                              }
                          }
                }
            />
        </aside>
    )
}
