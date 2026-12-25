export const formatBytes = (bytes: number): string => {
    const units = ['B', 'KB', 'MB', 'GB', 'TB']
    let value = bytes
    let unit = 0
    while (value >= 1023.5 && unit < units.length - 1) {
        value /= 1024
        unit++
    }
    return `${value.toFixed(value < 10 && unit > 0 ? 1 : 0)} ${units[unit]}`
}

/**
 * A length of time in seconds: "40 s", "5 min", "2 h 30 min", "3 d 4 h".
 * Under `secondsUnder` seconds it is told in seconds.
 */
export const formatDuration = (seconds: number, secondsUnder = 60): string => {
    const s = Math.max(0, Math.round(seconds))
    if (s < secondsUnder) {
        return `${s} s`
    }
    const days = Math.floor(s / 86400)
    const hours = Math.floor((s % 86400) / 3600)
    const minutes = Math.floor((s % 3600) / 60)
    if (days > 0) {
        return `${days} d ${hours} h`
    }
    if (hours > 0) {
        return `${hours} h ${minutes} min`
    }
    return `${minutes} min`
}

export const percent = (part: number, total: number): number => (total > 0 ? Math.round((part / total) * 100) : 0)

export type Tone = 'green' | 'amber' | 'red'

/** Meter tone for "more is worse" values (CPU, memory, disk). */
export const loadTone = (value: number): Tone => (value >= 90 ? 'red' : value >= 70 ? 'amber' : 'green')

/** Meter tone for the battery: less is worse. */
export const batteryTone = (value: number): Tone => (value <= 15 ? 'red' : value <= 30 ? 'amber' : 'green')

/** "1.2 MB/s", "340 KB/s", "0 B/s" */
export const formatRate = (bytesPerSecond: number | null | undefined): string =>
    bytesPerSecond === null || bytesPerSecond === undefined ? '…' : `${formatBytes(bytesPerSecond)}/s`

export const dateTime = (unix: number | null | undefined): string =>
    unix ? new Date(unix * 1000).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '—'

/** A day without the time: "Dec 18, 2026" */
export const dateOnly = (unix: number): string => new Date(unix * 1000).toLocaleDateString([], { dateStyle: 'medium' })

/** A level against another, with its sign: "+3.2 dB" */
export const signedDb = (db: number): string => `${db >= 0 ? '+' : ''}${db.toFixed(1)} dB`

