/** The bar under the map for a route: pick its start, wait for it, its figures, or what went wrong. */
import React, { useEffect, useState } from 'react'

import { Icon } from '../../components/Icon'
import { Button } from '../../components/ui'
import type { HubRoute, RouteJob, StationLocation } from '../../lib/api'
import { formatDuration, formatMeters, shortAgo } from '../../lib/format'
import { readPrefs, writePrefs } from '../../lib/prefs'
import { formatBearing, type LngLat } from '../../map/geo'
import type { Guide } from './useGuide'
import { profileOf, type RouteControl, routeFigures, routeGap } from './useRoute'

const STAGE: Record<RouteJob['stage'], string> = { roads: 'Loading roads', computing: 'Computing the route' }

const failure = (job: RouteJob): string => {
    switch (job.code) {
        case 'not_stored':
            return 'This area is not downloaded. Without internet no route can be made here.'
        case 'no_route':
            return `${job.error ?? 'No way was found'}. Try another point or way to go.`
        case 'timeout':
            return 'This route takes too long to compute. Try a nearer point.'
        case 'download':
            return 'The roads could not be loaded. Check the internet connection.'
        default:
            return `${job.error ?? 'The route could not be computed'}.`
    }
}

/** Seconds since the job started, counted here between the polls: from the hub's figure, the clocks may differ. */
const Elapsed: React.FC<{ from: number }> = ({ from }) => {
    const [base] = useState(() => Date.now() - from * 1000)
    const [, tick] = useState(0)
    useEffect(() => {
        const timer = window.setInterval(() => tick((n) => n + 1), 500)
        return () => window.clearInterval(timer)
    }, [])
    return <span className='route-elapsed'>{Math.floor((Date.now() - base) / 1000)} s</span>
}

const TOLD_KEY = 'hub.route.told'

/** Online only, once per route: what will be missing without internet. */
const OutsideNote: React.FC<{ route: HubRoute; onOffline: () => void }> = ({ route, onOffline }) => {
    const id = String(route.id)
    const [open, setOpen] = useState(() => !readPrefs<{ ids: string[] }>(TOLD_KEY, { ids: [] }).ids.includes(id))
    useEffect(() => {
        const { ids } = readPrefs<{ ids: string[] }>(TOLD_KEY, { ids: [] })
        if (!ids.includes(id)) {
            writePrefs(TOLD_KEY, { ids: [...ids, id].slice(-20) })
        }
    }, [id])
    return open ? (
        <div className='route-note'>
            <span className='grow'>Part of this route is not in your offline maps: without internet there is no map under it.</span>
            <Button
                size='sm'
                onClick={() => {
                    setOpen(false)
                    onOffline()
                }}
            >
                Offline maps
            </Button>
            <Button
                variant='ghost'
                size='sm'
                aria-label='Close the note'
                title='Close'
                onClick={() => setOpen(false)}
            >
                <Icon name='close' />
            </Button>
        </div>
    ) : null
}

interface Props {
    route: RouteControl
    guide: Guide
    /** the user moved the map away while following: brings it back; none while it follows */
    onBack?: () => void
    /** where one is now, while the GPS has a fix */
    here?: LngLat
    /** pick another start for the route on the map */
    onChangeStart: () => void
    /** where the uConsole was last known to be: a start while the GPS has no fix (indoors) */
    station?: StationLocation | null
    /** the hub has internet now */
    online: boolean
    /** Open Offline maps at the part of the route that is not stored. */
    onOffline: (route: HubRoute) => void
}

