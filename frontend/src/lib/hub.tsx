import { createContext, type ReactNode, useCallback, useContext, useMemo, useRef, useState } from 'react'

import { useToast } from '../components/ui'
import { type AdsbStatus, type AlertsStatus, api, type HazardStatus, type JournalStatus, type MeshStatus, type PowerState, type PrinterState, type ServiceAction, type ServiceInfo, type SystemInfo } from './api'
import { usePoll } from './usePoll'

/** What every page may need, polled once for the whole app. */
interface Hub {
    /** Opened on the uConsole itself: no password, no sign-out. */
    local: boolean
    services?: ServiceInfo[]
    mesh?: MeshStatus
    adsb?: AdsbStatus
    alerts?: AlertsStatus
    /** weather alerts, earthquakes and wildfires near the device (from the internet) */
    hazards?: HazardStatus
    journal?: JournalStatus
    power?: PowerState
    /** The printer of Settings. Print buttons and the Print section show only while `printing`. */
    printer?: PrinterState
    printing: boolean
    /** The device did not answer the last request. */
    offline: boolean
    /** The service whose action is in progress, and the action. */
    busy?: { id: string; action: ServiceAction }
    control: (service: ServiceInfo, action: ServiceAction) => Promise<boolean>
    refreshPower: () => void
    /** the printer as an action just left it (added, turned on or off, asked) */
    setPrinter: (printer: PrinterState) => void
    refreshPrinter: () => void
    refreshAlerts: () => void
    refreshHazards: () => void
    refreshJournal: () => void
    /** read the mesh status now (a chat was read or muted): badges and the tab icon follow at once */
    refreshMesh: () => void
    signOut: () => void
}

const HubContext = createContext<Hub | null>(null)
// The system figures change with every poll (uptime, CPU): they have a context of their own, so only
// what shows them is drawn again every 5 s, not every page that reads the hub.
const SystemContext = createContext<SystemInfo | undefined>(undefined)

/** CPU, memory, network, uptime: polled every 5 s. */
export const useSystem = (): SystemInfo | undefined => useContext(SystemContext)

export const useHub = (): Hub => {
    const hub = useContext(HubContext)
    if (!hub) {
        throw new Error('useHub outside HubProvider')
    }
    return hub
}

export const HubProvider = ({ local, onSignOut, children }: { local: boolean; onSignOut: () => void; children: ReactNode }) => {
    const toast = useToast()
    const system = usePoll(api.system, 5000)
    const services = usePoll(api.services, 5000)
    // these two also while the tab is hidden: its icon and the chime tell about messages and alerts
    const mesh = usePoll(api.mesh.status, 5000, 15000)
    const adsb = usePoll(api.adsb.status, 10000)
    const alerts = usePoll(api.alerts.status, 10000, 30000)
    // The answer carries the hub's clock, new in every answer: kept as it is, the status would never equal
    // the one before and everything that reads the hub would be drawn again every 30 s. So `now` leaves the
    // compared fields (not enumerable) and is counted from the browser's clock and the measured difference.
    const hubAhead = useRef(0)
    const loadHazards = useCallback(async () => {
        const status = await api.hazards.status()
        hubAhead.current = status.now - Date.now() / 1000
        return Object.defineProperty(status, 'now', { enumerable: false, get: () => Date.now() / 1000 + hubAhead.current })
    }, [])
    const hazards = usePoll(loadHazards, 30000, 60000)
    const power = usePoll(api.power.get, 10000)
    const journal = usePoll(api.journal.status, 15000)
    // changes only in Settings and after a print, and those tell the hub themselves
    const printer = usePoll(api.printer.get, 60000)
    const [busy, setBusy] = useState<Hub['busy']>()

    const setServices = services.setData
    const list = services.data
    const control = useCallback<Hub['control']>(
        async (service, action) => {
            setBusy({ id: service.id, action })
            try {
                const result = await api.control(service.id, action)
                setServices(result.services)
                if (result.stopped.length) {
                    const names = result.stopped.map((id) => list?.find((s) => s.id === id)?.name ?? id)
                    toast(`Stopped ${names.join(', ')} to free shared hardware.`)
                }
                return true
            } catch (e) {
                toast(`${service.name}: ${(e as Error).message}`, 'error')
                return false
            } finally {
                setBusy(undefined)
            }
        },
        [setServices, list, toast]
    )

    const value = useMemo<Hub>(
        () => ({
            local,
            services: services.data,
            mesh: mesh.data,
            adsb: adsb.data,
            alerts: alerts.data,
            hazards: hazards.data,
            journal: journal.data,
            power: power.data,
            printer: printer.data,
            printing: !!printer.data?.added && printer.data.on,
            offline: !!system.error,
            busy,
            control,
            refreshPower: power.refresh,
            setPrinter: printer.setData,
            refreshPrinter: printer.refresh,
            refreshAlerts: alerts.refresh,
            refreshHazards: hazards.refresh,
            refreshJournal: journal.refresh,
            refreshMesh: mesh.refresh,
            signOut: onSignOut
        }),
        [local, system.error, services.data, mesh.data, adsb.data, alerts.data, hazards.data, journal.data, power.data, printer.data, printer.setData, printer.refresh, busy, control, power.refresh, alerts.refresh, hazards.refresh, journal.refresh, mesh.refresh, onSignOut]
    )
    return (
        <HubContext.Provider value={value}>
            <SystemContext.Provider value={system.data}>{children}</SystemContext.Provider>
        </HubContext.Provider>
    )
}

/**
 * One service of the hub with what a page needs to show and control it: `starting` covers the
 * request and systemd's own "starting"; `busy` is any action of this service in progress.
 */
export const useService = (id: string) => {
    const hub = useHub()
    const service = hub.services?.find((s) => s.id === id)
    const busy = hub.busy?.id === id
    return {
        service,
        running: service?.state === 'running',
        busy,
        starting: busy || service?.state === 'starting',
        start: () => (service ? hub.control(service, 'start') : Promise.resolve(false)),
        stop: () => (service ? hub.control(service, 'stop') : Promise.resolve(false))
    }
}
