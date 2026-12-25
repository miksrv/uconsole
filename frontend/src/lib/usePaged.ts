import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

export interface Page<T> {
    rows: T[]
    total: number
}

/**
 * A long list loaded a page at a time while it is scrolled (like the packet logs).
 * - `key`: what the list shows (search, filter, sort); a new key starts again from the top.
 * - the first page comes at once; `sentinel` goes on an element after the last row: when it comes near
 *   the view, the next page is asked for and added;
 * - every `pollMs` (while the tab is visible) the rows already loaded are asked for again, so they stay fresh;
 *   `refresh()` does the same at once (after the page itself changed a row).
 * A new key keeps the rows on the screen until its first page comes (`pending` meanwhile), then puts that
 * page in their place at once and scrolls `scroller` to the top: a filter change never flashes "nothing here".
 */
export const usePaged = <T>(
    load: (offset: number, limit: number) => Promise<Page<T>>,
    key: string,
    rowKey: (row: T) => string | number,
    { page = 100, pollMs = 15000 }: { page?: number; pollMs?: number } = {}
) => {
    const [state, setState] = useState<{
        key: string
        rows: T[]
        total: number
    }>()
    const [error, setError] = useState<Error>()
    const loadRef = useRef(load)
    loadRef.current = load
    const rowKeyRef = useRef(rowKey)
    rowKeyRef.current = rowKey
    const stateRef = useRef(state)
    stateRef.current = state
    const busy = useRef(false)
    const scroller = useRef<HTMLDivElement>(null)

    // the list asked for now: an answer for another one came too late and is dropped
    const keyRef = useRef(key)
    keyRef.current = key
    // counts failed "next page" requests: the sentinel is observed again after one
    const [retry, setRetry] = useState(0)

    const first = useCallback(() => {
        void loadRef
            .current(0, page)
            .then((answer) => {
                if (keyRef.current === key) {
                    setState({ key, rows: answer.rows, total: answer.total })
                    setError(undefined)
                }
            })
            .catch((e: Error) => keyRef.current === key && setError(e))
    }, [key, page])

    // a new list: the first page
    useEffect(() => {
        setError(undefined)
        first()
    }, [first])

    // ask again for what is loaded (the poll, or at once after a change: a row deleted, renamed)
    const refresh = useCallback(() => {
        const now = stateRef.current
        if (!now || now.key !== key) {
            // the first page never came (the hub was restarting): the poll tries it again
            first()
            return
        }
        void loadRef
            .current(0, Math.max(page, now.rows.length))
            .then((answer) => {
                if (keyRef.current === key && stateRef.current?.key === key) {
                    // the hub gives a few hundred rows at most: what was loaded below them stays
                    const asked = new Set(answer.rows.map(rowKeyRef.current))
                    const capped = answer.rows.length < Math.min(now.rows.length, answer.total)
                    const tail = capped ? stateRef.current.rows.slice(answer.rows.length).filter((r) => !asked.has(rowKeyRef.current(r))) : []
                    setState({ key, rows: [...answer.rows, ...tail], total: answer.total })
                    setError(undefined)
                }
            })
            .catch(() => undefined)
    }, [key, page, first])

    // keep what is loaded fresh
    useEffect(() => {
        const timer = window.setInterval(() => {
            if (document.visibilityState === 'visible' && !busy.current) {
                refresh()
            }
        }, pollMs)
        return () => window.clearInterval(timer)
    }, [refresh, pollMs])

    const more = useCallback(() => {
        const now = stateRef.current
        if (!now || now.key !== key || busy.current || now.rows.length >= now.total) {
            return
        }
        busy.current = true
        void loadRef
            .current(now.rows.length, page)
            .then((answer) => {
                setState((previous) => {
                    if (!previous || previous.key !== key) {
                        return previous
                    }
                    // the order may have moved since the last page: no row twice
                    const seen = new Set(previous.rows.map(rowKeyRef.current))
                    return {
                        key,
                        rows: [...previous.rows, ...answer.rows.filter((r) => !seen.has(rowKeyRef.current(r)))],
                        total: answer.total
                    }
                })
            })
            // the end is still in view, so the observer would stay silent: watch it anew a little later
            .catch(() => window.setTimeout(() => setRetry((n) => n + 1), 3000))
            .finally(() => {
                busy.current = false
            })
    }, [key, page])

    // the element after the last row: near the view means "load more"
    const observer = useRef<IntersectionObserver>(undefined)
    const sentinel = useCallback(
        (element: HTMLElement | null) => {
            observer.current?.disconnect()
            if (!element) {
                return
            }
            observer.current = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && more(), { rootMargin: '400px 0px' })
            observer.current.observe(element)
        },
        // observed again after each page: if the end is still in view, the next page follows
        [more, state?.rows.length, retry] // eslint-disable-line react-hooks/exhaustive-deps
    )

    // the first page of a new list starts at its top
    const shownKey = state?.key
    useLayoutEffect(() => {
        scroller.current?.scrollTo({ top: 0 })
    }, [shownKey])

    // the list on the screen: the new one, or the one before while the new one loads
    const pending = state !== undefined && state.key !== key
    return {
        rows: state?.rows ?? [],
        total: state?.total ?? 0,
        loaded: state !== undefined,
        pending,
        // the old list must not ask for its next pages
        ended: state ? pending || state.rows.length >= state.total : false,
        error,
        sentinel,
        refresh,
        scroller
    }
}
