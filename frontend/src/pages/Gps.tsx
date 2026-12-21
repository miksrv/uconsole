import React from 'react'

import { Badge, Card, Empty, KeyValue, Notice, PageHead, Tabs } from '../components/ui'
import type { GpsDebug } from '../lib/api'
import { timeAgo } from '../lib/format'
import { useSubPage } from '../lib/route'
import { dopWord, FIX_NAMES, useGpsDebug } from './gps/gnss'
import { Signals, SkyLegend, SkyView } from './gps/SkyView'
import { Stream } from './gps/Stream'

type Tab = 'sky' | 'stream'

const num = (value: number | undefined, digits: number, unit: string): string =>
    value === undefined || value === null ? '—' : `${value.toFixed(digits)} ${unit}`

const FixBadge: React.FC<{ data?: GpsDebug }> = ({ data }) => {
    if (!data) {
        return null
    }
    if (!data.connected) {
        return <Badge tone='red'>No gpsd</Badge>
    }
    const mode = data.tpv?.mode ?? 0
    return <Badge tone={mode === 3 ? 'green' : mode === 2 ? 'amber' : 'gray'}>{FIX_NAMES[mode] ?? 'Unknown'}</Badge>
}

/** A DOP with its usual word; without a fix the receiver repeats old figures, so they are marked so. */
const Dop: React.FC<{ value?: number; fix: boolean }> = ({ value, fix }) => {
    const word = dopWord(value)
    return value === undefined || !word ? (
        <>—</>
    ) : (
        <span className='row'>
            {value.toFixed(1)}
            <Badge
                tone={fix ? word.tone : 'gray'}
                plain
            >
                {fix ? word.word : 'no fix'}
            </Badge>
        </span>
    )
}

