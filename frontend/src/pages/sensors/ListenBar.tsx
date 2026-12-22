import React, { useEffect, useState } from 'react'

import { Button } from '../../components/ui'
import type { SensorsStatus } from '../../lib/api'
import { dateTime, formatDuration, mhzLabel, plural, timeAgo } from '../../lib/format'
import { sensorTitle } from './fields'

/**
 * The strip under the head while Sensors runs: that it listens (a pulsing dot), on which frequency
 * (several: each in turn, the current one lit, a bar filling until the next), for how long and what
 * it heard. The frequency moves on by itself between polls: rtl_433 keeps its own pace, so the
 * page counts from the last change the daemon saw.
 */
export const ListenBar: React.FC<{
    status?: SensorsStatus
    busy: boolean
    onStop: () => void
    /** open the Decoder window: what the decoder sees and made of it */
    onDecoder: () => void
    onOpen: (id: number) => void
}> = ({ status, busy, onStop, onDecoder, onOpen }) => {
    const [, tick] = useState(0)
    useEffect(() => {
        const timer = window.setInterval(() => tick((n) => n + 1), 1000)
        return () => window.clearInterval(timer)
    }, [])

    const s = status?.live ? status.status : null
    // the hub's clock, carried forward by the browser's since the answer came
    const [offset, setOffset] = useState(0)
    useEffect(() => {
        if (status) {
            setOffset(status.now - Date.now() / 1000)
        }
    }, [status])
    const now = Date.now() / 1000 + offset

    let current = 0
    let left = 0
    if (s) {
        const at = Math.max(0, s.frequencies.indexOf(s.freq))
        const passed = Math.max(0, now - s.tuned)
        const hops = s.frequencies.length > 1 ? Math.floor(passed / s.hop) : 0
        current = (at + hops) % s.frequencies.length
        left = s.hop - (passed % s.hop)
    }
    const turns = s && s.frequencies.length > 1

    return (
        <div
            className='listen-bar'
            role='status'
        >
            <span className='listen-state'>
                <i className='listen-dot' />
                {s ? 'Listening' : (status?.status?.error ?? 'Starting rtl_433…')}
            </span>
            {s && (
                <span className='listen-freqs'>
                    {s.frequencies.map((f, i) => (
                        <span
                            key={f}
                            className={`listen-freq${i === current ? ' on' : ''}`}
                            title={
                                i === current
                                    ? turns
                                        ? `Listening here, next frequency in ${Math.ceil(left)} s`
                                        : 'Listening here'
                                    : 'Waiting for its turn'
                            }
                        >
                            {mhzLabel(f).replace(' MHz', '')}
                            {i === current && turns && (
                                <i
                                    key={`${s.tuned}-${current}`}
                                    className='listen-left'
                                    style={{
                                        animationDuration: `${s.hop}s`,
                                        animationDelay: `${-(s.hop - left)}s`
                                    }}
                                />
                            )}
                        </span>
                    ))}
                    <span className='dim'>
                        MHz
                        {turns ? `, ${formatDuration(s.hop)} each` : ''}
                    </span>
                </span>
            )}
            <span className='listen-figures small grow'>
                {s && (
                    <>
                        <span title={`Since ${dateTime(s.since)}`}>
                            for {formatDuration(Math.max(60, now - s.since))}
                        </span>
                        <span>
                            {plural(status!.session, 'sensor')}, {s.packets.toLocaleString()} {s.packets === 1 ? 'transmission' : 'transmissions'}
                        </span>
                        {status!.latest && status!.latest.last >= s.since && (
                            <button
                                type='button'
                                className='plain-btn'
                                title='Open this sensor'
                                onClick={() => onOpen(status!.latest!.id)}
                            >
                                last: {sensorTitle(status!.latest)}, {timeAgo(status!.latest.last)}
                            </button>
                        )}
                    </>
                )}
            </span>
            <Button
                size='sm'
                icon='decode'
                title='What the decoder made of the signal: the last transmission'
                onClick={onDecoder}
            >
                Decoder
            </Button>
            <Button
                size='sm'
                icon='stop'
                title='Stop listening and free the SDR dongle'
                busy={busy}
                onClick={onStop}
            >
                Stop
            </Button>
        </div>
    )
}
