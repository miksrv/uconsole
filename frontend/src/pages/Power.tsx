import React, { useEffect, useState } from 'react'

import { screenChanged } from '../components/DeviceControls'
import { MetricCard } from '../components/MetricCharts'
import { Badge, Button, Card, Empty, Meter, PageHead, SettingRow, Stat, Switch, useConfirm, useToast } from '../components/ui'
import { api } from '../lib/api'
import { batteryEstimate, batteryTone } from '../lib/format'
import { useHub } from '../lib/hub'

/** Minutes without input after which the screen goes off; 0 = never */
const IDLE_MINUTES = [0, 1, 2, 5, 10, 30]

const IdleSelect: React.FC<{ name: string; value: number; save: (minutes: number) => Promise<unknown> }> = ({ name, value, save }) => {
    const hub = useHub()
    const toast = useToast()
    const [busy, setBusy] = useState(false)
    // what was picked, until the hub's answer carries it
    const [picked, setPicked] = useState<number>()
    useEffect(() => setPicked(undefined), [value])
    const shown = picked ?? value

    const pick = async (minutes: number) => {
        setPicked(minutes)
        setBusy(true)
        try {
            await save(minutes)
            hub.refreshPower()
        } catch (e) {
            setPicked(undefined)
            toast(`${name}: ${(e as Error).message}`, 'error')
        } finally {
            setBusy(false)
        }
    }

    return (
        <span className='row select-pair'>
            <select
                aria-label={name}
                value={shown}
                disabled={busy}
                onChange={(e) => void pick(Number(e.target.value))}
            >
                {[...new Set([...IDLE_MINUTES, shown])]
                    .sort((a, b) => a - b)
                    .map((m) => (
                        <option
                            key={m}
                            value={m}
                        >
                            {m ? `${m} min` : 'Never'}
                        </option>
                    ))}
            </select>
        </span>
    )
}

const BatteryCard: React.FC = () => {
    const hub = useHub()
    const b = hub.power?.battery
    if (!b) {
        return (
            <Card
                title='Battery'
                icon='battery'
                color='green'
            >
                <Empty inline>{hub.power ? 'No battery information.' : hub.offline ? 'The uConsole does not answer.' : 'Loading…'}</Empty>
            </Card>
        )
    }
    const estimate = batteryEstimate(b, true)
    return (
        <Card
            title='Battery'
            icon='battery'
            color='green'
            pad={false}
            aside={
                b.status === 'Charging' ? (
                    <Badge tone='green'>Charging</Badge>
                ) : b.acOnline ? (
                    <Badge tone='green'>On AC</Badge>
                ) : (
                    <Badge tone={b.warning ? 'red' : 'gray'}>On battery</Badge>
                )
            }
        >
            <div className='hero'>
                <div className='hero-value'>
                    {b.percent ?? '?'}% <span className='dim'>{estimate}</span>
                </div>
                <Meter
                    value={b.percent ?? 0}
                    tone={batteryTone(b.percent ?? 100)}
                    label='Battery'
                />
            </div>
            <div className='stat-row'>
                <Stat
                    label={b.status === 'Charging' ? 'Charging at' : 'Drawing'}
                    value={`${b.watts.toFixed(2)} W`}
                    sub={`${b.wattsAverage.toFixed(2)} W average`}
                />
                <Stat
                    label='Voltage'
                    value={`${b.voltage.toFixed(2)} V`}
                    sub={`${Math.abs(b.current).toFixed(2)} A ${b.current > 0 ? 'in' : b.current < 0 ? 'out' : ''}`}
                />
                <Stat
                    label='Energy'
                    value={b.energyWh !== null ? `${b.energyWh} Wh` : '—'}
                    sub={b.capacityWh !== null ? `of ${b.capacityWh} Wh` : undefined}
                />
            </div>
            <SettingRow
                name='Low battery warning'
                hint='A notification here and on the desktop.'
            >
                <span className='mono'>
                    {b.warnPercent}% or {b.warnVolts.toFixed(2)} V
                </span>
            </SettingRow>
            <SettingRow
                name='Clean shutdown'
                hint='On battery only, so the SD card is never cut mid-write.'
            >
                <span className='mono'>
                    {b.shutdownPercent}% or {b.shutdownVolts.toFixed(2)} V
                </span>
            </SettingRow>
            <SettingRow
                name='Charge count'
                hint='The hub counts the energy in and out and checks it against the voltage. The AXP chip is shown to compare.'
            >
                <span className='mono'>chip {b.chipPercent ?? '?'}%</span>
            </SettingRow>
        </Card>
    )
}

