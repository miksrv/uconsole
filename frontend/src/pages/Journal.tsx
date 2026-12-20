import React, { useEffect, useMemo, useRef, useState } from 'react'

import { Tile } from '../components/Icon'
import { type SectionKey, SECTIONS } from '../components/sections'
import { Badge, Card, Empty, PageHead, Switch, TabMenu, Tabs } from '../components/ui'
import { api, type JournalEvent, type JournalSource, type JournalStatus } from '../lib/api'
import { clockTime, plural, timeAgo } from '../lib/format'
import { useHub } from '../lib/hub'
import { useSubPage } from '../lib/route'
import { usePaged } from '../lib/usePaged'

/** Each source in words; its tile is the one it has elsewhere in the hub (`SECTIONS`). */
type Tab = Exclude<JournalSource, 'track'>

const SOURCES: Record<Tab, { label: string; one: string; many: string }> = {
    mesh: { label: 'Mesh', one: 'mesh message', many: 'mesh messages' },
    noaa: { label: 'NOAA', one: 'NOAA alert', many: 'NOAA alerts' },
    adsb: {
        label: 'ADS-B',
        one: 'aircraft emergency',
        many: 'aircraft emergencies'
    },
    sondes: { label: 'Sondes', one: 'weather balloon event', many: 'weather balloon events' },
    hazards: { label: 'Hazards', one: 'hazard nearby', many: 'hazards nearby' },
    power: { label: 'Power', one: 'power event', many: 'power events' },
    gps: { label: 'GPS', one: 'GPS event', many: 'GPS events' },
    services: {
        label: 'Services',
        one: 'service change',
        many: 'service changes'
    },
    system: { label: 'System', one: 'start or stop', many: 'starts and stops' }
}
const ORDER = Object.keys(SOURCES) as Tab[]
// the GPS tab holds the tracks too (user's choice): a track event keeps its own tile in the list
const sourcesOf = (tab: Tab): JournalSource[] => (tab === 'gps' ? ['gps', 'track'] : [tab])
const newIn = (status: JournalStatus, tab: Tab): number => sourcesOf(tab).reduce((n, s) => n + (status.new[s] ?? 0), 0)

type Filter = 'all' | Tab

const dayLabel = (unix: number): string => {
    const date = new Date(unix * 1000)
    const today = new Date()
    const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1)
    if (date.toDateString() === today.toDateString()) {
        return 'Today'
    }
    if (date.toDateString() === yesterday.toDateString()) {
        return 'Yesterday'
    }
    return date.toLocaleDateString([], {
        weekday: 'short',
        month: 'short',
        day: 'numeric',
        year: date.getFullYear() === today.getFullYear() ? undefined : 'numeric'
    })
}

/**
 * The tile of an event: its source's, and for a service event the tile of that service, known by the page
 * the event links to (`#/adsb` -> ADS-B; a service without a page keeps the plain Services tile).
 */
