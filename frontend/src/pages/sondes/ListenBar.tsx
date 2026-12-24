import React, { useEffect, useState } from 'react'

import { Button } from '../../components/ui'
import type { SondesStatus } from '../../lib/api'
import { dateTime, formatDuration, mhzLabel, plural, signedDb, timeAgo } from '../../lib/format'
import { formatClimb, formatHeight } from './util'

const MODE: Record<string, string> = { start: 'Starting', search: 'Searching', listen: 'Listening', track: 'Receiving' }

/**
 * The strip under the head while Sondes runs: what it does now (looks through the band, listens on a
 * frequency, receives a sonde), on which frequency, for how long and what it heard.
 */
export const ListenBar: React.FC<{
    status?: SondesStatus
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

    // the chosen frequencies, and the one listened to now when the search found it
    const freqs = s ? [...new Set([...s.frequencies, ...(s.freq ? [s.freq] : [])])].sort((a, b) => a - b) : []
    const snr = s && s.level !== null && s.noise !== null ? s.level - s.noise : null
    const named = s?.detected && s.detected.freq === s.freq && now - s.detected.time < 120 ? s.detected : null
    const latest = status?.latest

    return (
        <div
            className='listen-bar'
            role='status'
        >
            <span className='listen-state'>
                <i className='listen-dot' />
                {s ? (MODE[s.mode] ?? 'Listening') : (status?.status?.error ?? 'Starting…')}
            </span>
            {s && (
                <span className='listen-freqs'>
                    {s.mode === 'search' && <span className='listen-freq on'>400–406</span>}
                    {s.mode !== 'search' &&
                        freqs.map((f) => (
                            <span
                                key={f}
                                className={`listen-freq${f === s.freq ? ' on' : ''}`}
                                title={f === s.freq ? 'Listening here' : 'Waiting for its turn'}
                            >
                                {mhzLabel(f).replace(' MHz', '')}
                            </span>
                        ))}
                    <span className='dim'>
                        MHz
                        {s.scan && s.mode !== 'search' ? ', the band is searched too' : ''}
                    </span>
                </span>
            )}
            <span className='listen-figures small grow'>
                {s && (
                    <>
                        <span title={`Since ${dateTime(s.since)}`}>for {formatDuration(Math.max(60, now - s.since))}</span>
                        {s.sonde ? (
                            <span>
                                {s.sonde.serial}: {formatHeight(s.sonde.alt)}, {formatClimb(s.sonde.vel_v)}
                            </span>
                        ) : (
                            <span>
                                {plural(s.frames, 'frame')}
                            </span>
                        )}
                        {snr !== null && s.mode !== 'search' && (
                            <span title={`The channel is at ${s.level} dBFS, its noise at ${s.noise} dBFS`}>
                                signal {signedDb(snr)}
                            </span>
                        )}
                        {named && !s.sonde && (
                            <span title={named.decoder ? 'Its decoder was started' : 'The hub has no decoder for this model'}>
                                heard: {named.model}
                                {named.decoder ? '' : ', no decoder'}
                            </span>
                        )}
                        {latest && latest.last >= s.since && (
                            <button
                                type='button'
                                className='plain-btn'
                                title='Open this flight'
                                onClick={() => onOpen(latest.id)}
                            >
                                last: {latest.serial}, {timeAgo(latest.last)}
                            </button>
                        )}
                    </>
                )}
            </span>
            <Button
                size='sm'
                icon='decode'
                title='What the decoder sees: the signal, its bits, the steps of the decoding'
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
