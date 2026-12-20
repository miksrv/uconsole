/**
 * Meshtastic channel links (`https://meshtastic.org/e/#<ChannelSet>`, the QR code of a channel): the part after
 * `#` is a protobuf ChannelSet in base64url. Only what adding a channel needs is read: name, key, uplink /
 * downlink of each channel. The LoRa settings a link may carry are left alone: they would change the radio.
 */

export interface LinkedChannel {
    name: string
    /** the key in base64 ('' = no encryption, 'AQ==' = the default public key) */
    psk: string
    uplink: boolean
    downlink: boolean
}

interface ChannelLink {
    channels: LinkedChannel[]
}

export const CHANNEL_LINK = /^https?:\/\/(www\.)?meshtastic\.org\/[ev]\//i

const fromBase64Url = (text: string): Uint8Array => {
    const b64 = text.replace(/-/g, '+').replace(/_/g, '/')
    const raw = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4))
    return Uint8Array.from(raw, (c) => c.charCodeAt(0))
}

const toBase64 = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes))

/** The fields of one protobuf message: field number → values (numbers for varints, bytes for the rest). */
const fields = (bytes: Uint8Array): Map<number, (number | Uint8Array)[]> => {
    const out = new Map<number, (number | Uint8Array)[]>()
    let i = 0
    const varint = (): number => {
        let value = 0
        let shift = 0
        for (;;) {
            if (i >= bytes.length) {
                throw new Error('truncated')
            }
            const b = bytes[i++]
            value += (b & 0x7f) * 2 ** shift
            if (!(b & 0x80)) {
                return value
            }
            shift += 7
        }
    }
    while (i < bytes.length) {
        const tag = varint()
        const field = Math.floor(tag / 8)
        let value: number | Uint8Array
        switch (tag & 7) {
            case 0:
                value = varint()
                break
            case 1:
                value = bytes.subarray(i, (i += 8))
                break
            case 2: {
                const length = varint()
                value = bytes.subarray(i, (i += length))
                break
            }
            case 5:
                value = bytes.subarray(i, (i += 4))
                break
            default:
                throw new Error('unknown wire type')
        }
        if (i > bytes.length) {
            throw new Error('truncated')
        }
        out.set(field, [...(out.get(field) ?? []), value])
    }
    return out
}

/** The channels of a Meshtastic link, or null when the text is not one. */
export const parseChannelLink = (url: string): ChannelLink | null => {
    if (!CHANNEL_LINK.test(url)) {
        return null
    }
    try {
        const data = new URL(url).hash.slice(1)
        if (!data) {
            return null
        }
        const set = fields(fromBase64Url(data))
        const channels = (set.get(1) ?? []).flatMap((value) => {
            if (!(value instanceof Uint8Array)) {
                return []
            }
            const settings = fields(value)
            const name = settings.get(3)?.[0]
            const psk = settings.get(2)?.[0]
            return [
                {
                    name: name instanceof Uint8Array ? new TextDecoder().decode(name) : '',
                    psk: psk instanceof Uint8Array ? toBase64(psk) : '',
                    uplink: settings.get(5)?.[0] === 1,
                    downlink: settings.get(6)?.[0] === 1
                }
            ]
        })
        return channels.length ? { channels } : null
    } catch {
        return null
    }
}
