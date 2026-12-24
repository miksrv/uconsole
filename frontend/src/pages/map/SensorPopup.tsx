/**
 * The popup of a sensor on the map (a dot of the heat map, or a dot along a shown track): what it is, what it
 * said, how well and how often it is heard, its frequency (a click listens to it in the SDR receiver), the
 * place of the dot. The sensor itself comes from the Sensors API; until it does, skeletons stand in.
 */
import React, { useEffect, useState } from 'react'

import { FreqLink } from '../../components/FreqLink'
import { Badge, Button, Skeleton } from '../../components/ui'
import { api, type SensorDetail } from '../../lib/api'
import { timeAgo } from '../../lib/format'
import type { CoordFormat, LngLat } from '../../map/geo'
import { KindChip } from '../sensors/KindChip'
import { useSensorWindow } from '../sensors/sensorContext'
import { fieldInfo, formatValue, mainValues, maybeNoise, sensorIdentity, sensorTitle, textValues } from '../sensors/fields'
import { CoordsInline, FromOrigin, type Origin, PopupHead, RouteHere } from './Popups'

/** What was heard at this dot, when the dot is one moment of a track (else the sensor's latest values are shown). */
export interface SensorMoment {
    values: Record<string, number>
    when: string
    rssi: number | null
    snr: number | null
}

interface Props {
    id: number
    at: LngLat
    /** what the dot is: "strongest here" for the heat map */
    where: string
    moment?: SensorMoment
    format: CoordFormat
    origin?: Origin
    onClose: () => void
}

const signalText = (rssi: number | null, snr: number | null): string =>
    rssi === null ? '—' : `${rssi.toFixed(1)} dB${snr !== null ? ` · ${snr.toFixed(0)} dB over noise` : ''}`

export const SensorPopup: React.FC<Props> = ({ id, at, where, moment, format, origin, onClose }) => {
    const sensorWindow = useSensorWindow()
    const [sensor, setSensor] = useState<SensorDetail>()
    const [missing, setMissing] = useState(false)
    useEffect(() => {
        let gone = false
        setSensor(undefined)
        setMissing(false)
        api.sensors
            .device(id, 1)
            .then((s) => !gone && setSensor(s))
            .catch(() => !gone && setMissing(true))
        return () => {
            gone = true
        }
    }, [id])

    if (missing) {
        return (
            <div className='popup'>
                <PopupHead
                    title='Sensor'
                    onClose={onClose}
                />
                <div className='dim'>This sensor was forgotten on the Sensors page. It comes back when it is heard again.</div>
            </div>
        )
    }
    const values = sensor ? mainValues(moment?.values ?? sensor.values).filter(([key]) => fieldInfo(key).unit) : []
    const words = sensor && !moment ? textValues(sensor.event) : []
    const battery = (moment?.values ?? sensor?.values)?.battery_ok
    return (
        <div className='popup sensor-popup'>
            <PopupHead
                title={sensor ? sensorTitle(sensor) : <Skeleton width='16ch' />}
                onClose={onClose}
            />
            <div className='sensor-popup-what'>
                {sensor ? <KindChip kind={sensor.kind} /> : <Skeleton width='9ch' />}
                <span className='dim small ellipsis'>{sensor ? sensorIdentity(sensor, Boolean(sensor.name)) : <Skeleton width='14ch' />}</span>
                {battery !== undefined && <Badge tone={battery ? 'green' : 'amber'}>{battery ? 'battery ok' : 'battery low'}</Badge>}
            </div>
            {(!sensor || values.length > 0 || words.length > 0) && (
                <div className='sensor-popup-values'>
                    {sensor ? (
                        <>
                            {values.slice(0, 4).map(([key, value]) => (
                                <div key={key}>
                                    <span className='label'>{fieldInfo(key).label}</span>
                                    <strong>{formatValue(key, value)}</strong>
                                </div>
                            ))}
                            {words.slice(0, 4 - Math.min(values.length, 4)).map((text) => (
                                <div key={text}>
                                    <span className='label'>{text.split(': ')[0]}</span>
                                    <strong>{text.split(': ').slice(1).join(': ')}</strong>
                                </div>
                            ))}
                        </>
                    ) : (
                        [0, 1].map((i) => (
                            <div key={i}>
                                <span className='label'>
                                    <Skeleton width='8ch' />
                                </span>
                                <strong>
                                    <Skeleton width='6ch' />
                                </strong>
                            </div>
                        ))
                    )}
                </div>
            )}
            <dl className='sensor-popup-facts'>
                {moment && (
                    <>
                        <dt>Here</dt>
                        <dd>{moment.when}</dd>
                    </>
                )}
                <dt>Heard</dt>
                <dd>
                    {sensor ? (
                        `${sensor.count.toLocaleString()} ${sensor.count === 1 ? 'time' : 'times'}, last ${timeAgo(sensor.last)}`
                    ) : (
                        <Skeleton width='14ch' />
                    )}
                </dd>
                <dt>Signal</dt>
                <dd>{moment ? signalText(moment.rssi, moment.snr) : sensor ? signalText(sensor.rssi, sensor.snr) : <Skeleton width='14ch' />}</dd>
                <dt>Frequency</dt>
                <dd>{sensor ? sensor.freq ? <FreqLink mhz={sensor.freq} /> : '—' : <Skeleton width='10ch' />}</dd>
                <dt>{where}</dt>
                <dd>
                    <CoordsInline
                        at={at}
                        format={format}
                    />
                </dd>
            </dl>
            {sensor && maybeNoise(sensor) && <div className='dim small'>Heard once, without a checksum: it may be noise taken for a sensor.</div>}
            <FromOrigin
                at={at}
                origin={origin}
            />
            <RouteHere
                at={at}
                label={sensor ? sensorTitle(sensor) : 'Sensor'}
            />
            <div className='popup-actions'>
                <Button
                    icon='sensors'
                    title='Its readings over time, its transmissions, its name'
                    onClick={() => sensorWindow.open(id)}
                >
                    Open
                </Button>
                <Button
                    icon='locate'
                    title='Every place where it was heard'
                    disabled={!sensor?.places}
                    onClick={() => {
                        window.location.hash = `#/map/sensor/${id}`
                        onClose() // the places take the map: the popup would cover them
                    }}
                >
                    Places
                </Button>
            </div>
        </div>
    )
}
