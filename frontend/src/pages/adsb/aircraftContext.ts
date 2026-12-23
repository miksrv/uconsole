import { createContext, useContext } from 'react'

export interface AircraftWindow {
    /** Open the window with everything known about an aircraft: its ICAO address (hex). */
    open: (hex: string) => void
}

export const AircraftWindowContext = createContext<AircraftWindow>({ open: () => undefined })

/** One aircraft window for the whole app: the ADS-B map, the history, the packets and the general map open the same one. */
export const useAircraftWindow = (): AircraftWindow => useContext(AircraftWindowContext)
