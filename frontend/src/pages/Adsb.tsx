import React, { useEffect } from 'react'

import { DongleProblemBar, ServiceOffBar, useDongleCost } from '../components/ServiceBar'
import { Loading, Notice, PageHead, Tabs } from '../components/ui'
import { lazyPage } from '../components/PageGuard'
import { useHub, useService } from '../lib/hub'
import { useHashDetail, useSubPage } from '../lib/route'
import { useAircraftWindow } from './adsb/aircraftContext'
import { History } from './adsb/History'
import { Packets } from './adsb/Packets'
import { Settings } from './adsb/Settings'
import { Stats } from './adsb/Stats'
import { ADSB_IDLE_COST } from './adsb/util'

// MapLibre is large: the map loads when its tab is opened
const AdsbMap = lazyPage(() => import('./adsb/AdsbMap').then((m) => ({ default: m.AdsbMap })))

const TABS = ['map', 'aircraft', 'packets', 'stats', 'settings'] as const
type Tab = (typeof TABS)[number]

/**
 * ADS-B: aircraft overhead on a map, every aircraft heard and its passes, every message, figures and
 * range, and the receiver settings. The tab is in the address (`#/adsb/packets`); what follows it is
 * one aircraft: `#/adsb/map/a1b2c3` shows it on the map, `#/adsb/aircraft/a1b2c3` opens its window.
 */
export const AdsbPage: React.FC = () => {
    const status = useHub().adsb
    const { service, running } = useService('adsb')
    const cost = useDongleCost('adsb', 'ADS-B', ADSB_IDLE_COST)
    const aircraftWindow = useAircraftWindow()
    const [sub, go] = useSubPage()
    const tab: Tab = TABS.find((t) => t === sub) ?? 'map'
    const detail = useHashDetail()
    const hex = detail && /^~?[0-9a-f]{6}$/i.test(detail) ? detail.toLowerCase() : undefined

    useEffect(() => {
        if (tab === 'aircraft' && hex) {
            aircraftWindow.open(hex)
        }
    }, [tab, hex]) // eslint-disable-line react-hooks/exhaustive-deps

    const sub_ = running
        ? status?.readsb
            ? `${status.aircraft} aircraft heard now, ${status.positions} with a position${status.receiver ? ` · ${Math.round(status.receiver.rate)} messages/s` : ''}`
            : 'Starting the receiver…'
        : 'Aircraft on 1090 MHz: map, history, messages.'

    return (
        <div className='page fill edge'>
            <PageHead
                title='ADS-B'
                sub={sub_}
            >
                <Tabs
                    phoneMenu
                    label='ADS-B'
                    items={[
                        { value: 'map', label: 'Map' },
                        { value: 'aircraft', label: 'Aircraft' },
                        { value: 'packets', label: 'Messages' },
                        { value: 'stats', label: 'Stats' },
                        { value: 'settings', label: 'Settings' }
                    ]}
                    value={tab}
                    onChange={(next) => go(next === 'map' ? '' : next)}
                />
            </PageHead>
            {service?.problem && <DongleProblemBar service={service} />}
            {service && !service.problem && !running && tab !== 'settings' && (
                <ServiceOffBar
                    service={service}
                    off='ADS-B is off'
                    blocked='Close it on the desktop to receive aircraft.'
                    start='Start ADS-B'
                    icon='aircraft'
                >
                    Start it to see aircraft overhead.
                    {/* the phone keeps the first sentence: the rest is there on a wide screen */}
                    <span className='desktop-only'>
                        {' '}
                        {cost} The history below stays.
                    </span>
                </ServiceOffBar>
            )}
            {!service?.problem && running && status && !status.station && tab === 'map' && (
                <Notice
                    bar
                    tone='warn'
                >
                    No station position yet: ask the GPS or enter one (<a href='#/overview'>Overview, GPS</a>) to see distances, range rings and the
                    range outline.
                </Notice>
            )}
            {tab === 'map' && (
                <React.Suspense fallback={<Loading pane />}>
                    <AdsbMap focus={hex} />
                </React.Suspense>
            )}
            {tab === 'aircraft' && <History />}
            {tab === 'packets' && <Packets hex={hex} />}
            {tab === 'stats' && <Stats />}
            {tab === 'settings' && <Settings />}
        </div>
    )
}