export const RouteBar: React.FC<Props> = ({ route, guide, onBack, here, onChangeStart, station, online, onOffline }) => {
    const { pending, picking, running, failed, active } = route
    const [ending, setEnding] = useState(false)

    if (picking && !pending) {
        return (
            <div
                className='map-drawbar route-bar floating'
                role='status'
            >
                <Icon name='locate' />
                <span className='drawbar-figures'>
                    {/* short: on a phone it is two lines beside Cancel */}
                    <span>
                        <strong>Set the start:</strong> click the map
                        {here && (
                            <>
                                {' or use '}
                                <button
                                    type='button'
                                    className='link'
                                    onClick={() => route.startFrom(here)}
                                >
                                    my position
                                </button>
                            </>
                        )}
                        {!here && station && (
                            <>
                                {' or use '}
                                <button
                                    type='button'
                                    className='link'
                                    onClick={() => route.startFrom([station.lon, station.lat])}
                                >
                                    {station.source === 'gps' ? 'last position' : 'saved location'}
                                </button>
                                {/* a position of long ago may be another place */}
                                {station.source === 'gps' && ` (${shortAgo(station.time)})`}
                            </>
                        )}
                    </span>
                </span>
                <Button onClick={route.cancelPicking}>Cancel</Button>
            </div>
        )
    }
    if (pending || running) {
        const what = pending ?? running!
        return (
            <div className='map-drawbar route-bar floating'>
                <Icon
                    name='loading'
                    className='spin'
                />
                <span
                    className='drawbar-figures'
                    role='status'
                >
                    <strong>{pending || !running ? STAGE.computing : STAGE[running.stage]}</strong>
                    {/* a new job is a new count */}
                    <Elapsed
                        key={pending ? 'pending' : running?.started}
                        from={pending ? 0 : (running?.elapsed ?? 0)}
                    />
                    <span className='route-to'>to {what.label}</span>
                </span>
                <Button
                    disabled={Boolean(pending)}
                    onClick={() => void route.cancel()}
                >
                    Cancel
                </Button>
            </div>
        )
    }
    if (failed) {
        return (
            <div
                className='map-drawbar route-bar floating'
                role='alert'
            >
                <Icon
                    name='warning'
                    className='tone-amber'
                />
                <span className='drawbar-figures'>{failure(failed)}</span>
                <span className='row'>
                    <Button
                        icon='refresh'
                        onClick={guide.retry}
                    >
                        Try again
                    </Button>
                    <Button
                        variant='ghost'
                        aria-label='Close'
                        title='Close'
                        onClick={() => void route.cancel()}
                    >
                        <Icon name='close' />
                    </Button>
                </span>
            </div>
        )
    }
    if (!active) {
        return null
    }
    const { guided } = guide
    const off = guided?.state === 'off' && !guide.lost
    const gap = routeGap(active)
    const to = (
        <span
            className='route-to'
            title={active.label}
        >
            to {active.label}
        </span>
    )
    return (
        <div className='map-drawbar route-bar floating'>
            <Icon
                name={off ? 'warning' : guide.arrived ? 'check' : profileOf(active.profile).icon}
                className={off ? 'tone-amber' : undefined}
            />
            <span className='drawbar-figures'>
                {guide.arrived ? (
                    <>
                        <strong role='status'>{gap ? 'End of the road' : 'Arrived'}</strong>
                        {gap && (
                            <span>
                                {formatMeters(gap.metres)} {formatBearing(gap.bearing)}
                            </span>
                        )}
                        {gap ? to : <span className='route-to'>{active.label}</span>}
                    </>
                ) : guide.on ? (
                    <>
                        {off && (
                            <span role='alert'>
                                <strong>Off route</strong> {formatMeters(guided.off)}
                            </span>
                        )}
                        {guide.lost && <strong role='status'>{guided ? 'No GPS' : 'Waiting for GPS'}</strong>}
                        {guided?.state === 'near' && !guide.lost && <strong>{formatMeters(guided.off)} to the route</strong>}
                        {guided?.state === 'on' && !guide.lost && (
                            <strong>
                                {formatMeters(guided.left)} left · {formatDuration(guided.time)}
                            </strong>
                        )}
                        {guided && (guide.lost || off) && <span>{formatMeters(guided.left)} left</span>}
                        {!off && to}
                    </>
                ) : (
                    <>
                        <strong>{routeFigures(active)}</strong>
                        {active.ascend_m !== null && (
                            <span title='Climb: all the way up along the route'>climb {Math.round(active.ascend_m).toLocaleString()} m</span>
                        )}
                        {gap && <span title='No road leads further: the dashed line is straight to the place'>then {formatMeters(gap.metres)} without a road</span>}
                        {to}
                        <button
                            type='button'
                            className='link'
                            title='The same route from another place: a click on the map, a saved point or a node'
                            onClick={onChangeStart}
                        >
                            Change start
                        </button>
                    </>
                )}
            </span>
            {/* together: on a phone they go under the text as one */}
            <span className='row'>
                {guide.on && onBack && (
                    <Button
                        aria-label='Back to my position'
                        title='Back to my position'
                        onClick={onBack}
                    >
                        <Icon name='locate' />
                    </Button>
                )}
                {guide.on && !guide.lost && (off || guided?.state === 'near') && (
                    <Button
                        variant={off ? 'primary' : undefined}
                        title='A new route from here to the same place'
                        onClick={guide.reroute}
                    >
                        Reroute
                    </Button>
                )}
                {!guide.on && !guide.arrived && (
                    <Button
                        variant='primary'
                        title='Follow the route: the map goes with you, the GPS stays on'
                        onClick={guide.go}
                    >
                        Go
                    </Button>
                )}
                <Button
                    busy={ending}
                    title='Take the route off the map'
                    onClick={async () => {
                        setEnding(true)
                        await route.end()
                        setEnding(false)
                    }}
                >
                    End
                </Button>
            </span>
            {active.outside && online && (
                <OutsideNote
                    key={active.id}
                    route={active}
                    onOffline={() => onOffline(active)}
                />
            )}
        </div>
    )
}
