/**
 * ECharts, loaded as its own chunk the first time a chart mounts: only the pieces the hub draws,
 * rendered as SVG. Colours are never written here: every one is read from the stylesheet's tokens
 * when the chart is drawn, and again when the theme changes.
 */
import { LineChart } from 'echarts/charts'
import { GridComponent, TooltipComponent } from 'echarts/components'
import * as echarts from 'echarts/core'
import { SVGRenderer } from 'echarts/renderers'

echarts.use([LineChart, GridComponent, TooltipComponent, SVGRenderer])

interface LineSeries {
    label: string
    /** Slot of the categorical palette (--chart-N): the colour follows the series, not its position. */
    slot: number
    values: (number | null)[]
    /** 1: drawn against the right axis (`LineSpec.right`) */
    axis?: 0 | 1
    /** its own words in the tooltip (two units on one chart); else the spec's `format` */
    format?: (value: number) => string
}

export interface LineSpec {
    /** unix seconds, one per point */
    t: number[]
    /** seconds between points; a longer pause is drawn as a gap */
    step: number
    /**
     * Draw the line across pauses, with a dot on the readings next to one: for what is heard only now and then
     * (a sensor passed once a day), where breaking the line would leave nothing of it.
     */
    join?: boolean
    /** width of the time window, ending now */
    seconds: number
    series: LineSeries[]
    format: (value: number) => string
    /** fixed top of the scale (100 for percent); otherwise it follows the data */
    max?: number
    /** bottom of the scale: 0 by default; 'data' follows the data (signed values, a narrow band like volts) */
    min?: number | 'data'
    /**
     * The time axis runs from the first sample to the last one (never wider than `seconds`), so the line
     * always takes the whole width: after a reboot there is less history than the window asks for.
     * Without it the axis is the whole window, ending now.
     */
    fit?: boolean
    /** a second value scale on the right, for the series with `axis: 1` (temperature left, humidity right) */
    right?: { format: (value: number) => string; min?: number | 'data'; max?: number }
}

export interface ChartHandle {
    update(spec: LineSpec): void
    restyle(): void
    destroy(): void
}

// The tokens a chart reads, kept between draws (a chart is drawn again with every poll, a dozen reads each);
// `restyle()` empties it: the theme changed.
const tokens = new Map<string, string>()
const token = (name: string) => {
    let value = tokens.get(name)
    if (value === undefined) {
        value = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
        tokens.set(name, value)
    }
    return value
}

const escape = (text: string) => text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

/** 24-hour clock: short enough for an axis. */
const clock = (ms: number, seconds = false) =>
    new Date(ms).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
        ...(seconds ? { second: '2-digit' } : {})
    })

const DAY = 24 * 3600 * 1000

/** "Dec 17" */
const day = (ms: number) => new Date(ms).toLocaleDateString([], { month: 'short', day: 'numeric' })

/** A label of the time axis: over more than a day the midnights are dates, or the clock alone would say nothing. */
const tick = (ms: number, span: number) => {
    const at = new Date(ms)
    if (span > DAY * 1.05 && at.getHours() === 0 && at.getMinutes() === 0) {
        return day(ms)
    }
    // a short stretch (little history yet): the labels need seconds to differ
    return clock(ms, span < 5 * 60 * 1000)
}

/** [time, value] pairs with a null where samples are missing, so the line breaks instead of bridging the pause (`join`: the readings alone). */
const points = (spec: LineSpec, values: (number | null)[]) => {
    const data: [number, number | null][] = []
    if (spec.join) {
        // no nulls at all: the tooltip snaps to the nearest point, and a null has nothing to show
        spec.t.forEach((t, i) => values[i] !== null && data.push([t * 1000, values[i]]))
        return data
    }
    spec.t.forEach((t, i) => {
        if (i > 0 && t - spec.t[i - 1] > spec.step * 2.5) {
            data.push([(spec.t[i - 1] + spec.step) * 1000, null])
        }
        data.push([t * 1000, values[i]])
    })
    return data
}

/** With two scales, each axis's labels take the colour of its line: which number belongs to which is plain. */
const axisColor = (spec: LineSpec, axis: 0 | 1) => {
    const own = spec.series.find((s) => (s.axis ?? 0) === axis)
    return own ? token(`--chart-${own.slot}`) : token('--text-dim')
}

