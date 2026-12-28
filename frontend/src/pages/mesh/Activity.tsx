import React, { useMemo, useState } from 'react'

import { LineChart } from '../../components/Chart'
import { Card, Empty, Meter, Stat, Tabs } from '../../components/ui'
import { PrintButton } from '../../components/PrintButton'
import { api, type MeshRecord } from '../../lib/api'
import type { LineSpec } from '../../lib/charts'
import { formatKm, plural } from '../../lib/format'
import { usePoll } from '../../lib/usePoll'
import { NodeButton, useNodeNames } from './NodeButton'
import { formatSnr, hopsText, nodeName, portLabel } from './util'

const RANGES = [
    { hours: 6, label: 'Last 6 h' },
    { hours: 24, label: 'Last 24 h' },
    { hours: 168, label: 'Last 7 days' },
    { hours: 336, label: 'Last 14 days' }
]

/** 336 h: everything the packet log keeps (14 days). */
const KIND_WINDOWS = [
    { value: '1', label: '1h' },
    { value: '12', label: '12h' },
    { value: '24', label: '1d' },
    { value: '336', label: 'All' }
]

/** What the mesh did while the uConsole listened: figures and range records. Every packet is on the Packets tab. */
export const Activity: React.FC<{ onNode: (id: string) => void }> = ({ onNode }) => {
    const [hours, setHours] = useState(24)
    const stats = usePoll(() => api.mesh.stats(hours), 30000, undefined, [hours])
    // the kinds of packets have a window of their own; while it equals the other one (as at the start)
    // one answer serves both: nothing is asked twice
    const [kindHours, setKindHours] = useState(24)
    const shared = kindHours === hours
    const ownKindStats = usePoll(() => (shared ? Promise.resolve(undefined) : api.mesh.stats(kindHours)), 30000, undefined, [kindHours, shared])
    const kindStats = shared ? stats : ownKindStats
    const { names } = useNodeNames()
    const data = stats.data
    const chart = useMemo<LineSpec | undefined>(() => {
        if (!data || data.series.length < 2) {
            return undefined
        }
        const sum = (ports: Record<string, number>, only?: (port: string) => boolean) =>
            Object.entries(ports).reduce((total, [name, count]) => total + (!only || only(name) ? count : 0), 0)
        return {
            t: data.series.map((s) => s.t),
            step: data.bucket,
            seconds: data.hours * 3600,
            format: (v) => `${Math.round(v)}`,
            series: [
                { label: `Packets per ${data.bucket === 3600 ? 'hour' : 'day'}`, slot: 1, values: data.series.map((s) => sum(s.ports)) },
                { label: 'Text messages', slot: 3, values: data.series.map((s) => sum(s.ports, (p) => p === 'TEXT_MESSAGE_APP')) }
            ]
        }
    }, [data])

    const kinds = kindStats.data?.hours === kindHours ? kindStats.data : undefined
    const ports = useMemo(() => Object.entries(kinds?.ports ?? {}).sort((a, b) => b[1] - a[1]), [kinds])
    const hops = useMemo(
        () =>
            Object.entries(kinds?.hops ?? {})
                .map(([h, n]) => [Number(h), n] as const)
                .sort((a, b) => a[0] - b[0]),
        [kinds]
    )
    // each card counts within its own window
    const total = data?.totals.packets ?? 0
    const kindTotal = kinds?.totals.packets ?? 0
    const hopTotal = hops.reduce((sum, [, n]) => sum + n, 0)

    const node = (id: string | null | undefined) => (
        <NodeButton
            id={id}
            names={names}
            onNode={onNode}
        />
    )

    const record = (label: string, entry: MeshRecord | null | undefined, note: (entry: MeshRecord) => React.ReactNode) => (
        <Stat
            label={label}
            value={entry ? formatKm(entry.km) : '—'}
            sub={entry ? note(entry) : 'needs positions'}
        />
    )

    return (
        <div className='page-scroll stack-cards'>
            <Card
                title='What was heard'
                icon='usage'
                color='blue'
                pad={false}
                aside={
                    <span className='row'>
                        <select
                            className='filter'
                            aria-label='Time window'
                            value={hours}
                            onChange={(e) => setHours(Number(e.target.value))}
                        >
                            {RANGES.map((r) => (
                                <option
                                    key={r.hours}
                                    value={r.hours}
                                >
                                    {r.label}
                                </option>
                            ))}
                        </select>
                        <PrintButton
                            size='sm'
                            what='presets/mesh'
                            title='Mesh statistics'
                        />
                    </span>
                }
            >
                <div className='stat-row'>
                    <Stat
                        label='Packets'
                        value={total}
                        sub={data ? `${(total / Math.max(1, data.hours)).toFixed(1)} an hour` : ''}
                    />
                    <Stat
                        label='Nodes heard'
                        value={data?.totals.nodes ?? '—'}
                        sub={data ? `${data.records.directNodes} directly` : ''}
                    />
                    <Stat
                        label='Straight from the sender'
                        value={total ? `${Math.round((100 * (data?.totals.direct ?? 0)) / total)}%` : '—'}
                        sub='the rest came over relays'
                    />
                    <Stat
                        label='Over MQTT'
                        value={data?.totals.mqtt ?? '—'}
                        sub='not radio: left out of range figures'
                    />
                </div>
                <div className='stat-row'>
                    {record('Farthest heard directly', data?.records.farthestDirect, (e) => (
                        <>
                            {node(e.src)} · {formatSnr(e.snr)} · {e.count}×
                        </>
                    ))}
                    <Stat
                        label='Typical direct range'
                        value={data?.records.medianDirectKm != null ? formatKm(data.records.medianDirectKm) : '—'}
                        sub='median of nodes heard directly'
                    />
                    {record('Longest link seen', data?.records.longestLink, (e) => (
                        <>
                            {node(e.src)} → {node(e.dst)}
                        </>
                    ))}
                    {record('Farthest node heard', data?.records.farthestHeard, (e) => (
                        <>
                            {node(e.src)} · {hopsText(e.hops)}
                        </>
                    ))}
                </div>
                {chart ? (
                    <div className='card-body'>
                        <div className='node-chart'>
                            <LineChart
                                spec={chart}
                                label='Packets received over time'
                            />
                        </div>
                    </div>
                ) : (
                    <div className='card-body'>
                        <Empty inline>
                            {data ? 'The chart needs a couple of hours of listening.' : stats.error ? stats.error.message : 'Loading…'}
                        </Empty>
                    </div>
                )}
            </Card>

            <div className='grid-2 even'>
                <Card
                    title='Kinds of packets'
                    icon='layers'
                    color='purple'
                    aside={
                        <Tabs
                            label='Time window of the kinds of packets'
                            items={KIND_WINDOWS}
                            value={String(kindHours)}
                            onChange={(value) => setKindHours(Number(value))}
                        />
                    }
                >
                    {ports.length === 0 && (
                        <Empty inline>{kinds ? 'Nothing in this window.' : kindStats.error ? kindStats.error.message : 'Loading…'}</Empty>
                    )}
                    {ports.map(([name, count]) => (
                        <div
                            key={name}
                            className='bar-row'
                        >
                            <span className='ellipsis'>{portLabel(name)}</span>
                            <Meter
                                value={(100 * count) / Math.max(1, kindTotal)}
                                tone='ink'
                                label={portLabel(name)}
                            />
                            <span className='dim small nowrap'>{count}</span>
                        </div>
                    ))}
                    <h2>Hops the packets took</h2>
                    {hops.length === 0 && <Empty inline>Nothing yet.</Empty>}
                    {hops.map(([count, n]) => (
                        <div
                            key={count}
                            className='bar-row'
                        >
                            <span>{hopsText(count)}</span>
                            <Meter
                                value={(100 * n) / Math.max(1, hopTotal)}
                                tone='ink'
                                label={hopsText(count)}
                            />
                            <span className='dim small nowrap'>{n}</span>
                        </div>
                    ))}
                </Card>
                <Card
                    title='Who is on the air'
                    icon='mesh'
                    color='green'
                >
                    {(data?.talkers.length ?? 0) === 0 && <Empty inline>Nothing yet.</Empty>}
                    <table className='compact'>
                        <tbody>
                            {data?.talkers.map((t) => (
                                <tr key={t.id}>
                                    <td>
                                        {node(t.id)} <span className='dim'>{nodeName(names.get(t.id), '')}</span>
                                    </td>
                                    <td className='dim nowrap'>{hopsText(t.hops)}</td>
                                    <td className='nowrap'>{plural(t.packets, 'packet')}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                    <h2>Relays that bring packets here</h2>
                    {(data?.relays.length ?? 0) === 0 && <Empty inline>No relay was identified yet.</Empty>}
                    <table className='compact'>
                        <tbody>
                            {data?.relays.map((r) => (
                                <tr key={r.id}>
                                    <td>
                                        {node(r.id)} <span className='dim'>{nodeName(names.get(r.id), '')}</span>
                                    </td>
                                    <td className='dim nowrap'>for {plural(r.nodes, 'node')}</td>
                                    <td className='nowrap'>{plural(r.packets, 'packet')}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </Card>
            </div>
        </div>
    )
}
