import { useCallback, useState } from 'react'

/*
 * Choices kept in the browser (`localStorage`, one JSON object per key). Private mode or a full
 * store must never break a page: reading falls back to the defaults, a failed write is dropped
 * and the choice lasts until the page is closed.
 */

/** The object stored under `key` over `defaults`; the defaults alone when there is none or it cannot be read. */
export const readPrefs = <T extends object>(key: string, defaults: T): T => {
    try {
        const saved: unknown = JSON.parse(localStorage.getItem(key) ?? '{}')
        return saved && typeof saved === 'object' && !Array.isArray(saved) ? { ...defaults, ...(saved as Partial<T>) } : defaults
    } catch {
        return defaults
    }
}

export const writePrefs = (key: string, value: unknown): void => {
    try {
        localStorage.setItem(key, JSON.stringify(value))
    } catch {
        // private mode: the choice lasts until the page is closed
    }
}

/** One plain value (a flag, a number) under its own key. */
export const readPref = (key: string): string | null => {
    try {
        return localStorage.getItem(key)
    } catch {
        return null
    }
}

export const writePref = (key: string, value: string): void => {
    try {
        localStorage.setItem(key, value)
    } catch {
        // private mode
    }
}

export const removePref = (key: string): void => {
    try {
        localStorage.removeItem(key)
    } catch {
        // private mode
    }
}

/** A page's choices as state: `update(patch)` changes and stores them. `read` replaces the plain read (nested defaults). */
export const usePrefs = <T extends object>(key: string, defaults: T, read: () => T = () => readPrefs(key, defaults)) => {
    const [prefs, setPrefs] = useState(read)
    const update = useCallback(
        (patch: Partial<T>) =>
            setPrefs((previous) => {
                const next = { ...previous, ...patch }
                writePrefs(key, next)
                return next
            }),
        [key]
    )
    return [prefs, update] as const
}

/** The Map page's choices (basemap, layers, coordinate format): other maps read the basemap and the format from here. */
export const MAP_PREFS_KEY = 'hub.map'
