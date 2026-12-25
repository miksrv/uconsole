import { useEffect, useRef } from 'react'

import { api } from '../lib/api'
import { useHub } from '../lib/hub'
import { usePoll } from '../lib/usePoll'
import { playEventSound, playMessageSound } from '../lib/sound'
import { openChat } from '../pages/mesh/openChat'
import type { Page } from '../lib/route'
import { useNotify } from './ui'

/**
 * Turns what the hub learns in the background into notifications, on whatever page is open:
 * a Meshtastic message, an emergency alert, a hazard nearby, a low battery. Nothing is shown for what was already
 * there when the page loaded, or for what the open page shows by itself.
 */
export const HubNotifications = ({ page }: { page: Page }) => {
    const hub = useHub()
    const notify = useNotify()

    // a new incoming message: a chime, and a notification unless the chats are open. A muted chat is
    // quiet, except for a reply to us or our name in it. The chat open with its end in view is quiet too.
    const lastMessage = useRef<number | null>(null)
    const message = hub.mesh?.attention
    useEffect(() => {
        if (!hub.mesh) {
            return
        }
        const id = message?.id ?? 0
        const first = lastMessage.current === null
        const isNew = !first && id > (lastMessage.current ?? 0)
        lastMessage.current = Math.max(id, lastMessage.current ?? 0)
        if (!isNew || !message || message.direction !== 'in' || (message.muted && !message.mention)) {
            return
        }
        const looking = document.visibilityState === 'visible' && openChat.id === message.conversation && openChat.atBottom
        // in a hub window on the uConsole itself the desktop widget plays the sound (it honours the mute key)
        if (!looking && !hub.local) {
            playMessageSound(message.id, Boolean(message.mention))
        }
        if (page !== 'mesh') {
            notify({
                key: 'mesh',
                tone: 'info',
                icon: 'mesh',
                title: `${message.fromName ?? message.fromShort ?? message.from ?? 'Mesh'}${message.mention ? (message.replyToMe ? ' replied to you' : ' mentioned you') : ''}`,
                text: message.text,
                // a direct chat opens by its node, a channel by its own id (`ch:0`)
                action: {
                    label: 'Open',
                    href: `#/mesh/chats/${message.conversation.startsWith('dm:') ? message.conversation.slice(3) : message.conversation}`
                }
            })
        }
    }, [hub.mesh, hub.local, message, page, notify])

    // an answer to Ask position / telemetry / node info, or why none came: each request once, when it ends.
    // What had ended when the page loaded is not news.
    const endedRequests = useRef<Set<number> | null>(null)
    const requests = hub.mesh?.requests
    const channels = hub.mesh?.channels
    useEffect(() => {
        if (!requests) {
            return
        }
        const first = endedRequests.current === null
        const ended = (endedRequests.current ??= new Set())
        for (const r of requests) {
            if (r.status === 'pending' || r.status === 'delivered' || ended.has(r.id)) {
                continue
            }
            ended.add(r.id)
            if (first) {
                continue
            }
            const name = r.name ?? r.node
            const thing = { position: 'position', telemetry: 'telemetry', nodeinfo: 'node info' }[r.what]
            const channel = channels?.find((c) => c.index === r.channel)?.name
            const on = channel ? ` on ${channel}` : ''
            const text = {
                answered: r.result ?? `Its ${thing} came.`,
                refused:
                    r.what === 'position'
                        ? `It has no position to give${on}: no GPS fix, or its position is off on that channel.`
                        : `It has no ${thing} to give${on}.`,
                failed: `The request did not get there (${(r.result ?? 'error').toLowerCase().replace(/_/g, ' ')}).`,
                timeout: `No answer to the ${thing} request${on} in 3 minutes.`
            }[r.status]
            notify({
                key: `mesh-request-${r.id}`,
                tone: r.status === 'answered' ? 'info' : r.status === 'refused' ? 'info' : 'error',
                icon: 'mesh',
                title: r.status === 'answered' ? `${name}: ${thing}` : `${name}: no ${thing}`,
                text,
                action: { label: 'Open', href: `#/mesh/nodes/${r.node}` }
            })
        }
    }, [requests, channels, notify])

    // a NOAA broadcast heard since the page was last open: a real alert stays until closed, a test is a plain
    // note. Each once; what was there when the hub window opened is not news.
    const seenAlerts = useRef<Set<number> | null>(null)
    const fresh = hub.alerts?.fresh
    useEffect(() => {
        if (!fresh) {
            return
        }
        const first = seenAlerts.current === null
        const seen = (seenAlerts.current ??= new Set())
        for (const alert of [...fresh].reverse()) {
            if (seen.has(alert.id)) {
                continue
            }
            seen.add(alert.id)
            if (first || page === 'noaa') {
                continue
            }
            const test = alert.level === 'test'
            // the sound the desktop makes for it (journal._sound): a warning is the siren, a watch or a statement
            // two beeps, a test nothing. On the uConsole itself the widget plays it.
            let stop: (() => void) | undefined
            if (!hub.local && !test) {
                stop = playEventSound(`noaa-${alert.id}`, alert.level === 'warning' ? 'siren' : 'warning')
            }
            notify({
                key: `alert-${alert.id}`,
                tone: test ? 'info' : 'error',
                icon: 'noaa',
                sticky: !test,
                title: test ? `NOAA: ${alert.name}` : alert.name,
                text: [alert.areas.map((a) => a.label).join(', ') || alert.originator, `${alert.frequency.toFixed(3)} MHz`].join(' · '),
                action: { label: 'Open', href: '#/noaa' },
                onClose: stop
            })
        }
    }, [fresh, page, hub.local, notify])

    // a hazard from the internet (hub/hazards.py): one near the device stays until closed and sounds the siren
    // (closing it stops the siren); a lesser or a far one is a plain note with two falling notes. In a hub window
    // on the uConsole itself the desktop widget plays the sounds.
    const seenHazards = useRef<Set<string> | null>(null)
    const hazardNews = hub.hazards?.news
    useEffect(() => {
        if (!hazardNews) {
            return
        }
        const first = seenHazards.current === null
        const seen = (seenHazards.current ??= new Set())
        for (const item of hazardNews) {
            if (seen.has(item.id)) {
                continue
            }
            seen.add(item.id)
            if (first) {
                continue
            }
            const alarm = item.near && item.level !== 'notice'
            let stop: (() => void) | undefined
            if (!hub.local && (item.sound === 'siren' || item.sound === 'notice')) {
                stop = playEventSound(item.id, item.sound)
            }
            notify({
                key: `hazard-${item.id}`,
                tone: alarm ? 'error' : 'info',
                icon: item.kind === 'quake' ? 'quake' : item.kind === 'fire' ? 'fire' : 'hazard',
                sticky: alarm,
                title: item.title,
                text: item.text,
                action: { label: 'Map', href: item.link },
                onClose: stop
            })
        }
    }, [hazardNews, hub.local, notify])

    // an aircraft squawking an emergency (7500, 7600, 7700) or reporting one: stays until closed
    const seenEmergencies = useRef<Set<string> | null>(null)
    const emergencies = hub.adsb?.emergencies
    useEffect(() => {
        if (!emergencies) {
            return
        }
        const first = seenEmergencies.current === null
        const seen = (seenEmergencies.current ??= new Set())
        for (const e of emergencies) {
            const key = `${e.hex}:${e.emergency}`
            if (seen.has(key)) {
                continue
            }
            seen.add(key)
            if (!first && page !== 'adsb') {
                notify({
                    key: `adsb-${key}`,
                    tone: 'error',
                    icon: 'aircraft',
                    sticky: true,
                    title: `${e.flight || e.reg || e.hex.toUpperCase()}: ${e.emergency}`,
                    text:
                        [e.squawk && `Squawk ${e.squawk}`, e.alt !== null && `${e.alt.toLocaleString()} ft`].filter(Boolean).join(' · ') ||
                        'Aircraft emergency',
                    action: { label: 'Show', href: `#/adsb/map/${e.hex}` }
                })
            }
        }
    }, [emergencies, page, notify])

    // the battery went below the warning level
    const wasLow = useRef<boolean | null>(null)
    const battery = hub.power?.battery
    useEffect(() => {
        if (!battery) {
            return
        }
        if (battery.warning && wasLow.current === false) {
            notify({
                key: 'battery',
                tone: 'error',
                icon: 'battery',
                sticky: true,
                title: `Battery ${battery.percent ?? '?'}%`,
                text: 'Low battery: the uConsole shuts down by itself soon. Plug it in.',
                action: { label: 'Power', href: '#/power' }
            })
        }
        wasLow.current = battery.warning
    }, [battery, notify])

    // the rest of what the desktop widget is told (/api/journal/news): a service failed, battery low, an aircraft
    // emergency, GPS lost, a sound test. Its sound is the one the hub picked for the desktop. Mesh, NOAA and hazards
    // have their own notifications above; the battery and aircraft ones too, so those only sound here.
    // Asked every 10 s while the tab is visible, every 30 s while hidden (a siren must sound in a background tab too).
    const cursor = useRef<{ after: number; passing: number }>(undefined)
    usePoll(
        async () => {
            const news = await api.journal.news(cursor.current?.after, cursor.current?.passing)
            const first = cursor.current === undefined
            cursor.current = { after: news.last, passing: news.passingLast }
            if (first) {
                return news.last // what is there when the page opens is not news
            }
            for (const event of news.events) {
                if (event.source === 'mesh' || event.source === 'noaa' || event.source === 'hazards') {
                    continue
                }
                const stop = !hub.local && event.sound ? playEventSound(`journal-${event.id}`, event.sound) : undefined
                if (event.source === 'adsb' || (event.source === 'power' && event.level === 'warning')) {
                    continue
                }
                notify({
                    key: `journal-${event.id}`,
                    tone: event.level === 'alert' || event.level === 'warning' ? 'error' : 'info',
                    icon: event.source === 'test' ? 'volume' : 'journal',
                    sticky: event.level === 'alert',
                    title: event.title,
                    text: event.text ?? undefined,
                    action: event.link ? { label: 'Open', href: event.link } : undefined,
                    onClose: stop
                })
            }
            return news.last
        },
        10000,
        30000
    )

    return null
}
