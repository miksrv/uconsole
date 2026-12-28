import React, { useState } from 'react'

import { type IconName, Tile, type TileColor } from '../components/Icon'
import { MetricCharts, RangeTabs, type ResourceKey } from '../components/MetricCharts'
import { useDongleCost } from '../components/ServiceBar'
import { ServiceState, serviceTile } from '../components/sections'
import { Badge, Button, Card, Dialog, Empty, Loading, Meter } from '../components/ui'
import { PrintButton } from '../components/PrintButton'
import { type MetricsRange, type ServiceInfo } from '../lib/api'
import { batteryEstimate, batteryTone, formatBytes, formatRate, ipv4Addresses, loadTone, messageTime, percent, type Tone } from '../lib/format'
import { useHub, useSystem } from '../lib/hub'
import { hrefOf, type Page } from '../lib/route'
import { HazardBanner } from '../components/HazardBanner'
import { AlertsCard } from './overview/AlertsCard'
import { HealthCard } from './overview/HealthCard'
import { LocationCard } from './overview/LocationCard'
import { TrackCard } from './overview/TrackCard'

interface ResourceProps {
    label: string
    icon: IconName
    color: TileColor
    value: React.ReactNode
    sub: React.ReactNode
    meter?: number
    tone?: Tone | 'ink'
    /** Opens the history of this resource; without it the card is plain. */
    onOpen?: () => void
}

/** One resource: what it is, how much, a bar, and the detail in one line. A click shows it over time. */
const Resource: React.FC<ResourceProps> = ({ label, icon, color, value, sub, meter, tone, onOpen }) => {
    const body = (
        <>
            <div className='resource-head'>
                <span className='label'>{label}</span>
                <Tile
                    icon={icon}
                    color={color}
                    small
                />
            </div>
            <div className='value'>{value}</div>
            {meter !== undefined ? (
                <Meter
                    value={meter}
                    tone={tone}
                    label={label}
                />
            ) : (
                <div className='meter-gap' />
            )}
            <div className='dim small resource-sub'>{sub}</div>
        </>
    )
    return onOpen ? (
        <button
            type='button'
            className='card resource'
            title={`${label} over time`}
            onClick={onOpen}
        >
            {body}
        </button>
    ) : (
        <div className='card resource'>{body}</div>
    )
}

interface HistoryProps {
    resource: ResourceKey
    title: string
    icon: IconName
    color: TileColor
    now: React.ReactNode
    /** The page with the rest about this resource. */
    page?: { page: Page; label: string }
    onClose: () => void
}

/** A resource over time, in a window over the overview. Metrics are loaded only while it is open. */
const History: React.FC<HistoryProps> = ({ resource, title, icon, color, now, page, onClose }) => {
    const [range, setRange] = useState<MetricsRange>('15m')
    return (
        <Dialog
            title={title}
            icon={icon}
            color={color}
            aside={<span className='chart-now'>{now}</span>}
            wide
            onClose={onClose}
            foot={
                <>
                    <RangeTabs
                        value={range}
                        onChange={setRange}
                    />
                    <span className='grow' />
                    {page && (
                        <Button
                            size='sm'
                            href={hrefOf(page.page)}
                        >
                            {page.label}
                        </Button>
                    )}
                </>
            }
        >
            <MetricCharts
                resource={resource}
                range={range}
                title={title}
            />
        </Dialog>
    )
}

