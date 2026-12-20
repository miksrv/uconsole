import React, { useCallback, useMemo, useState } from 'react'

import { lazyPage } from '../../components/PageGuard'
import { useHub } from '../../lib/hub'
import { NodeWindowContext, rememberName } from './nodeContext'

// the window comes with the nodes table: loaded when a node is first opened, not with the first script
const NodeDialog = lazyPage(() => import('./Nodes').then((m) => ({ default: m.NodeDialog })))

/** Holds the one node window of the app and the two ways out of it: to the chat and to the mesh map. */
export const NodeWindowProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const me = useHub().mesh?.me?.id
    const [id, setId] = useState<string>()

    const leave = useCallback((hash: string) => {
        setId(undefined)
        window.location.hash = hash
    }, [])

    const value = useMemo(
        () => ({
            open: setId,
            message: (node: { id: string; long_name?: string | null; short_name?: string | null }) => {
                rememberName(node.id, node.long_name || node.short_name || node.id)
                leave(`#/mesh/chats/${node.id}`)
            }
        }),
        [leave]
    )

    return (
        <NodeWindowContext.Provider value={value}>
            {children}
            {id && (
                <React.Suspense fallback={null}>
                <NodeDialog
                    key={id}
                    id={id}
                    me={me}
                    onClose={() => setId(undefined)}
                    onOpen={setId}
                    onMessage={value.message}
                    onShowOnMap={(node) => leave(`#/mesh/map/${node.id}`)}
                />
                </React.Suspense>
            )}
        </NodeWindowContext.Provider>
    )
}
