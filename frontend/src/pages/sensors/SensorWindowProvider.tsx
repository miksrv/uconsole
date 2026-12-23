import React, { useCallback, useMemo, useState } from 'react'

import { lazyPage } from '../../components/PageGuard'
import { SensorWindowContext } from './sensorContext'

// the window (charts, its table) loads when a sensor is first opened, not with the first script
const SensorDialog = lazyPage(() => import('./SensorWindow').then((m) => ({ default: m.SensorWindow })))

/** Holds the one sensor window of the app and its ways out: to the sensor's transmissions and to its places on the map. */
export const SensorWindowProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const [id, setId] = useState<number>()
    const [version, setVersion] = useState(0)

    const leave = useCallback((hash: string) => {
        setId(undefined)
        window.location.hash = hash
    }, [])

    const value = useMemo(() => ({ open: setId, version }), [version])

    return (
        <SensorWindowContext.Provider value={value}>
            {children}
            {id !== undefined && (
                <React.Suspense fallback={null}>
                    <SensorDialog
                        // a window of its own per sensor: the name being typed and the answer on its way belong to one
                        key={id}
                        id={id}
                        onClose={() => setId(undefined)}
                        onRenamed={() => setVersion((v) => v + 1)}
                        onForgot={() => {
                            setId(undefined)
                            setVersion((v) => v + 1)
                            // its own log has nothing left to show: back to every transmission
                            if (window.location.hash.startsWith('#/sensors/log/')) {
                                window.location.hash = '#/sensors/log'
                            }
                        }}
                        onLog={(sensor) => leave(`#/sensors/log/${sensor}`)}
                        onMap={(sensor) => leave(`#/map/sensor/${sensor}`)}
                    />
                </React.Suspense>
            )}
        </SensorWindowContext.Provider>
    )
}
