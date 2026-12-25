import { useEffect, useLayoutEffect, useRef, useState } from 'react'

/** The page keeps this many rows: a busy sky sends hundreds of messages a second. */
const CAP = 20000
/** New rows asked for at once. */
const NEWS_MAX = 1000
/** Rows drawn above and below the visible ones. */
const OVERSCAN = 15

/**
 * A log that grows while it is watched (the packet logs): the newest rows on top, older pages load
 * while scrolling down, new rows come in on top every `poll` ms unless `paused` or the tab is hidden.
 * Only the rows in view are drawn: every row is one line of `row` px, the rest is two spacers.
 * - `load`: rows newest first; with `before` the page older than that id, with `after` what is newer;
 * - `deps`: the filter (search, kind); a change starts over from the newest row. The rows on the screen stay
 *   until the new first page comes (`pending` meanwhile): a filter change never flashes an empty log.
 * `scroller` goes on the scrolling element; `first` and `last` are the slice of `all` to draw.
 */
export const useLiveLog = <T extends { id: number }>(
    load: (range: { before?: number; after?: number; limit: number }) => Promise<T[]>,
    deps: readonly unknown[],
    { row, page, poll, paused = false }: { row: number; page: number; poll: number; paused?: boolean }
) => {
    const [rows, setRows] = useState<T[]>()
    const [ended, setEnded] = useState(false)
    const [loading, setLoading] = useState(false)
    const [error, setError] = useState<string>()
    const [pending, setPending] = useState(false)
    const scroller = useRef<HTMLDivElement>(null)
    const [view, setView] = useState({ top: 0, height: 800 })
    // rows added on top while scrolled down: the view is moved by as much, so what is read stays put
    const shift = useRef(0)
    const loadRef = useRef(load)
    loadRef.current = load

    // a new filter starts over from the newest row
    const generation = useRef(0)
    useEffect(() => {
        generation.current += 1
        const mine = generation.current
        setPending(true)
        void loadRef
            .current({ limit: page })
            .then((answer) => {
                if (mine === generation.current) {
                    scroller.current?.scrollTo({ top: 0 })
                    setRows(answer)
                    setEnded(answer.length < page)
                    setError(undefined)
                }
            })
            .catch((e: Error) => {
                if (mine === generation.current) {
                    setRows([])
                    setError(e.message)
                }
            })
            .finally(() => mine === generation.current && setPending(false))
    }, deps) // eslint-disable-line react-hooks/exhaustive-deps

    // the next page, when the end of what is loaded comes into view
    const oldest = rows?.length ? rows[rows.length - 1].id : undefined
    const needMore = rows !== undefined && !pending && !ended && !loading && (view.top + view.height) / row > rows.length - OVERSCAN * 2
    useEffect(() => {
        if (!needMore || oldest === undefined) {
            return
        }
        const mine = generation.current
        setLoading(true)
        void loadRef
            .current({ before: oldest, limit: page })
            .then((answer) => {
                if (mine === generation.current) {
                    setRows((previous) => [...(previous ?? []), ...answer])
                    setEnded(answer.length < page)
                }
            })
            .then(() => setLoading(false))
            // the end is still in view: without a pause the next try would follow at once
            .catch(() => window.setTimeout(() => setLoading(false), 3000))
    }, [needMore, oldest]) // eslint-disable-line react-hooks/exhaustive-deps

    // what is new, on top
    const newest = rows?.length ? rows[0].id : 0
    const newestRef = useRef(newest)
    newestRef.current = newest
    const loaded = rows !== undefined
    useEffect(() => {
        if (paused || !loaded || pending) {
            return
        }
        const mine = generation.current
        const tick = async () => {
            if (document.visibilityState !== 'visible') {
                return
            }
            const after = newestRef.current
            const fresh = await loadRef.current({ after, limit: NEWS_MAX }).catch(() => undefined)
            if (!fresh?.length || mine !== generation.current || after !== newestRef.current) {
                return
            }
            if (fresh.length >= NEWS_MAX) {
                // more came than one answer holds: what lies between is loaded by scrolling, as on a new start
                scroller.current?.scrollTo({ top: 0 })
                setRows(fresh)
                setEnded(false)
                return
            }
            if ((scroller.current?.scrollTop ?? 0) > 0) {
                shift.current += fresh.length * row
            }
            setRows((previous) => [...fresh, ...(previous ?? [])].slice(0, CAP))
        }
        const timer = window.setInterval(() => void tick(), poll)
        return () => window.clearInterval(timer)
    }, [paused, loaded, pending, poll, row, ...deps]) // eslint-disable-line react-hooks/exhaustive-deps

    useLayoutEffect(() => {
        if (shift.current && scroller.current) {
            scroller.current.scrollTop += shift.current
            shift.current = 0
        }
    }, [rows])

    useEffect(() => {
        const el = scroller.current
        if (!el) {
            return
        }
        let frame = 0
        const measure = () => {
            frame = 0
            setView({ top: el.scrollTop, height: el.clientHeight })
        }
        const later = () => {
            frame ||= requestAnimationFrame(measure)
        }
        measure()
        el.addEventListener('scroll', later, { passive: true })
        const resize = new ResizeObserver(later)
        resize.observe(el)
        return () => {
            cancelAnimationFrame(frame)
            el.removeEventListener('scroll', later)
            resize.disconnect()
        }
    }, [])

    const all = rows ?? []
    const first = Math.max(0, Math.floor(view.top / row) - OVERSCAN)
    const last = Math.min(all.length, Math.ceil((view.top + view.height) / row) + OVERSCAN)
    return {
        all,
        loaded,
        pending,
        ended,
        error,
        scroller,
        first,
        last,
        shown: all.slice(first, last)
    }
}