function option(spec: LineSpec): echarts.EChartsCoreOption {
    const ink = token('--text')
    const dim = token('--text-dim')
    const font = token('--mono')
    const surface = token('--surface')
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches
    // `fit`: the samples' own clock (the uConsole's), so a browser clock that is off does not shift the line
    const first = spec.t[0]
    const last = spec.t[spec.t.length - 1]
    const fitted = spec.fit && spec.t.length > 1
    const end = fitted ? last * 1000 : Date.now()
    const start = fitted ? Math.max(first, last - spec.seconds) * 1000 : end - spec.seconds * 1000
    return {
        animation: !still,
        animationDuration: 200,
        animationDurationUpdate: 0,
        textStyle: { fontFamily: font, color: dim, fontSize: 11 },
        grid: { left: 4, right: 12, top: 10, bottom: 2, containLabel: true },
        xAxis: {
            type: 'time',
            min: start,
            max: end,
            axisTick: { show: false },
            axisLine: { lineStyle: { color: token('--border-strong') } },
            splitLine: { show: false },
            // five labels across, whatever the range
            minInterval: (end - start) / 5,
            axisLabel: { color: dim, fontSize: 11, hideOverlap: true, formatter: (ms: number) => tick(ms, end - start) }
        },
        yAxis: [
            {
                type: 'value',
                min: spec.min === 'data' ? (v: { min: number }) => v.min : (spec.min ?? 0),
                max: spec.max,
                interval: spec.max ? spec.max / 4 : undefined,
                splitNumber: 3,
                axisLabel: { color: spec.right ? axisColor(spec, 0) : dim, fontSize: 11, formatter: (v: number) => spec.format(v) },
                splitLine: { lineStyle: { color: token('--border'), type: 'dashed' } }
            },
            ...(spec.right
                ? [
                      {
                          type: 'value',
                          position: 'right',
                          min: spec.right.min === 'data' ? (v: { min: number }) => v.min : (spec.right.min ?? 0),
                          max: spec.right.max,
                          splitNumber: 3,
                          // the left axis draws the grid: two sets of dashes would not line up
                          splitLine: { show: false },
                          axisLabel: { color: axisColor(spec, 1), fontSize: 11, formatter: (v: number) => spec.right!.format(v) }
                      }
                  ]
                : [])
        ],
        tooltip: {
            trigger: 'axis',
            axisPointer: { type: 'line', lineStyle: { color: token('--border-strong'), type: 'solid' } },
            backgroundColor: surface,
            borderColor: token('--border-strong'),
            borderWidth: 1,
            padding: [8, 10],
            textStyle: { color: ink, fontFamily: font, fontSize: 12 },
            extraCssText: 'box-shadow: var(--shadow); border-radius: var(--radius-sm);',
            formatter: (params: unknown) => {
                const rows = params as Array<{ seriesIndex: number; value: [number, number | null] }>
                if (!rows.length) {
                    return ''
                }
                const at = rows[0].value[0]
                return [
                    `<div class="chart-tip-head">${end - start > DAY * 1.05 ? `${day(at)}, ` : ''}${clock(at, spec.step < 60)}</div>`,
                    ...rows
                        .filter((r) => r.value[1] !== null)
                        .map((r) => {
                            const s = spec.series[r.seriesIndex]
                            return `<div class="chart-tip-row"><i class="chart-swatch" style="background:var(--chart-${s.slot})"></i><span>${escape(s.label)}</span><span>${escape((s.format ?? spec.format)(r.value[1]!))}</span></div>`
                        })
                ].join('')
            }
        },
        series: spec.series.map((s) => {
            const data = points(spec, s.values)
            // a line needs two points: a lone reading or two are drawn as dots, and so is a reading alone between
            // two gaps (a node heard once after a long pause), which would otherwise not show at all
            const few = s.values.filter((v) => v !== null).length < 3
            // `join`: a pause is what shows as one on this chart (a hundredth of its width), so a sensor heard every
            // few minutes stays a plain line
            const pause = Math.max(spec.step * 2500, (end - start) / 100)
            const paused = (i: number) => i > 0 && i < data.length && data[i][0] - data[i - 1][0] > pause
            const alone = data.map(([, v], i) =>
                spec.join
                    ? paused(i) || paused(i + 1)
                    : v !== null && (i === 0 || data[i - 1][1] === null) && (i === data.length - 1 || data[i + 1][1] === null)
            )
            const dots = few || alone.some(Boolean)
            return {
                name: s.label,
                type: 'line',
                yAxisIndex: spec.right ? (s.axis ?? 0) : 0,
                showSymbol: dots,
                showAllSymbol: dots,
                symbolSize: (_value: unknown, p: { dataIndex: number }) => (few || alone[p.dataIndex] ? 6 : 0),
                connectNulls: false,
                smooth: false,
                lineStyle: { width: 2, color: token(`--chart-${s.slot}`) },
                itemStyle: { color: token(`--chart-${s.slot}`) },
                // a wash under a lone line shows the amount; two lines stay lines
                areaStyle: spec.series.length === 1 ? { color: token(`--chart-${s.slot}`), opacity: 0.1 } : undefined,
                emphasis: { disabled: true },
                data
            }
        })
    }
}

export function mountLineChart(host: HTMLElement, spec: LineSpec): ChartHandle {
    const chart = echarts.init(host, null, { renderer: 'svg' })
    let current = spec
    chart.setOption(option(current))
    const resize = new ResizeObserver(() => chart.resize())
    resize.observe(host)
    return {
        update(next) {
            current = next
            chart.setOption(option(current), { notMerge: true })
        },
        restyle() {
            tokens.clear()
            chart.setOption(option(current), { notMerge: true })
        },
        destroy() {
            resize.disconnect()
            chart.dispose()
        }
    }
}
