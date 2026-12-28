import React from 'react'

import { Icon } from '../components/Icon'
import { Badge, Button, Card, Empty, KeyValue, Meter, PageHead, SettingRow, Switch, useToast } from '../components/ui'
import { type About, api, type HazardSettings, type HazardSource, type HazardStatus } from '../lib/api'
import { dateTime, formatBytes, loadTone, percent, timeAgo } from '../lib/format'
import { useHub } from '../lib/hub'
import { usePoll } from '../lib/usePoll'
import { PrinterCard } from './settings/PrinterCard'

const AccessCard: React.FC = () => {
    const hub = useHub()
    return (
        <Card
            title='Access'
            icon='logout'
            color='gray'
            pad={false}
        >
            <SettingRow
                name='Session'
                hint={hub.local ? 'Opened on the uConsole itself: no password is asked here.' : 'This browser stays signed in for 30 days.'}
            >
                {hub.local ? (
                    <Badge tone='green'>Local</Badge>
                ) : (
                    <Button
                        icon='logout'
                        onClick={hub.signOut}
                    >
                        Sign out
                    </Button>
                )}
            </SettingRow>
            <SettingRow
                wide
                name='Password'
                hint='Changed on the device, in its terminal or the Console section:'
            >
                <code>sudo /opt/uconsole-hub/deploy/set-password.sh</code>
            </SettingRow>
        </Card>
    )
}

const HAZARD_SOURCES: { key: HazardSource; name: string; from: string }[] = [
    { key: 'nws', name: 'Weather alerts', from: 'National Weather Service' },
    { key: 'quakes', name: 'Earthquakes, last 7 days', from: 'USGS' },
    { key: 'fires', name: 'Wildfires', from: 'NIFC' }
]
const QUAKE_MAGNITUDES = [2.5, 3, 3.5, 4, 4.5, 5]
const QUAKE_KM = [25, 50, 100, 200, 300, 500]
const FIRE_KM = [15, 25, 50, 100, 200]

const HAZARD_REASON: Record<NonNullable<HazardStatus['reason']>, string> = {
    starting: 'Starting…',
    off: 'Off: nothing is asked. Alerts heard on the weather radio are still drawn on the map.',
    offline: 'No internet right now: nothing is asked. The map shows what was known last.',
    'no-position': 'The position of the uConsole is not known yet: set it on the Overview (GPS card).',
    outside: 'The uConsole is outside the United States: these sources cover the US only.',
    counties: 'The county shapes could not be downloaded yet. It is tried again in a few minutes.'
}

/** The value a select shows: the saved one stays a choice even when it is not in the list. */
const withSaved = (list: number[], saved: number) => (list.includes(saved) ? list : [...list, saved].sort((a, b) => a - b))

/**
 * Hazards from the internet (hub/hazards.py): one switch for all the asking, and what counts as near. Everything
 * of the state is on the map; only what is near is told.
 */
const HazardsCard: React.FC = () => {
    const hub = useHub()
    const toast = useToast()
    const [busy, setBusy] = React.useState<string>()
    const status = hub.hazards
    const settings = status?.settings

    const save = async (changes: Partial<HazardSettings>) => {
        setBusy(Object.keys(changes)[0])
        try {
            await api.hazards.settings(changes)
            hub.refreshHazards()
        } catch (e) {
            toast((e as Error).message, 'error')
        } finally {
            setBusy(undefined)
        }
    }
    const check = async () => {
        setBusy('check')
        try {
            await api.hazards.check()
            // the answers come in a few seconds
            window.setTimeout(hub.refreshHazards, 4000)
            toast('Asking the sources now.')
        } catch (e) {
            toast((e as Error).message, 'error')
        } finally {
            setBusy(undefined)
        }
    }

    return (
        <Card
            title='Hazards from the internet'
            icon='hazard'
            color='red'
            pad={false}
            aside={status?.state && settings?.online ? <span className='chart-now'>{status.state}</span> : undefined}
            foot={
                status && (
                    <>
                        <span>{status.reason ? HAZARD_REASON[status.reason] : `Asking for ${status.state ?? 'the state the uConsole is in'}. The position itself is never sent.`}</span>
                        {settings?.online && (
                            <Button
                                size='sm'
                                icon='refresh'
                                busy={busy === 'check'}
                                disabled={status.reason === 'offline'}
                                onClick={() => void check()}
                            >
                                Check now
                            </Button>
                        )}
                    </>
                )
            }
        >
            {settings ? (
                <>
                    <SettingRow
                        name='Ask the internet'
                        hint='Weather alerts, earthquakes and wildfires of the state the uConsole is in, every few minutes while there is internet. All of it is on the map; what is near is told.'
                    >
                        <Switch
                            on={settings.online}
                            busy={busy === 'online'}
                            onChange={(on) => void save({ online: on })}
                            label='Ask the internet for hazards'
                        />
                    </SettingRow>
                    <SettingRow
                        name='Earthquake nearby'
                        hint='From this strength and within this distance: the siren and a line in the journal.'
                    >
                        <span className='row select-pair'>
                            <select
                                aria-label='Smallest magnitude'
                                value={settings.quakeMagnitude}
                                disabled={!settings.online}
                                onChange={(e) => void save({ quakeMagnitude: Number(e.target.value) })}
                            >
                                {withSaved(QUAKE_MAGNITUDES, settings.quakeMagnitude).map((m) => (
                                    <option
                                        key={m}
                                        value={m}
                                    >
                                        M {m.toFixed(1)}+
                                    </option>
                                ))}
                            </select>
                            <select
                                aria-label='Distance for earthquakes'
                                value={settings.quakeKm}
                                disabled={!settings.online}
                                onChange={(e) => void save({ quakeKm: Number(e.target.value) })}
                            >
                                {withSaved(QUAKE_KM, settings.quakeKm).map((km) => (
                                    <option
                                        key={km}
                                        value={km}
                                    >
                                        within {km} km
                                    </option>
                                ))}
                            </select>
                        </span>
                    </SettingRow>
                    <SettingRow
                        name='Wildfire nearby'
                        hint='A fire of 10 acres or more within this distance.'
                    >
                        <select
                            aria-label='Distance for wildfires'
                            value={settings.fireKm}
                            disabled={!settings.online}
                            onChange={(e) => void save({ fireKm: Number(e.target.value) })}
                        >
                            {withSaved(FIRE_KM, settings.fireKm).map((km) => (
                                <option
                                    key={km}
                                    value={km}
                                >
                                    within {km} km
                                </option>
                            ))}
                        </select>
                    </SettingRow>
                    {HAZARD_SOURCES.map(({ key, name, from }) => {
                        const source = status.sources[key]
                        return (
                            <div
                                key={key}
                                className='card-row'
                            >
                                <span className='grow ellipsis'>
                                    {name} <span className='dim small'>· {from}</span>
                                </span>
                                {source.error && settings.online ? (
                                    <span
                                        className='warn-text small ellipsis'
                                        title={source.error}
                                    >
                                        no answer
                                    </span>
                                ) : null}
                                <span className='mono dim'>{source.time ? `${source.count} · ${timeAgo(source.time, { now: status.now })}` : 'not asked yet'}</span>
                            </div>
                        )
                    })}
                </>
            ) : (
                <div className='card-body'>
                    <Empty inline>Loading…</Empty>
                </div>
            )}
        </Card>
    )
}

