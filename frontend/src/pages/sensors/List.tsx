import { FreqLink } from '../../components/FreqLink'
import React, { useEffect, useState } from 'react'

import { Badge, Card, CheckMenu, Empty } from '../../components/ui'
import { api, type SensorDevice, type SensorKind } from '../../lib/api'
import { messageTime, timeAgo } from '../../lib/format'
import { HEARD_WITHIN } from '../../lib/ranges'
import { useDebounced } from '../../lib/useDebounced'
import { usePaged } from '../../lib/usePaged'
import { KindChip } from './KindChip'
import { useSensorPrefs } from './prefs'
import { FRESH_SECONDS, KINDS, formatValue, mainValues, maybeNoise, sensorIdentity, sensorTitle, textValues } from './fields'

const PAGE = 100

/**
 * Every sensor ever heard, the latest first: a table whose head stays while its rows scroll, loaded a
 * page at a time. Filters: search, heard within, the types to show (kept in the browser).
 */
export const List = React.memo<{
    running: boolean
    onOpen: (id: number) => void
    /** goes up when a sensor was changed or forgotten: the rows are asked for again at once */
    version: number
}>(({ running, onOpen, version }) => {
    const { prefs, set: setPrefs, kinds, allKinds } = useSensorPrefs()
    const [typed, setTyped] = useState('')
    const query = useDebounced(typed.trim())
    const [kindCounts, setKindCounts] = useState<Record<SensorKind, number>>()

    const list = usePaged<SensorDevice>(
        async (offset, limit) => {
            const answer = await api.sensors.page({
                offset,
                limit,
                hours: prefs.hours || undefined,
                q: query,
                kinds: allKinds ? undefined : kinds
            })
            setKindCounts(answer.kinds)
            return { rows: answer.rows, total: answer.total }
        },
        JSON.stringify([query, prefs.hours, kinds]),
        (s) => s.id,
        { page: PAGE, pollMs: 10000 }
    )
    const rows = list.rows
    const refresh = list.refresh
    useEffect(() => {
        if (version) {
            refresh()
        }
    }, [version]) // eslint-disable-line react-hooks/exhaustive-deps
    const filtered = Boolean(query) || prefs.hours > 0 || !allKinds

    return (
        <Card
            pad={false}
            className='fill-card'
        >
            <div className='card-band'>
                <input
                    // a phone has no room for it: the filters stay, the search is on a wide screen only
                    className='grow desktop-only'
                    type='search'
                    placeholder='Model, id, name'
                    aria-label='Search the sensors'
                    value={typed}
                    onChange={(e) => setTyped(e.target.value)}
                />
                <CheckMenu
                    label='Types'
                    items={KINDS.map((k) => ({ ...k, count: kindCounts?.[k.value] }))}
                    value={kinds}
                    onChange={(next) => setPrefs({ kinds: next })}
                />
                <select
                    className='filter'
                    aria-label='Heard within'
                    value={prefs.hours}
                    onChange={(e) => setPrefs({ hours: Number(e.target.value) })}
                >
                    {HEARD_WITHIN.map((r) => (
                        <option
                            key={r.value}
                            value={r.value}
                        >
                            {r.label}
                        </option>
                    ))}
                </select>
                <span className='dim small nowrap'>
                    {list.loaded ? `${list.total.toLocaleString()} ${list.total === 1 ? 'sensor' : 'sensors'}` : ''}
                </span>
            </div>
            <div
                className={`card-scroll${rows.length ? '' : ' column'}${list.pending ? ' pending' : ''}`}
                ref={list.scroller}
            >
                {rows.length === 0 && (
                    <Empty pane>
                        {!list.loaded
                            ? (list.error?.message ?? 'Loading…')
                            : filtered
                              ? 'No sensors match.'
                              : running
                                ? 'Listening. Sensors show up here as they send: most every 30 to 60 seconds, some only when something changes.'
                                : 'No sensors heard yet. Start Sensors to listen, for example overnight: the log fills while the page is closed.'}
                    </Empty>
                )}
                <table
                    className='compact clickable sensors-table'
                    hidden={rows.length === 0}
                >
                    <thead>
                        <tr>
                            <th>Sensor</th>
                            <th>Type</th>
                            <th>Values</th>
                            <th>Last heard</th>
                            <th className='num'>Heard</th>
                            <th
                                className='num'
                                title='Transmissions with a place: heard while the GPS had a fix, or during a recorded track'
                            >
                                Places
                            </th>
                            <th className='num'>MHz</th>
                            <th className='num'>Signal</th>
                        </tr>
                    </thead>
                    <tbody>
                        {rows.map((s) => (
                            <tr
                                key={s.id}
                                tabIndex={0}
                                className={Date.now() / 1000 - s.last < FRESH_SECONDS ? 'fresh' : undefined}
                                onClick={() => onOpen(s.id)}
                                onKeyDown={(e) => e.key === 'Enter' && onOpen(s.id)}
                            >
                                <td
                                    className='sensor-cell nowrap'
                                    title={sensorIdentity(s, true)}
                                >
                                    <strong>{sensorTitle(s)}</strong>
                                </td>
                                <td>
                                    <KindChip kind={s.kind} />
                                </td>
                                <td
                                    className='values-cell'
                                    title={[...mainValues(s.values).map(([key, value]) => formatValue(key, value)), ...textValues(s.event)].join(
                                        ' · '
                                    )}
                                >
                                    <span className='sensor-values'>
                                        {s.values.battery_ok === 0 && <Badge tone='amber'>battery low</Badge>}
                                        {maybeNoise(s) && (
                                            <span title='One transmission with a weak check: it may be noise that a decoder took for a sensor. A real one is heard again and again.'>
                                                <Badge tone='gray'>heard once</Badge>
                                            </span>
                                        )}
                                        {mainValues(s.values)
                                            .slice(0, 4)
                                            .map(([key, value]) => (
                                                <span key={key}>{formatValue(key, value)}</span>
                                            ))}
                                        {textValues(s.event)
                                            .slice(0, 2)
                                            .map((text) => (
                                                <span
                                                    key={text}
                                                    className='sensor-text'
                                                >
                                                    {text}
                                                </span>
                                            ))}
                                    </span>
                                </td>
                                <td
                                    className='nowrap sensor-ago'
                                    title={messageTime(s.last)}
                                >
                                    {timeAgo(s.last)}
                                </td>
                                <td className='num'>{s.count.toLocaleString()}×</td>
                                <td className='num'>{s.places ? s.places.toLocaleString() : '—'}</td>
                                <td className='num'>
                                    {s.freq ? (
                                        <FreqLink
                                            mhz={s.freq}
                                            bare
                                        />
                                    ) : (
                                        '—'
                                    )}
                                </td>
                                <td className='num nowrap'>{s.rssi !== null ? `${s.rssi.toFixed(0)} dB` : '—'}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
                {list.loaded && !list.ended && (
                    <div
                        ref={list.sentinel}
                        className='dim small packet-more'
                    >
                        Loading more sensors…
                    </div>
                )}
            </div>
        </Card>
    )
})
