import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

import { Button, Card, Empty, Tabs, useToast } from '../../components/ui'
import type { GpsDebug, GpsLine } from '../../lib/api'
import { copyText } from '../../lib/clipboard'
import { clockTime, timeAgo } from '../../lib/format'
import { SENTENCES } from './gnss'

type Kind = 'all' | 'nmea' | 'json'

const clock = (unix: number) => clockTime(unix, true)

/**
 * What gpsd says, line by line: the receiver's NMEA and gpsd's own JSON reports. Newest at the bottom; the
 * view follows the end unless it was scrolled up. Beside it, how many of each NMEA sentence arrived.
 */
export const Stream: React.FC<{ data?: GpsDebug; lines: GpsLine[] }> = ({ data, lines }) => {
    const toast = useToast()
    const [kind, setKind] = useState<Kind>('all')
    const [paused, setPaused] = useState<GpsLine[] | null>(null)
    const shown = useMemo(() => (paused ?? lines).filter((l) => kind === 'all' || l.kind === kind), [paused, lines, kind])

    // follow the end, unless the reader scrolled up
    const box = useRef<HTMLDivElement>(null)
    const atEnd = useRef(true)
    useLayoutEffect(() => {
        if (box.current && atEnd.current) {
            box.current.scrollTop = box.current.scrollHeight
        }
    }, [shown])
    const onScroll = () => {
        const el = box.current
        if (el) {
            atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24
        }
    }
    useEffect(() => {
        atEnd.current = true
    }, [kind])

    const copy = async () => {
        const ok = await copyText(shown.map((l) => `${clock(l.time)} ${l.text}`).join('\n'))
        toast(ok ? `Copied ${shown.length} lines.` : 'Could not copy.', ok ? 'ok' : 'error')
    }

    const now = data?.now ?? Date.now() / 1000
    const sentences = Object.entries(data?.sentences ?? {}).sort(([a], [b]) => a.slice(2).localeCompare(b.slice(2)) || a.localeCompare(b))
    const since = data?.connectedAt ? Math.max(1, now - data.connectedAt) : 0

    return (
        <div className='gps-stream'>
            <Card
                pad={false}
                className='fill-card gps-lines'
            >
                <div className='card-head'>
                    <Tabs
                        label='Lines'
                        value={kind}
                        onChange={setKind}
                        items={[
                            { value: 'all', label: 'All' },
                            { value: 'nmea', label: 'NMEA' },
                            { value: 'json', label: 'gpsd JSON' }
                        ]}
                    />
                    <span className='row'>
                        <Button
                            size='sm'
                            icon={paused ? 'play' : 'stop'}
                            aria-pressed={Boolean(paused)}
                            onClick={() => setPaused(paused ? null : lines)}
                        >
                            {paused ? 'Resume' : 'Pause'}
                        </Button>
                        <Button
                            size='sm'
                            icon='copy'
                            disabled={!shown.length}
                            onClick={copy}
                        >
                            Copy
                        </Button>
                    </span>
                </div>
                <div
                    ref={box}
                    className={`gps-lines-body${shown.length ? '' : ' column'}`}
                    onScroll={onScroll}
                >
                    {shown.length ? (
                        shown.map((l) => (
                            <div
                                key={l.seq}
                                className={`gps-line ${l.kind}`}
                            >
                                <span className='gps-line-time'>{clock(l.time)}</span>
                                <span className='gps-line-text'>{l.text}</span>
                            </div>
                        ))
                    ) : (
                        <Empty pane>{data && !data.connected ? 'Waiting for gpsd…' : 'Nothing yet.'}</Empty>
                    )}
                </div>
            </Card>

            <Card
                pad={false}
                className='gps-sentences'
            >
                <div className='card-head'>
                    <span>NMEA sentences</span>
                    {since > 0 && <span className='dim small'>since {clock(data!.connectedAt!)}</span>}
                </div>
                {sentences.length ? (
                    <table className='gps-table'>
                        <thead>
                            <tr>
                                <th>Sentence</th>
                                <th>Count</th>
                                <th>Last</th>
                            </tr>
                        </thead>
                        <tbody>
                            {sentences.map(([name, s]) => (
                                <tr
                                    key={name}
                                    title={SENTENCES[name.slice(2)] ?? ''}
                                >
                                    <td className='gps-sentence'>
                                        <code>{name}</code>
                                        <div className='dim small'>{SENTENCES[name.slice(2)] ?? 'other'}</div>
                                    </td>
                                    <td>{s.count}</td>
                                    <td className='nowrap'>{timeAgo(s.last, { now, seconds: true })}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                ) : (
                    <Empty>No NMEA from the receiver yet.</Empty>
                )}
            </Card>
        </div>
    )
}