const SkyTab: React.FC<{ data?: GpsDebug }> = ({ data }) => {
    const tpv = data?.tpv
    const sky = data?.sky
    const sats = sky?.satellites ?? []
    const used = sats.filter((s) => s.used).length
    const heard = sats.filter((s) => (s.ss ?? 0) > 0).length
    const hasFix = (tpv?.mode ?? 0) >= 2
    const device = data?.device

    return (
        <div className='gps-grid'>
            <div className='stack-cards'>
                <Card
                    title='Fix'
                    icon='satellite'
                    color='amber'
                    aside={<FixBadge data={data} />}
                >
                    <KeyValue name='Satellites'>{sky ? `${used} used · ${heard} heard · ${sats.length} seen` : '—'}</KeyValue>
                    <KeyValue name='GPS time'>{tpv?.time ? `${tpv.time.replace('T', ' ').replace(/\.\d+Z$/, '').replace('Z', '')} UTC` : '—'}</KeyValue>
                    <KeyValue name='Receiver'>
                        <span title={device?.driver ? `gpsd driver: ${device.driver}` : undefined}>
                            {device ? `${device.path ?? '?'}${device.bps ? ` · ${device.bps} bps` : ''}` : '—'}
                        </span>
                    </KeyValue>
                    <KeyValue name='Last NMEA'>{timeAgo(data?.lastNmea, { now: data?.now, seconds: true })}</KeyValue>
                </Card>
                <Card
                    title='Position'
                    icon='location'
                    color='amber'
                >
                    <KeyValue name='Latitude'>{hasFix && tpv?.lat !== undefined ? `${tpv.lat.toFixed(6)}°` : '—'}</KeyValue>
                    <KeyValue name='Longitude'>{hasFix && tpv?.lon !== undefined ? `${tpv.lon.toFixed(6)}°` : '—'}</KeyValue>
                    <KeyValue name='Altitude'>{tpv?.mode === 3 ? num(tpv.altMSL ?? tpv.alt, 1, 'm') : '—'}</KeyValue>
                    <KeyValue name='Speed'>{hasFix && tpv?.speed !== undefined ? num(tpv.speed * 3.6, 1, 'km/h') : '—'}</KeyValue>
                    <KeyValue name='Heading'>{hasFix ? num(tpv?.track, 1, '°') : '—'}</KeyValue>
                    <KeyValue name='Climb'>{tpv?.mode === 3 ? num(tpv.climb, 2, 'm/s') : '—'}</KeyValue>
                </Card>
                <Card
                    title='Dilution of precision'
                    icon='gauge'
                    color='gray'
                >
                    <KeyValue name='HDOP (horizontal)'>
                        <Dop value={sky?.hdop} fix={hasFix} />
                    </KeyValue>
                    <KeyValue name='VDOP (vertical)'>
                        <Dop value={sky?.vdop} fix={hasFix} />
                    </KeyValue>
                    <KeyValue name='PDOP (position)'>
                        <Dop value={sky?.pdop} fix={hasFix} />
                    </KeyValue>
                    <KeyValue name='TDOP (time)'>
                        <Dop value={sky?.tdop} fix={hasFix} />
                    </KeyValue>
                    <KeyValue name='GDOP (overall)'>
                        <Dop value={sky?.gdop} fix={hasFix} />
                    </KeyValue>
                </Card>
                <Card
                    title='Error estimates'
                    icon='ruler'
                    color='gray'
                    foot={<span>gpsd's estimates. For this receiver the horizontal one is HDOP × 15 m: a pessimistic bound.</span>}
                >
                    <KeyValue name='Horizontal'>{hasFix ? num(tpv?.eph, 1, 'm') : '—'}</KeyValue>
                    <KeyValue name='Vertical'>{tpv?.mode === 3 ? num(tpv.epv, 1, 'm') : '—'}</KeyValue>
                    <KeyValue name='Speed'>{hasFix ? num(tpv?.eps, 2, 'm/s') : '—'}</KeyValue>
                    <KeyValue name='Time'>{num(tpv?.ept, 3, 's')}</KeyValue>
                </Card>
            </div>
            <div className='stack-cards'>
                <Card
                    title='Satellites'
                    icon='satellite'
                    color='amber'
                    aside={sky ? <span className='dim small'>updated {timeAgo(sky.received, { now: data?.now, seconds: true })}</span> : undefined}
                >
                    {/* the sky is always drawn; without a report it is just empty */}
                    <SkyView satellites={sats} />
                    {sats.length ? (
                        <SkyLegend satellites={sats} />
                    ) : (
                        <div className='sky-legend dim'>
                            {data?.connected ? 'No satellites reported yet. The receiver lists them every few seconds.' : 'Waiting for gpsd…'}
                        </div>
                    )}
                </Card>
                <Card
                    title='Signal strength'
                    icon='usage'
                    color='gray'
                    aside={<span className='dim small'>dB-Hz · 30+ is good, under 20 weak</span>}
                >
                    {sats.length ? <Signals satellites={sats} /> : <Empty inline>No satellites yet.</Empty>}
                    {sats.length > 0 && heard === 0 && (
                        <div className='dim small gap-top'>No signal from any satellite: indoors, or the antenna is not connected.</div>
                    )}
                </Card>
            </div>
        </div>
    )
}

/**
 * GPS: what the receiver sees and says, for checking it and finding faults. The page keeps the GPS awake
 * while it is open (like a map that follows the uConsole). Tabs in the address: `#/gps`, `#/gps/stream`.
 */
export const GpsPage: React.FC = () => {
    const [sub, go] = useSubPage()
    const tab: Tab = sub === 'stream' ? 'stream' : 'sky'
    const { data, lines, error } = useGpsDebug()

    return (
        <div className={`page${tab === 'stream' ? ' fill' : ''}`}>
            <PageHead
                title='GPS'
                sub='The receiver: satellites, precision and its raw output. The GPS stays awake while this page is open.'
            >
                <Tabs
                    phoneMenu
                    label='GPS'
                    value={tab}
                    onChange={(next) => go(next === 'sky' ? '' : next)}
                    items={[
                        { value: 'sky', label: 'Sky' },
                        { value: 'stream', label: 'Stream' }
                    ]}
                />
            </PageHead>
            {error && (
                <Notice
                    tone='error'
                    title='The hub does not answer'
                >
                    {error}
                </Notice>
            )}
            {!error && data && !data.connected && (
                <Notice
                    tone='warn'
                    title='Waking the GPS'
                >
                    {data.error ? `${data.error}. Trying again every few seconds.` : 'Connecting to gpsd…'}
                </Notice>
            )}
            {tab === 'sky' ? (
                <SkyTab data={data} />
            ) : (
                <Stream
                    data={data}
                    lines={lines}
                />
            )}
        </div>
    )
}
