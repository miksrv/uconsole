import React, { useState } from 'react'

import { Badge, Button, Card, Empty } from '../../components/ui'
import { api, type SondeFrame } from '../../lib/api'
import { messageTime } from '../../lib/format'
import { useDebounced } from '../../lib/useDebounced'
import { useLiveLog } from '../../lib/useLiveLog'
import { formatClimb, formatDistance, formatHeight, formatSpeed } from './util'

/** Every row is one line of this height (CSS `.packet-log tbody tr`): only the rows in view are drawn. */
const ROW = 30
const PAGE = 200

const number = (value: number | null, digits: number, unit: string): string => (value === null ? '—' : `${value.toFixed(digits)}${unit}`)

/**
 * Every frame received, newest first, the whole height of the page: older pages load while scrolling down,
 * new ones come in on top every few seconds (unless paused). `sonde`: only this flight's (from its page,
 * `#/sondes/log/<id>`).
 */
export const Log = React.memo<{
    sonde?: number
    onOpen: (id: number) => void
    onAll: () => void
}>(({ sonde, onOpen, onAll }) => {
    const [typed, setTyped] = useState('')
    const query = useDebounced(typed.trim())
    const [paused, setPaused] = useState(false)
    const { all, loaded, pending, ended, error, scroller, first, last, shown } = useLiveLog<SondeFrame>(
        (range) => api.sondes.log({ sonde, q: sonde === undefined ? query : undefined, ...range }),
        [sonde, query],
        { row: ROW, page: PAGE, poll: 3000, paused }
    )

    return (
        <Card
            pad={false}
            className='fill-card'
        >
            <div className='card-band'>
                {sonde !== undefined ? (
                    <span className='row grow'>
                        <Badge plain>{all[0] ? all[0].serial : `flight ${sonde}`}</Badge>
                        <Button
                            size='sm'
                            icon='close'
                            onClick={onAll}
                        >
                            Every flight
                        </Button>
                    </span>
                ) : (
                    <input
                        className='grow'
                        type='search'
                        placeholder='Serial number'
                        aria-label='Search the frames'
                        value={typed}
                        onChange={(e) => setTyped(e.target.value)}
                    />
                )}
                <label className='check'>
                    <input
                        type='checkbox'
                        checked={paused}
                        onChange={(e) => setPaused(e.target.checked)}
                    />
                    Pause
                </label>
                <span className='dim small nowrap'>
                    {!loaded ? '' : ended ? `${all.length.toLocaleString()} frames` : `${all.length.toLocaleString()} loaded`}
                </span>
            </div>
            <div
                className={`card-scroll${all.length ? '' : ' column'}${pending ? ' pending' : ''}`}
                ref={scroller}
            >
                {all.length === 0 && (
                    <Empty pane>
                        {!loaded
                            ? 'Loading…'
                            : (error ?? (query ? 'No frames match.' : 'Nothing heard yet. Every frame a sonde sends, about one a second, shows up here, and it is kept.'))}
                    </Empty>
                )}
                <table
                    className='compact packet-log clickable sondes-log'
                    hidden={all.length === 0}
                >
                    <thead>
                        <tr>
                            <th>Time</th>
                            <th>Sonde</th>
                            <th className='num'>Frame</th>
                            <th className='num'>Height</th>
                            <th className='num'>Climb</th>
                            <th
                                className='num'
                                title='How fast and where to the wind carries it'
                            >
                                Drift
                            </th>
                            <th className='num'>Temp.</th>
                            <th className='num'>Humid.</th>
                            <th
                                className='num'
                                title='From the uConsole over the ground, and how high over the horizon it is seen'
                            >
                                Distance
                            </th>
                            <th
                                className='num'
                                title='The channel over its noise'
                            >
                                Signal
                            </th>
                        </tr>
                    </thead>
                    <tbody>
                        {first > 0 && (
                            <tr
                                className='spacer'
                                style={{ height: first * ROW }}
                            />
                        )}
                        {shown.map((r) => (
                            <tr
                                key={r.id}
                                tabIndex={0}
                                onClick={() => onOpen(r.sonde)}
                                onKeyDown={(e) => e.key === 'Enter' && onOpen(r.sonde)}
                            >
                                <td className='dim nowrap'>{messageTime(r.time)}</td>
                                <td className='nowrap'>
                                    <strong>{r.serial}</strong> <span className='dim small'>{r.model}</span>
                                </td>
                                <td className='num'>{r.frame}</td>
                                <td className='num nowrap'>{formatHeight(r.alt)}</td>
                                <td className='num nowrap'>{formatClimb(r.vel_v)}</td>
                                <td className='num nowrap'>
                                    {r.vel_h === null ? '—' : `${formatSpeed(r.vel_h)}${r.heading === null ? '' : ` ${String(Math.round(r.heading) % 360).padStart(3, '0')}°`}`}
                                </td>
                                <td className='num nowrap'>{number(r.temp, 1, ' °C')}</td>
                                <td className='num nowrap'>{number(r.humidity, 0, ' %')}</td>
                                <td className='num nowrap'>
                                    {formatDistance(r.dist)}
                                    {r.elevation === null ? '' : `, ${r.elevation.toFixed(0)}° up`}
                                </td>
                                <td className='num nowrap'>{number(r.snr, 1, ' dB')}</td>
                            </tr>
                        ))}
                        {last < all.length && (
                            <tr
                                className='spacer'
                                style={{ height: (all.length - last) * ROW }}
                            />
                        )}
                    </tbody>
                </table>
                {all.length > 0 && !ended && <div className='dim small packet-more'>Loading older frames…</div>}
            </div>
        </Card>
    )
})
