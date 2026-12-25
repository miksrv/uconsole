import React, { useEffect, useMemo, useRef, useState } from 'react'

import { Icon } from '../components/Icon'
import { DongleProblemBar, useDongleCost } from '../components/ServiceBar'
import { Button, Card, Dialog, Field, Loading, PageHead, Tabs, useConfirm, useToast } from '../components/ui'
import { formatBytes, hzLabel, mhz, minSec } from '../lib/format'
import { useHub, useService } from '../lib/hub'
import { useHashDetail, useSubPage } from '../lib/route'
import { useDebounced } from '../lib/useDebounced'
import { BookmarksWindow } from './sdr/Bookmarks'
import { IdentifyWindow } from './sdr/Identify'
import { DecodePanel } from './sdr/Decode'
import { DecoderView } from './sdr/DecoderView'
import { Recordings } from './sdr/Recordings'
import {
    bandAt,
    BANDS,
    type Bookmark,
    loadPrefs,
    MODE_LABEL,
    modeAt,
    MODES,
    presets,
    type Receiver,
    savePrefs,
    type SdrMode,
    type SdrState,
    tuneTo,
    useReceiver
} from './sdr/receiver'
import { MAX_ZOOM, Scope, type ScopeMark } from './sdr/Scope'

/** Click grid and the step of the - / + buttons and the wheel, by mode (Hz). */
const SNAP: Record<SdrMode, number> = { nfm: 2500, am: 1000, usb: 100, lsb: 100, wfm: 100000 }
const STEP: Record<SdrMode, number> = { nfm: 12500, am: 25000, usb: 1000, lsb: 1000, wfm: 200000 }
const STEPS = [100, 1000, 2500, 5000, 8330, 10000, 12500, 25000, 100000, 200000]
const WIDTHS: Record<SdrMode, number[]> = {
    nfm: [8000, 12500, 16000, 20000],
    am: [6000, 8000, 10000, 15000],
    usb: [1800, 2400, 2700, 3300],
    lsb: [1800, 2400, 2700, 3300],
    wfm: [200000]
}

/** Digits of the frequency display: 10 = up to 9.999 GHz, as GHz.MHz.kHz.Hz like SDR++. */
const FREQ_DIGITS = 10

/**
 * The tuned frequency as digits, like SDR++: leading zeros dimmed, groups of three. The wheel over a
 * digit changes that digit. A click puts the cursor on a digit: ↑ ↓ change it (carrying into the
 * next ones), ← → move the cursor, a typed digit replaces it and moves right. Right click zeroes the
 * digits after it. Double click or Enter opens a field to type MHz in.
 */
