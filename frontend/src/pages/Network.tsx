import React, { useState } from 'react'

import { MetricCard } from '../components/MetricCharts'
import { Qr, wifiQr } from '../components/Qr'
import { Badge, Button, Card, Empty, KeyValue, PageHead, SettingRow, Stat, Switch, useConfirm, useToast } from '../components/ui'
import { api } from '../lib/api'
import { copyText } from '../lib/clipboard'
import { formatRate, ipv4Addresses, plural, signalBars, signalQuality } from '../lib/format'
import { useSystem } from '../lib/hub'
import { usePoll } from '../lib/usePoll'

const HOTSPOT_ADDRESS = '10.42.0.1'

/** Wi-Fi level as the four bars everyone knows, with the word next to it (never the picture alone). */
const SignalBars: React.FC<{ dbm: number }> = ({ dbm }) => {
    const bars = signalBars(dbm)
    return (
        <span
            className='wifi-bars'
            aria-hidden
        >
            {[1, 2, 3, 4].map((n) => (
                <i
                    key={n}
                    className={n <= bars ? 'on' : ''}
                    style={{ height: `${3 + n * 3}px` }}
                />
            ))}
        </span>
    )
}

const ConnectionCard: React.FC = () => {
    const s = useSystem()
    const wifi = s?.network.wifi
    const up = s?.network.interfaces.filter((i) => i.up) ?? []
    return (
        <Card
            title='Connection'
            icon='network'
            color='sky'
            pad={false}
            aside={s && (up.length ? <Badge tone='green'>Online</Badge> : <Badge>No network</Badge>)}
        >
            <div className='stat-row'>
                <Stat
                    label='Wi-Fi'
                    value={s ? (wifi?.ssid ?? 'Not connected') : '…'}
                    sub={
                        wifi?.signal !== undefined ? (
                            <span className='row'>
                                <SignalBars dbm={wifi.signal} />
                                {signalQuality(wifi.signal)}, {wifi.signal} dBm
                            </span>
                        ) : undefined
                    }
                />
                <Stat
                    label='Received'
                    value={formatRate(s?.network.rx)}
                />
                <Stat
                    label='Sent'
                    value={formatRate(s?.network.tx)}
                />
            </div>
            {s?.network.interfaces.map((i) => (
                <div
                    key={i.name}
                    className='card-row'
                >
                    <span className='mono iface-name'>{i.name}</span>
                    <Badge tone={i.up ? 'green' : 'gray'}>{i.up ? 'Up' : 'Down'}</Badge>
                    <span className='grow mono iface-addr'>{i.addresses.join(', ') || <span className='dim'>no address</span>}</span>
                </div>
            ))}
        </Card>
    )
}

/** Where another device opens the hub, as links and one QR code. */
const AccessCard: React.FC<{ hotspotOn: boolean }> = ({ hotspotOn }) => {
    const s = useSystem()
    const addresses = ipv4Addresses(s?.network.interfaces)
    const urls = [...addresses.map((a) => `http://${a}`), ...(s && addresses.length ? [`http://${s.hostname}.local`] : [])]
    const main = hotspotOn ? `http://${HOTSPOT_ADDRESS}` : urls[0]
    const toast = useToast()
    return (
        <Card
            title='Open the hub'
            icon='external'
            color='blue'
            foot={<span>The hub is always running: it answers as soon as the device is on a network or its hotspot is on.</span>}
        >
            {!s ? (
                <Empty inline>Loading…</Empty>
            ) : main ? (
                <div className='qr-row'>
                    <Qr
                        text={main}
                        label='Hub address'
                        size={132}
                    />
                    <div className='stack grow'>
                        <span className='dim small'>From a phone or laptop on the same network. The code is the first address.</span>
                        {urls.map((url) => (
                            <span
                                key={url}
                                className='row between'
                            >
                                <a
                                    href={url}
                                    className='mono address'
                                >
                                    {url}
                                </a>
                                <Button
                                    size='sm'
                                    variant='ghost'
                                    icon='copy'
                                    title='Copy the address'
                                    aria-label={`Copy ${url}`}
                                    onClick={() => void copyText(url).then((ok) => toast(ok ? 'Address copied.' : 'Could not copy.', ok ? 'ok' : 'error'))}
                                />
                            </span>
                        ))}
                    </div>
                </div>
            ) : (
                <Empty inline>No network. Turn the hotspot on from the widget on the uConsole desktop.</Empty>
            )}
        </Card>
    )
}

