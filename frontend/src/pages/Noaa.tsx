import React, { useEffect, useState } from 'react'

import { DongleProblemBar, ServiceOffBar } from '../components/ServiceBar'
import { Badge, Button, Card, Empty, KeyValue, Notice, PageHead, Tabs, useConfirm, useToast } from '../components/ui'
import { PrintButton } from '../components/PrintButton'
import { type Alert, type AlertsStatus, api, type ServiceInfo } from '../lib/api'
import { dateTime, formatDuration, plural, timeAgo } from '../lib/format'
import { useHub } from '../lib/hub'
import { useNoaaAudio } from '../lib/useNoaaAudio'
import { usePoll } from '../lib/usePoll'

const CHANNELS = [162.4, 162.425, 162.45, 162.475, 162.5, 162.525, 162.55]
/** A station this far over the noise in a scan fills the bar. */
const FULL_SNR = 30

const LEVEL: Record<Alert['level'], 'red' | 'amber' | 'blue' | 'gray'> = {
    warning: 'red',
    watch: 'amber',
    statement: 'blue',
    test: 'gray'
}

type Reception = NonNullable<AlertsStatus['reception']>

const RECEPTION: Record<Reception['state'], { label: string; tone: 'green' | 'amber' | 'red'; note: string }> = {
    clear: { label: 'clear', tone: 'green', note: 'The voice comes through clean.' },
    weak: { label: 'weak', tone: 'amber', note: 'A station is there, under hiss. Alerts usually still decode.' },
    none: { label: 'no signal', tone: 'red', note: 'Only noise on this channel: scan for a station or check the antenna.' }
}

const AlertRow: React.FC<{ alert: Alert; now: number }> = ({ alert, now }) => {
    const left = alert.active && alert.expires ? alert.expires - now : 0
    return (
        <div className={`alert-row ${alert.active ? LEVEL[alert.level] : ''}`}>
            <div className='row between wrap'>
                <span className='row'>
                    <strong>{alert.name}</strong>
                    <Badge
                        tone={alert.active ? LEVEL[alert.level] : 'gray'}
                        plain
                    >
                        {alert.level}
                    </Badge>
                </span>
                <span className='dim small'>
                    {alert.active
                        ? `in effect until ${dateTime(alert.expires)}${left > 60 ? ` (${formatDuration(left)} more)` : ''}`
                        : alert.expires
                          ? `was in effect until ${dateTime(alert.expires)}`
                          : ''}
                </span>
                <PrintButton
                    size='sm'
                    ghost
                    what={`cards/hazard/r-${alert.id}`}
                    title={alert.name}
                />
            </div>
            <div>{alert.areas.map((a) => a.label).join(' · ') || 'no area given'}</div>
            <div className='dim small'>
                {alert.originator} · station {alert.sender} · heard {timeAgo(alert.received)} on {alert.frequency.toFixed(3)} MHz
                {/* while in effect its counties are drawn on the map (pages/map/Hazards.tsx) */}
                {alert.active && (
                    <>
                        {' · '}
                        <a href={`#/map/hazard/r-${alert.id}`}>Show the area on the map</a>
                    </>
                )}
            </div>
            <code className='alert-raw'>{alert.header}</code>
        </div>
    )
}

