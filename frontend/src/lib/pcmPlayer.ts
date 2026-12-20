const UNLOCK_EVENTS = ['pointerdown', 'keydown', 'touchend']
const TARGET = 0.2 // seconds of audio kept ahead: rides out Wi-Fi jitter
const LIMIT = 0.8

/**
 * Plays the PCM chunks as they arrive. Each chunk is scheduled right after the one before it; this works
 * over plain HTTP (an AudioWorklet needs HTTPS). The dongle's clock and the sound card's differ a little,
 * so the playback speed leans 1 % either way to keep about TARGET seconds queued.
 */
export class PcmPlayer {
    private readonly context: AudioContext
    private readonly gain: GainNode
    private next = 0
    private readonly unlock = () => void this.context.resume()

    constructor(
        private readonly rate: number,
        volume: number,
        onChange: () => void
    ) {
        try {
            // the stream's own rate: the browser has nothing to resample at chunk edges
            this.context = new AudioContext({ sampleRate: rate })
        } catch {
            this.context = new AudioContext()
        }
        this.gain = this.context.createGain()
        this.gain.gain.value = volume
        this.gain.connect(this.context.destination)
        this.context.onstatechange = () => {
            if (!this.blocked) {
                UNLOCK_EVENTS.forEach((name) => document.removeEventListener(name, this.unlock, true))
            }
            onChange()
        }
        // A browser may refuse sound until the page is touched (always on a fresh load, and Safari
        // every time): the first click or key anywhere on the page then starts it.
        UNLOCK_EVENTS.forEach((name) => document.addEventListener(name, this.unlock, true))
        void this.context.resume()
    }

    /** The browser has not let the sound start yet. */
    get blocked(): boolean {
        return this.context.state !== 'running'
    }

    push(pcm: Int16Array): void {
        if (this.blocked) {
            return // its clock stands still: nothing can be scheduled
        }
        const buffer = this.context.createBuffer(1, pcm.length, this.rate)
        const data = buffer.getChannelData(0)
        for (let i = 0; i < pcm.length; i++) {
            data[i] = pcm[i] / 32768
        }
        const now = this.context.currentTime
        let ahead = this.next - now
        if (ahead < 0.01) {
            // the start, or the queue ran dry
            this.next = now + TARGET
            ahead = TARGET
        } else if (ahead > LIMIT) {
            return // a burst after a stall: drop it instead of playing late
        }
        const source = this.context.createBufferSource()
        source.buffer = buffer
        const speed = ahead > TARGET * 1.5 ? 1.01 : ahead < TARGET * 0.5 ? 0.99 : 1
        source.playbackRate.value = speed
        source.connect(this.gain)
        source.start(this.next)
        this.next += buffer.duration / speed
    }

    volume(value: number): void {
        this.gain.gain.value = value
    }

    close(): void {
        UNLOCK_EVENTS.forEach((name) => document.removeEventListener(name, this.unlock, true))
        this.context.onstatechange = null
        void this.context.close()
    }
}
