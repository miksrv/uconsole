import React, { useState } from 'react'

import { Badge, Card, Empty } from '../../components/ui'
import { api, type MeshPacket } from '../../lib/api'
import { messageTime } from '../../lib/format'
import { useDebounced } from '../../lib/useDebounced'
import { useLiveLog } from '../../lib/useLiveLog'
import { NodeButton, useNodeNames } from './NodeButton'
import { formatSnr, hopsText, PORTS, portLabel, snrTone } from './util'

/** Every row is one line of this height (CSS `.packet-log tbody tr`): only the rows in view are drawn. */
const ROW = 30
const PAGE = 200

/**
 * The packet log, the whole 14 days of it: newest on top, older pages load while scrolling down,
 * new packets come in on top every few seconds (unless paused). Search and kind filter run on the hub.
 */
export const Packets: React.FC<{ onNode: (id: string) => void }> = ({ onNode }) => {
    const { names } = useNodeNames()
    const [port, setPort] = useState('')
    const [typed, setTyped] = useState('')
    const query = useDebounced(typed.trim())
    const [paused, setPaused] = useState(false)
    const { all, loaded, pending, ended, error, scroller, first, last, shown } = useLiveLog<MeshPacket>(
        (range) => api.mesh.packets({ port, q: query, ...range }),
        [port, query],
        {
            row: ROW,
            page: PAGE,
            poll: 3000,
            paused
        }
    )

    const node = (id: string | null | undefined) => (
        <NodeButton
            id={id}
            names={names}
            onNode={onNode}
        />
    )

    return (
        <Card
            pad={false}
            className='fill-card'
        >
            <div className='card-band'>
                <input
                    className='grow'
                    type='search'
                    placeholder='Search by node, id, kind, text'
                    aria-label='Search the packet log'
                    value={typed}
                    onChange={(e) => setTyped(e.target.value)}
                />
                <select
                    className='filter'
                    aria-label='Kind of packet'
                    value={port}
                    onChange={(e) => setPort(e.target.value)}
                >
                    <option value=''>Every kind</option>
                    {Object.entries(PORTS)
                        .filter(([name]) => name !== 'ENCRYPTED')
                        .map(([name, info]) => (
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
                <span className='dim small nowrap'>{!loaded ? '' : ended ? `${all.length} packets` : `${all.length} loaded`}</span>
            </div>
            <div
                className={`card-scroll${all.length ? '' : ' column'}${pending ? ' pending' : ''}`}
                ref={scroller}
            >
                {all.length === 0 && (
                    <Empty pane>
                        {!loaded ? 'Loading…' : (error ?? (query || port ? 'No packets match.' : 'No packets yet. They are logged for 14 days.'))}
                    </Empty>
                )}
                <table
                    className='compact packet-log'
                    hidden={all.length === 0}
                >
                    <thead>
                        <tr>
                            <th>Time</th>
                            <th>From</th>
                            <th>To</th>
                            <th>Kind</th>
                            <th>What</th>
                            <th>Path</th>
                            <th>Signal</th>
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
                                <td className='dim nowrap'>{messageTime(p.time)}</td>
                                <td className='nowrap'>{node(p.from_id)}</td>
                                <td className='nowrap'>{node(p.to_id)}</td>
                                <td className='nowrap'>
                                    <Badge
                                        plain
                                        tone={PORTS[p.port ?? '']?.tone ?? 'gray'}
                                    >
                                        {portLabel(p.port)}
                                    </Badge>
                                </td>
                                <td
                                    className='ellipsis-cell'
                                    title={p.summary ?? undefined}
                                >
                                    {p.summary}
                                </td>
                                <td className='nowrap'>
                                    {p.direction === 'out' ? (
                                        <span className='dim'>sent</span>
                                    ) : p.via_mqtt ? (
                                        'MQTT'
                                    ) : (
                                        <>
                                            {hopsText(p.hops)}
                                            {p.relay && <> via {node(p.relay)}</>}
                                        </>
                                    )}
                                </td>
                                <td className='nowrap'>
                                    {p.snr !== null && !p.via_mqtt ? (
                                        <span className={`tone-${snrTone(p.snr)}`}>
                                            {formatSnr(p.snr)}
                                            {p.rssi !== null ? ` · ${p.rssi}` : ''}
                                        </span>
                                    ) : (
                                        ''
                                    )}
                                </td>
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
                {all.length > 0 && !ended && <div className='dim small packet-more'>Loading older packets…</div>}
            </div>
        </Card>
    )
}
