import React, { useEffect, useMemo, useState } from 'react'

import { LineChart } from '../../components/Chart'
import { FreqLink } from '../../components/FreqLink'
import { lazyPage } from '../../components/PageGuard'
import { Badge, Button, Card, Empty, KeyValue, Loading, Notice, orSkeleton, Skeleton, Stat, useConfirm, useToast } from '../../components/ui'
import { PrintButton } from '../../components/PrintButton'
import { api } from '../../lib/api'
import type { LineSpec } from '../../lib/charts'
import { dateTime, formatDuration, timeAgo } from '../../lib/format'
import { usePoll } from '../../lib/usePoll'
import { CoordsInline } from '../map/Popups'
import { landingLabel } from './mapParts'
import { Samples } from './Samples'
import { flightMapHref, formatBearing, formatClimb, formatDistance, formatHeight, formatSpeed, PHASE, siteName } from './util'

const FlightMap = lazyPage(() => import('./FlightMap'))

type Key = 'alt' | 'vel_v' | 'temp' | 'humidity' | 'vel_h' | 'snr' | 'dist'

const FIELDS: Record<Key, { label: string; format: (v: number) => string }> = {
    alt: { label: 'Height', format: (v) => formatHeight(v) },
    vel_v: { label: 'Climb', format: (v) => formatClimb(v) },
    temp: { label: 'Temperature', format: (v) => `${v.toFixed(1)} °C` },
    humidity: { label: 'Humidity', format: (v) => `${v.toFixed(0)} %` },
    vel_h: { label: 'Wind', format: (v) => formatSpeed(v) },
    snr: { label: 'Signal over noise', format: (v) => `${v.toFixed(1)} dB` },
    dist: { label: 'Distance', format: (v) => formatDistance(v) }
}
// two values of one thing share a chart, a scale on each side
const CHARTS: [Key, Key?][] = [['alt', 'vel_v'], ['temp', 'humidity'], ['vel_h'], ['snr', 'dist']]

/**
 * One flight, a page of its own (`#/sondes/flight/<id>`): where the sonde is (or was last heard), what it is
 * and where it came from, what it measured over the flight, the raw signal kept of it, and beside all that
 * its path on a map that stays in view. The layout is drawn at once; what is still loading is a Skeleton in
 * its place.
 */
