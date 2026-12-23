import React, { useEffect, useState } from 'react'

import { Badge, Button, Card, Empty } from '../../components/ui'
import { api, type AdsbPacket } from '../../lib/api'
import { clockTime } from '../../lib/format'
import { useDebounced } from '../../lib/useDebounced'
import { useLiveLog } from '../../lib/useLiveLog'
import { useAircraftWindow } from './aircraftContext'
import { aircraftName, DF_NAMES, KINDS, rssiTone } from './util'

/** Every row is one line of this height (CSS `.packet-log tbody tr`): only the rows in view are drawn. */
const ROW = 30
const PAGE = 300

/** The time with tenths of a second: messages come many a second. */
const time = (unix: number) => `${clockTime(unix, true)}.${Math.floor((unix % 1) * 10)}`

/**
 * Every Mode S message readsb passed on, decoded: newest on top, older pages load while scrolling down,
 * new ones come in on top every two seconds (unless paused). Kept in RAM for a few hours.
 */
export const Packets: React.FC<{ hex?: string }> = ({ hex }) => {
    const aircraftWindow = useAircraftWindow()
    const [kind, setKind] = useState('')
    const [typed, setTyped] = useState('')
    const query = useDebounced(typed.trim())
    const [only, setOnly] = useState(hex)
    const [paused, setPaused] = useState(false)
    useEffect(() => setOnly(hex), [hex])
    const { all, loaded, pending, ended, error, scroller, first, last, shown } = useLiveLog<AdsbPacket>(
        (range) => api.adsb.packets({ kind, q: query, hex: only, ...range }),
        [kind, query, only],
        { row: ROW, page: PAGE, poll: 2000, paused }
    )

    return (
        <Card
            pad={false}
            className='fill-card'
        >
            <div className='card-band'>
                {only ? (
                    <span className='row'>
                        <Badge plain>{only.toUpperCase()}</Badge>
                        <Button
                            size='sm'
                            icon='close'
                            onClick={() => {
                                setOnly(undefined)
                                window.location.hash = '#/adsb/packets'
                            }}
                        >
                            Every aircraft
                        </Button>
                    </span>
                ) : (
                    <input
                        className='grow'
                        type='search'
                        placeholder='Search by address, callsign, registration, content, raw hex'
                        aria-label='Search the messages'
                        value={typed}
                        onChange={(e) => setTyped(e.target.value)}
                    />
                )}
                {only && <span className='grow' />}
                <select
                    className='filter'
                    aria-label='Kind of message'
                    value={kind}
                    onChange={(e) => setKind(e.target.value)}
                >
                    <option value=''>Every kind</option>
                    {Object.entries(KINDS).map(([name, info]) => (
                        <option
                            key={name}
                            value={name}
                        >
                            {info.label}
                        </option>
                    ))}
                </select>
                <label className='check'>
                    <input
                        type='checkbox'
                        checked={paused}
                        onChange={(e) => setPaused(e.target.checked)}
                    />
                    Pause
                </label>
                <span className='dim small nowrap'>
                    {!loaded ? '' : ended ? `${all.length.toLocaleString()} messages` : `${all.length.toLocaleString()} loaded`}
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
                            : (error ??
                              (query || kind || only
                                  ? 'No messages match.'
                                  : 'No messages yet. While ADS-B runs every message is kept here for a few hours (in memory, gone after a reboot).'))}
                    </Empty>
                )}
                <table
                    className='compact packet-log adsb-log'
                    hidden={all.length === 0}
                >
                    <thead>
                        <tr>
                            <th>Time</th>
                            <th>Aircraft</th>
                            <th>DF</th>
                            <th>Kind</th>
                            <th>What</th>
                            <th>Signal</th>
                            <th>Raw</th>
                        </tr>
                    </thead>
                    <tbody>
                        {first > 0 && (
                            <tr
                                className='spacer'
                                style={{ height: first * ROW }}
                            />
                        )}
                        {shown.map((p) => (
                            <tr key={p.id}>
                                <td className='dim nowrap'>{time(p.time)}</td>
                                <td className='nowrap'>
                                    {p.hex ? (
                                        <button
                                            type='button'
                                            className='plain-btn link-btn'
                                            title={`Open ${p.hex.toUpperCase()}`}
                                            onClick={() => aircraftWindow.open(p.hex!)}
                                        >
                                            {aircraftName({ callsign: p.callsign, reg: p.reg, hex: p.hex })}
                                        </button>
                                    ) : (
                                        '—'
                                    )}
                                </td>
                                <td
                                    className='nowrap dim'
                                    title={DF_NAMES[p.df]}
                                >
                                    {p.df}
                                </td>
                                <td className='nowrap'>
                                    <Badge
                                        plain
                                        tone={KINDS[p.kind]?.tone ?? 'gray'}
                                    >
                                        {KINDS[p.kind]?.label ?? p.kind}
                                    </Badge>
                                </td>
                                <td
                                    className='ellipsis-cell'
                                    title={p.text}
                                >
                                    {p.text}
                                </td>
                                <td className={`nowrap tone-${rssiTone(p.rssi)}`}>{p.rssi !== null ? `${p.rssi.toFixed(1)}` : ''}</td>
                                <td className='nowrap mono dim small raw-cell'>{p.raw}</td>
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
                {all.length > 0 && !ended && <div className='dim small packet-more'>Loading older messages…</div>}
            </div>
        </Card>
    )
}
