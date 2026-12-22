import { FreqLink } from '../../components/FreqLink'
import React, { useState } from 'react'

import { Badge, Button, Card, CheckMenu, Empty } from '../../components/ui'
import { api, type SensorPacket } from '../../lib/api'
import { messageTime } from '../../lib/format'
import { useDebounced } from '../../lib/useDebounced'
import { useLiveLog } from '../../lib/useLiveLog'
import { KindChip } from './KindChip'
import { useSensorPrefs } from './prefs'
import { KINDS, formatValue, mainValues, sensorIdentity, textValues } from './fields'

/** Every row is one line of this height (CSS `.packet-log tbody tr`): only the rows in view are drawn. */
const ROW = 30
const PAGE = 200

const summary = (event: Record<string, unknown>): string => {
    const numbers = Object.fromEntries(Object.entries(event).filter(([, v]) => typeof v === 'number')) as Record<string, number>
    const shown = mainValues(numbers).filter(
        ([key]) => !['id', 'channel', 'protocol', 'rssi', 'snr', 'noise', 'freq', 'freq1', 'freq2', 'time'].includes(key)
    )
    return [...shown.slice(0, 6).map(([key, value]) => formatValue(key, value)), ...textValues(event).slice(0, 2)].join(' · ')
}

const identity = (r: SensorPacket) =>
    sensorIdentity(
        {
            model: String(r.event.model),
            ident: r.event.id === undefined ? null : String(r.event.id),
            channel: r.event.channel === undefined ? null : String(r.event.channel)
        },
        !!r.name
    )

/**
 * Every transmission, newest first, the whole height of the page: older pages load while scrolling down,
 * new ones come in on top every few seconds (unless paused). `device`: only this sensor's (from its
 * window, `#/sensors/log/<id>`). The type filter is the same as the sensors table's.
 */
export const Log = React.memo<{
    device?: number
    onOpen: (id: number) => void
    onAll: () => void
    /** goes up when a sensor was forgotten: the log starts again from the newest row */
    version: number
}>(({ device, onOpen, onAll, version }) => {
    const { set: setPrefs, kinds, allKinds } = useSensorPrefs()
    const [typed, setTyped] = useState('')
    const query = useDebounced(typed.trim())
    const [paused, setPaused] = useState(false)
    const filterKinds = device === undefined && !allKinds ? kinds : undefined
    const { all, loaded, pending, ended, error, scroller, first, last, shown } = useLiveLog<SensorPacket>(
        (range) => api.sensors.log({ device, q: device === undefined ? query : undefined, kinds: filterKinds, ...range }),
        [device, query, filterKinds?.join(','), version],
        { row: ROW, page: PAGE, poll: 3000, paused }
    )

    return (
        <Card
            pad={false}
            className='fill-card'
        >
            <div className='card-band'>
                {device !== undefined ? (
                    <>
                        <span className='row grow'>
                            <Badge plain>{all[0] ? all[0].name || String(all[0].event.model) : `sensor ${device}`}</Badge>
                            <Button
                                size='sm'
                                icon='close'
                                onClick={onAll}
                            >
                                Every sensor
                            </Button>
                        </span>
                    </>
                ) : (
                    <>
                        <input
                            // a phone has no room for it: the filters stay, the search is on a wide screen only
                            className='grow desktop-only'
                            type='search'
                            placeholder='Model, id, name'
                            aria-label='Search the transmissions'
                            value={typed}
                            onChange={(e) => setTyped(e.target.value)}
                        />
                        <CheckMenu
                            label='Types'
                            items={KINDS}
                            value={kinds}
                            onChange={(next) => setPrefs({ kinds: next })}
                        />
                    </>
                )}
                <label className='check'>
                    <input
                        type='checkbox'
                        checked={paused}
                        onChange={(e) => setPaused(e.target.checked)}
                    />
                    Pause
                </label>
                <span className='dim small nowrap'>
                    {!loaded ? '' : ended ? `${all.length.toLocaleString()} transmissions` : `${all.length.toLocaleString()} loaded`}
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
                              (query || filterKinds
                                  ? 'No transmissions match.'
                                  : 'Nothing heard yet. Every transmission a sensor sends shows up here, and it is kept.'))}
                    </Empty>
                )}
                <table
                    className='compact packet-log clickable sensors-log'
                    hidden={all.length === 0}
                >
                    <thead>
                        <tr>
                            <th>Time</th>
                            <th>Sensor</th>
                            <th>Type</th>
                            <th>Values</th>
                            <th className='num'>MHz</th>
                            <th className='num'>Signal</th>
                        </tr>
                    </thead>
                    <tbody>
                        {first > 0 && (
                            <tr
                                className='spacer'
                                style={{ height: first * ROW }}
                            />
                        )}
                        {shown.map((r) => (
                            <tr
                                key={r.id}
                                tabIndex={r.device ? 0 : undefined}
                                onClick={() => r.device && onOpen(r.device)}
                                onKeyDown={(e) => e.key === 'Enter' && r.device && onOpen(r.device)}
                            >
                                <td className='dim nowrap'>{messageTime(r.time)}</td>
                                <td className='nowrap sensor-cell'>
                                    <strong>{r.name || String(r.event.model)}</strong> <span className='dim small'>{identity(r)}</span>
                                </td>
                                <td>
                                    <KindChip kind={r.kind} />
                                </td>
                                <td
                                    className='ellipsis-cell'
                                    title={summary(r.event)}
                                >
                                    {summary(r.event)}
                                </td>
                                <td className='num'>
                                    {r.freq ? (
                                        <FreqLink
                                            mhz={r.freq}
                                            bare
                                        />
                                    ) : (
                                        '—'
                                    )}
                                </td>
                                <td className='num'>{r.rssi !== null ? `${r.rssi.toFixed(0)} dB` : '—'}</td>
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
                {all.length > 0 && !ended && <div className='dim small packet-more'>Loading older transmissions…</div>}
            </div>
        </Card>
    )
})
