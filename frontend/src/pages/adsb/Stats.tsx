import React, { useMemo, useState } from 'react'

import { LineChart } from '../../components/Chart'
import { Badge, Card, Empty, Loading, Stat, Tabs } from '../../components/ui'
import { PrintButton } from '../../components/PrintButton'
import { api, type AdsbStatsRow } from '../../lib/api'
import type { LineSpec } from '../../lib/charts'
import { dateTime, messageTime } from '../../lib/format'
import { useHub } from '../../lib/hub'
import { usePoll } from '../../lib/usePoll'
import { useAircraftWindow } from './aircraftContext'
import { aircraftName, flag, formatAlt, formatDist, useAdsbPrefs } from './util'

const WINDOWS = [
    { value: '24', label: '24 h' },
    { value: '168', label: '7 days' },
    { value: '720', label: '30 days' },
    { value: '87600', label: 'All' }
] as const

/** What the receiver heard: how much, how far, how high, who comes often. */
export const Stats: React.FC = () => {
    const hub = useHub()
    const aircraftWindow = useAircraftWindow()
    const [prefs] = useAdsbPrefs()
    const units = prefs.units
    const [hours, setHours] = useState<(typeof WINDOWS)[number]['value']>('24')
    const stats = usePoll(() => api.adsb.stats(Number(hours)), 30000, undefined, [hours])
    const data = stats.data?.hours === Number(hours) ? stats.data : undefined
    const receiver = hub.adsb?.receiver

    const chart = useMemo<LineSpec | undefined>(() => {
        if (!data || data.series.length < 2) {
            return undefined
        }
        const span = Math.min(Number(hours), Math.max(24, (Date.now() / 1000 - data.series[0].hour * 3600) / 3600 + 1))
        return {
            t: data.series.map((s) => s.hour * 3600),
            step: 3600,
            seconds: span * 3600,
            format: (v) => `${Math.round(v)}`,
            series: [{ label: 'Aircraft per hour', slot: 1, values: data.series.map((s) => s.aircraft) }]
        }
    }, [data, hours])

    const name = (r: AdsbStatsRow) => (
        <button
            type='button'
            className='plain-btn link-btn'
            onClick={() => aircraftWindow.open(r.hex)}
        >
            {flag(r.country)} {aircraftName(r)}
        </button>
    )

    return (
        <div className='page-scroll stack'>
            <Card
                title='Heard'
                icon='aircraft'
                color='sky'
                aside={
                    <span className='row'>
                        <Tabs
                            label='Time window'
                            items={WINDOWS.map((w) => ({ value: w.value, label: w.label }))}
                            value={hours}
                            onChange={setHours}
                        />
                        <PrintButton
                            size='sm'
                            what='presets/adsb'
                            title='ADS-B statistics'
                        />
                    </span>
                }
                pad={false}
            >
                <div className='stat-row'>
                    <Stat
                        label='Aircraft'
                        value={data ? data.totals.aircraft.toLocaleString() : '—'}
                        sub={data ? `${data.allTime.aircraft.toLocaleString()} ever` : undefined}
                    />
                    <Stat
                        label='Passes'
                        value={data ? data.totals.sightings.toLocaleString() : '—'}
                    />
                    <Stat
                        label='Messages'
                        value={data ? (data.totals.messages ?? 0).toLocaleString() : '—'}
                    />
                    <Stat
                        label='Farthest'
                        value={data ? formatDist(data.totals.max_dist, units) : '—'}
                        sub={data?.allTime.max_dist ? `${formatDist(data.allTime.max_dist, units)} ever` : undefined}
                    />
                    <Stat
                        label='Military'
                        value={data ? data.military : '—'}
                        sub={data ? `${data.known} of ${data.totals.aircraft} in the database` : undefined}
                    />
                </div>
                <div className='chart-box'>
                    {chart ? (
                        <LineChart
                            spec={chart}
                            label='Aircraft heard per hour'
                        />
                    ) : (
                        <Empty inline>{data ? 'The chart needs two hours of listening.' : 'Loading…'}</Empty>
                    )}
                </div>
                {data?.allTime.since && <div className='card-foot'>Listening since {dateTime(data.allTime.since)}</div>}
            </Card>

            {receiver && (
                <Card
                    title='Receiver now'
                    icon='radio'
                    pad={false}
                >
                    <div className='stat-row'>
                        <Stat
                            label='Messages'
                            value={`${Math.round(receiver.rate)}/s`}
                        />
                        <Stat
                            label='Gain'
                            value={receiver.gain !== null ? `${receiver.gain} dB` : '—'}
                        />
                        <Stat
                            label='Signal'
                            value={receiver.signal !== null ? `${receiver.signal.toFixed(1)} dBFS` : '—'}
                            sub={receiver.peak !== null ? `peak ${receiver.peak.toFixed(1)}` : undefined}
                        />
                        <Stat
                            label='Noise'
                            value={receiver.noise !== null ? `${receiver.noise.toFixed(1)} dBFS` : '—'}
                        />
                        <Stat
                            label='Strong signals'
                            value={receiver.strong ?? '—'}
                            sub='last minute, above -3 dBFS: lower the gain if many'
                        />
                    </div>
                </Card>
            )}

            <div className='grid-2'>
                <Card
                    title='Farthest'
                    pad={false}
                >
                    <RowsTable
                        rows={data?.farthest}
                        empty='Needs a station position (Overview, GPS) and aircraft with positions.'
                        cells={(r) => [name(r), formatDist(r.max_dist, units), formatAlt(r.max_alt, units), r.start ? messageTime(r.start) : '']}
                        heads={['Aircraft', 'Distance', 'Altitude', 'When']}
                    />
                </Card>
                <Card
                    title='Often heard'
                    pad={false}
                >
                    <RowsTable
                        rows={data?.frequent}
                        cells={(r) => [name(r), r.type ?? '', `${r.sightings} ${r.sightings === 1 ? 'pass' : 'passes'}`, r.last ? messageTime(r.last) : '']}
                        heads={['Aircraft', 'Type', 'Passes', 'Last']}
                    />
                </Card>
                <Card
                    title='Types'
                    pad={false}
                >
                    {data && data.types.length === 0 ? (
                        <div className='card-body'>
                            <Empty inline>{data.totals.aircraft === 0 ? 'Nothing yet.' : 'Types come from the offline aircraft database: download it in Settings.'}</Empty>
                        </div>
                    ) : (
                        <table className='compact rows-plain'>
                            <tbody>
                                {data?.types.map((t) => (
                                    <tr key={t.type}>
                                        <td className='nowrap'>
                                            <strong>{t.type}</strong>
                                        </td>
                                        <td className='ellipsis-cell dim'>{t.desc ?? ''}</td>
                                        <td className='nowrap'>{t.count}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    )}
                </Card>
                <Card
                    title='Owners and operators'
                    pad={false}
                >
                    {data && data.operators.length === 0 ? (
                        <div className='card-body'>
                            <Empty inline>{data.totals.aircraft === 0 ? 'Nothing yet.' : 'Owners come from the offline aircraft database: download it in Settings.'}</Empty>
                        </div>
                    ) : (
                        <table className='compact rows-plain'>
                            <tbody>
                                {data?.operators.map((o) => (
                                    <tr key={o.owner}>
                                        <td className='ellipsis-cell'>{o.owner}</td>
                                        <td className='nowrap'>{o.count}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    )}
                </Card>
                <Card
                    title='Highest'
                    pad={false}
                >
                    <RowsTable
                        rows={data?.highest}
                        cells={(r) => [name(r), formatAlt(r.max_alt, units), r.type ?? '', r.start ? messageTime(r.start) : '']}
                        heads={['Aircraft', 'Altitude', 'Type', 'When']}
                    />
                </Card>
                <Card
                    title='Emergencies'
                    pad={false}
                >
                    <RowsTable
                        rows={data?.emergencies}
                        empty='None in this window.'
                        cells={(r) => [
                            name(r),
                            <Badge
                                key='e'
                                tone='red'
                            >
                                {r.emergency && r.emergency !== 'none' ? r.emergency : `squawk ${r.squawk}`}
                            </Badge>,
                            r.start ? messageTime(r.start) : ''
                        ]}
                        heads={['Aircraft', 'What', 'When']}
                    />
                </Card>
            </div>
        </div>
    )
}

const RowsTable: React.FC<{
    rows?: AdsbStatsRow[]
    cells: (row: AdsbStatsRow) => React.ReactNode[]
    heads: string[]
    empty?: string
}> = ({ rows, cells, heads, empty = 'Nothing yet.' }) =>
    !rows ? (
        <div className='card-body'>
            <Loading inline />
        </div>
    ) : rows.length === 0 ? (
        <div className='card-body'>
            <Empty inline>{empty}</Empty>
        </div>
    ) : (
        <table className='compact rows-plain'>
            <thead>
                <tr>
                    {heads.map((h) => (
                        <th key={h}>{h}</th>
                    ))}
                </tr>
            </thead>
            <tbody>
                {rows.map((r) => (
                    <tr key={`${r.hex}${r.id ?? ''}`}>
                        {cells(r).map((cell, i) => (
                            <td
                                key={i}
                                className='nowrap'
                            >
                                {cell}
                            </td>
                        ))}
                    </tr>
                ))}
            </tbody>
        </table>
    )
