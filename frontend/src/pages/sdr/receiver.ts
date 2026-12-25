import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { PcmPlayer } from '../../lib/pcmPlayer'
import { readPrefs, writePrefs } from '../../lib/prefs'
import type { SensorKind } from '../../lib/api'
import { parseScope } from './scopeData'

/** The receiver as the daemon describes it (hub/sdr_daemon.py); the same for every open page. */
export interface SdrState {
    /** the receiver is off: these are its saved settings, answered by the hub; nothing is heard */
    off?: boolean
    center: number
    rate: number
    freq: number
    mode: SdrMode
    bw: number
    /** dBFS; null: the squelch is off */
    squelch: number | null
    /** dB; null: the tuner sets it */
    gain: number | null
    bookmarks: Bookmark[]
    /** changes with the centre or the span: waterfall rows carry it */
    seq: number
    streaming: boolean
    error: string | null
    /** when it was, for an action that failed again the same way */
    errorAt?: number
    /** % of one core the DSP takes, % of the samples that arrive (100 = none lost) */
    load: { cpu: number; samples: number } | null
    /** audio: WAV of what is heard; iq: the raw samples of the whole span (SigMF) */
    recording: { name: string; kind: 'audio' | 'iq'; since: number; seconds: number; bytes?: number } | null
    /** stepping through the bookmarks: the one being heard, and whether something is on it */
    scan: { id: number | null; holding: boolean } | null
    /** the decoder: null while off. `sensors`: rtl_433 on the samples of the span; `sondes`: the sonde decoders on the
     * tuned frequency, by itself while that is inside 400-406 MHz (hub/sdr_sondes.py) */
    decode: {
        kind: 'sensors' | 'sondes'
        count: number
        dropped: number
        error: string | null
        /** sondes: the frequency decoded (Hz), the model named or heard, the channel's level and what it has over the noise */
        sonde: { freq: number | null; model: string | null; level: number | null; snr: number | null; serial: string | null } | null
    } | null
    modes: Record<SdrMode, { bw: number; min: number; max: number }>
    rates: number[]
    bins: number
    audioRate: number
    dbFloor: number
    dbStep: number
    minFreq: number
    maxFreq: number
    maxGain: number
    listeners: number
}

/** A sonde frame the decoder just stored (hub/sdr_sondes.py). */
export interface DecodedFrame {
    /** negative: never the id of a sensor transmission */
    packet: number
    time: number
    /** the flight's id on the Sondes page */
    sonde: number
    serial: string
    model: string | null
    frame: number
    /** m */
    alt: number
    velV: number | null
    /** Hz */
    freq: number
    snr: number | null
    lat: number
    lon: number
    temp: number | null
    humidity: number | null
}

export const isFrame = (p: DecodedPacket | DecodedFrame): p is DecodedFrame => 'serial' in p

/** What the decoder sees, a block (a twentieth of a second) at a time (hub/sdr_scope.py) */
export type ScopeData =
    | {
          kind: 'sonde'
          /** 0: the bits of this model are not cut */
          baud: number
          /** the frequency of the signal, sample by sample: -127..127 */
          wave: Int8Array
          bits: Uint8Array
          /** where in `bits` a frame header ended, -1: none */
          sync: number
      }
    | {
          kind: 'span'
          /** the strength of the whole span, a millisecond a value: half dB below full scale */
          levels: Uint8Array
      }

/** A sensor transmission the decoder just stored (hub/sdr_decode.py). */
export interface DecodedPacket {
    packet: number
    time: number
    /** the sensor's id on the Sensors page */
    device: number
    model: string
    ident: string | null
    channel: string | null
    name: string | null
    /** transmissions of this sensor in all: 1 = heard for the first time */
    count: number
    kind: SensorKind
    values: Record<string, number>
    /** MHz */
    freq: number | null
    rssi: number | null
    /** it was stored with a place (the GPS had a fix) */
    placed: boolean
}

const MAX_PACKETS = 100

export type SdrMode = 'nfm' | 'am' | 'usb' | 'lsb' | 'wfm'

export const MODES: SdrMode[] = ['nfm', 'am', 'usb', 'lsb', 'wfm']

export interface Bookmark {
    id: number
    name: string
    freq: number
    mode: SdrMode
    bw: number
}

