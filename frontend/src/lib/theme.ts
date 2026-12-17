/**
 * Light or dark: the choice lives in `localStorage` (`hub.theme`, a plain word), `system`
 * follows the browser's preference. `<html data-theme>` carries the resolved
 * value for the stylesheet; the inline script in index.html sets it before
 * the first paint from the same key, so a reload never flashes the other
 * theme. The PWA's theme-color follows, so the phone's status bar matches.
 */

import { useEffect, useState } from 'react'

import { readPref, removePref, writePref } from './prefs'

export type ThemeChoice = 'system' | 'light' | 'dark'
export type Theme = 'light' | 'dark'

const STORAGE_KEY = 'hub.theme'
const EVENT = 'hub.theme'
const THEME_COLOR: Record<Theme, string> = { light: '#f7f6f2', dark: '#171716' }

export function themeChoice(): ThemeChoice {
    const v = readPref(STORAGE_KEY)
    return v === 'light' || v === 'dark' ? v : 'system'
}

function systemTheme(): Theme {
    return typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

/** What is on screen now. */
function currentTheme(): Theme {
    const choice = themeChoice()
    return choice === 'system' ? systemTheme() : choice
}

/** Write the resolved theme to the document; called at start, on a change and when the OS flips. */
export function applyTheme(): Theme {
    const theme = currentTheme()
    document.documentElement.dataset.theme = theme
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', THEME_COLOR[theme])
    return theme
}

export function setTheme(choice: ThemeChoice): void {
    // private mode: the write is dropped and the choice lasts for this page
    if (choice === 'system') removePref(STORAGE_KEY)
    else writePref(STORAGE_KEY, choice)
    applyTheme()
    window.dispatchEvent(new Event(EVENT))
}

/** The sidebar's switch: dark ↔ light from whatever is on screen now (a `system` choice becomes explicit). */
export function toggleTheme(): Theme {
    const next: Theme = currentTheme() === 'dark' ? 'light' : 'dark'
    setTheme(next)
    return next
}

/** Keep the document in step with the OS while the choice is `system`; returns the unsubscribe. */
export function watchSystemTheme(): () => void {
    if (typeof matchMedia !== 'function') return () => {}
    const media = matchMedia('(prefers-color-scheme: dark)')
    const onChange = () => {
        if (themeChoice() === 'system') {
            applyTheme()
            window.dispatchEvent(new Event(EVENT))
        }
    }
    media.addEventListener('change', onChange)
    return () => media.removeEventListener('change', onChange)
}

/** Subscribe to theme changes made anywhere in the page; returns the unsubscribe. */
export function onThemeChange(fn: () => void): () => void {
    window.addEventListener(EVENT, fn)
    return () => window.removeEventListener(EVENT, fn)
}

/** The theme on screen, followed while it changes. */
export const useTheme = (): Theme => {
    const [theme, setTheme] = useState<Theme>(currentTheme)
    useEffect(() => onThemeChange(() => setTheme(currentTheme())), [])
    return theme
}
