import React, { useCallback, useEffect, useState } from 'react'

import { DongleProblemBar, ServiceOffBar, useDongleCost } from '../components/ServiceBar'
import { PageHead, Tabs, useConfirm } from '../components/ui'
import { PrintButton } from '../components/PrintButton'
import { api } from '../lib/api'
import { plural } from '../lib/format'
import { useService } from '../lib/hub'
import { useHashDetail, useSubPage } from '../lib/route'
import { usePoll } from '../lib/usePoll'
import { ListenBar } from './sensors/ListenBar'
import { SensorsDecoder } from './sensors/SensorsDecoder'
import { List } from './sensors/List'
import { Log } from './sensors/Log'
import { useSensorWindow } from './sensors/sensorContext'
import { Settings } from './sensors/Settings'

const TABS = ['', 'log', 'settings'] as const

/**
 * Sensors: what rtl_433 hears around (weather stations, thermometers, alarms, tire pressure). The
 * service logs while the page is closed, so it can run overnight. Tabs: `#/sensors` (every sensor),
 * `#/sensors/log` (every transmission; `#/sensors/log/<id>` one sensor's), `#/sensors/settings`.
 * `#/sensors/sensor/<id>` opens a sensor's window (the one of the whole app, `useSensorWindow`) over the list.
 */
export const SensorsPage: React.FC = () => {
    const confirm = useConfirm()
    const { service, running, busy, stop: stopService } = useService('sensors')
    const [sub, go] = useSubPage()
    // the Decoder window: open only while the service runs; closing it does not stop the service
    const [decoder, setDecoder] = useState(false)
    useEffect(() => {
        if (!running) {
            setDecoder(false) // or the next Start would open it unasked
        }
    }, [running])
    const tab = TABS.find((t) => t === sub) ?? ''
    const detail = useHashDetail()
    const number = detail && /^\d+$/.test(detail) ? Number(detail) : undefined
    const open = sub === 'sensor' ? number : undefined
    const logDevice = sub === 'log' ? number : undefined
    // the daemon's status only while it runs: off, there is nothing to ask
    const status = usePoll(() => (running ? api.sensors.status() : Promise.resolve(undefined)), 5000, undefined, [running])

    // a sensor renamed or forgotten in its window: the table and the log ask again at once
    const sensorWindow = useSensorWindow()
    const version = sensorWindow.version
    // the same function on every render: the status poll draws the page again every 5 s, and the
    // table and the log (both memo) must not be drawn again with it
    const openSensor = sensorWindow.open
    const allLog = useCallback(() => {
        window.location.hash = '#/sensors/log'
    }, [])
    // an address of a sensor (an old link): its window over the list
    useEffect(() => {
        if (open !== undefined) {
            window.location.replace('#/sensors')
            openSensor(open)
        }
    }, [open, openSensor])

    // what starting takes from others (one dongle)
    const cost = useDongleCost('sensors', 'Sensors', 'It takes the SDR dongle: NOAA cannot listen meanwhile, ADS-B and SDR cannot start.')

    const line = running
        ? `${plural(status.data?.recent ?? 0, 'sensor')} heard in the last 10 min, ${status.data?.devices ?? 0} in all`
        : 'Weather stations, thermometers, alarms, tire pressure: what sends around you.'

    const stop = async () => {
        if (
            service &&
            (await confirm({
                title: 'Stop Sensors?',
                message: 'The log stops here. What was heard stays.',
                confirm: 'Stop',
                icon: 'stop'
            }))
        ) {
            void stopService()
        }
    }

    return (
        <div className='page fill edge'>
            <PageHead
                title='Sensors'
                sub={line}
            >
                <Tabs
                    phoneMenu
                    label='Sensors'
                    items={[
                        { value: '', label: 'Sensors' },
                        { value: 'log', label: 'Log' },
                        { value: 'settings', label: 'Settings' }
                    ]}
                    value={tab}
                    onChange={go}
                />
                <PrintButton
                    what='presets/sensors'
                    title='Sensors statistics'
                />
            </PageHead>
            {service?.problem && (
                <DongleProblemBar
                    service={service}
                    onStop={() => void stop()}
                />
            )}
            {service && !service.problem && running && (
                <ListenBar
                    status={status.data}
                    busy={busy}
                    onStop={() => void stop()}
                    onDecoder={() => setDecoder(true)}
                    onOpen={openSensor}
                />
            )}
            {decoder && running && !service?.problem && (
                <SensorsDecoder
                    status={status.data}
                    onClose={() => setDecoder(false)}
                />
            )}
            {service && !service.problem && !running && (
                <ServiceOffBar
                    service={service}
                    off='Sensors is off: not listening'
                    blocked='Close it on the desktop to listen for sensors.'
                    start='Start listening'
                >
                    Start it to log the sensors around.
                    <span className='desktop-only'>
                        {' '}
                        For example overnight: it keeps listening with the page closed. {cost}
                    </span>
                </ServiceOffBar>
            )}
            {tab === '' && (
                <List
                    version={version}
                    running={running}
                    onOpen={openSensor}
                />
            )}
            {tab === 'log' && (
                <Log
                    version={version}
                    device={logDevice}
                    onOpen={openSensor}
                    onAll={allLog}
                />
            )}
            {tab === 'settings' && <Settings running={running} />}
        </div>
    )
}