export interface Row {
    seq: number
    /** dBFS in the passband */
    level: number
    /** the squelch lets the audio through */
    open: boolean
    bins: Uint8Array
}

type Command = Partial<{
    tune: number
    center: number
    mode: SdrMode
    bw: number
    squelch: number | null
    gain: number | null
    rate: number
    audio: boolean
    /** true: the audio; 'iq': the raw samples of the span; false: stop either */
    record: boolean | 'iq'
    /** add (the tuned frequency when none is given), or change the one with `id` */
    bookmark: Partial<Bookmark> & { name: string }
    unbookmark: number
    /** replace the whole list */
    bookmarks: Array<Omit<Bookmark, 'id'>>
    scan: boolean
    /** rtl_433 on the samples of the span */
    decode: boolean
    /** this page shows the Decoder view: send what the decoder sees */
    scope: boolean
}>

/** What this browser remembers about the page: the receiver's own settings live on the uConsole. */
interface SdrPrefs {
    volume?: number
    zoom?: number
    /** the last frequency listened to in each band, by band name */
    last?: Record<string, number>
}

const PREFS_KEY = 'hub.sdr'
const DEFAULT_VOLUME = 0.8
/** Waiting before the line is tried again: longer after every failure, short again once it opened. */
const RETRY_MS = 2000
const RETRY_MAX_MS = 15000

export const loadPrefs = (): SdrPrefs => readPrefs<SdrPrefs>(PREFS_KEY, {})

export const savePrefs = (changes: SdrPrefs): void => writePrefs(PREFS_KEY, { ...loadPrefs(), ...changes })

export type Link = 'off' | 'connecting' | 'open'

/** The page's line to the receiver: its state for React, waterfall rows for whoever draws them, audio. */
export class Receiver {
    state?: SdrState
    /** what the sensor decoder stored while this page was open, the newest first */
    packets: (DecodedPacket | DecodedFrame)[] = []
    link: Link = 'off'
    /** The sound is wanted: on from the start (who opens the page came to listen), off after Mute. */
    listening = true
    private socket?: WebSocket
    private retry?: number
    private retryDelay = RETRY_MS
    private player?: PcmPlayer
    // a saved 0 is a mute, not a level: the page opens with the sound on
    private volumeValue = loadPrefs().volume || DEFAULT_VOLUME
    private wanted = false
    private readonly watchers = new Set<() => void>()
    private readonly rowWatchers = new Set<(row: Row) => void>()
    private snapshot = {}

    subscribe = (watcher: () => void) => {
        this.watchers.add(watcher)
        return () => this.watchers.delete(watcher)
    }

    /** Changes identity whenever anything React shows has changed. */
    version = () => this.snapshot

    private readonly scopeWatchers = new Set<(data: ScopeData) => void>()

    /** What the decoder sees, while somebody watches: the daemon sends it only then. */
    onScope(watcher: (data: ScopeData) => void): () => void {
        this.scopeWatchers.add(watcher)
        if (this.scopeWatchers.size === 1) {
            this.send({ scope: true })
        }
        return () => {
            this.scopeWatchers.delete(watcher)
            if (this.scopeWatchers.size === 0) {
                this.send({ scope: false })
            }
        }
    }

    onRow(watcher: (row: Row) => void): () => void {
        this.rowWatchers.add(watcher)
        return () => this.rowWatchers.delete(watcher)
    }

    private changed(): void {
        this.snapshot = {}
        this.watchers.forEach((w) => w())
    }

    /** Keep a connection while `on` (the service runs and the page is open). */
    enable(on: boolean): void {
        if (on === this.wanted) {
            return
        }
        this.wanted = on
        window.clearTimeout(this.retry)
        this.retryDelay = RETRY_MS
        if (on) {
            if (this.listening) {
                this.startAudio()
            }
            this.connect()
        } else {
            this.socket?.close()
            this.socket = undefined
            this.stopAudio()
            this.link = 'off'
            this.state = undefined
            this.changed()
        }
    }

    /** The receiver was started or stopped: the line now leads somewhere else (the daemon, or the hub for the saved settings). */
    reconnect(): void {
        if (this.wanted && this.socket) {
            window.clearTimeout(this.retry)
            this.retryDelay = RETRY_MS
            const old = this.socket
            this.socket = undefined
            old.close()
            this.connect()
        }
    }