const Frequency: React.FC<{ freq: number; min: number; max: number; onTune: (hz: number) => void }> = ({
    freq,
    min,
    max,
    onTune
}) => {
    const [text, setText] = useState<string>()
    const [cursor, setCursor] = useState(1000) // place of the digit under the cursor (Hz)
    const [focused, setFocused] = useState(false)
    const digits = useRef<HTMLDivElement>(null)
    // what was asked last: the next step counts from it, not from the daemon's answer still on its way
    const asked = useRef<{ hz: number; at: number }>(undefined)
    const value = asked.current && performance.now() - asked.current.at < 600 ? asked.current.hz : freq
    const now = useRef(value)
    now.current = value
    const tune = (hz: number) => {
        const next = Math.round(Math.min(Math.max(hz, min), max))
        asked.current = { hz: next, at: performance.now() }
        now.current = next // several notches may come before the next render
        onTune(next)
    }
    const tuneRef = useRef(tune)
    tuneRef.current = tune
    const commit = () => {
        const value = Number((text ?? '').replace(',', '.'))
        if (text !== undefined && Number.isFinite(value) && value > 0) {
            tune(value * 1e6)
        }
        setText(undefined)
        // back to the digits, so the keys keep working
        requestAnimationFrame(() => digits.current?.focus())
    }
    useEffect(() => {
        const element = digits.current
        if (!element) {
            return
        }
        // not passive: the page must not scroll while a digit turns
        const onWheel = (e: WheelEvent) => {
            const place = Number((e.target as HTMLElement).dataset?.place)
            if (place) {
                e.preventDefault()
                tuneRef.current(now.current + (e.deltaY < 0 ? place : -place))
            }
        }
        element.addEventListener('wheel', onWheel, { passive: false })
        return () => element.removeEventListener('wheel', onWheel)
    }, [text === undefined]) // eslint-disable-line react-hooks/exhaustive-deps

    if (text !== undefined) {
        return (
            <label className='sdr-freq'>
                <input
                    autoFocus
                    inputMode='decimal'
                    aria-label='Frequency, MHz'
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                    onFocus={(e) => e.target.select()}
                    onBlur={commit}
                    onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                            commit()
                        } else if (e.key === 'Escape') {
                            setText(undefined)
                            requestAnimationFrame(() => digits.current?.focus())
                        }
                    }}
                />
                <span className='dim'>MHz</span>
            </label>
        )
    }

    const top = 10 ** (FREQ_DIGITS - 1)
    const hz = String(Math.round(value)).padStart(FREQ_DIGITS, '0').slice(-FREQ_DIGITS)
    const lead = Math.min(hz.search(/[1-9]/) < 0 ? FREQ_DIGITS - 1 : hz.search(/[1-9]/), FREQ_DIGITS - 1)
    const digitAt = (place: number) => Math.floor(now.current / place) % 10
    const onKey = (e: React.KeyboardEvent) => {
        if (e.ctrlKey || e.metaKey || e.altKey) {
            return
        }
        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            tune(now.current + (e.key === 'ArrowUp' ? cursor : -cursor))
        } else if (e.key === 'ArrowLeft') {
            setCursor(Math.min(cursor * 10, top))
        } else if (e.key === 'ArrowRight') {
            setCursor(Math.max(cursor / 10, 1))
        } else if (/^[0-9]$/.test(e.key)) {
            tune(now.current + (Number(e.key) - digitAt(cursor)) * cursor)
            setCursor(Math.max(cursor / 10, 1))
        } else if (e.key === 'Backspace') {
            setCursor(Math.min(cursor * 10, top))
        } else if (e.key === 'Enter') {
            setText(mhz(value, value % 100 ? 6 : 4))
        } else if (e.key === 'Escape') {
            digits.current?.blur()
        } else {
            return
        }
        // the page's own keys (← → step, ↑ ↓ bookmarks) stay out of it while the digits have focus
        e.preventDefault()
        e.stopPropagation()
    }
    const placeOf = (e: React.MouseEvent) => Number((e.target as HTMLElement).dataset?.place) || undefined

    const children: React.ReactNode[] = []
    ;[...hz].forEach((d, i) => {
        const place = 10 ** (FREQ_DIGITS - 1 - i)
        if (i > 0 && (FREQ_DIGITS - i) % 3 === 0) {
            children.push(
                <i
                    key={`s${i}`}
                    className={i <= lead ? 'lead' : undefined}
                >
                    .
                </i>
            )
        }
        children.push(
            <span
                key={i}
                data-place={place}
                className={[i < lead ? 'lead' : '', focused && place === cursor ? 'cur' : ''].join(' ').trim() || undefined}
            >
                {d}
            </span>
        )
    })
    return (
        <div
            ref={digits}
            tabIndex={0}
            role='spinbutton'
            className='sdr-freq sdr-digits'
            aria-label='Frequency, Hz'
            aria-valuenow={Math.round(value)}
            aria-valuemin={min}
            aria-valuemax={max}
            aria-valuetext={`${mhz(value, 6)} MHz, cursor on the ${hzLabel(cursor)} digit`}
            title={
                'Click a digit, then ↑ ↓ change it, ← → move, 0-9 type. Wheel over a digit changes it.\n' +
                'Right click: zero the digits after it. Double click or Enter: type MHz.'
            }
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            onKeyDown={onKey}
            onMouseDown={(e) => {
                const place = placeOf(e)
                if (place) {
                    setCursor(place)
                }
            }}
            onDoubleClick={() => setText(mhz(value, value % 100 ? 6 : 4))}
            onContextMenu={(e) => {
                const place = placeOf(e)
                if (place) {
                    e.preventDefault()
                    setCursor(place)
                    digits.current?.focus()
                    if (place > 1) {
                        tune(Math.floor(now.current / place) * place)
                    }
                }
            }}
        >
            {children}
        </div>
    )
}