const tileOf = (event: JournalEvent) => {
    const page = event.source === 'services' ? event.link?.replace(/^#\//, '').split('/')[0] : undefined
    return page && page in SECTIONS ? SECTIONS[page as SectionKey] : SECTIONS[event.source]
}

const Row: React.FC<{ event: JournalEvent; fresh: boolean }> = ({ event, fresh }) => {
    const source = tileOf(event)
    const body = (
        <>
            <span className='journal-time'>{clockTime(event.time)}</span>
            <Tile
                icon={source.icon}
                color={source.color}
                small
            />
            <span className='journal-main'>
                <span className='journal-title'>
                    <strong>{event.title}</strong>
                    {event.level === 'alert' && (
                        <Badge
                            tone='red'
                            plain
                        >
                            Alert
                        </Badge>
                    )}
                    {event.level === 'warning' && (
                        <Badge
                            tone='amber'
                            plain
                        >
                            Warning
                        </Badge>
                    )}
                    {fresh && (
                        <span
                            className='journal-new'
                            title='New since you last looked'
                        >
                            new
                        </span>
                    )}
                </span>
                {event.text && <span className='journal-text'>{event.text}</span>}
            </span>
        </>
    )
    const className = `journal-row level-${event.level}`
    return event.link ? (
        <a
            className={className}
            href={event.link}
        >
            {body}
        </a>
    ) : (
        <div className={className}>{body}</div>
    )
}

/** What came in since the page was last open, by source: the answer to "what happened while I slept". */
const Since: React.FC<{
    status: JournalStatus
    onPick: (source: Tab) => void
}> = ({ status, onPick }) => {
    const parts = ORDER.filter((s) => newIn(status, s))
    if (!parts.length) {
        return null
    }
    return (
        <section className='card journal-since'>
            <div className='journal-since-head'>
                <strong>Since you last looked</strong>
                {status.seenAt && <span className='dim small'>{timeAgo(status.seenAt)}</span>}
            </div>
            <div className='journal-since-items'>
                {parts.map((s) => {
                    const count = newIn(status, s)
                    return (
                        <button
                            key={s}
                            type='button'
                            className='journal-since-item'
                            onClick={() => onPick(s)}
                        >
                            <Tile
                                icon={SECTIONS[s].icon}
                                color={SECTIONS[s].color}
                                small
                            />
                            {count} {count === 1 ? SOURCES[s].one : SOURCES[s].many}
                        </button>
                    )
                })}
                {status.alerts + status.warnings > 0 && (
                    <span className='row small'>
                        {status.alerts > 0 && <Badge tone='red'>{plural(status.alerts, 'alert')}</Badge>}
                        {status.warnings > 0 && <Badge tone='amber'>{plural(status.warnings, 'warning')}</Badge>}
                    </span>
                )}
            </div>
        </section>
    )
}

/**
 * The event journal: one feed of what happened (mesh messages, NOAA alerts, aircraft emergencies, power,
 * GPS, services, the device turned off and on), newest first, by day. The source filter is in the address
 * (`#/journal/power`).
 */
export const JournalPage: React.FC = () => {
    const hub = useHub()
    const [sub, go] = useSubPage()
    const filter: Filter = ORDER.find((s) => s === sub) ?? 'all'
    const [important, setImportant] = useState(false)

    // what was new when the page opened stays marked while it is open, though it is marked seen at once
    const atOpen = useRef<JournalStatus | null>(null)
    if (!atOpen.current && hub.journal) {
        atOpen.current = hub.journal
    }
    const seenBefore = atOpen.current?.seen ?? Infinity

    const sources = useMemo(() => (filter === 'all' ? [] : sourcesOf(filter)), [filter])
    const list = usePaged(
        (offset, limit) => api.journal.page(offset, limit, sources, important),
        `${filter}:${important}`,
        (e) => e.id,
        { pollMs: 10000 }
    )

    // everything up to the newest event counts as seen while the page is open and visible
    const last = hub.journal?.last ?? 0
    const seen = hub.journal?.seen ?? 0
    const refresh = hub.refreshJournal
    useEffect(() => {
        if (last > seen && document.visibilityState === 'visible') {
            void api.journal.seen(last).then(refresh, () => undefined)
        }
    }, [last, seen, refresh])

    const tabs = [{ value: 'all' as Filter, label: 'All' }, ...ORDER.map((s) => ({ value: s as Filter, label: SOURCES[s].label }))]
    let day = ''
    return (
        <div className='page fill'>
            <PageHead
                title='Journal'
                sub='What happened on the uConsole, newest first.'
            >
                <label
                    className='row small journal-important'
                    title='Only warnings and alerts'
                >
                    Alerts only
                    <Switch
                        on={important}
                        onChange={setImportant}
                        label='Warnings and alerts only'
                        bare
                    />
                </label>
                {/* a phone: the source is a menu in the head, the row below is hidden */}
                <TabMenu
                    label='Source'
                    value={filter}
                    onChange={(next) => go(next === 'all' ? '' : next)}
                    items={tabs}
                />
            </PageHead>

            {atOpen.current && (
                <Since
                    status={atOpen.current}
                    onPick={(s) => go(s)}
                />
            )}

            <div className='journal-filter desktop-only'>
                <Tabs
                    label='Source'
                    value={filter}
                    onChange={(next) => go(next === 'all' ? '' : next)}
                    items={tabs}
                />
            </div>

            <Card
                pad={false}
                className='fill-card'
            >
                <div
                    className={`journal-scroll${list.pending ? ' pending' : ''}`}
                    ref={list.scroller}
                >
                    {list.rows.map((event) => {
                        const label = dayLabel(event.time)
                        const head = label !== day
                        day = label
                        return (
                            <React.Fragment key={event.id}>
                                {head && <div className='journal-day'>{label}</div>}
                                <Row
                                    event={event}
                                    fresh={event.id > seenBefore}
                                />
                            </React.Fragment>
                        )
                    })}
                    {list.rows.length === 0 && (
                        <Empty pane>
                            {list.error
                                ? list.error.message
                                : !list.loaded
                                  ? 'Loading…'
                                  : important || filter !== 'all'
                                    ? 'Nothing here. Pick All or turn off "Alerts only".'
                                    : 'Nothing yet. Messages, alerts, power and GPS events and service changes are written here as they happen.'}
                        </Empty>
                    )}
                    {list.loaded && !list.ended && (
                        <div
                            ref={list.sentinel}
                            className='dim small packet-more'
                        >
                            Loading older events…
                        </div>
                    )}
                </div>
            </Card>
        </div>
    )
}
