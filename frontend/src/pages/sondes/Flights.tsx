import React, { useState } from 'react'

import { FreqLink } from '../../components/FreqLink'
import { Badge, Card, Empty } from '../../components/ui'
import { api, type SondeFlight } from '../../lib/api'
import { formatDuration, messageTime, timeAgo } from '../../lib/format'
import { useDebounced } from '../../lib/useDebounced'
import { usePaged } from '../../lib/usePaged'
import { FRESH_SECONDS, formatHeight, PHASE, siteName } from './util'

const PAGE = 100

/** Every flight heard, the latest first: a table whose head stays while its rows scroll, loaded a page at a time. */
export const Flights = React.memo<{
    running: boolean
    onOpen: (id: number) => void
}>(({ running, onOpen }) => {
    const [typed, setTyped] = useState('')
    const query = useDebounced(typed.trim())
    const list = usePaged<SondeFlight>((offset, limit) => api.sondes.page({ offset, limit, q: query }), JSON.stringify([query]), (f) => f.id, {
        page: PAGE,
        pollMs: 10000
    })
    const rows = list.rows

    return (
        <Card
            pad={false}
            className='fill-card'
        >
            <div className='card-band'>
                <input
                    className='grow'
                    type='search'
                    placeholder='Serial number, model'
                    aria-label='Search the flights'
                    value={typed}
                    onChange={(e) => setTyped(e.target.value)}
                />
                <span className='dim small nowrap'>
                    {list.loaded ? `${list.total.toLocaleString()} ${list.total === 1 ? 'flight' : 'flights'}` : ''}
                </span>
            </div>
            <div
                className={`card-scroll${rows.length ? '' : ' column'}${list.pending ? ' pending' : ''}`}
                ref={list.scroller}
            >
                {rows.length === 0 && (
                    <Empty pane>
                        {!list.loaded
                            ? (list.error?.message ?? 'Loading…')
                            : query
                              ? 'No flights match.'
                              : running
                                ? 'Listening. A weather balloon shows up here when it is heard: most sites launch twice a day, and a flight lasts about two hours.'
                                : 'No weather balloons heard yet. Start Sondes before a launch: Settings lists the launch sites around and their hours.'}
                    </Empty>
                )}
                <table
                    className='compact clickable sondes-table'
                    hidden={rows.length === 0}
                >
                    <thead>
                        <tr>
                            <th>Sonde</th>
                            <th>State</th>
                            <th>Launched from</th>
                            <th>First heard</th>
                            <th className='num'>Heard for</th>
                            <th
                                className='num'
                                title='The highest point heard. The flight’s page works out the burst height when the top itself was not heard.'
                            >
                                Highest
                            </th>
                            <th
                                className='num'
                                title='The height of the last frame: how close to the ground it was followed'
                            >
                                Last at
                            </th>
                            <th className='num'>Frames</th>
                            <th className='num'>MHz</th>
                        </tr>
                    </thead>
                    <tbody>
                        {rows.map((f) => (
                            <tr
                                key={f.id}
                                tabIndex={0}
                                className={Date.now() / 1000 - f.last < FRESH_SECONDS ? 'fresh' : undefined}
                                onClick={() => onOpen(f.id)}
                                onKeyDown={(e) => e.key === 'Enter' && onOpen(f.id)}
                            >
                                <td className='nowrap'>
                                    <strong>{f.serial}</strong> <span className='dim small'>{f.model}</span>
                                </td>
                                <td className='nowrap'>
                                    {f.phase === 'lost' ? (
                                        <span
                                            className='dim'
                                            title={messageTime(f.last)}
                                        >
                                            {timeAgo(f.last)}
                                        </span>
                                    ) : (
                                        <Badge tone={PHASE[f.phase].tone}>{PHASE[f.phase].label}</Badge>
                                    )}
                                </td>
                                <td
                                    className='ellipsis-cell'
                                    title={f.site?.name}
                                >
                                    {f.site ? siteName(f.site) : <span className='dim'>—</span>}
                                </td>
                                <td className='nowrap'>{messageTime(f.first)}</td>
                                <td className='num nowrap'>{formatDuration(Math.max(1, f.last - f.first))}</td>
                                <td className='num nowrap'>{formatHeight(f.maxAlt)}</td>
                                <td className='num nowrap'>{formatHeight(f.lastPlace?.alt)}</td>
                                <td className='num'>{f.frames.toLocaleString()}</td>
                                <td className='num'>
                                    {f.freq ? (
                                        <FreqLink
                                            mhz={f.freq / 1e6}
                                            bare
                                        />
                                    ) : (
                                        '—'
                                    )}
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
                {list.loaded && !list.ended && (
                    <div
                        ref={list.sentinel}
                        className='dim small packet-more'
                    >
                        Loading more flights…
                    </div>
                )}
            </div>
        </Card>
    )
})