const ServiceLine: React.FC<{ service: ServiceInfo }> = ({ service }) => {
    const hub = useHub()
    const busy = hub.busy?.id === service.id
    const stopped = service.state === 'stopped' || service.state === 'failed'
    const usesDongle = service.uses.includes('rtlsdr')
    const cost = useDongleCost(service.id, service.name, '')
    // what a Start costs, before it is pressed: the tooltip of the button
    let startHint = `Start ${service.name}`
    if (service.blockedBy) {
        startHint = `The SDR dongle is in use by ${service.blockedBy} on the uConsole desktop. Close it to start ${service.name}.`
    } else if (usesDongle && cost) {
        // a fallback (NOAA) takes nothing from the others: it waits for the dongle
        startHint = service.fallback ? `Start ${service.name}. It waits until the SDR dongle is free.` : `Start ${service.name}. ${cost}`
    }
    return (
        <div className='card-row'>
            <Tile
                icon={serviceTile(service.id).icon}
                color={serviceTile(service.id).color}
                small
            />
            <span className='grow ellipsis'>{service.name}</span>
            <ServiceState service={service} />
            {service.state === 'running' && service.url && (
                <Button
                    size='sm'
                    href={service.url}
                    external={!service.url.startsWith('/')}
                >
                    Open
                </Button>
            )}
            {stopped ? (
                <Button
                    size='sm'
                    busy={busy}
                    disabled={!!hub.busy || !!service.blockedBy}
                    icon='play'
                    aria-label={startHint}
                    onClick={() => hub.control(service, 'start')}
                />
            ) : (
                <Button
                    size='sm'
                    busy={busy}
                    disabled={!!hub.busy}
                    icon='stop'
                    className='stop-icon'
                    aria-label={`Stop ${service.name}`}
                    onClick={() => hub.control(service, 'stop')}
                />
            )}
        </div>
    )
}