export const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? '' : 's'}`

/** A Bluetooth device's maker and kind, 'Apple · Find My beacon', and 'yours' when paired with the uConsole. */
export const bluetoothKind = (d?: { maker?: string; what?: string; own?: boolean } | null): string =>
    [d?.maker, d?.what, d?.own ? 'yours' : ''].filter(Boolean).join(' · ')

/** Wi-Fi signal (dBm) as 1 to 4 bars. */
export const signalBars = (dbm: number): 1 | 2 | 3 | 4 => (dbm >= -55 ? 4 : dbm >= -67 ? 3 : dbm >= -75 ? 2 : 1)

/** Wi-Fi signal (dBm) as a rough quality word: the same steps as the bars. */
export const signalQuality = (dbm: number): string => (['weak', 'fair', 'good', 'excellent'] as const)[signalBars(dbm) - 1]

/** The IPv4 addresses of the interfaces that are up: where the hub can be opened from another device. */
export const ipv4Addresses = (interfaces?: { up: boolean; addresses: string[] }[]): string[] =>
    interfaces?.filter((i) => i.up).flatMap((i) => i.addresses.filter((a) => !a.includes(':'))) ?? []

/**
 * "now", "5 min ago", "3 h ago", "2 d ago". `now`: the clock to count from (the hub's, where the
 * browser's may be off). `seconds`: the first two minutes are told in seconds ("12 s ago").
 */
export const timeAgo = (unixSeconds: number | null | undefined, { now, seconds: fine }: { now?: number; seconds?: boolean } = {}): string => {
    if (!unixSeconds) {
        return 'never'
    }
    const seconds = (now ?? Date.now() / 1000) - unixSeconds
    if (fine ? seconds < 2 : seconds < 60) {
        return 'now'
    }
    if (fine && seconds < 120) {
        return `${Math.round(seconds)} s ago`
    }
    if (seconds < 3600) {
        return `${Math.floor(seconds / 60)} min ago`
    }
    if (seconds < 86400) {
        return `${Math.floor(seconds / 3600)} h ago`
    }
    return `${Math.floor(seconds / 86400)} d ago`
}

/** How long ago, in one unit, for tight places (a cluster's list): "now", "38m", "2h", "3d". */
export const shortAgo = (unixSeconds: number, now = Date.now() / 1000): string => {
    const seconds = now - unixSeconds
    return seconds < 60
        ? 'now'
        : seconds < 3600
          ? `${Math.floor(seconds / 60)}m`
          : seconds < 86400
            ? `${Math.floor(seconds / 3600)}h`
            : `${Math.floor(seconds / 86400)}d`
}

/** The time of day: "14:05" in the browser's way, or with `seconds` "14:05:09" on a 24-hour clock (logs). */
export const clockTime = (unixSeconds: number, seconds = false): string =>
    new Date(unixSeconds * 1000).toLocaleTimeString(
        [],
        seconds ? { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false } : { hour: '2-digit', minute: '2-digit' }
    )

/** Time for a chat message: "14:05" today, "Dec 12, 14:05" otherwise. */
export const messageTime = (unixSeconds: number): string => {
    const date = new Date(unixSeconds * 1000)
    const time = clockTime(unixSeconds)
    if (date.toDateString() === new Date().toDateString()) {
        return time
    }
    return `${date.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${time}`
}

/** Metres up to a kilometre, then kilometres: "350 m", "1.5 km". */
export const formatMeters = (m: number): string => (m < 999.5 ? `${Math.round(m)} m` : formatKm(m / 1000))

/** Kilometres: "7.4 km", "112 km". */
export const formatKm = (km: number): string => `${km >= 10 ? km.toFixed(0) : km.toFixed(1)} km`

/** Hz as MHz with a fixed number of digits, no unit: "162.5500". */
export const mhz = (hz: number, digits = 4): string => (hz / 1e6).toFixed(digits)

/** Hz as MHz without trailing zeros, with the unit: "433.92 MHz". */
export const mhzLabel = (hz: number): string => `${+(hz / 1e6).toFixed(3)} MHz`

/** A width or a step: 2048000 -> "2.05 MHz", 12500 -> "12.5 kHz", 100 -> "100 Hz"; `digits` after the point for kHz. */
export const hzLabel = (hz: number, digits = 2): string =>
    hz >= 1e6 ? `${+(hz / 1e6).toFixed(3)} MHz` : hz >= 1000 ? `${+(hz / 1000).toFixed(digits)} kHz` : `${Math.round(hz)} Hz`

/** 75 -> "1:15": the length of a recording. */
export const minSec = (seconds: number): string => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`

/**
 * What the battery is doing, in a few words: "2 h 30 min left", "full in 40 min", "on AC".
 * `long`: the wording of the Power page, where there is room ("about 2 h 30 min left", "on AC, fully charged").
 */
export const batteryEstimate = (
    b: { status: string; acOnline: boolean; hoursLeft: number | null; hoursToFull: number | null },
    long = false
): string => {
    const about = long ? 'about ' : ''
    if (b.status === 'Discharging') {
        return b.hoursLeft !== null ? `${about}${formatDuration(Math.max(60, b.hoursLeft * 3600))} left` : long ? 'estimating…' : 'on battery'
    }
    if (b.status === 'Charging') {
        return b.hoursToFull ? `full in ${about}${formatDuration(b.hoursToFull * 3600)}` : 'charging'
    }
    return b.acOnline ? (long ? 'on AC, fully charged' : 'on AC') : b.status.toLowerCase()
}
