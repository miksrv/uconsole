import React, { useEffect, useMemo } from 'react'

import { Button, Loading, Notice, PageHead, Tabs } from '../components/ui'
import { lazyPage } from '../components/PageGuard'
import { useHub, useService } from '../lib/hub'
import { useHashDetail, useSubPage } from '../lib/route'
import { Chats } from './mesh/Chats'
import { rememberedName, useNodeWindow } from './mesh/nodeContext'
import { Nodes } from './mesh/Nodes'
import { Packets } from './mesh/Packets'

// MapLibre is large: the mesh map loads when its tab is opened
const MeshMap = lazyPage(() => import('./mesh/MeshMap').then((m) => ({ default: m.MeshMap })))
// the tabs opened now and then stay out of the first script
const Activity = lazyPage(() => import('./mesh/Activity').then((m) => ({ default: m.Activity })))
const Settings = lazyPage(() => import('./mesh/Settings').then((m) => ({ default: m.Settings })))

const TABS = ['chats', 'nodes', 'map', 'activity', 'packets', 'settings'] as const
type Tab = (typeof TABS)[number]

/**
 * Meshtastic: chats, the nodes, the map of who hears whom, what was on the air, every packet, and the settings
 * of the node. The tab is in the address (`#/mesh/map`).
 */
export const MeshPage: React.FC = () => {
    const status = useHub().mesh
    const meshtastic = useService('meshtastic')
    const nodeWindow = useNodeWindow()
    const [sub, go] = useSubPage()
    const tab: Tab = TABS.find((t) => t === sub) ?? 'chats'
    // what follows the tab: `#/mesh/nodes/!a1b2c3d4` opens that node, `#/mesh/chats/!a1b2c3d4` the chat with it,
    // `#/mesh/map/!a1b2c3d4` shows it on the map, `#/mesh/settings/lora` opens that section
    const detail = useHashDetail()
    const linked = detail?.startsWith('!') ? detail : undefined
    const me = status?.me?.id

    useEffect(() => {
        if (tab === 'nodes' && linked) {
            nodeWindow.open(linked)
        }
    }, [tab, linked]) // eslint-disable-line react-hooks/exhaustive-deps

    // `#/mesh/chats/ch:0` opens a channel (links from the journal), `old:<name>` the chat of a deleted one
    const channel = tab === 'chats' && (detail?.startsWith('ch:') || detail?.startsWith('old:')) ? detail : undefined
    const chat = useMemo(
        () =>
            tab === 'chats' && linked
                ? { id: `dm:${linked}`, title: rememberedName(linked) ?? linked }
                : channel
                  ? { id: channel, title: channel }
                  : undefined,
        [tab, linked, channel]
    )

    return (
        <div className='page fill edge'>
            <PageHead
                title='Mesh'
                sub={
                    status?.me
                        ? `This node: ${status.me.longName} (${status.me.shortName}, ${status.me.id})`
                        : 'Meshtastic: messages, nodes and links.'
                }
            >
                <Tabs
                    phoneMenu
                    label='Mesh'
                    items={[
                        { value: 'chats', label: `Chats${status?.unread ? ` (${status.unread})` : ''}` },
                        { value: 'nodes', label: 'Nodes' },
                        { value: 'map', label: 'Map' },
                        { value: 'activity', label: 'Activity' },
                        { value: 'packets', label: 'Packets' },
                        { value: 'settings', label: 'Settings' }
                    ]}
                    value={tab}
                    onChange={(next) => go(next === 'chats' ? '' : next)}
                />
            </PageHead>
            {status && !status.connected && (
                <Notice
                    bar
                    tone='warn'
                    title={status.daemon ? 'Not connected to the node' : 'The mesh logger is not running'}
                    action={
                        !status.daemon &&
                        meshtastic.service?.state === 'stopped' && (
                            <Button
                                size='sm'
                                variant='primary'
                                busy={meshtastic.busy}
                                onClick={() => void meshtastic.start()}
                            >
                                {meshtastic.busy ? 'Starting…' : 'Start Mesh'}
                            </Button>
                        )
                    }
                >
                    {status.daemon
                        ? 'The logger is waiting for meshtasticd. Check that Mesh is running.'
                        : 'Mesh is off. What the mesh sends while it is off is lost.'}
                </Notice>
            )}
            {tab === 'chats' && (
                <Chats
                    status={status}
                    target={chat}
                    onNode={nodeWindow.open}
                />
            )}
            {tab === 'nodes' && (
                <Nodes
                    me={me}
                    onOpen={nodeWindow.open}
                />
            )}
            {tab === 'map' && (
                <React.Suspense fallback={<Loading pane />}>
                    <MeshMap
                        focus={linked}
                        view={detail === 'graph' ? detail : undefined}
                    />
                </React.Suspense>
            )}
            {tab === 'activity' && (
                <React.Suspense fallback={<Loading pane />}>
                    <Activity onNode={nodeWindow.open} />
                </React.Suspense>
            )}
            {tab === 'packets' && <Packets onNode={nodeWindow.open} />}
            {tab === 'settings' && (
                <React.Suspense fallback={<Loading pane />}>
                    <Settings
                        status={status}
                        section={linked ? undefined : detail}
                    />
                </React.Suspense>
            )}
        </div>
    )
}
