import { useCallback, useEffect, useRef, useState } from 'react'

import { PcmPlayer } from './pcmPlayer'

const RATE = 22050 // alerts.AUDIO_RATE on the hub

/**
 * The broadcast the NOAA watcher hears, played in this browser. `on` is what the user asked for;
 * `blocked` says the browser still waits for a click before it plays. The line closes by itself
 * when the watcher stops (the dongle went to another service), and the sound goes off with it.
 */
export const useNoaaAudio = (): { on: boolean; blocked: boolean; toggle: () => void; stop: () => void } => {
    const [on, setOn] = useState(false)
    const [, redraw] = useState(0)
    const player = useRef<PcmPlayer>(undefined)
    const socket = useRef<WebSocket>(undefined)

    const stop = useCallback(() => {
        socket.current?.close()
        socket.current = undefined
        player.current?.close()
        player.current = undefined
        setOn(false)
    }, [])

    const start = useCallback(() => {
        const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/alerts/audio`)
        ws.binaryType = 'arraybuffer'
        const audio = new PcmPlayer(RATE, 1, () => redraw((n) => n + 1))
        ws.onmessage = (event) => {
            const data = event.data as ArrayBuffer
            audio.push(new Int16Array(data, 0, data.byteLength >> 1))
        }
        ws.onclose = () => {
            if (socket.current === ws) {
                stop()
            }
        }
        socket.current = ws
        player.current = audio
        setOn(true)
    }, [stop])

    useEffect(() => stop, [stop])

    return { on, blocked: on && !!player.current?.blocked, toggle: on ? stop : start, stop }
}
