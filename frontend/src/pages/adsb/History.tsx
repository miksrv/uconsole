import React, { useState } from 'react'

import { Badge, Card, Empty } from '../../components/ui'
import { api, type AdsbHeard } from '../../lib/api'
import { messageTime, timeAgo } from '../../lib/format'
import { HEARD_WITHIN } from '../../lib/ranges'
import { useDebounced } from '../../lib/useDebounced'
import { usePaged } from '../../lib/usePaged'
import { useAircraftWindow } from './aircraftContext'
import { aircraftName, altColor, flag, formatAlt, formatDist, useAdsbPrefs } from './util'

const PAGE = 100

const SORTS = [
    { value: 'last', label: 'Last heard' },
    { value: 'first', label: 'First heard' },
    { value: 'sightings', label: 'Most passes' },
    { value: 'dist', label: 'Farthest' },
    { value: 'alt', label: 'Highest' },
    { value: 'messages', label: 'Most messages' }
]

/** Every aircraft this receiver heard, newest first. A row opens everything about it. */
export const History: React.FC = () => {
    const aircraftWindow = useAircraftWindow()
    const [prefs] = useAdsbPrefs()
    const units = prefs.units
    const [typed, setTyped] = useState('')
    const query = useDebounced(typed.trim())
    const [sort, setSort] = useState('last')
    const [hours, setHours] = useState(0)

    // a page at a time while the table is scrolled
    const list = usePaged<AdsbHeard>(
        async (offset, limit) => {
            const answer = await api.adsb.aircraft({
                q: query,
                sort,
                limit,
                offset,
                hours: hours || undefined
            })
            return { rows: answer.aircraft, total: answer.total }
        },
        JSON.stringify([query, sort, hours]),
        (a) => a.hex,
        { page: PAGE }
    )
    const rows = list.rows
    const total = list.total

    return (
        <Card
            pad={false}
            className='fill-card'
        >
            <div className='card-band'>
                <input
                    className='grow'
                    type='search'
                    placeholder='Address, callsign, registration, type, owner, squawk'
                    aria-label='Search the aircraft heard'
                    value={typed}
                    onChange={(e) => setTyped(e.target.value)}
                />
                <select
                    className='filter'
                    aria-label='Heard within'
                    value={hours}
                    onChange={(e) => setHours(Number(e.target.value))}
                >
                    {HEARD_WITHIN.map((w) => (
                        <option
                            key={w.value}
                            value={w.value}
                        >
                            {w.label}
                        </option>
                    ))}
                </select>
                <select
                    className='filter'
                    aria-label='Sort by'
                    value={sort}
                    onChange={(e) => setSort(e.target.value)}
                >
                    {SORTS.map((s) => (
                        <option
                            key={s.value}
                            value={s.value}
                        >
                            {s.label}
                        </option>
                    ))}
                </select>
                <span className='dim small nowrap'>{list.loaded ? `${total.toLocaleString()} aircraft` : ''}</span>
            </div>
            <div
                className={`card-scroll${rows.length ? '' : ' column'}${list.pending ? ' pending' : ''}`}
                ref={list.scroller}
            >
                {rows.length === 0 && (
                    <Empty pane>
                        {!list.loaded
                            ? (list.error?.message ?? 'Loading…')
                            : query || hours
                              ? 'No aircraft match.'
                              : 'No aircraft heard yet. Start ADS-B: every aircraft it hears is kept here.'}
                    </Empty>
                )}
                <table
                    className='compact ac-table clickable'
                    hidden={rows.length === 0}
                >
                    <thead>
                        <tr>
                            <th>Aircraft</th>
                            <th>Registration</th>
                            <th>Type</th>
                            <th>Owner</th>
                            <th>Last heard</th>
                            <th>Passes</th>
                            <th>Highest</th>
                            <th>Closest</th>
                        </tr>
                    </thead>
                    <tbody>
                        {rows.map((a) => (
                            <tr
                                key={a.hex}
                                tabIndex={0}
                                onClick={() => aircraftWindow.open(a.hex)}
                                onKeyDown={(e) => e.key === 'Enter' && aircraftWindow.open(a.hex)}
                            >
                                <td className='nowrap'>
                                    <span
                                        className='ac-flag'
                                        title={a.country?.name}
                                    >
                                        {flag(a.country)}
                                    </span>{' '}
                                    <strong>{aircraftName(a)}</strong> <span className='dim mono small'>{a.hex.toUpperCase()}</span>
                                    {a.military && (
                                        <>
                                            {' '}
                                            <Badge tone='amber'>military</Badge>
                                        </>
                                    )}
                                </td>
                                <td className='nowrap'>{a.reg ?? '—'}</td>
                                <td
                                    className='nowrap'
                                    title={a.desc ?? undefined}
                                >
                                    {a.type ?? '—'}
                                </td>
                                <td className='ellipsis-cell'>{a.owner ?? ''}</td>
                                <td
                                    className='nowrap'
                                    title={messageTime(a.last_seen)}
                                >
                                    {timeAgo(a.last_seen)}
                                </td>
                                <td className='nowrap'>{a.sightings}</td>
                                <td className='nowrap'>
                                    {a.max_alt !== null && (
                                        <i
                                            className='dot'
                                            style={{ background: altColor(a.max_alt) }}
                                        />
                                    )}{' '}
                                    {formatAlt(a.max_alt, units)}
                                </td>
                                <td className='nowrap'>{formatDist(a.min_dist, units)}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
                {list.loaded && !list.ended && (
                    <div
                        ref={list.sentinel}
                        className='dim small packet-more'
                    >
                        Loading more aircraft…
                    </div>
                )}
            </div>
        </Card>
    )
}