const METER_FLOOR = -100 // dBFS at the left end of the meter

/** Signal level in the passband, a few times a second. A click on the bar puts the squelch there. */
const Meter: React.FC<{ receiver: Receiver; squelch: number | null; level: { current: number | undefined } }> = ({
    receiver,
    squelch,
    level
}) => {
    const [now, setNow] = useState<{ level: number; open: boolean }>()
    useEffect(() => {
        let last = 0
        return receiver.onRow((row) => {
            level.current = row.level
            if (performance.now() - last > 200) {
                last = performance.now()
                setNow({ level: row.level, open: row.open })
            }
        })
    }, [receiver, level])
    const part = (db: number) => `${Math.min(Math.max((db - METER_FLOOR) / -METER_FLOOR, 0), 1) * 100}%`
    return (
        <div className='sdr-meter'>
            <button
                type='button'
                className='sdr-meter-bar'
                aria-label='Signal level. Press to put the squelch at that level.'
                title='Signal level in the passband. Click to put the squelch there.'
                onClick={(e) => {
                    const rect = e.currentTarget.getBoundingClientRect()
                    receiver.send({ squelch: Math.round(METER_FLOOR - ((e.clientX - rect.left) / rect.width) * METER_FLOOR) })
                }}
            >
                <span
                    className={now?.open ? 'open' : ''}
                    style={{ width: now ? part(now.level) : 0 }}
                />
                {squelch !== null && <i style={{ left: part(squelch) }} />}
            </button>
            <span className='small'>{now ? `${now.level.toFixed(0)} dBFS${now.open ? '' : ' · squelched'}` : 'no signal yet'}</span>
        </div>
    )
}

// keys: one cap each, and what they do
const KEYS: Array<[string[], string]> = [
    [['←', '→'], 'One step down or up (with Shift: ten steps)'],
    [['↑', '↓'], 'The next or the previous bookmark by frequency'],
    [['+', '−'], 'Zoom the waterfall in or out (also Shift and the wheel)'],
    [['M'], 'Sound off and on'],
    [['S'], 'Scan the bookmarks'],
    [['R'], 'Record the audio'],
    [['Shift', 'R'], 'Record the raw IQ of the span (SigMF)'],
    [['I'], 'What is this? For the tuned frequency'],
    [['D'], 'Decode: the sensors in the span, or the weather balloon on the tuned frequency inside 400 to 406 MHz']
]
// the mouse: not keys, so plain words
const MOUSE: Array<[string, string]> = [
    ['Right click', 'On the waterfall: what is this?'],
    ['Wheel', 'Over the waterfall: one step. Over a digit of the frequency: that digit.'],
    ['Click a digit', 'Then ↑ ↓ change it, ← → move to the next digit, 0-9 type over it, Esc leaves'],
    ['Right click a digit', 'Zero the digits after it'],
    ['Double click', 'On the frequency (or Enter): type it in MHz']
]