/** The strip under the head while the watcher holds the dongle: that it listens, where, and how well. */
const ListenBar: React.FC<{
    status: AlertsStatus
    now: number
    audio: ReturnType<typeof useNoaaAudio>
    busy: boolean
    onStop: () => void
}> = ({ status, now, audio, busy, onStop }) => {
    const reception = status.reception ? RECEPTION[status.reception.state] : undefined
    return (
        <div
            className='listen-bar'
            role='status'
        >
            <span className='listen-state'>
                <i className='listen-dot' />
                Listening
            </span>
            <span className='listen-freqs'>
                <span className='listen-freq on'>{status.frequency.toFixed(3)}</span>
                <span className='dim'>MHz</span>
            </span>
            <span className='listen-figures small grow'>
                {reception && (
                    <span
                        className='noaa-reception'
                        title={reception.note}
                    >
                        reception
                        <i className={`noaa-level ${reception.tone}`}>
                            <i style={{ width: `${Math.round((status.reception?.quality ?? 0) * 100)}%` }} />
                        </i>
                        <span className={`tone-${reception.tone}`}>{reception.label}</span>
                    </span>
                )}
                {status.startedAt && (
                    <span title={`Since ${dateTime(status.startedAt)}`}>for {formatDuration(Math.max(60, now - status.startedAt))}</span>
                )}
                <span>{status.lastTest ? `last test heard ${timeAgo(status.lastTest.time)}` : 'no test heard yet'}</span>
            </span>
            <Button
                size='sm'
                icon='volume'
                aria-pressed={audio.on}
                variant={audio.on ? 'primary' : undefined}
                title={audio.on ? 'Stop the sound' : 'Hear the broadcast in this browser'}
                onClick={audio.toggle}
            >
                {audio.on ? (audio.blocked ? 'Click anywhere for sound' : 'Playing') : 'Listen'}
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

const StationCard: React.FC<{ status?: AlertsStatus; listening: boolean; onChange: () => void }> = ({ status, listening, onChange }) => {
    const toast = useToast()
    const [busy, setBusy] = useState<string>()

    const run = async (key: string, action: () => Promise<unknown>, done?: string) => {
        setBusy(key)
        try {
            await action()
            onChange()
            if (done) {
                toast(done)
            }
        } catch (e) {
            toast((e as Error).message, 'error')
        } finally {
            setBusy(undefined)
        }
    }

    const snr = (mhz: number) => status?.scan?.channels.find((c) => Math.abs(c.frequency - mhz) < 0.001)?.snr ?? undefined

    return (
        <Card
            title='Station'
            icon='noaa'
            color='red'
            pad={false}
            aside={
                <Button
                    size='sm'
                    icon='search'
                    busy={busy === 'scan'}
                    disabled={!!busy}
                    title='Measure all seven channels and pick the strongest (about 30 seconds; listening pauses meanwhile)'
                    onClick={() => run('scan', () => api.alerts.scan(), 'Scan done: the strongest channel is selected.')}
                >
                    {busy === 'scan' ? 'Scanning…' : 'Scan'}
                </Button>
            }
            foot={
                <span>
                    {status?.scan
                        ? `Signal measured ${timeAgo(status.scan.time)}. Scan again in a new area: the station changes every 60 km or so.`
                        : 'Seven channels cover the US. Scan to find the strongest station here.'}
                </span>
            }
        >
            <div
                className='noaa-channels'
                role='radiogroup'
                aria-label='Channel'
            >
                {CHANNELS.map((mhz) => {
                    const value = snr(mhz)
                    const active = !!status && Math.abs(mhz - status.frequency) < 0.001
                    return (
                        <button
                            key={mhz}
                            type='button'
                            role='radio'
                            aria-checked={active}
                            className={`noaa-channel${active ? ' active' : ''}`}
                            disabled={!!busy}
                            onClick={() => !active && run(`f${mhz}`, () => api.alerts.frequency(mhz))}
                        >
                            <span>{mhz.toFixed(3)}</span>
                            <i className='noaa-snr'>
                                {value !== undefined && <i style={{ width: `${Math.max(2, Math.min(100, (value / FULL_SNR) * 100))}%` }} />}
                            </i>
                            <span className='noaa-db dim small'>{value === undefined ? 'not measured' : `${value.toFixed(1)} dB`}</span>
                            <span className='noaa-mark small'>{active ? (listening ? 'listening' : 'selected') : ''}</span>
                        </button>
                    )
                })}
            </div>
        </Card>
    )
}

const ReceptionCard: React.FC<{ status?: AlertsStatus; listening: boolean }> = ({ status, listening }) => {
    const reception = listening && status?.reception ? RECEPTION[status.reception.state] : undefined
    return (
        <Card
            title='Reception'
            icon='gauge'
            color={reception ? (reception.tone === 'green' ? 'green' : reception.tone === 'amber' ? 'amber' : 'red') : 'gray'}
            foot={<span>The station sends a test every week (most on Wednesday around noon). A test in the list is the proof that alerts get through.</span>}
        >
            <KeyValue name='Signal now'>
                {reception ? (
                    <>
                        <span className={`tone-${reception.tone}`}>{reception.label}</span>
                        <span className='dim'> · {reception.note}</span>
                    </>
                ) : (
                    <span className='dim'>{listening ? 'measuring…' : 'not listening'}</span>
                )}
            </KeyValue>
            <KeyValue name='Last test'>
                {status?.lastTest ? `${status.lastTest.name}, ${timeAgo(status.lastTest.time)}` : <span className='dim'>none heard yet</span>}
            </KeyValue>
            <KeyValue name='Last message'>
                {status?.lastHeader ? `${timeAgo(status.lastHeader.time)} (${dateTime(status.lastHeader.time)})` : <span className='dim'>none decoded yet</span>}
            </KeyValue>
            <KeyValue name='Stored'>{status ? plural(status.total, 'message') : '…'}</KeyValue>
        </Card>
    )
}

type Filter = 'all' | 'alerts' | 'tests'

export const NoaaPage: React.FC = () => {
    const hub = useHub()
    const confirm = useConfirm()
    // The status (reception, counts) comes with the hub's own poll. The list is every alert ever heard:
    // it is asked for again only when that status shows something new, and once a minute to be sure.
    const changed = hub.alerts
        ? [hub.alerts.total, hub.alerts.unread, hub.alerts.unreadTests, hub.alerts.lastHeader?.time, hub.alerts.active.map((a) => a.id).join()].join(':')
        : ''
    const alerts = usePoll(api.alerts.list, 60000, undefined, [changed])
    const audio = useNoaaAudio()
    const [filter, setFilter] = useState<Filter>('all')
    const service: ServiceInfo | undefined = hub.services?.find((s) => s.id === 'noaa')
    const status = hub.alerts ?? alerts.data?.status
    const now = Date.now() / 1000

    // the page open = everything heard is read, tests too (the sidebar count goes)
    const unread = (status?.unread ?? 0) + (status?.unreadTests ?? 0)
    useEffect(() => {
        if (unread) {
            // a failed call leaves the count: the next broadcast heard, or the page opened again, marks them read
            void api.alerts.read().then(hub.refreshAlerts, () => undefined)
        }
    }, [unread]) // eslint-disable-line react-hooks/exhaustive-deps

    const armed = !!service && !service.disabled
    const listening = !!status?.watching
    const paused = armed && !listening && service?.state === 'stopped'
    const holder = hub.services?.find((s) => s.id !== 'noaa' && s.uses.includes('rtlsdr') && !['stopped', 'failed'].includes(s.state))?.name ?? service?.blockedBy

    const stop = async () => {
        if (
            service &&
            (await confirm({
                title: 'Stop listening for alerts?',
                message: 'No alert is received until NOAA is started again. It also stays off after a reboot.',
                confirm: 'Stop',
                icon: 'stop'
            }))
        ) {
            audio.stop()
            await hub.control(service, 'stop')
            void alerts.refresh()
            hub.refreshAlerts()
        }
    }

    const all = alerts.data?.alerts ?? []
    const active = all.filter((a) => a.active && a.level !== 'test')
    const tests = all.filter((a) => a.level === 'test')
    const past = all.filter((a) => !active.includes(a) && (filter === 'all' || (filter === 'tests') === (a.level === 'test')))

    const line = active.length
        ? `${plural(active.length, 'active alert')}`
        : listening
          ? 'No active alerts.'
          : 'Weather radio: emergency alerts for the area, decoded from the broadcast.'

    return (
        <div className='page fill edge'>
            <PageHead
                title='NOAA'
                sub={line}
            />
            {service?.problem && (
                <DongleProblemBar
                    service={service}
                    onStop={() => void stop()}
                />
            )}
            {service && !service.problem && listening && status && (
                <ListenBar
                    status={status}
                    now={now}
                    audio={audio}
                    busy={hub.busy?.id === 'noaa'}
                    onStop={() => void stop()}
                />
            )}
            {service && !service.problem && paused && (
                <Notice
                    bar
                    tone='warn'
                    title={holder ? `Paused: the SDR dongle is with ${holder}` : 'Paused: waiting for the SDR dongle'}
                    action={
                        <Button
                            icon='stop'
                            busy={hub.busy?.id === 'noaa'}
                            onClick={() => void stop()}
                        >
                            Stop
                        </Button>
                    }
                >
                    No alerts are received meanwhile. Listening resumes by itself when the dongle is free.
                </Notice>
            )}
            {service && !service.problem && !armed && (
                <ServiceOffBar
                    service={service}
                    off='NOAA is off: no alerts are received'
                    blocked='Close it on the desktop to listen for alerts.'
                    start='Start listening'
                >
                    Start it with the antenna connected.
                    <span className='desktop-only'>
                        {' '}
                        It listens with every page closed and after a reboot, and steps aside while ADS-B, SDR or Sensors use the dongle.
                    </span>
                </ServiceOffBar>
            )}
            <div className='page-scroll stack-cards'>
                {!service?.problem && listening && status?.reception?.state === 'none' && (
                    <Notice
                        tone='warn'
                        title={`Nothing but noise on ${status.frequency.toFixed(3)} MHz`}
                    >
                        Alerts cannot be received like this. Scan for a stronger station, or check the antenna.
                    </Notice>
                )}
                <Card
                    title='Active alerts'
                    icon='warning'
                    color={active.length ? 'red' : 'gray'}
                    pad={false}
                    aside={active.length ? <Badge tone='red'>{active.length} active</Badge> : undefined}
                >
                    {active.length ? (
                        active.map((a) => (
                            <AlertRow
                                key={a.id}
                                alert={a}
                                now={now}
                            />
                        ))
                    ) : (
                        <Empty>
                            {alerts.data
                                ? listening
                                    ? 'No active alerts for the area of this station.'
                                    : 'No active alerts known. NOAA is not listening: new ones will not arrive.'
                                : alerts.error
                                  ? alerts.error.message
                                  : 'Loading…'}
                        </Empty>
                    )}
                </Card>

                <div className='grid-2'>
                    <StationCard
                        status={status}
                        listening={listening}
                        onChange={() => {
                            void alerts.refresh()
                            hub.refreshAlerts()
                        }}
                    />
                    <ReceptionCard
                        status={status}
                        listening={listening}
                    />
                </div>

                <Card
                    title='Heard before'
                    icon='journal'
                    color='gray'
                    pad={false}
                    aside={
                        <Tabs
                            label='Show'
                            items={[
                                { value: 'all', label: 'All' },
                                { value: 'alerts', label: 'Alerts' },
                                { value: 'tests', label: `Tests${tests.length ? ` ${tests.length}` : ''}` }
                            ]}
                            value={filter}
                            onChange={setFilter}
                        />
                    }
                >
                    {past.length ? (
                        past.map((a) => (
                            <AlertRow
                                key={a.id}
                                alert={a}
                                now={now}
                            />
                        ))
                    ) : (
                        <Empty>
                            {!alerts.data
                                ? (alerts.error?.message ?? 'Loading…')
                                : filter === 'tests'
                                  ? 'No test heard yet. Leave NOAA listening over a Wednesday: the weekly test shows that reception works.'
                                  : 'Nothing yet. Alerts and tests stay here after they end.'}
                        </Empty>
                    )}
                </Card>
            </div>
        </div>
    )
}
