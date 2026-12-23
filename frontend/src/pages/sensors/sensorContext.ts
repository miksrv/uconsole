import { createContext, useContext } from 'react'

export interface SensorWindow {
    /** Open the window with everything about a sensor. */
    open: (id: number) => void
    /** Goes up when a sensor is renamed or forgotten in the window: what lists sensors asks again. */
    version: number
}

export const SensorWindowContext = createContext<SensorWindow>({ open: () => undefined, version: 0 })

/** One sensor window for the whole app: the Sensors page, the map and the receiver's decoder open the same one. */
export const useSensorWindow = (): SensorWindow => useContext(SensorWindowContext)
