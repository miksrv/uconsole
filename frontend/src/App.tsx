import React, { useCallback, useEffect, useState } from 'react'

import { HubNotifications } from './components/HubNotifications'
import { Layout } from './components/Layout'
import { Login } from './components/Login'
import { lazyPage, PageGuard } from './components/PageGuard'
import { FeedbackProvider, Loading } from './components/ui'
import { api, UnauthorizedError } from './lib/api'
import { HubProvider } from './lib/hub'
import { usePage, useSectionVisit } from './lib/route'
import { applyTheme, watchSystemTheme } from './lib/theme'
import { SIGNED_OUT } from './lib/usePoll'
import { AircraftWindowProvider } from './pages/adsb/AircraftWindowProvider'
import { JournalPage } from './pages/Journal'
import { NodeWindowProvider } from './pages/mesh/NodeWindow'
import { SensorWindowProvider } from './pages/sensors/SensorWindowProvider'
import { NetworkPage } from './pages/Network'
import { OverviewPage } from './pages/Overview'
import { PowerPage } from './pages/Power'
import { NoaaPage } from './pages/Noaa'
import { SettingsPage } from './pages/Settings'

// MapLibre and the terminal are large: each loads when its page is opened
const MapPage = lazyPage(() => import('./pages/Map').then((m) => ({ default: m.MapPage })))
const ConsolePage = lazyPage(() => import('./pages/Console').then((m) => ({ default: m.ConsolePage })))
// sections with a lot of code of their own (the receiver and its band table, the ADS-B and sensor pages):
// out of the first script, which the Overview and the desktop widget's links wait for
const SdrPage = lazyPage(() => import('./pages/Sdr').then((m) => ({ default: m.SdrPage })))
const AdsbPage = lazyPage(() => import('./pages/Adsb').then((m) => ({ default: m.AdsbPage })))
const SensorsPage = lazyPage(() => import('./pages/Sensors').then((m) => ({ default: m.SensorsPage })))
const SondesPage = lazyPage(() => import('./pages/Sondes').then((m) => ({ default: m.SondesPage })))
// Mesh is the largest section (chats, nodes, settings): the Overview does not wait for it
const MeshPage = lazyPage(() => import('./pages/Mesh').then((m) => ({ default: m.MeshPage })))
const GpsPage = lazyPage(() => import('./pages/Gps').then((m) => ({ default: m.GpsPage })))
const LabelsPage = lazyPage(() => import('./pages/Labels').then((m) => ({ default: m.LabelsPage })))
const AiPage = lazyPage(() => import('./pages/Ai').then((m) => ({ default: m.AiPage })))

const Pages: React.FC = () => {
    const page = usePage()
    // a click on the section one is in starts it over: the page and the node / aircraft windows are built anew
    const visit = useSectionVisit()
    return (
        <Layout page={page}>
            <HubNotifications page={page} />
            {/* around the windows too: an error in one must not blank the app */}
            <PageGuard key={`windows:${visit}`}>
            <NodeWindowProvider key={visit}>
            <AircraftWindowProvider>
            <SensorWindowProvider>
            <PageGuard key={`${page}:${visit}`}>
            <React.Suspense
                fallback={
                    <div className='page fill'>
                        <Loading pane />
                    </div>
                }
            >
                {page === 'overview' && <OverviewPage />}
                {page === 'journal' && <JournalPage />}
                {page === 'labels' && <LabelsPage />}
                {page === 'console' && <ConsolePage />}
                {page === 'map' && <MapPage />}
                {page === 'gps' && <GpsPage />}
                {page === 'mesh' && <MeshPage />}
                {page === 'adsb' && <AdsbPage />}
                {page === 'sensors' && <SensorsPage />}
                {page === 'sondes' && <SondesPage />}
                {page === 'noaa' && <NoaaPage />}
                {page === 'sdr' && <SdrPage />}
                {page === 'ai' && <AiPage />}
                {page === 'power' && <PowerPage />}
                {page === 'network' && <NetworkPage />}
                {page === 'settings' && <SettingsPage />}
            </React.Suspense>
            </PageGuard>
            </SensorWindowProvider>
            </AircraftWindowProvider>
            </NodeWindowProvider>
            </PageGuard>
        </Layout>
    )
}

export const App: React.FC = () => {
    const [authed, setAuthed] = useState<boolean>()
    const [local, setLocal] = useState(false)

    const check = useCallback(() => {
        api.me()
            .then((me) => {
                setLocal(me.local)
                setAuthed(true)
            })
            .catch((e: unknown) => {
                if (e instanceof UnauthorizedError) {
                    setAuthed(false)
                } else {
                    // no answer (the hub is starting, a slow link) says nothing about the password
                    window.setTimeout(check, 3000)
                }
            })
    }, [])

    useEffect(() => {
        applyTheme()
        check()
        const stopWatching = watchSystemTheme()
        const onSignedOut = () => setAuthed(false)
        window.addEventListener(SIGNED_OUT, onSignedOut)
        return () => {
            stopWatching()
            window.removeEventListener(SIGNED_OUT, onSignedOut)
        }
    }, [check])

    const signOut = useCallback(async () => {
        await api.logout().catch(() => undefined)
        setAuthed(false)
    }, [])

    if (authed === undefined) {
        return <main className='login dim'>Connecting…</main>
    }
    if (!authed) {
        return <Login onLogin={check} />
    }
    return (
        <FeedbackProvider>
            <HubProvider
                local={local}
                onSignOut={signOut}
            >
                <Pages />
            </HubProvider>
        </FeedbackProvider>
    )
}