const Controls: React.FC<{ receiver: Receiver; state: SdrState }> = ({ receiver, state }) => {
    const hub = useHub()
    const band = bandAt(state.freq)
    const [step, setStep] = useState(band?.mode === state.mode ? band.step : STEP[state.mode])
    const [books, setBooks] = useState(false)
    const [help, setHelp] = useState(false)
    const [decoderView, setDecoderView] = useState(false)
    const [identify, setIdentify] = useState<number>()
    const [zoom, setZoomValue] = useState(() => loadPrefs().zoom ?? 1)
    const setZoom = (value: number) => {
        setZoomValue(value)
        savePrefs({ zoom: value })
    }
    const level = useRef<number | undefined>(undefined)

    // the step follows the band (25 kHz in the airband, 5 kHz on 2 m), else the mode
    const bandName = band?.name
    useEffect(() => {
        const now = bandAt(state.freq)
        setStep(now?.mode === state.mode ? now.step : STEP[state.mode])
    }, [state.mode, bandName]) // eslint-disable-line react-hooks/exhaustive-deps
    // each band remembers where it was left: saved once the frequency rests (a drag or the wheel changes it
    // many times a second), and not the places a scan hops through
    const rested = useDebounced(state.freq, 500)
    const scanningNow = !!state.scan
    useEffect(() => {
        const name = bandAt(rested)?.name
        if (name && !scanningNow) {
            savePrefs({ last: { ...loadPrefs().last, [name]: rested } })
        }
    }, [rested, scanningNow])
    const pickBand = (name: string) => {
        const next = BANDS.find((b) => b.name === name)
        if (next) {
            if (bandName && !scanningNow) {
                // leaving a band before the frequency rested: remember it now
                savePrefs({ last: { ...loadPrefs().last, [bandName]: state.freq } })
            }
            const last = loadPrefs().last?.[next.name]
            receiver.send({ rate: next.rate })
            tuneTo(receiver, { mode: next.mode, bw: next.bw, freq: last && last >= next.from && last <= next.to ? last : next.start })
        }
    }

    const go = (b: Omit<Bookmark, 'id'>) => tuneTo(receiver, b)
    const builtIn = useMemo(() => presets(hub.alerts?.frequency), [hub.alerts?.frequency])
    const marks = useMemo<ScopeMark[]>(
        () => [
            ...state.bookmarks.map((b) => ({ key: `own${b.id}`, name: b.name, freq: b.freq, own: true, onPick: () => tuneTo(receiver, b) })),
            // a built-in place the user saved under a name of their own is shown once, as theirs
            ...builtIn
                .filter((b) => !state.bookmarks.some((own) => own.freq === b.freq))
                .map((b) => ({ key: b.name, name: b.name, freq: b.freq, own: false, onPick: () => tuneTo(receiver, b) }))
        ],
        [state.bookmarks, builtIn, receiver]
    )
    const scanning = !!state.scan
    const audioRecording = state.recording?.kind === 'audio'
    const iqRecording = state.recording?.kind === 'iq'
    const same = (b: Omit<Bookmark, 'id'>) => b.freq === state.freq && b.mode === state.mode

    // keys (see KEYS); not while typing or in a window
    const keys = useRef({ step, state, zoom, builtIn })
    keys.current = { step, state, zoom, builtIn }
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            const target = e.target as HTMLElement
            if (e.ctrlKey || e.metaKey || e.altKey || target.closest('input, select, textarea, dialog')) {
                return
            }
            const now = keys.current
            const key = e.key.length === 1 ? e.key.toLowerCase() : e.key
            if (key === 'ArrowLeft' || key === 'ArrowRight') {
                receiver.send({ tune: now.state.freq + (key === 'ArrowRight' ? 1 : -1) * now.step * (e.shiftKey ? 10 : 1) })
            } else if (key === 'ArrowUp' || key === 'ArrowDown') {
                const all = [...now.state.bookmarks, ...now.builtIn].sort((a, b) => a.freq - b.freq)
                const next = key === 'ArrowUp' ? all.find((b) => b.freq > now.state.freq) : all.reverse().find((b) => b.freq < now.state.freq)
                if (next) {
                    tuneTo(receiver, next)
                }
            } else if (key === '+' || key === '=') {
                setZoom(Math.min(now.zoom * 2, MAX_ZOOM))
            } else if (key === '-' || key === '_') {
                setZoom(Math.max(now.zoom / 2, 1))
            } else if (key === 'm') {
                receiver.listen(!receiver.listening)
            } else if (key === 's') {
                receiver.send({ scan: !now.state.scan })
            } else if (key === 'r') {
                receiver.send({ record: now.state.recording ? false : e.shiftKey ? 'iq' : true })
            } else if (key === 'i') {
                setIdentify(now.state.freq)
            } else if (key === 'd') {
                receiver.send({ decode: !now.state.decode })
            } else {
                return
            }
            e.preventDefault()
        }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
    }, [receiver]) // eslint-disable-line react-hooks/exhaustive-deps

    return (
        <>
            <div className='sdr-bar'>
                <div className='sdr-tune'>
                    <Button
                        aria-label={`Down ${hzLabel(step)}`}
                        title={`Down ${hzLabel(step)}`}
                        onClick={() => receiver.send({ tune: state.freq - step })}
                    >
                        <Icon name='back' />
                    </Button>
                    <Frequency
                        freq={state.freq}
                        min={state.minFreq}
                        max={state.maxFreq}
                        onTune={(hz) => receiver.send({ tune: hz })}
                    />
                    <Button
                        aria-label={`Up ${hzLabel(step)}`}
                        title={`Up ${hzLabel(step)}`}
                        onClick={() => receiver.send({ tune: state.freq + step })}
                    >
                        <Icon name='forward' />
                    </Button>
                </div>
                <Tabs
                    label='Mode'
                    items={MODES.map((m) => ({ value: m, label: MODE_LABEL[m] }))}
                    value={state.mode}
                    onChange={(mode) => receiver.send({ mode })}
                />
                <Meter
                    receiver={receiver}
                    squelch={state.squelch}
                    level={level}
                />
                <span className='row sdr-actions'>
                    <span className='sdr-volume'>
                        <button
                            type='button'
                            aria-pressed={!receiver.listening}
                            aria-label={receiver.listening ? 'Sound off' : 'Sound on'}
                            title={receiver.listening ? 'Sound off (M)' : 'Sound on (M)'}
                            onClick={() => receiver.listen(!receiver.listening)}
                        >
                            <Icon
                                name={receiver.listening ? 'volume' : 'mute'}
                                size={16}
                            />
                        </button>
                        <input
                            type='range'
                            aria-label='Volume'
                            min={0}
                            max={1}
                            step={0.05}
                            value={receiver.listening ? receiver.volume : 0}
                            onChange={(e) => {
                                receiver.setVolume(Number(e.target.value))
                                receiver.listen(Number(e.target.value) > 0)
                            }}
                        />
                    </span>
                    <Button
                        variant={scanning ? 'primary' : undefined}
                        icon='search'
                        aria-pressed={scanning}
                        disabled={state.off || state.bookmarks.length < 2}
                        title={
                            state.off
                                ? 'Start the receiver to scan'
                                : state.bookmarks.length < 2
                                  ? 'Save two or more bookmarks to scan them'
                                  : scanning
                                    ? 'Stop scanning (S)'
                                    : 'Step through your bookmarks and stay where something is heard (S)'
                        }
                        onClick={() => receiver.send({ scan: !scanning })}
                    >
                        {scanning ? (state.scan?.holding ? 'Heard' : 'Scanning') : 'Scan'}
                    </Button>
                    <Button
                        icon='identify'
                        aria-label='What is this?'
                        title='What is this? The signal on the tuned frequency (I). Right click on the waterfall for any other.'
                        onClick={() => setIdentify(state.freq)}
                    />
                    <Button
                        icon={audioRecording ? 'stop' : 'record'}
                        className={audioRecording ? 'sdr-recording' : ''}
                        aria-pressed={audioRecording}
                        disabled={state.off || iqRecording}
                        title={state.off ? 'Start the receiver to record' : audioRecording ? 'Stop recording (R)' : 'Record the audio on the uConsole (R)'}
                        onClick={() => receiver.send({ record: !audioRecording })}
                    >
                        {audioRecording ? minSec(state.recording!.seconds) : 'Record'}
                    </Button>
                    <Button
                        icon={iqRecording ? 'stop' : 'record'}
                        className={iqRecording ? 'sdr-recording' : ''}
                        aria-pressed={iqRecording}
                        disabled={state.off || audioRecording}
                        title={
                            state.off
                                ? 'Start the receiver to record'
                                : iqRecording
                                  ? 'Stop recording (R)'
                                  : `Record the raw IQ of the whole ${state.rate / 1e6} MHz span (SigMF), for decoding later: ${formatBytes(state.rate * 2 * 60)} a minute (Shift R)`
                        }
                        onClick={() => receiver.send({ record: iqRecording ? false : 'iq' })}
                    >
                        {iqRecording ? `${minSec(state.recording!.seconds)} · ${formatBytes(state.recording!.bytes ?? 0)}` : 'IQ'}
                    </Button>
                    <Button
                        icon='decode'
                        aria-pressed={Boolean(state.decode)}
                        className={state.decode ? 'sdr-decoding' : ''}
                        disabled={state.off}
                        title={
                            state.off
                                ? 'Start the receiver to decode'
                                : state.decode
                                  ? 'Stop decoding (D)'
                                  : 'Decode what is heard, live: the sensors in the span (stored on the Sensors page) or, inside 400 to 406 MHz, the weather balloon on the tuned frequency (stored on the Sondes page) (D)'
                        }
                        onClick={() => receiver.send({ decode: !state.decode })}
                    >
                        {state.decode ? `Decoding · ${state.decode.count}` : 'Decode'}
                    </Button>
                </span>
            </div>

            <div className='sdr-stage'>
                <Scope
                    receiver={receiver}
                    state={state}
                    snap={SNAP[state.mode]}
                    step={step}
                    marks={marks}
                    zoom={zoom}
                    onZoom={setZoom}
                    onIdentify={setIdentify}
                >
                    {receiver.blocked && !state.off && (
                        // the browser waits for a touch before it plays: any click on the page does it, this one says so
                        <Button
                            variant='primary'
                            icon='volume'
                            className='sdr-listen'
                        >
                            Click anywhere for sound
                        </Button>
                    )}
                </Scope>
                {decoderView && state.decode && (
                    <DecoderView
                        receiver={receiver}
                        state={state}
                        packets={receiver.packets}
                        onClose={() => setDecoderView(false)}
                    />
                )}
            </div>

            <DecodePanel
                state={state}
                packets={receiver.packets}
                viewOpen={decoderView}
                onView={() => setDecoderView((open) => !open)}
            />

            <div className='sdr-bar sdr-settings'>
                <Field label='Band'>
                    <select
                        className='filter'
                        value={band?.name ?? ''}
                        onChange={(e) => pickBand(e.target.value)}
                    >
                        {!band && <option value=''>Other</option>}
                        {BANDS.map((b) => (
                            <option
                                key={b.name}
                                value={b.name}
                            >
                                {b.name}
                            </option>
                        ))}
                    </select>
                </Field>
                <Field label='Span'>
                    <select
                        className='filter'
                        value={state.rate}
                        disabled={iqRecording}
                        title={iqRecording ? 'The span stays while the IQ recording runs' : undefined}
                        onChange={(e) => receiver.send({ rate: Number(e.target.value) })}
                    >
                        {state.rates.map((r) => (
                            <option
                                key={r}
                                value={r}
                            >
                                {r / 1e6} MHz
                            </option>
                        ))}
                    </select>
                </Field>
                <Field label='Step'>
                    <select
                        className='filter'
                        value={step}
                        onChange={(e) => setStep(Number(e.target.value))}
                    >
                        {[...new Set([...STEPS, step])]
                            .sort((a, b) => a - b)
                            .map((s) => (
                                <option
                                    key={s}
                                    value={s}
                                >
                                    {hzLabel(s)}
                                </option>
                            ))}
                    </select>
                </Field>
                <Field label='Width'>
                    <select
                        className='filter'
                        value={state.bw}
                        disabled={state.mode === 'wfm'}
                        onChange={(e) => receiver.send({ bw: Number(e.target.value) })}
                    >
                        {[...new Set([...WIDTHS[state.mode], state.bw])]
                            .sort((a, b) => a - b)
                            .map((w) => (
                                <option
                                    key={w}
                                    value={w}
                                >
                                    {hzLabel(w)}
                                </option>
                            ))}
                    </select>
                </Field>
                <div className='field sdr-slider'>
                    <span className='field-label'>
                        Squelch: {state.squelch === null ? 'off' : `${state.squelch} dBFS`}
                        <button
                            type='button'
                            title='Just above what is heard now: press it on an empty channel'
                            onClick={() => receiver.send({ squelch: Math.min(Math.round((level.current ?? -60) + 6), 0) })}
                        >
                            Auto
                        </button>
                        {state.squelch !== null && (
                            <button
                                type='button'
                                onClick={() => receiver.send({ squelch: null })}
                            >
                                Off
                            </button>
                        )}
                    </span>
                    <input
                        type='range'
                        aria-label='Squelch'
                        min={-101}
                        max={0}
                        step={1}
                        value={state.squelch ?? -101}
                        onChange={(e) => receiver.send({ squelch: Number(e.target.value) <= -101 ? null : Number(e.target.value) })}
                    />
                </div>
                <div className='field sdr-slider'>
                    <span className='field-label'>
                        Gain: {state.gain === null ? 'auto' : `${state.gain} dB`}
                        {state.gain !== null && (
                            <button
                                type='button'
                                title='Let the tuner set it'
                                onClick={() => receiver.send({ gain: null })}
                            >
                                Auto
                            </button>
                        )}
                    </span>
                    <input
                        type='range'
                        aria-label='Gain'
                        min={-1}
                        max={Math.floor(state.maxGain)}
                        step={1}
                        value={state.gain ?? -1}
                        onChange={(e) => receiver.send({ gain: Number(e.target.value) < 0 ? null : Number(e.target.value) })}
                    />
                </div>
                <Button
                    variant='ghost'
                    className='sdr-help'
                    aria-label='Keys'
                    title='Keys'
                    onClick={() => setHelp(true)}
                >
                    <Icon name='keys' />
                </Button>
            </div>

            <div className='sdr-bookmarks'>
                <Button
                    size='sm'
                    icon='bookmark'
                    title='Every saved frequency: add, edit, import, export'
                    onClick={() => setBooks(true)}
                >
                    Bookmarks
                </Button>
                <Button
                    size='sm'
                    icon='add'
                    title='Save the frequency you are on'
                    disabled={state.bookmarks.some(same)}
                    onClick={() => receiver.send({ bookmark: { name: `${mhz(state.freq)} ${MODE_LABEL[state.mode]}` } })}
                >
                    Save
                </Button>
                {state.bookmarks.map((b) => (
                    <span
                        key={b.id}
                        className={`sdr-mark own${same(b) ? ' active' : ''}${state.scan?.id === b.id ? ' scanned' : ''}`}
                    >
                        <button
                            type='button'
                            title={`${mhz(b.freq)} MHz ${MODE_LABEL[b.mode]}`}
                            onClick={() => go(b)}
                        >
                            {b.name}
                        </button>
                    </span>
                ))}
                {builtIn.map((b) => (
                    <span
                        key={b.name}
                        className={`sdr-mark${same(b) ? ' active' : ''}`}
                    >
                        <button
                            type='button'
                            title={`${mhz(b.freq)} MHz ${MODE_LABEL[b.mode]}`}
                            onClick={() => go(b)}
                        >
                            {b.name}
                        </button>
                    </span>
                ))}
            </div>

            {books && (
                <BookmarksWindow
                    receiver={receiver}
                    state={state}
                    builtIn={builtIn}
                    onClose={() => setBooks(false)}
                />
            )}
            {identify !== undefined && (
                <IdentifyWindow
                    receiver={receiver}
                    state={state}
                    at={identify}
                    onClose={() => setIdentify(undefined)}
                />
            )}
            {help && (
                <Dialog
                    title='Keys'
                    icon='keys'
                    wide
                    onClose={() => setHelp(false)}
                >
                    <div className='modal-body sdr-keys'>
                        <div>
                            {KEYS.map(([caps, what]) => (
                                <div
                                    key={caps.join(' ')}
                                    className='sdr-key'
                                >
                                    <span className='sdr-key-caps'>
                                        {caps.map((cap) => (
                                            <kbd key={cap}>{cap}</kbd>
                                        ))}
                                    </span>
                                    <span className='dim'>{what}</span>
                                </div>
                            ))}
                        </div>
                        <div>
                            {MOUSE.map(([action, what]) => (
                                <div
                                    key={action}
                                    className='sdr-key mouse'
                                >
                                    <strong>{action}</strong>
                                    <span className='dim'>{what}</span>
                                </div>
                            ))}
                        </div>
                    </div>
                </Dialog>
            )}
        </>
    )
}

