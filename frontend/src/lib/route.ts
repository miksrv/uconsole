import { useEffect, useState } from 'react'

export type Page =
    | 'overview'
    | 'journal'
    | 'labels'
    | 'console'
    | 'map'
    | 'gps'
    | 'mesh'
    | 'adsb'
    | 'sensors'
    | 'sondes'
    | 'noaa'
    | 'sdr'
    | 'ai'
    | 'power'
    | 'network'
    | 'settings'

const PAGES: Page[] = ['journal', 'labels', 'console', 'map', 'gps', 'mesh', 'adsb', 'sensors', 'sondes', 'noaa', 'sdr', 'ai', 'power', 'network', 'settings']

/** Pages live in the hash (`#/mesh`), so the desktop widget and service links can open one directly. */
const pageFromHash = (): Page => {
    const name = window.location.hash.replace(/^#\/?/, '').split(/[/?]/)[0]
    return PAGES.find((p) => p === name) ?? 'overview'
}

export const hrefOf = (page: Page): string => (page === 'overview' ? '#/' : `#/${page}`)

const HOME_EVENT = 'hub:section-home'
let visits = 0

/**
 * A click on the sidebar item of the section one is in: back to the section's start (its first tab, nothing open).
 * The address is set to the section's own, and the page is built anew (the count is the key of its tree).
 */
export const goSectionHome = (page: Page): void => {
    const href = hrefOf(page)
    if (window.location.hash !== href && !(href === '#/' && window.location.hash === '')) window.location.hash = href
    visits += 1
    window.dispatchEvent(new Event(HOME_EVENT))
}

/** How many times the section was asked to start over: a new value builds the page again. */
export const useSectionVisit = (): number => {
    const [visit, setVisit] = useState(visits)
    useEffect(() => {
        const onHome = () => setVisit(visits)
        window.addEventListener(HOME_EVENT, onHome)
        return () => window.removeEventListener(HOME_EVENT, onHome)
    }, [])
    return visit
}

/**
 * A page with work that is not saved asks before it is left. While a guard is set, going to another section is
 * undone and the guard is called with `go`, which leaves after all. One page at a time sets it (Labels).
 */
let leaveGuard: ((go: () => void) => void) | null = null
let lastHash = window.location.hash

export const setLeaveGuard = (guard: ((go: () => void) => void) | null): void => {
    leaveGuard = guard
}

// registered with the module, so it runs before the listeners of the pages
window.addEventListener('hashchange', (event) => {
    const pageOf = (hash: string): string => hash.replace(/^#\/?/, '').split(/[/?]/)[0]
    const target = window.location.hash
    if (leaveGuard && pageOf(target) !== pageOf(lastHash)) {
        // back to where we were, without another event; nobody else hears of the attempt
        window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}${lastHash || '#/'}`)
        event.stopImmediatePropagation()
        leaveGuard(() => {
            leaveGuard = null
            window.location.hash = target
        })
        return
    }
    lastHash = target
})

export const usePage = (): Page => {
    const [page, setPage] = useState<Page>(pageFromHash)
    useEffect(() => {
        const onChange = () => setPage(pageFromHash())
        window.addEventListener('hashchange', onChange)
        return () => window.removeEventListener('hashchange', onChange)
    }, [])
    return page
}

const subFromHash = (): string => window.location.hash.replace(/^#\/?/, '').split('?')[0].split('/')[1] ?? ''

/** What follows the tab in the address when the page was opened (`#/mesh/nodes/!a1b2c3d4` -> "!a1b2c3d4"): a link to one thing. */
const hashDetail = (): string | undefined => decodeURIComponent(window.location.hash.split('?')[0].split('/')[3] ?? '') || undefined

/** The same, followed while the page is open: a link to a node or a chat can arrive at any time. */
export const useHashDetail = (): string | undefined => {
    const [detail, setDetail] = useState(hashDetail)
    useEffect(() => {
        const onChange = () => setDetail(hashDetail())
        window.addEventListener('hashchange', onChange)
        return () => window.removeEventListener('hashchange', onChange)
    }, [])
    return detail
}

/** A point to make a route to, and how to go: what a popup of another page hands to the Map page. */
export interface RouteTarget {
    to: [number, number]
    label: string
}

/** `#/map/route/<target>`: the Map page starts the route and takes the target out of the address. */
export const routeHref = (target: RouteTarget, profile: string): string =>
    `#/map/route/${encodeURIComponent(JSON.stringify({ ...target, profile }))}`

/** The target in the address, taken out of it: a reload or the Back button does not start the route again. */
export const takeRouteTarget = (): (RouteTarget & { profile: string }) | undefined => {
    if (subFromHash() !== 'route') {
        return undefined
    }
    let target: (RouteTarget & { profile: string }) | undefined
    try {
        target = JSON.parse(hashDetail() ?? '')
    } catch {
        // a broken link: the plain map
    }
    window.location.replace('#/map')
    return target && Array.isArray(target.to) && target.to.length === 2 && target.to.every(Number.isFinite) ? target : undefined
}

/** The part after the page (`#/mesh/nodes` -> "nodes"): the tab of a page, so a tab has a link and survives a reload. */
export const useSubPage = (): [string, (sub: string) => void] => {
    const [sub, setSub] = useState(subFromHash)
    useEffect(() => {
        const onChange = () => setSub(subFromHash())
        window.addEventListener('hashchange', onChange)
        return () => window.removeEventListener('hashchange', onChange)
    }, [])
    const go = (next: string) => {
        const page = window.location.hash.replace(/^#\/?/, '').split(/[/?]/)[0]
        window.location.hash = next ? `#/${page}/${next}` : `#/${page}`
    }
    return [sub, go]
}
