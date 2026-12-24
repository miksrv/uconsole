/** What a decoder sees, as the daemons send it (hub/sdr_scope.py): reading the messages, and a socket of them. */
import type { ScopeData } from './receiver'

/** A binary message that starts with "S"; undefined: not one of them. */
export const parseScope = (data: ArrayBuffer): ScopeData | undefined => {
    if (data.byteLength < 4 || new Uint8Array(data, 0, 1)[0] !== 0x53) {
        return undefined
    }
    const type = new Uint8Array(data, 1, 1)[0]
    if (type === 1 && data.byteLength >= 10) {
        const head = new DataView(data, 2, 8)
        const waves = head.getUint16(2, true)
        if (10 + waves + head.getUint16(4, true) > data.byteLength) {
            return undefined // cut short
        }
        return {
            kind: 'sonde',
            baud: head.getUint16(0, true),
            wave: new Int8Array(data, 10, waves),
            bits: new Uint8Array(data, 10 + waves, head.getUint16(4, true)),
            sync: head.getInt16(6, true)
        }
    }
    if (type === 2) {
        const count = new DataView(data, 2, 2).getUint16(0, true)
        return 4 + count > data.byteLength ? undefined : { kind: 'span', levels: new Uint8Array(data, 4, count) }
    }
    return undefined
}

const RETRY_MS = 3000

/**
 * The pictures of a service's decoder (`/api/sondes/scope`), for the Decoder window: connected while somebody
 * watches, and again after the service was not there. The service computes them only for a connected page.
 */
export const scopeSocket =
    (path: string) =>
    (watcher: (data: ScopeData) => void): (() => void) => {
        let socket: WebSocket | undefined
        let timer = 0
        let closed = false
        const connect = () => {
            window.clearTimeout(timer)
            if (closed || document.hidden || socket) {
                return // a hidden tab watches nothing: the service would compute the pictures for nobody
            }
            const opened = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${path}`)
            socket = opened
            opened.binaryType = 'arraybuffer'
            opened.onmessage = (event) => {
                const scope = event.data instanceof ArrayBuffer ? parseScope(event.data) : undefined
                if (scope) {
                    watcher(scope)
                }
            }
            opened.onclose = (event) => {
                if (socket === opened) {
                    socket = undefined
                }
                if (!closed && event.code !== 4401) {
                    timer = window.setTimeout(connect, RETRY_MS)
                }
            }
        }
        const visibility = () => {
            if (document.hidden) {
                window.clearTimeout(timer)
                socket?.close()
                socket = undefined
            } else {
                connect()
            }
        }
        document.addEventListener('visibilitychange', visibility)
        connect()
        return () => {
            closed = true
            document.removeEventListener('visibilitychange', visibility)
            window.clearTimeout(timer)
            socket?.close()
        }
    }
