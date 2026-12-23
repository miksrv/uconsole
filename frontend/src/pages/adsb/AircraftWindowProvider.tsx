import React, { useMemo, useState } from 'react'

import { lazyPage } from '../../components/PageGuard'
import { AircraftWindowContext } from './aircraftContext'

// the window itself (photo, routes, passes) loads when an aircraft is first opened, not with the first script
const AircraftDialog = lazyPage(() => import('./AircraftWindow').then((m) => ({ default: m.AircraftDialog })))

/** Holds the one aircraft window of the app. */
export const AircraftWindowProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const [hex, setHex] = useState<string>()
    const value = useMemo(() => ({ open: (next: string) => setHex(next.toLowerCase()) }), [])
    return (
        <AircraftWindowContext.Provider value={value}>
            {children}
            {hex && (
                <React.Suspense fallback={null}>
                    <AircraftDialog
                        key={hex}
                        hex={hex}
                        onClose={() => setHex(undefined)}
                    />
                </React.Suspense>
            )}
        </AircraftWindowContext.Provider>
    )
}