const StorageCard: React.FC<{ about?: About; error?: Error }> = ({ about, error }) => {
    const storage = about?.storage
    const used = storage ? storage.total - storage.free : 0
    return (
        <Card
            title='Storage'
            icon='disk'
            color='amber'
            pad={false}
            aside={storage && <span className='chart-now'>{formatBytes(storage.free)} free</span>}
        >
            {storage ? (
                <>
                    <div className='hero'>
                        <div className='hero-value small'>
                            {formatBytes(used)} <span className='dim'>of {formatBytes(storage.total)} used, {formatBytes(storage.hub)} by the hub</span>
                        </div>
                        <Meter
                            value={percent(used, storage.total)}
                            tone={loadTone(percent(used, storage.total))}
                            label='Card used'
                        />
                    </div>
                    {storage.items.map((item) => (
                        <div
                            key={item.name}
                            className='card-row'
                        >
                            <span className='grow'>{item.name}</span>
                            <span className='mono dim'>{formatBytes(item.bytes)}</span>
                        </div>
                    ))}
                </>
            ) : (
                <div className='card-body'>
                    <Empty inline>{error ? error.message : 'Loading…'}</Empty>
                </div>
            )}
        </Card>
    )
}

const AboutCard: React.FC<{ about?: About; error?: Error }> = ({ about: a, error }) => (
    <Card
        title='About'
        icon='about'
        color='blue'
    >
        {a ? (
            <div>
                <KeyValue name='Hostname'>{a.hostname}</KeyValue>
                <KeyValue name='Hardware'>{a.model || '—'}</KeyValue>
                <KeyValue name='System'>{a.os}</KeyValue>
                <KeyValue name='Kernel'>{a.kernel}</KeyValue>
                <KeyValue name='CPU cores'>{a.cores}</KeyValue>
                <KeyValue name='Python'>{a.python}</KeyValue>
                <KeyValue name='Hub running since'>{dateTime(a.hubStarted)}</KeyValue>
            </div>
        ) : (
            <Empty inline>{error ? error.message : 'Loading…'}</Empty>
        )}
    </Card>
)

const MoreCard: React.FC = () => (
    <Card
        title='Settings of the sections'
        icon='settings'
        color='gray'
        pad={false}
    >
        {(
            [
                ['Mesh node, channels, radio', '#/mesh/settings'],
                ['ADS-B receiver and data', '#/adsb/settings'],
                ['Sensors frequencies', '#/sensors/settings'],
                ['Screen and power saver', '#/power'],
                ['Wi-Fi hotspot', '#/network']
            ] as const
        ).map(([name, href]) => (
            <a
                key={href}
                className='card-row quiet row-link'
                href={href}
            >
                <span className='grow'>{name}</span>
                <Icon name='forward' />
            </a>
        ))}
    </Card>
)

export const SettingsPage: React.FC = () => {
    const about = usePoll(api.about, 300000)
    return (
        <div className='page'>
            <PageHead
                title='Settings'
                sub='The device and the hub.'
            />
            <div className='grid-2'>
                <div className='stack-cards'>
                    <HazardsCard />
                    <PrinterCard />
                    <AccessCard />
                    <MoreCard />
                </div>
                <div className='stack-cards'>
                    <StorageCard
                        about={about.data}
                        error={about.error}
                    />
                    <AboutCard
                        about={about.data}
                        error={about.error}
                    />
                </div>
            </div>
        </div>
    )
}
