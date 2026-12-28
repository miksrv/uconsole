import React, { useMemo, useState } from 'react'

import { LineChart } from '../../components/Chart'
import { PrintButton } from '../../components/PrintButton'
import { Badge, Button, Dialog, Empty, KeyValue, Notice, orSkeleton, Skeleton, Stat, Tabs, useConfirm, useToast } from '../../components/ui'
import { api } from '../../lib/api'
import type { LineSpec } from '../../lib/charts'
import { FreqLink } from '../../components/FreqLink'
import { dateTime, timeAgo } from '../../lib/format'
import { usePoll } from '../../lib/usePoll'
import { checkWords, fieldInfo, formatValue, mainValues, maybeNoise, rank, sensorIdentity, sensorTitle, textValues } from './fields'
import { CoordsInline } from '../map/Popups'
import { KindChip } from './KindChip'

const RANGES = [
    { value: '6', label: '6 h' },
    { value: '24', label: '24 h' },
    { value: '168', label: '7 days' },
    { value: '720', label: '30 days' }
]

/**
 * One sensor: its values now on top, what it is and where it was heard, its values over time,
 * forget it. The layout is drawn at once; what is still loading is a Skeleton in its place.
 */
export const SensorWindow: React.FC<{
    id: number
    onClose: () => void
    /** its name was saved: refresh what lists it */
    onRenamed?: () => void
    /** it was forgotten: close and refresh what lists it */
    onForgot: () => void
    onLog: (id: number) => void
    /** its places on the map */
    onMap: (id: number) => void
}> = ({ id, onClose, onForgot, onLog, onMap }) => {
    const toast = useToast()
    const confirm = useConfirm()
    const [hours, setHours] = useState('24')
    const detail = usePoll(() => api.sensors.device(id, Number(hours)), 15000, undefined, [id, hours])
    const sensor = detail.data?.id === id ? detail.data : undefined
    // Renaming is hidden for now (2026-12-18): the field broke the window on a phone and nobody needs it yet.
    // When it is wanted, bring it back here and in the head below, and give the node window the same.
    // const [name, setName] = useState<string>()
    // const nameValue = name ?? sensor?.name ?? ''

    // two values (temperature and humidity) share one chart, a scale on each side; more get a chart each
    const charts = useMemo(() => {
        if (!sensor) {
            return []
        }
        const { t, series, step } = sensor.readings
        const keys = Object.keys(series)
            .filter((key) => key !== 'battery_ok' && series[key].some((v) => v !== null))
            .sort((a, b) => rank(a) - rank(b))
        const title = (key: string) => {
            const info = fieldInfo(key)
            return info.unit ? `${info.label}, ${info.unit}` : info.label
        }
        const base = { t, step, seconds: Number(hours) * 3600, min: 'data' as const, fit: true, join: true }
        if (keys.length === 2) {
            const [left, right] = keys
            const spec: LineSpec = {
                ...base,
                series: [
                    { label: fieldInfo(left).label, slot: 1, values: series[left], format: (v) => formatValue(left, v) },
                    { label: fieldInfo(right).label, slot: 2, values: series[right], axis: 1, format: (v) => formatValue(right, v) }
                ],
                format: (v) => formatValue(left, v),
                right: { format: (v) => formatValue(right, v), min: 'data' }
            }
            return [{ key: keys.join('+'), label: `${title(left)} (left) and ${title(right)} (right)`, spec }]
        }
        return keys.map((key, i) => ({
            key,
            label: title(key),
            spec: {
                ...base,
                series: [{ label: fieldInfo(key).label, slot: (i % 8) + 1, values: series[key] }],
                format: (v: number) => formatValue(key, v)
            } as LineSpec
        }))
    }, [sensor, hours])

    // a remote or a door contact sends words only: nothing to draw
    const hasNumbers = !!sensor && Object.keys(sensor.values).some((key) => key !== 'battery_ok')

    // const saveName = async () => {
    //     try {
    //         await api.sensors.rename(id, nameValue)
    //         setName(undefined)
    //         onRenamed?.()
    //         await detail.refresh()
    //         toast('Saved.')
    //     } catch (e) {
    //         toast((e as Error).message, 'error')
    //     }
    // }

    const forget = async () => {
        const yes = await confirm({
            title: 'Forget this sensor?',
            message: 'Its readings and its transmissions in the log are deleted. It shows up again when it is heard.',
            confirm: 'Forget',
            danger: true,
            icon: 'delete'
        })
        if (yes) {
            try {
                await api.sensors.forget(id)
                toast('Sensor forgotten.')
                onForgot()
            } catch (e) {
                toast((e as Error).message, 'error')
            }
        }
    }

    const place = sensor?.place
    const where = !sensor ? undefined : place ? (
        <span className='row wrap sensor-where'>
            <CoordsInline at={[place.lon, place.lat]} />
            <span className='dim'>
                {place.accuracy !== null ? `±${Math.round(place.accuracy)} m` : 'accuracy unknown'}
                {place.source === 'track' ? ' (on a track)' : place.source === 'saved' ? ' (last known position)' : ''}, strongest signal, {timeAgo(place.time)}
            </span>
            <Button
                size='sm'
                icon='map'
                title='Show on the map every place where it was heard'
                onClick={() => onMap(id)}
            >
                Map
            </Button>
        </span>
    ) : (
        <span className='dim'>Not placed yet: a place is kept while the GPS has a fix or a track records</span>
    )

    return (
        <Dialog
            title={sensor ? sensorTitle(sensor) : <Skeleton width='22ch' />}
            icon='sensors'
            color='purple'
            wide
            className='sensor-dialog'
            onClose={onClose}
            foot={
                <>
                    {sensor && (
                        <PrintButton
                            what={`cards/sensor/${id}`}
                            title={`Sensor ${sensorTitle(sensor)}`}
                        >
                            <span className='desktop-only'>Print</span>
                        </PrintButton>
                    )}
                    <Button
                        icon='delete'
                        disabled={!sensor}
                        onClick={() => void forget()}
                    >
                        Forget
                    </Button>
                    <span className='grow' />
                    <Button
                        icon='journal'
                        onClick={() => onLog(id)}
                    >
                        Its transmissions
                    </Button>
                </>
            }
        >
            <div className='modal-body sensor-window'>
                {detail.error && !sensor && <Notice tone='error'>{detail.error.message}</Notice>}
                <div className='sensor-head'>
                    <div className='sensor-now grow'>
                        {sensor ? (
                            <>
                                {mainValues(sensor.values).map(([key, value]) => (
                                    <Stat
                                        key={key}
                                        label={fieldInfo(key).label}
                                        value={formatValue(key, value)}
                                    />
                                ))}
                                {textValues(sensor.event).map((text) => (
                                    <Stat
                                        key={text}
                                        label={text.split(': ')[0]}
                                        value={text.split(': ').slice(1).join(': ')}
                                    />
                                ))}
                                {sensor.values.battery_ok !== undefined && (
                                    <Badge tone={sensor.values.battery_ok ? 'green' : 'amber'}>
                                        {sensor.values.battery_ok ? 'battery ok' : 'battery low'}
                                    </Badge>
                                )}
                            </>
                        ) : (
                            [0, 1].map((i) => (
                                <div
                                    key={i}
                                    className='stat'
                                >
                                    <div className='label'>
                                        <Skeleton width='9ch' />
                                    </div>
                                    <div className='value'>
                                        <Skeleton
                                            width='6ch'
                                            height='22px'
                                        />
                                    </div>
                                </div>
                            ))
                        )}
                    </div>
                    {/* renaming, hidden for now: see the state above
                    <div className='input-join sensor-name'>
                        <input
                            aria-label='Name'
                            title='Your own name for it, for example "Neighbour, garden". Shown instead of the model.'
                            value={nameValue}
                            maxLength={40}
                            disabled={!sensor}
                            placeholder={sensor ? `Name (${sensor.model})` : 'Name'}
                            onChange={(e) => setName(e.target.value)}
                            onKeyDown={(e) => e.key === 'Enter' && void saveName()}
                        />
                        <Button
                            icon='save'
                            aria-label='Save the name'
                            title='Save the name'
                            disabled={!sensor || name === undefined || nameValue === (sensor.name ?? '')}
                            onClick={() => void saveName()}
                        />
                    </div>
                    */}
                </div>

                {sensor && maybeNoise(sensor) && (
                    <Notice tone='warn'>
                        Heard once, and its check is weak. It may be noise that a decoder took for a sensor, which happens most often in the first
                        seconds on a frequency. A real sensor is heard again and again: if it never comes back, forget it.
                    </Notice>
                )}

                <div className='kv-grid'>
                    <KeyValue name='Model'>{orSkeleton(sensor?.model, '20ch')}</KeyValue>
                    <KeyValue name='Type'>{sensor ? <KindChip kind={sensor.kind} /> : <Skeleton width='12ch' />}</KeyValue>
                    <KeyValue name='Identity'>{orSkeleton(sensor && (sensorIdentity(sensor, false) || '—'), '14ch')}</KeyValue>
                    <KeyValue name='Check'>{orSkeleton(sensor && checkWords(sensor.event.mic), '12ch')}</KeyValue>
                    <KeyValue name='Heard'>
                        {orSkeleton(
                            sensor && `${timeAgo(sensor.last)}, ${sensor.count.toLocaleString()} ${sensor.count === 1 ? 'time' : 'times'}`,
                            '16ch'
                        )}
                    </KeyValue>
                    <KeyValue name='First heard'>{orSkeleton(sensor && dateTime(sensor.first), '16ch')}</KeyValue>
                    <KeyValue name='Frequency'>{orSkeleton(sensor && (sensor.freq ? <FreqLink mhz={sensor.freq} /> : '—'), '10ch')}</KeyValue>
                    <KeyValue name='Signal'>
                        {orSkeleton(
                            sensor &&
                                `${sensor.rssi !== null ? `${sensor.rssi.toFixed(1)} dB` : '—'}${sensor.snr !== null ? `, ${sensor.snr.toFixed(1)} dB over noise` : ''}`,
                            '18ch'
                        )}
                    </KeyValue>
                    <KeyValue name='Decoder'>
                        {orSkeleton(sensor && (sensor.protocol !== null ? `rtl_433 protocol ${sensor.protocol}` : '—'), '16ch')}
                    </KeyValue>
                    <KeyValue name='Places'>
                        {orSkeleton(
                            sensor &&
                                (sensor.places
                                    ? `${sensor.places.toLocaleString()} ${sensor.places === 1 ? 'transmission' : 'transmissions'}`
                                    : 'none'),
                            '14ch'
                        )}
                    </KeyValue>
                    <KeyValue name='Where'>{orSkeleton(where, '34ch')}</KeyValue>
                </div>

                {(!sensor || hasNumbers) && (
                    <>
                        <div className='row sensor-charts-head'>
                            <h2 className='grow'>Values</h2>
                            <Tabs
                                label='Range'
                                items={RANGES}
                                value={hours}
                                onChange={setHours}
                            />
                        </div>
                        {!sensor && (
                            <div className='sensor-chart'>
                                <Skeleton width='24ch' />
                                <LineChart label='Values' />
                            </div>
                        )}
                        {sensor && charts.length === 0 && (
                            <Empty inline>No values to draw in this range. Readings are kept once a minute at most.</Empty>
                        )}
                        {charts.map((chart) => (
                            <div
                                key={chart.key}
                                className='sensor-chart'
                            >
                                <div className='small dim'>{chart.label}</div>
                                <LineChart
                                    spec={chart.spec}
                                    label={chart.label}
                                />
                            </div>
                        ))}
                    </>
                )}
                {sensor && (
                    <details className='sensor-raw'>
                        <summary className='small'>Last transmission as rtl_433 decoded it</summary>
                        <pre>{JSON.stringify(sensor.event, null, 2)}</pre>
                    </details>
                )}
            </div>
        </Dialog>
    )
}