    private connect(): void {
        const scheme = window.location.protocol === 'https:' ? 'wss' : 'ws'
        const socket = new WebSocket(`${scheme}://${window.location.host}/api/sdr/ws`)
        socket.binaryType = 'arraybuffer'
        this.socket = socket
        this.link = 'connecting'
        this.changed()
        socket.onopen = () => {
            this.link = 'open'
            this.retryDelay = RETRY_MS
            if (this.listening) {
                this.send({ audio: true })
            }
            if (this.scopeWatchers.size) {
                this.send({ scope: true })
            }
            this.changed()
        }
        socket.onmessage = (event) => {
            if (typeof event.data === 'string') {
                const message = JSON.parse(event.data) as { state?: SdrState; packet?: DecodedPacket | DecodedFrame }
                if (message.packet) {
                    this.packets = [message.packet, ...this.packets].slice(0, MAX_PACKETS)
                }
                if (message.state) {
                    this.state = message.state
                }
                this.changed()
                return
            }
            const data = event.data as ArrayBuffer
            const kind = new Uint8Array(data, 0, 1)[0]
            if (kind === 0x57) {
                const head = new DataView(data, 1, 9)
                const row = { seq: head.getUint32(0, true), level: head.getFloat32(4, true), open: head.getUint8(8) === 1, bins: new Uint8Array(data, 10) }
                this.rowWatchers.forEach((w) => w(row))
            } else if (kind === 0x53 && this.scopeWatchers.size) {
                const scope = parseScope(data)
                if (scope) {
                    this.scopeWatchers.forEach((w) => w(scope))
                }
            } else if (kind === 0x41) {
                this.player?.push(new Int16Array(data.slice(1)))
            }
        }
        socket.onclose = () => {
            if (this.socket !== socket) {
                return
            }
            this.link = 'connecting'
            this.changed()
            // the service may be starting, or the hub restarting; a hub that stays away (a deploy, no Wi-Fi) is asked less and less often
            this.retry = window.setTimeout(() => this.wanted && this.connect(), this.retryDelay)
            this.retryDelay = Math.min(this.retryDelay * 1.5, RETRY_MAX_MS)
        }
    }

    send(command: Command): void {
        if (this.socket?.readyState === WebSocket.OPEN) {
            this.socket.send(JSON.stringify(command))
        }
    }

    /** Mute / unmute. */
    listen(on: boolean): void {
        if (on === this.listening) {
            return
        }
        this.listening = on
        if (on) {
            if (this.volumeValue <= 0) {
                // the slider was left at zero: sound on must be heard
                this.volumeValue = DEFAULT_VOLUME
                savePrefs({ volume: DEFAULT_VOLUME })
            }
            this.startAudio()
        } else {
            this.stopAudio()
        }
        this.send({ audio: on })
        this.changed()
    }

    /** The sound is wanted but the browser waits for a click on the page. */
    get blocked(): boolean {
        return this.listening && !!this.player?.blocked
    }

    private startAudio(): void {
        this.player ??= new PcmPlayer(this.state?.audioRate ?? 32000, this.volumeValue, () => this.changed())
    }

    private stopAudio(): void {
        this.player?.close()
        this.player = undefined
    }

    get volume(): number {
        return this.volumeValue
    }

    setVolume(value: number): void {
        this.volumeValue = value
        savePrefs({ volume: value })
        this.player?.volume(value)
        this.changed()
    }
}

/** One receiver line for the page; connected while `enabled`, closed when the page goes away. `running`: the service state, a change connects again. */
export const useReceiver = (enabled: boolean, running: boolean): Receiver => {
    const receiver = useMemo(() => new Receiver(), [])
    useEffect(() => {
        receiver.reconnect()
    }, [receiver, running])
    useEffect(() => {
        receiver.enable(enabled)
    }, [receiver, enabled])
    useEffect(() => () => receiver.enable(false), [receiver])
    useSyncExternalStore(receiver.subscribe, receiver.version)
    return receiver
}

export const MODE_LABEL: Record<SdrMode, string> = { nfm: 'NFM', am: 'AM', usb: 'USB', lsb: 'LSB', wfm: 'WFM' }

