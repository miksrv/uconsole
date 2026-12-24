import React, { useCallback, useEffect, useState } from 'react'

import { lazyPage } from '../components/PageGuard'
import { DongleProblemBar, ServiceOffBar, useDongleCost } from '../components/ServiceBar'
import { Loading, PageHead, Tabs, useConfirm } from '../components/ui'
import { api } from '../lib/api'
import { plural } from '../lib/format'
import { useService } from '../lib/hub'
import { useHashDetail, useSubPage } from '../lib/route'
import { usePoll } from '../lib/usePoll'
import { Flight } from './sondes/Flight'
import { Flights } from './sondes/Flights'
import { ListenBar } from './sondes/ListenBar'
import { SondesDecoder } from './sondes/SondesDecoder'
import { Log } from './sondes/Log'
import { Settings } from './sondes/Settings'
import { openFlight } from './sondes/util'

// MapLibre is large: the map loads when its tab is opened
const SondeMap = lazyPage(() => import('./sondes/SondeMap'))

const TABS = ['', 'map', 'log', 'settings'] as const

/**
 * Sondes: weather balloons heard on 400-406 MHz. The service logs while the page is closed, so it can wait
 * for a launch. Tabs: `#/sondes` (every flight), `#/sondes/map` (the sondes in the air, the launch sites, old
 * flights; `#/sondes/map/<id>` one flight), `#/sondes/log` (every frame; `#/sondes/log/<id>` one flight's),
 * `#/sondes/settings`. `#/sondes/flight/<id>` is a flight's own page (`pages/sondes/Flight.tsx`): the rows, the
 * maps and the journal lead there.
 */
export const SondesPage: React.FC = () => {
    const confirm = useConfirm()
    const { service, running, busy, stop: stopService } = useService('sondes')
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
    const flight = sub === 'flight' ? number : undefined
    const logSonde = sub === 'log' ? number : undefined
    const focus = sub === 'map' ? number : undefined
    const status = usePoll(api.sondes.status, running ? 3000 : 30000, undefined, [running])

    // the same functions on every render: the status poll draws the page again every few seconds, and
    // the table, the log and the map must not be drawn again with it
    const allLog = useCallback(() => {
        window.location.hash = '#/sondes/log'
    }, [])
    const allMap = useCallback(() => {
        window.location.hash = '#/sondes/map'
    }, [])
    // what starting takes from others (one dongle)
    const cost = useDongleCost('sondes', 'Sondes', 'It takes the SDR dongle: NOAA cannot listen meanwhile, ADS-B and SDR cannot start.')

    const data = status.data
    const line = data?.air
        ? `${plural(data.air, 'sonde')} in the air, ${plural(data.flights, 'flight')} heard in all`
        : data?.flights
          ? `${plural(data.flights, 'flight')} heard, ${data.frames.toLocaleString()} frames`
          : 'Weather balloons on 400 to 406 MHz: where they fly and what they measure.'

    const stop = async () => {
        if (
            service &&
            (await confirm({
                title: 'Stop Sondes?',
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
                title='Sondes'
                sub={line}
            >
                <Tabs
                    phoneMenu
                    label='Sondes'
                    items={[
                        { value: '', label: 'Flights' },
                        { value: 'map', label: 'Map' },
                        { value: 'log', label: 'Log' },
                        { value: 'settings', label: 'Settings' }
                    ]}
                    value={tab}
                    onChange={go}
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
                    status={data}
                    busy={busy}
                    onStop={() => void stop()}
                    onDecoder={() => setDecoder(true)}
                    onOpen={openFlight}
                />
            )}
            {decoder && running && !service?.problem && (
                <SondesDecoder
                    status={data}
                    onClose={() => setDecoder(false)}
                />
            )}
            {service && !service.problem && !running && tab !== 'settings' && flight === undefined && (
                <ServiceOffBar
                    service={service}
                    off='Sondes is off: not listening'
                    blocked='Close it on the desktop to listen for sondes.'
                    start='Start listening'
                    icon='sonde'
                >
                    Start it before a launch to follow the balloon.
                    <span className='desktop-only'>
                        {' '}
                        It keeps listening with the page closed. {cost}
                    </span>
                </ServiceOffBar>
            )}
            {flight !== undefined && (
                <Flight
                    key={flight}
                    id={flight}
                />
            )}
            {tab === '' && flight === undefined && (
                <Flights
                    running={running}
                    onOpen={openFlight}
                />
            )}
            {tab === 'map' && (
                <React.Suspense fallback={<Loading pane />}>
                    <SondeMap
                        focus={focus}
                        running={running}
                        onOpen={openFlight}
                        onUnfocus={allMap}
                    />
                </React.Suspense>
            )}
            {tab === 'log' && (
                <Log
                    sonde={logSonde}
                    onOpen={openFlight}
                    onAll={allLog}
                />
            )}
            {tab === 'settings' && <Settings running={running} />}
        </div>
    )
}
