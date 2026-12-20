import { useCallback, useEffect, useRef, useState } from 'react'

import { UnauthorizedError } from './api'

/** Dispatched on `window` when the session ended: the app shows the sign-in page. */
export const SIGNED_OUT = 'hub:signed-out'

/**
 * Calls `load` now and every `interval` ms while the tab is visible. With `hiddenInterval`, also every
 * that many ms while it is hidden: for what the tab's icon and sound tell (mesh messages, alerts).
 * `deps`: what the request depends on (a range, an id); a change asks again at once.
 * An answer equal to the one before keeps the old object, so nothing is drawn again for it.
 */
export const usePoll = <T>(load: () => Promise<T>, interval: number, hiddenInterval?: number, deps: readonly unknown[] = []) => {
    const [data, setData] = useState<T>()
    const [error, setError] = useState<Error>()
    const loadRef = useRef(load)
    loadRef.current = load

    // Only the answer to the latest request counts: a slow earlier one must not replace it
    // (the chat of the conversation just left, the stats of the range just changed).
    const latest = useRef(0)
    // A request started by the timer is still out: the next tick waits for it. Otherwise, on a link
    // slower than the interval, every answer would be dropped as stale and the page would stand still.
    const flying = useRef(0)
    const text = useRef<string>(undefined)

    const refresh = useCallback(async () => {
        const mine = ++latest.current
        flying.current++
        try {
            const value = await loadRef.current()
            if (mine !== latest.current) {
                return
            }
            let json: string | undefined
            try {
                json = JSON.stringify(value)
            } catch {
                json = undefined
            }
            if (json === undefined || json !== text.current) {
                text.current = json
                setData(value)
            }
            setError(undefined)
        } catch (e) {
            if (e instanceof UnauthorizedError) {
                window.dispatchEvent(new Event(SIGNED_OUT))
            }
            if (mine === latest.current) {
                setError(e as Error)
            }
        } finally {
            flying.current--
        }
    }, [])

    useEffect(() => {
        void refresh()
        let last = Date.now()
        const timer = window.setInterval(() => {
            if (flying.current > 0) {
                return
            }
            if (document.visibilityState === 'visible' || (hiddenInterval && Date.now() - last >= hiddenInterval - 100)) {
                last = Date.now()
                void refresh()
            }
        }, interval)
        const onVisible = () => document.visibilityState === 'visible' && void refresh()
        document.addEventListener('visibilitychange', onVisible)
        return () => {
            window.clearInterval(timer)
            document.removeEventListener('visibilitychange', onVisible)
        }
    }, [interval, hiddenInterval, refresh, ...deps]) // eslint-disable-line react-hooks/exhaustive-deps

    const set = useCallback((value: T | undefined) => {
        // a request already out would put the older answer back when it lands
        latest.current++
        text.current = undefined
        setData(value)
    }, [])

    return { data, error, refresh, setData: set }
}