/** What to listen with at a frequency nobody described: AM in the air bands, FM broadcast, else narrow FM. */
export const modeAt = (hz: number): { mode: SdrMode; bw: number } => {
    const m = hz / 1e6
    if ((m >= 108 && m < 137) || (m >= 225 && m < 400)) {
        return { mode: 'am', bw: 8000 }
    }
    if (m >= 87.5 && m < 108) {
        return { mode: 'wfm', bw: 200000 }
    }
    return { mode: 'nfm', bw: 12500 }
}

/** Places to start from. NOAA is the channel the alert watcher uses (the strongest found by its scan). */
export const presets = (noaa?: number): Array<Omit<Bookmark, 'id'>> => [
    { name: 'NOAA weather', freq: Math.round((noaa ?? 162.425) * 1e6), mode: 'nfm', bw: 12500 },
    { name: 'FM broadcast', freq: 98_100_000, mode: 'wfm', bw: 200000 },
    { name: 'Air emergency', freq: 121_500_000, mode: 'am', bw: 8000 },
    { name: 'Marine 16', freq: 156_800_000, mode: 'nfm', bw: 12500 },
    { name: '2 m calling', freq: 146_520_000, mode: 'nfm', bw: 12500 },
    { name: '70 cm calling', freq: 446_000_000, mode: 'nfm', bw: 12500 },
    { name: 'FRS 1', freq: 462_562_500, mode: 'nfm', bw: 12500 },
    { name: 'MURS 1', freq: 151_820_000, mode: 'nfm', bw: 12500 }
]

/** Tune to a bookmark. The mode goes first: the span is placed for it when the frequency arrives. */
export const tuneTo = (receiver: Receiver, mark: Omit<Bookmark, 'id' | 'name'>): void => {
    receiver.send({ mode: mark.mode })
    receiver.send({ bw: mark.bw, tune: mark.freq })
}

/** A stretch of spectrum with one use: how to listen there, and a label for the scale. */
export interface Band {
    name: string
    from: number
    to: number
    mode: SdrMode
    bw: number
    /** Hz per step of the buttons, the wheel and the arrow keys */
    step: number
    /** span that suits it */
    rate: number
    /** where to start the first time */
    start: number
}

/** What an RTL-SDR hears in the US, low to high. Picking one sets the mode, step and span. */
export const BANDS: Band[] = [
    { name: 'FM broadcast', from: 87.5e6, to: 108e6, mode: 'wfm', bw: 200000, step: 200000, rate: 2048000, start: 98.1e6 },
    { name: 'Air navigation', from: 108e6, to: 118e6, mode: 'am', bw: 8000, step: 50000, rate: 2048000, start: 113e6 },
    { name: 'Airband', from: 118e6, to: 137e6, mode: 'am', bw: 8000, step: 25000, rate: 2048000, start: 121.5e6 },
    { name: '2 m ham', from: 144e6, to: 148e6, mode: 'nfm', bw: 12500, step: 5000, rate: 2048000, start: 146.52e6 },
    { name: 'MURS', from: 151.8e6, to: 154.65e6, mode: 'nfm', bw: 12500, step: 12500, rate: 1024000, start: 151.82e6 },
    { name: 'Marine VHF', from: 156e6, to: 162.05e6, mode: 'nfm', bw: 12500, step: 25000, rate: 2048000, start: 156.8e6 },
    { name: 'NOAA weather', from: 162.375e6, to: 162.575e6, mode: 'nfm', bw: 12500, step: 25000, rate: 256000, start: 162.425e6 },
    { name: '1.25 m ham', from: 222e6, to: 225e6, mode: 'nfm', bw: 12500, step: 20000, rate: 2048000, start: 223.5e6 },
    { name: 'Military air', from: 225e6, to: 400e6, mode: 'am', bw: 8000, step: 25000, rate: 2048000, start: 243e6 },
    { name: '70 cm ham', from: 420e6, to: 450e6, mode: 'nfm', bw: 12500, step: 12500, rate: 2048000, start: 446e6 },
    { name: 'FRS / GMRS', from: 462.5e6, to: 467.75e6, mode: 'nfm', bw: 12500, step: 12500, rate: 1024000, start: 462.5625e6 },
    { name: '33 cm ISM', from: 902e6, to: 928e6, mode: 'nfm', bw: 12500, step: 12500, rate: 2048000, start: 915e6 }
]

export const bandAt = (hz: number): Band | undefined => BANDS.find((b) => hz >= b.from && hz <= b.to)