const SaverCard: React.FC = () => {
    const hub = useHub()
    const toast = useToast()
    const [busy, setBusy] = useState(false)
    const saver = hub.power?.saver
    const [bluetoothBusy, setBluetoothBusy] = useState(false)
    const toggleBluetooth = async (on: boolean) => {
        setBluetoothBusy(true)
        try {
            await api.power.bluetooth(on)
            toast(on ? 'Bluetooth is on.' : 'Bluetooth is off.')
            hub.refreshPower()
        } catch (e) {
            toast(`Bluetooth: ${(e as Error).message}`, 'error')
        } finally {
            setBluetoothBusy(false)
        }
    }

    const [screenBusy, setScreenBusy] = useState(false)
    const toggleScreen = async (on: boolean) => {
        setScreenBusy(true)
        try {
            await api.display.set({ on })
            hub.refreshPower()
            // the screen icon of the sidebar has a poll of its own
            screenChanged()
        } catch (e) {
            toast(`Screen: ${(e as Error).message}`, 'error')
        } finally {
            setScreenBusy(false)
        }
    }

    const toggle = async (on: boolean) => {
        setBusy(true)
        try {
            await api.power.saver(on)
            hub.refreshPower()
            screenChanged()
        } catch (e) {
            toast(`Power saver: ${(e as Error).message}`, 'error')
        } finally {
            setBusy(false)
        }
    }

    return (
        <Card
            title='Power saver'
            icon='saver'
            color='teal'
            pad={false}
            aside={
                saver && (
                    <Switch
                        on={saver.on}
                        busy={busy}
                        onChange={toggle}
                        label='Power saver'
                    />
                )
            }
        >
            <SettingRow
                name='CPU'
                hint='The saver holds the cores at their lowest speed.'
            >
                <span className='mono'>{saver?.governor ?? '…'}</span>
            </SettingRow>
            <SettingRow
                label
                name='Bluetooth'
                hint='Off when you do not need it, a walk for example. The saver turns it off too; after a reboot it is on again.'
            >
                {saver ? (
                    saver.bluetooth === null ? (
                        <span className='dim'>no adapter</span>
                    ) : (
                        <Switch
                            on={saver.bluetooth}
                            busy={bluetoothBusy}
                            onChange={toggleBluetooth}
                            label='Bluetooth'
                        />
                    )
                ) : (
                    '…'
                )}
            </SettingRow>
            <SettingRow
                label
                name='Screen'
                hint='Off for the backpack: the hub keeps working. The saver turns it off too; the brightness-up key wakes it.'
            >
                {saver ? (
                    <Switch
                        on={saver.screen}
                        busy={screenBusy}
                        onChange={toggleScreen}
                        label='Screen'
                    />
                ) : (
                    '…'
                )}
            </SettingRow>
            <SettingRow
                label
                name='Screen off when idle'
                hint='After this long without input; any key wakes it. Not while an SDR program or a game is on it.'
            >
                {saver ? (
                    <IdleSelect
                        name='Screen off when idle'
                        value={saver.screenOffAfter}
                        save={(m) => api.display.set({ idleMinutes: m })}
                    />
                ) : (
                    '…'
                )}
            </SettingRow>
            <SettingRow
                label
                name='Lock when idle'
                hint="After this long without input the screen asks for the device user's password. Alerts keep working."
            >
                {saver ? (
                    <IdleSelect
                        name='Lock when idle'
                        value={saver.lockAfter}
                        save={(m) => api.display.set({ lockMinutes: m })}
                    />
                ) : (
                    '…'
                )}
            </SettingRow>
        </Card>
    )
}

const ShutdownCard: React.FC = () => {
    const confirm = useConfirm()
    const toast = useToast()

    const act = async (action: 'shutdown' | 'reboot') => {
        const off = action === 'shutdown'
        const yes = await confirm({
            title: off ? 'Shut down the uConsole?' : 'Reboot the uConsole?',
            message: off
                ? 'It can only be turned on again with its power button. Everything running stops.'
                : 'The hub is back in about half a minute. The services that run now start again.',
            confirm: off ? 'Shut down' : 'Reboot',
            danger: true,
            icon: 'shutdown'
        })
        if (!yes) {
            return
        }
        try {
            await api.power.action(action)
            toast(off ? 'Shutting down…' : 'Rebooting…')
        } catch (e) {
            toast((e as Error).message, 'error')
        }
    }

    return (
        <Card
            title='Turn off'
            icon='shutdown'
            color='red'
            pad={false}
        >
            <SettingRow
                name='Reboot'
                hint='The hub is back in about half a minute, with the services that were running.'
            >
                <Button
                    icon='refresh'
                    onClick={() => act('reboot')}
                >
                    Reboot
                </Button>
            </SettingRow>
            <SettingRow
                name='Shut down'
                hint='Every service stops cleanly first. Only the power button turns it on again.'
            >
                <Button
                    icon='shutdown'
                    onClick={() => act('shutdown')}
                >
                    Shut down
                </Button>
            </SettingRow>
        </Card>
    )
}

export const PowerPage: React.FC = () => (
    <div className='page'>
        <PageHead
            title='Power'
            sub='Battery, what saves it, and turning the device off.'
        />
        <div className='grid-2'>
            <div className='stack-cards'>
                <BatteryCard />
                <SaverCard />
            </div>
            <div className='stack-cards'>
                <MetricCard
                    title='History'
                    color='green'
                    resource='battery'
                    range='1h'
                    label='Battery'
                />
                <ShutdownCard />
            </div>
        </div>
    </div>
)
