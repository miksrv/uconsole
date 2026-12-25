import React, { useEffect, useState } from 'react'

/** A QR code on a white plate (scanners need the light background in the dark theme too). */
export const Qr: React.FC<{ text: string; label: string; size?: number }> = ({ text, label, size = 168 }) => {
    const [src, setSrc] = useState<string>()
    useEffect(() => {
        let gone = false
        // Loaded only when a code is on screen: it stays out of the first script.
        void import('qrcode')
            .then((qr) => qr.toDataURL(text, { margin: 1, width: size * 2 }))
            .then((url) => !gone && setSrc(url))
            // the chunk is gone after a deploy, or the text is too long for a code: the plate stays empty
            .catch(() => undefined)
        return () => {
            gone = true
        }
    }, [text, size])
    return (
        <span
            className='qr'
            style={{ width: size, height: size }}
        >
            {src && (
                <img
                    src={src}
                    alt={label}
                    width={size}
                    height={size}
                />
            )}
        </span>
    )
}

/** WIFI: payload understood by iOS and Android cameras. */
export const wifiQr = (ssid: string, password: string) => {
    const escape = (s: string) => s.replace(/([\\;,:"])/g, '\\$1')
    return `WIFI:T:WPA;S:${escape(ssid)};P:${escape(password)};;`
}
