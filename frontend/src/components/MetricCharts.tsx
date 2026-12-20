import React, { useMemo, useState } from 'react'

import { api, type Metrics, type MetricsRange } from '../lib/api'
import type { LineSpec } from '../lib/charts'
import { formatRate } from '../lib/format'
import { usePoll } from '../lib/usePoll'
import { LineChart } from './Chart'
import type { TileColor } from './Icon'
import { Card, Tabs } from './ui'

const RANGES: { value: MetricsRange; label: string; poll: number }[] = [
    { value: '15m', label: '15 min', poll: 5000 },
    { value: '1h', label: '1 h', poll: 20000 },
    { value: '6h', label: '6 h', poll: 60000 },
    { value: '24h', label: '24 h', poll: 60000 }
]

export const RangeTabs: React.FC<{ value: MetricsRange; onChange: (range: MetricsRange) => void }> = ({ value, onChange }) => (
    <Tabs
        items={RANGES}
        value={value}
        onChange={onChange}
        label='Time range'
    />
)

export type ResourceKey = 'battery' | 'cpu' | 'memory' | 'temperature' | 'network'

interface HistoryChart {
    title: string
    spec: LineSpec
}

/** What a resource draws: one chart, or two when its figures have different units. */
const historyCharts = (key: ResourceKey, m: Metrics): HistoryChart[] => {
    const base = { t: m.t, step: m.step, seconds: m.seconds, fit: true }
    const percentOf = (v: number) => `${Math.round(v)}%`
    switch (key) {
        case 'battery':
            return [
                {
                    title: 'Charge',
                    spec: {
                        ...base,
                        max: 100,
                        format: percentOf,
                        series: [
                            { label: 'Charge', slot: 1, values: m.battery },
                            { label: 'AXP chip', slot: 4, values: m.chip }
                        ]
                    }
                },
                {
                    title: 'Power (in +, out −)',
                    spec: {
                        ...base,
                        min: 'data',
                        format: (v) => `${v.toFixed(Math.abs(v) < 1 ? 2 : 1)} W`,
                        series: [{ label: 'Battery power', slot: 3, values: m.watts }]
                    }
                },
                {
                    title: 'Voltage',
                    spec: {
                        ...base,
                        min: 'data',
                        format: (v) => `${v.toFixed(2)} V`,
                        series: [{ label: 'Voltage', slot: 2, values: m.voltage }]
                    }
                }
            ]
        case 'cpu':
            return [{ title: 'CPU', spec: { ...base, max: 100, format: percentOf, series: [{ label: 'CPU', slot: 1, values: m.cpu }] } }]
        case 'memory':
            return [
                { title: 'Memory', spec: { ...base, max: 100, format: percentOf, series: [{ label: 'Memory', slot: 2, values: m.memory }] } }
            ]
        case 'temperature':
            return [
                {
                    title: 'Temperature',
                    spec: {
                        ...base,
                        format: (v) => `${Math.round(v)} °C`,
                        series: [{ label: 'Temperature', slot: 2, values: m.temperature }]
                    }
                }
            ]
        case 'network':
            return [
                {
                    title: 'Traffic',
                    spec: {
                        ...base,
                        format: (v) => formatRate(v),
                        series: [
                            { label: 'Received', slot: 1, values: m.rx },
                            { label: 'Sent', slot: 2, values: m.tx }
                        ]
                    }
                }
            ]
    }
}

/**
 * The charts of one resource over a time range (Overview windows, Power, Network). The metrics are
 * loaded only while it is drawn; a new range drops the old lines at once, then loads.
 */
export const MetricCharts: React.FC<{ resource: ResourceKey; range: MetricsRange; title: string }> = ({ resource, range, title }) => {
    const metrics = usePoll(() => api.metrics(range), RANGES.find((r) => r.value === range)!.poll, undefined, [range])
    const shown = metrics.data?.range === range ? metrics.data : undefined
    const charts = useMemo(() => (shown ? historyCharts(resource, shown) : undefined), [resource, shown])
    // before the data: as many empty charts as there will be
    const slots = charts ?? Array.from({ length: resource === 'battery' ? 3 : 1 }, () => undefined)
    return (
        <div className={`history${slots.length > 1 ? ' two' : ''}`}>
            {slots.map((chart, index) => (
                <div key={index}>
                    {slots.length > 1 && <div className='history-title'>{chart?.title ?? '\u00a0'}</div>}
                    <LineChart
                        spec={chart?.spec}
                        label={chart?.title ?? title}
                    />
                    {/* two series: named by a legend, never by colour alone */}
                    {chart && chart.spec.series.length > 1 && (
                        <div className='chart-legend'>
                            {chart.spec.series.map((line) => (
                                <span
                                    key={line.label}
                                    className='chart-legend-item'
                                >
                                    <i
                                        className='chart-swatch'
                                        style={{ background: `var(--chart-${line.slot})` }}
                                    />
                                    {line.label}
                                </span>
                            ))}
                        </div>
                    )}
                </div>
            ))}
        </div>
    )
}

/** A card with the charts of one resource and the range tabs in its head (Power > History, Network > Traffic). */
export const MetricCard: React.FC<{
    title: string
    color: TileColor
    resource: ResourceKey
    /** the range it opens with */
    range: MetricsRange
    /** what the chart is called for a screen reader, when the card's title does not say it */
    label?: string
}> = ({ title, color, resource, range: first, label }) => {
    const [range, setRange] = useState<MetricsRange>(first)
    return (
        <Card
            title={title}
            icon='usage'
            color={color}
            pad={false}
            aside={
                <RangeTabs
                    value={range}
                    onChange={setRange}
                />
            }
        >
            <MetricCharts
                resource={resource}
                range={range}
                title={label ?? title}
            />
        </Card>
    )
}