const TABS = ['', 'recordings'] as const

/**
 * The hub's own SDR receiver: a waterfall of the span the dongle hears, one tuned frequency inside it
 * played in the browser, bookmarks and recordings. `#/sdr/recordings` is the list of recordings.
 */
export const SdrPage: React.FC = () => {
    const toast = useToast()
    const confirm = useConfirm()
    const { service, running, busy, starting, start, stop: stopService } = useService('sdr')
    const [sub, go] = useSubPage()
    const tab = TABS.find((t) => t === sub) ?? ''
    const receiver = useReceiver(!!service && tab === '', running)
    const state = receiver.state

    // `#/sdr/tune/118.300` (a frequency on the ADS-B map, in MHz): kept until the receiver answers, then tuned
    const detail = useHashDetail()
    const [asked, setAsked] = useState<number>()
    useEffect(() => {
        if (sub === 'tune') {
            const hz = Math.round(Number(detail) * 1e6)
            if (hz > 0) {
                setAsked(hz)
            }
            go('')
        }
    }, [sub, detail]) // eslint-disable-line react-hooks/exhaustive-deps
    const ready = receiver.link === 'open' && !!state
    useEffect(() => {
        if (asked && ready) {
            tuneTo(receiver, { freq: asked, ...modeAt(asked) })
            setAsked(undefined)
        }
    }, [asked, ready, receiver])

    const error = state?.error
    useEffect(() => {
        if (error) {
            toast(error, 'error')
        }
    }, [error, state?.errorAt]) // eslint-disable-line react-hooks/exhaustive-deps

    // Nothing starts by opening the page: starting takes the dongle from whatever has it. Say from what.
    const cost = useDongleCost('sdr', 'the receiver', 'Nothing else is using the SDR dongle now.')
    // what is on this frequency: the user's name for it, else the band
    const named = state && (state.bookmarks.find((b) => b.freq === state.freq)?.name ?? bandAt(state.freq)?.name)
    let status = 'Listen to the radio around you: waterfall, FM, AM and SSB.'
    if (state?.off && service) {
        status = service.blockedBy ? `Off. The SDR dongle is in use by ${service.blockedBy}: close it on the desktop to listen here.` : `Off. ${cost}`
    } else if (state && receiver.link !== 'open') {
        // the line broke (a deploy, the Wi-Fi): what is on the page is the last that was heard, not now
        status = 'Reconnecting…'
    } else if (running && state) {
        status = state.streaming
            ? `${mhz(state.freq)} MHz ${MODE_LABEL[state.mode]}${named ? ` · ${named}` : ''}${state.scan ? ' · scanning' : ''}${state.load ? ` · DSP ${state.load.cpu.toFixed(0)} % of a core${state.load.samples < 97 ? `, ${(100 - state.load.samples).toFixed(0)} % of samples lost` : ''}` : ''}${state.listeners > 1 ? ` · ${state.listeners} pages open` : ''}`
            : (state.error ?? 'Starting the dongle…')
    }

    const stop = async () => {
        if (state?.recording && !(await confirm({ title: 'Stop the receiver?', message: 'A recording is running: it ends here.', confirm: 'Stop', icon: 'stop' }))) {
            return
        }
        void stopService()
    }

    return (
        <div className='page fill edge'>
            <PageHead
                title='SDR'
                sub={status}
            >
                <Tabs
                    label='Receiver'
                    items={[
                        { value: '', label: 'Receiver' },
                        { value: 'recordings', label: 'Recordings' }
                    ]}
                    value={tab}
                    onChange={go}
                />
                {service && !running && (
                    <Button
                        variant='start'
                        icon='play'
                        disabled={!!service.blockedBy}
                        title={service.blockedBy ? `The SDR dongle is in use by ${service.blockedBy}` : cost}
                        busy={starting}
                        onClick={() => void start()}
                    >
                        Start
                    </Button>
                )}
                {service && running && (
                    <Button
                        icon='stop'
                        title='Stop the receiver and free the SDR dongle'
                        busy={busy}
                        onClick={() => void stop()}
                    >
                        Stop
                    </Button>
                )}
            </PageHead>
            {service?.problem && (
                <DongleProblemBar
                    service={service}
                    onStop={() => void stop()}
                />
            )}
            {tab === '' &&
                (state ? (
                    <div className='sdr'>
                        <Controls
                            receiver={receiver}
                            state={state}
                        />
                    </div>
                ) : (
                    <Card
                        pad={false}
                        className='fill-card'
                    >
                        <Loading pane>{running ? 'Connecting to the receiver…' : 'Loading…'}</Loading>
                    </Card>
                ))}
            {tab === 'recordings' && <Recordings />}
        </div>
    )
}