const HotspotCard: React.FC<{ hotspot: ReturnType<typeof usePoll<Awaited<ReturnType<typeof api.hotspot.get>>>> }> = ({
    hotspot
}) => {
    const confirm = useConfirm()
    const toast = useToast()
    const [busy, setBusy] = useState(false)
    const [shown, setShown] = useState(false)
    const state = hotspot.data

    const toggle = async (on: boolean) => {
        if (
            on &&
            !(await confirm({
                title: 'Turn the hotspot on?',
                message: (
                    <>
                        The uConsole leaves its current Wi-Fi network and starts <strong>{state?.ssid}</strong>. This page stops
                        answering: join the hotspot and open <code>http://{HOTSPOT_ADDRESS}</code>.
                    </>
                ),
                confirm: 'Turn on',
                icon: 'hotspot'
            }))
        ) {
            return
        }
        setBusy(true)
        try {
            hotspot.setData(await api.hotspot.set(on))
        } catch (e) {
            toast(`Hotspot: ${(e as Error).message}`, 'error')
        } finally {
            setBusy(false)
        }
    }

    return (
        <Card
            title='Wi-Fi hotspot'
            icon='hotspot'
            color='purple'
            pad={false}
            aside={
                state && (
                    <Switch
                        on={state.on}
                        busy={busy}
                        disabled={!state.available}
                        onChange={toggle}
                        label='Hotspot'
                    />
                )
            }
            foot={
                <span>
                    For the field: the phone joins the hotspot and opens the hub. Manual only; turning it off reconnects to known
                    Wi-Fi.
                </span>
            }
        >
            {state ? (
                <>
                    <SettingRow
                        name='Network name'
                        hint='What the phone sees in its Wi-Fi list.'
                    >
                        <span className='mono'>{state.ssid ?? 'not set up'}</span>
                    </SettingRow>
                    <SettingRow
                        name='State'
                        hint={state.on ? `The hub answers at http://${HOTSPOT_ADDRESS}` : `When on, the hub answers at http://${HOTSPOT_ADDRESS}`}
                    >
                        {state.on ? <Badge tone='green'>{plural(state.clients, 'client')}</Badge> : <Badge>Off</Badge>}
                    </SettingRow>
                    <div className='card-body'>
                        {shown && state.ssid && state.password ? (
                            <div className='qr-row'>
                                <Qr
                                    text={wifiQr(state.ssid, state.password)}
                                    label='Wi-Fi QR code'
                                    size={132}
                                />
                                <div className='grow'>
                                    <KeyValue name='Network'>{state.ssid}</KeyValue>
                                    <KeyValue name='Password'>
                                        <code>{state.password}</code>
                                    </KeyValue>
                                    <div className='dim small qr-note'>Scan with the phone camera to join.</div>
                                    <Button
                                        size='sm'
                                        icon='eyeOff'
                                        onClick={() => setShown(false)}
                                    >
                                        Hide
                                    </Button>
                                </div>
                            </div>
                        ) : (
                            <Button
                                icon='eye'
                                disabled={!state.available}
                                onClick={() => setShown(true)}
                            >
                                Show password and QR code
                            </Button>
                        )}
                    </div>
                </>
            ) : (
                <div className='card-body'>
                    <Empty inline>{hotspot.error ? hotspot.error.message : 'Loading…'}</Empty>
                </div>
            )}
        </Card>
    )
}

export const NetworkPage: React.FC = () => {
    const hotspot = usePoll(api.hotspot.get, 5000)
    return (
        <div className='page'>
            <PageHead
                title='Network'
                sub='How the uConsole is connected and how to reach it.'
            />
            <div className='grid-2'>
                <div className='stack-cards'>
                    <ConnectionCard />
                    <MetricCard
                        title='Traffic'
                        color='sky'
                        resource='network'
                        range='15m'
                    />
                </div>
                <div className='stack-cards'>
                    <AccessCard hotspotOn={!!hotspot.data?.on} />
                    <HotspotCard hotspot={hotspot} />
                </div>
            </div>
        </div>
    )
}