export const OverviewPage: React.FC = () => {
    const hub = useHub()
    const [history, setHistory] = useState<ResourceKey>()

    const s = useSystem()
    const b = hub.power?.battery
    const memUsed = s ? percent(s.memory.total - s.memory.available, s.memory.total) : 0
    const diskUsed = s ? percent(s.disk.total - s.disk.free, s.disk.total) : 0
    const throttling = s?.throttled?.filter((flag) => !flag.endsWith('occurred')) ?? []
    const addresses = ipv4Addresses(s?.network.interfaces)
    const wifi = s?.network.wifi
    const last = hub.mesh?.last

    const estimate = b ? batteryEstimate(b) : ''

    return (
        <div className='page'>
            <HazardBanner />
            <div className='resources'>
                <Resource
                    label='Battery'
                    icon='battery'
                    color='green'
                    onOpen={() => setHistory('battery')}
                    value={b ? `${b.percent ?? '?'}%` : '…'}
                    meter={b?.percent ?? undefined}
                    tone={batteryTone(b?.percent ?? 100)}
                    sub={b ? `${estimate} · ${b.wattsAverage.toFixed(1)} W` : 'no battery data'}
                />
                <Resource
                    label='CPU'
                    icon='cpu'
                    color='blue'
                    onOpen={() => setHistory('cpu')}
                    value={s && s.cpu !== null ? `${Math.round(s.cpu)}%` : '…'}
                    meter={s?.cpu ?? 0}
                    tone={loadTone(s?.cpu ?? 0)}
                    sub={s ? `load ${s.load[0].toFixed(2)} · ${s.cores} cores` : ''}
                />
                <Resource
                    label='Memory'
                    icon='memory'
                    color='purple'
                    onOpen={() => setHistory('memory')}
                    value={s ? `${memUsed}%` : '…'}
                    meter={memUsed}
                    tone={loadTone(memUsed)}
                    sub={s ? `${formatBytes(s.memory.total - s.memory.available)} of ${formatBytes(s.memory.total)}` : ''}
                />
                <Resource
                    label='Temperature'
                    icon='temperature'
                    color='amber'
                    onOpen={() => setHistory('temperature')}
                    value={s && s.temperature !== null ? `${s.temperature.toFixed(1)} °C` : '…'}
                    meter={Math.min(100, ((s?.temperature ?? 0) / 85) * 100)}
                    tone={(s?.temperature ?? 0) >= 80 ? 'red' : (s?.temperature ?? 0) >= 70 ? 'amber' : 'green'}
                    sub={throttling.length ? <span className='warn-text'>{throttling.join(', ')}</span> : 'no throttling'}
                />
                <Resource
                    label='Disk'
                    icon='disk'
                    color='teal'
                    value={s ? `${diskUsed}%` : '…'}
                    meter={diskUsed}
                    tone={loadTone(diskUsed)}
                    sub={s ? `${formatBytes(s.disk.free)} free` : ''}
                />
                <Resource
                    label='Network'
                    icon='network'
                    color='sky'
                    onOpen={() => setHistory('network')}
                    value={s ? (wifi?.ssid ?? (addresses.length ? 'Connected' : 'Offline')) : '…'}
                    sub={
                        s ? (
                            <>
                                {addresses[0] ?? 'no address'}
                                {wifi?.signal !== undefined && ` · ${wifi.signal} dBm`}
                            </>
                        ) : (
                            ''
                        )
                    }
                />
            </div>

            <div className='overview-grid'>
                <div className='stack-cards'>
                    <Card
                        title='Services'
                        icon='services'
                        pad={false}
                        aside={
                            <span className='row'>
                                <PrintButton
                                    size='sm'
                                    ghost
                                    periods
                                    what='presets/summary'
                                    title='Summary'
                                >
                                    Summary
                                </PrintButton>
                                <PrintButton
                                    size='sm'
                                    ghost
                                    what='presets/overall'
                                    title='Statistics'
                                >
                                    Statistics
                                </PrintButton>
                            </span>
                        }
                    >
                        {hub.services ? (
                            hub.services
                                .filter((s) => !s.hidden)
                                .map((service) => (
                                    <ServiceLine
                                        key={service.id}
                                        service={service}
                                    />
                                ))
                        ) : (
                            <Loading />
                        )}
                    </Card>
                    <LocationCard />
                    <Card
                        title='Mesh'
                        icon='mesh'
                        color='green'
                        aside={
                            hub.mesh ? (
                                hub.mesh.connected ? (
                                    hub.mesh.unread ? (
                                        <Badge tone='green'>{hub.mesh.unread} unread</Badge>
                                    ) : (
                                        <span className='live'>Listening</span>
                                    )
                                ) : (
                                    <span className='live off'>Not connected</span>
                                )
                            ) : null
                        }
                        foot={
                            <>
                                <span>{hub.mesh?.me ? `${hub.mesh.me.longName} (${hub.mesh.me.shortName})` : 'Meshtastic'}</span>
                                <a href={hrefOf('mesh')}>Open chats</a>
                            </>
                        }
                    >
                        {last ? (
                            <div className='last-message'>
                                <div className='dim small'>
                                    {last.direction === 'out' ? 'You' : (last.fromName ?? last.fromShort ?? last.from)} · {messageTime(last.time)}
                                </div>
                                <div className='clamp-2'>{last.text}</div>
                            </div>
                        ) : (
                            <Empty inline>No messages yet. Every message is stored, with or without a browser open.</Empty>
                        )}
                    </Card>
                </div>
                {/* the right column holds what grows (problems, alerts): the left one is the taller as a rule */}
                <div className='stack-cards'>
                    <HealthCard />
                    <AlertsCard />
                    <TrackCard />
                </div>
            </div>

            {history === 'battery' && (
                <History
                    resource='battery'
                    title='Battery'
                    icon='battery'
                    color='green'
                    now={b ? `${b.percent ?? '?'}% · ${b.watts.toFixed(2)} W ${b.status === 'Charging' ? 'in' : 'out'}` : ''}
                    page={{ page: 'power', label: 'Open power' }}
                    onClose={() => setHistory(undefined)}
                />
            )}
            {history === 'cpu' && (
                <History
                    resource='cpu'
                    title='CPU'
                    icon='cpu'
                    color='blue'
                    now={s ? `${Math.round(s.cpu ?? 0)}% · load ${s.load[0].toFixed(2)}` : ''}
                    onClose={() => setHistory(undefined)}
                />
            )}
            {history === 'memory' && (
                <History
                    resource='memory'
                    title='Memory'
                    icon='memory'
                    color='purple'
                    now={s ? `${memUsed}% · ${formatBytes(s.memory.total - s.memory.available)}` : ''}
                    onClose={() => setHistory(undefined)}
                />
            )}
            {history === 'temperature' && (
                <History
                    resource='temperature'
                    title='Temperature'
                    icon='temperature'
                    color='amber'
                    now={s && s.temperature !== null ? `${s.temperature.toFixed(1)} °C` : ''}
                    onClose={() => setHistory(undefined)}
                />
            )}
            {history === 'network' && (
                <History
                    resource='network'
                    title='Network'
                    icon='network'
                    color='sky'
                    now={s ? `↓ ${formatRate(s.network.rx)} · ↑ ${formatRate(s.network.tx)}` : ''}
                    page={{ page: 'network', label: 'Open network' }}
                    onClose={() => setHistory(undefined)}
                />
            )}
        </div>
    )
}