export const Flight: React.FC<{ id: number }> = ({ id }) => {
    const toast = useToast()
    const confirm = useConfirm()
    const [slow, setSlow] = useState(false)
    const detail = usePoll(() => api.sondes.flight(id), slow ? 120000 : 10000, undefined, [id, slow])
    const flight = detail.data?.id === id ? detail.data : undefined
    // a flight that is over changes no more: asked for rarely (it may still be heard again)
    const over = flight?.phase === 'lost'
    useEffect(() => setSlow(over), [over])
    const station = usePoll(api.sondes.air, 60000).data?.station

    const charts = useMemo(() => {
        if (!flight) {
            return []
        }
        const { series } = flight
        const t = series.time as number[]
        if (t.length < 2) {
            return []
        }
        // the frames are thinned evenly: a longer pause than a few steps is a gap in the reception
        const step = Math.max(1, ((t[t.length - 1] - t[0]) / (t.length - 1)) * 3)
        const base = { t, step, seconds: Math.max(60, t[t.length - 1] - t[0]), min: 'data' as const, fit: true }
        const has = (key: Key) => series[key].some((v) => v !== null)
        const out: { key: string; label: string; spec: LineSpec }[] = []
        CHARTS.forEach(([left, right], i) => {
            if (!has(left)) {
                return
            }
            if (right && has(right)) {
                out.push({
                    key: `${left}+${right}`,
                    label: `${FIELDS[left].label} (left) and ${FIELDS[right].label.toLowerCase()} (right)`,
                    spec: {
                        ...base,
                        series: [
                            { label: FIELDS[left].label, slot: 1, values: series[left], format: FIELDS[left].format },
                            { label: FIELDS[right].label, slot: 2, values: series[right], axis: 1, format: FIELDS[right].format }
                        ],
                        format: FIELDS[left].format,
                        right: { format: FIELDS[right].format, min: 'data' }
                    }
                })
            } else {
                out.push({
                    key: left,
                    label: FIELDS[left].label,
                    spec: { ...base, series: [{ label: FIELDS[left].label, slot: (i % 8) + 1, values: series[left] }], format: FIELDS[left].format }
                })
            }
        })
        return out
    }, [flight])

    const forget = async () => {
        const yes = await confirm({
            title: 'Forget this flight?',
            message: 'The flight and its frames in the log are deleted. It shows up again if the sonde is heard.',
            confirm: 'Forget',
            danger: true,
            icon: 'delete'
        })
        if (yes) {
            try {
                await api.sondes.forget(id)
                toast('Flight forgotten.')
                window.location.hash = '#/sondes'
            } catch (e) {
                toast((e as Error).message, 'error')
            }
        }
    }

    const last = <K extends Key>(key: K): number | null => {
        const values = flight?.series[key]
        return values?.length ? values[values.length - 1] : null
    }
    const heard = flight ? flight.phase !== 'lost' : false
    const forecast = flight?.forecast
    const landing = !flight ? undefined : forecast ? (
        <span className='row wrap sensor-where'>
            <CoordsInline at={[forecast.lon, forecast.lat]} />
            <span className='dim'>
                {landingLabel(forecast, heard)},{' '}
                {forecast.falling
                    ? `falling ${forecast.rate} m/s at the ground`
                    : `if it bursts at ${formatHeight(forecast.burst)}: rough until it falls, the winds above it are not known yet`}
            </span>
        </span>
    ) : (
        <span className='dim'>Not enough frames for a forecast yet</span>
    )
    const stat = (label: string, value: string) => (
        <Stat
            key={label}
            label={label}
            value={value}
        />
    )

    const burst = flight?.burst
    // on a wide screen the map stands beside the column that scrolls, so the wheel can zoom it
    const beside = typeof matchMedia === 'function' && matchMedia('(min-width: 901px)').matches

    return (
        <Card
            pad={false}
            className='fill-card'
        >
            <div className='card-band'>
                <Button
                    size='sm'
                    icon='back'
                    href='#/sondes'
                >
                    Flights
                </Button>
                <span className='row'>
                    <strong>{flight ? flight.serial : <Skeleton width='10ch' />}</strong>
                    {flight && <span className='dim small'>{flight.model}</span>}
                    {flight && <Badge tone={PHASE[flight.phase].tone}>{flight.phase === 'lost' ? `heard ${timeAgo(flight.last)}` : PHASE[flight.phase].label}</Badge>}
                </span>
                <span className='grow' />
                <Button
                    size='sm'
                    icon='journal'
                    href={`#/sondes/log/${id}`}
                    title='Every frame received from this sonde'
                    aria-label='Its frames'
                >
                    {/* on a phone the band keeps the icons only */}
                    <span className='desktop-only'>Its frames</span>
                </Button>
                <Button
                    size='sm'
                    icon='map'
                    href={flightMapHref(id)}
                    title='This flight on the map of the section: among the launch sites and the other flights'
                    aria-label='Among others on the map'
                >
                    <span className='desktop-only'>Among others</span>
                </Button>
                <PrintButton
                    size='sm'
                    what={`cards/sonde/${id}`}
                    title={flight ? `Balloon ${flight.serial}` : 'Balloon'}
                >
                    <span className='desktop-only'>Print</span>
                </PrintButton>
                <Button
                    size='sm'
                    icon='delete'
                    disabled={!flight}
                    onClick={() => void forget()}
                    aria-label='Forget the flight'
                >
                    <span className='desktop-only'>Forget</span>
                </Button>
            </div>
            <div className='flight-page'>
                <div className='flight-side'>
                    {detail.error && !flight && <Notice tone='error'>{detail.error.message}</Notice>}
                    <div className='sensor-now'>
                        {flight
                            ? [
                                  stat(heard ? 'Height' : 'Last height', formatHeight(last('alt'))),
                                  stat('Climb', formatClimb(last('vel_v'))),
                                  stat('Distance', formatDistance(flight.seen?.dist)),
                                  stat('Direction', flight.seen ? `${formatBearing(flight.seen.bearing)}, ${flight.seen.elevation.toFixed(0)}° up` : '—'),
                                  ...(last('temp') !== null ? [stat('Temperature', FIELDS.temp.format(last('temp') as number))] : []),
                                  ...(last('humidity') !== null ? [stat('Humidity', FIELDS.humidity.format(last('humidity') as number))] : [])
                              ]
                            : [0, 1, 2, 3].map((i) => (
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
                              ))}
                    </div>

                    <div className='flight-facts'>
                        <KeyValue name='Model'>{orSkeleton(flight && (flight.model || '—'), '12ch')}</KeyValue>
                        <KeyValue name='Frequency'>{orSkeleton(flight && (flight.freq ? <FreqLink mhz={flight.freq / 1e6} /> : '—'), '10ch')}</KeyValue>
                        <KeyValue name='Launched from'>
                            {orSkeleton(
                                flight &&
                                    (flight.site ? (
                                        <span title={flight.site.name}>{siteName(flight.site)}</span>
                                    ) : (
                                        <span className='dim'>Not known: first heard far from any launch site</span>
                                    )),
                                '18ch'
                            )}
                        </KeyValue>
                        <KeyValue name='First heard'>
                            {orSkeleton(flight && `${dateTime(flight.first)}${flight.firstPlace ? ` at ${formatHeight(flight.firstPlace.alt)}` : ''}`, '22ch')}
                        </KeyValue>
                        <KeyValue name='Last heard'>
                            {orSkeleton(flight && `${dateTime(flight.last)}${flight.lastPlace ? ` at ${formatHeight(flight.lastPlace.alt)}` : ''}`, '22ch')}
                        </KeyValue>
                        <KeyValue name='Heard'>
                            {orSkeleton(
                                flight && `${formatDuration(Math.max(1, flight.last - flight.first))}, ${flight.frames.toLocaleString()} ${flight.frames === 1 ? 'frame' : 'frames'}`,
                                '18ch'
                            )}
                        </KeyValue>
                        <KeyValue name={burst ? 'Burst' : 'Highest point'}>
                            {orSkeleton(
                                flight &&
                                    (!burst
                                        ? formatHeight(flight.maxAlt)
                                        : burst.heard
                                          ? `at ${formatHeight(burst.alt)}`
                                          : `at about ${formatHeight(burst.alt)} (heard up to ${formatHeight(flight.maxAlt)})`),
                                '8ch'
                            )}
                        </KeyValue>
                        <KeyValue name='Farthest heard'>
                            {orSkeleton(
                                flight &&
                                    (flight.farthest
                                        ? `${formatDistance(flight.farthest.dist)}, at ${formatHeight(flight.farthest.alt)}, ${flight.farthest.elevation.toFixed(1)}° over the horizon`
                                        : '—'),
                                '26ch'
                            )}
                        </KeyValue>
                        <KeyValue name='Signal'>
                            {orSkeleton(
                                flight &&
                                    (flight.seen?.snr !== null && flight.seen?.snr !== undefined
                                        ? `${flight.seen.snr.toFixed(1)} dB over the noise at the last frame`
                                        : '—'),
                                '18ch'
                            )}
                        </KeyValue>
                        <KeyValue name='Landing'>{orSkeleton(landing, '34ch')}</KeyValue>
                    </div>

                    {flight && flight.samples.length > 0 && (
                        <div>
                            <h2>Raw signal</h2>
                            <div className='flight-samples'>
                                <Samples
                                    files={flight.samples}
                                    onDeleted={() => void detail.refresh()}
                                />
                            </div>
                        </div>
                    )}

                    <h2>Over the flight</h2>
                    {!flight && (
                        <div className='sensor-chart'>
                            <Skeleton width='24ch' />
                            <LineChart label='Values' />
                        </div>
                    )}
                    {flight && charts.length === 0 && <Empty inline>Not enough frames to draw.</Empty>}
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
                </div>

                <div className='flight-map'>
                    {flight && flight.series.time.length > 1 ? (
                        <React.Suspense fallback={<Loading />}>
                            <FlightMap
                                flight={flight}
                                station={station}
                                wheel={beside}
                            />
                        </React.Suspense>
                    ) : (
                        <Empty>{flight ? 'One frame only: no path to draw.' : (detail.error?.message ?? 'Loading…')}</Empty>
                    )}
                </div>
            </div>
        </Card>
    )
}
