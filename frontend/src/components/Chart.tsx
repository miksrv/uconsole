import React, { useEffect, useRef } from 'react'

import type { ChartHandle, LineSpec } from '../lib/charts'
import { onThemeChange } from '../lib/theme'

/** A time-series line chart with a crosshair tooltip. The chart code loads on first use. */
export const LineChart: React.FC<{ spec?: LineSpec; label: string }> = ({ spec, label }) => {
    const host = useRef<HTMLDivElement>(null)
    const handle = useRef<ChartHandle | null>(null)
    const latest = useRef(spec)
    latest.current = spec

    useEffect(() => {
        let gone = false
        void import('../lib/charts').then(({ mountLineChart }) => {
            if (!gone && host.current && latest.current) {
                handle.current = mountLineChart(host.current, latest.current)
            }
        })
        const stop = onThemeChange(() => handle.current?.restyle())
        return () => {
            gone = true
            stop()
            handle.current?.destroy()
            handle.current = null
        }
    }, [])

    useEffect(() => {
        if (!spec) {
            return
        }
        if (handle.current) {
            handle.current.update(spec)
        } else if (host.current) {
            // the data came after the chart code: mount now
            void import('../lib/charts').then(({ mountLineChart }) => {
                if (host.current && !handle.current && latest.current) {
                    handle.current = mountLineChart(host.current, latest.current)
                }
            })
        }
    }, [spec])

    return (
        <div
            ref={host}
            className={`chart-body${spec ? '' : ' chart-wait'}`}
            role='img'
            aria-label={label}
        />
    )
}
