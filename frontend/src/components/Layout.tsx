import React, { useEffect, useState } from 'react'

import { useAiChat } from '../lib/aiChat'
import { setFaviconDot } from '../lib/favicon'
import { batteryEstimate, batteryTone, formatDuration, plural } from '../lib/format'
import { useHub, useSystem } from '../lib/hub'
import { readPref, writePref } from '../lib/prefs'
import { goSectionHome, hrefOf, type Page } from '../lib/route'
import { toggleTheme, useTheme } from '../lib/theme'
import { REPOSITORY, VERSION } from '../lib/version'
import { ScreenControl, SoundControl, useDeviceControls } from './DeviceControls'
import { Icon, type IconName } from './Icon'
import { SECTIONS } from './sections'
import { Logo } from './Logo'
import { Badge, type BadgeTone, Button } from './ui'

const NAV: Array<{ page: Page; label: string; icon: IconName; section?: string }> = [
    { page: 'overview', label: 'Overview', icon: 'overview' },
    { page: 'journal', label: 'Journal', icon: 'journal' },
    // only while a printer is added and turned on (nothing of printing shows without one)
    { page: 'labels', label: 'Labels', icon: 'label' },
    { page: 'console', label: 'Console', icon: SECTIONS.console.icon },
    { page: 'map', label: 'Map', icon: 'map', section: 'Field' },
    { page: 'gps', label: 'GPS', icon: 'satellite' },
    { page: 'mesh', label: 'Mesh', icon: SECTIONS.mesh.icon },
    { page: 'adsb', label: 'ADS-B', icon: SECTIONS.adsb.icon },
    { page: 'sensors', label: 'Sensors', icon: SECTIONS.sensors.icon },
    { page: 'sondes', label: 'Sondes', icon: SECTIONS.sondes.icon },
    { page: 'noaa', label: 'NOAA', icon: SECTIONS.noaa.icon },
    { page: 'sdr', label: 'SDR', icon: SECTIONS.sdr.icon },
    { page: 'ai', label: 'Local AI', icon: SECTIONS.ai.icon },
    { page: 'power', label: 'Power', icon: 'power', section: 'Device' },
    { page: 'network', label: 'Network', icon: 'network' },
    { page: 'settings', label: 'Settings', icon: 'settings' }
]

// A window opened from a desktop section icon (`?sidebar=collapsed`, see widget/uconsole-hub-app) starts with the
// sidebar collapsed and remembers its own choice, apart from the other windows.
const COMPACT = new URLSearchParams(window.location.search).get('sidebar') === 'collapsed'
const STORAGE_KEY = COMPACT ? 'hub.sidebar.collapsed.compact' : 'hub.sidebar.collapsed'

const readCollapsed = (): boolean => (readPref(STORAGE_KEY) ?? (COMPACT ? '1' : '0')) === '1'

// Full screen of the whole app (the sidebar stays). Esc leaves it too; F11 is Chromium's own mode.
const useFullscreen = (): { on: boolean; toggle: () => void } => {
    const [on, setOn] = useState(() => document.fullscreenElement != null)
    useEffect(() => {
        const sync = () => setOn(document.fullscreenElement != null)
        document.addEventListener('fullscreenchange', sync)
        return () => document.removeEventListener('fullscreenchange', sync)
    }, [])
    const toggle = () => {
        const request = document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()
        request.catch(() => {})
    }
    return { on, toggle }
}

export const Layout: React.FC<{ page: Page; children: React.ReactNode }> = ({ page, children }) => {
    const hub = useHub()
    const system = useSystem()
    const theme = useTheme()
    const [collapsed, setCollapsed] = useState(readCollapsed)
    const [open, setOpen] = useState(false) // the phone drawer

    useEffect(() => writePref(STORAGE_KEY, collapsed ? '1' : '0'), [collapsed])

    useEffect(() => setOpen(false), [page])
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
    }, [])

    const fullscreen = useFullscreen()
    const controls = useDeviceControls()
    const unread = hub.mesh?.unread ?? 0
    // The section comes first: desktop windows opened on different sections differ in the taskbar.
    const section = NAV.find((n) => n.page === page)?.label
    useEffect(() => {
        const name = section && page !== 'overview' ? `${section} · uConsole Hub` : 'uConsole Hub'
        document.title = unread > 0 ? `(${unread}) ${name}` : name
    }, [unread, section, page])

    // One badge per item. Coloured: something needs the owner. Gray: a plain count (aircraft heard now).
    const activeAlerts = hub.alerts?.active.length ?? 0
    const unreadAlerts = hub.alerts?.unread ?? 0
    const unreadTests = hub.alerts?.unreadTests ?? 0
    const failed = hub.services?.filter((s) => s.state === 'failed').length ?? 0
    const emergencies = hub.adsb?.emergencies.length ?? 0
    const aiUnread = useAiChat().unread
    // The tab icon: a red dot for what is urgent (an alert not read yet, something failed), else green
    // for unread mesh messages. Reading the alerts on the NOAA page or the chats takes the dot away.
    const alarm = unreadAlerts > 0 || failed > 0 || emergencies > 0 || Boolean(hub.power?.battery?.warning)
    useEffect(() => setFaviconDot(alarm ? 'red' : unread > 0 ? 'green' : null), [alarm, unread])
    const badge = (item: Page): { kind: BadgeTone; count: number; title: string } | null => {
        // the count of every unread message, muted chats included: green when something asks for attention (a chat
        // that is not muted, a reply to us or our name in a muted one), gray when all of it sits in muted chats
        // (user's choice 2026-12-21)
        const meshAll = Math.max(hub.mesh?.unreadAll ?? 0, unread)
        if (item === 'mesh' && meshAll > 0) {
            return unread > 0
                ? { kind: 'green', count: meshAll, title: meshAll > unread ? `${meshAll} unread, ${unread} for you` : `${meshAll} unread` }
                : { kind: 'gray', count: meshAll, title: `${meshAll} unread in muted chats` }
        }
        if (item === 'adsb' && emergencies > 0) {
            return { kind: 'red', count: emergencies, title: `${emergencies} aircraft in emergency` }
        }
        // only while readsb answers: with ADS-B off there is no count, not a zero
        const heard = hub.adsb?.readsb ? hub.adsb.aircraft : 0
        if (item === 'adsb' && heard > 0) {
            return { kind: 'gray', count: heard, title: `${heard} aircraft heard now` }
        }
        if (item === 'noaa' && activeAlerts > 0) {
            return { kind: 'red', count: activeAlerts, title: plural(activeAlerts, 'active alert') }
        }
        // not read yet: red when one is a real alert, gray when all are tests (user's choice 2026-12-16)
        if (item === 'noaa' && unreadAlerts + unreadTests > 0) {
            const count = unreadAlerts + unreadTests
            return unreadAlerts > 0
                ? { kind: 'red', count, title: `${plural(unreadAlerts, 'new alert')}${unreadTests ? `, ${plural(unreadTests, 'test')}` : ''}` }
                : { kind: 'gray', count, title: plural(unreadTests, 'new test broadcast') }
        }
        if (item === 'ai' && aiUnread > 0) {
            return { kind: 'blue', count: aiUnread, title: plural(aiUnread, 'new answer') }
        }
        // what needs the owner since the journal was last open: red for an alert, amber for a warning
        const journalAlerts = hub.journal?.alerts ?? 0
        const journalWarnings = hub.journal?.warnings ?? 0
        if (item === 'journal' && page !== 'journal' && journalAlerts + journalWarnings > 0) {
            return {
                kind: journalAlerts > 0 ? 'red' : 'amber',
                count: journalAlerts + journalWarnings,
                title:
                    [journalAlerts && plural(journalAlerts, 'alert'), journalWarnings && plural(journalWarnings, 'warning')]
                        .filter(Boolean)
                        .join(', ') + ' since you last looked'
            }
        }
        return null
    }

    const live = hub.offline ? ' off' : system ? '' : ' warn'
    const liveText = hub.offline ? 'Not responding' : system ? 'Live' : 'Connecting…'
    const battery = hub.power?.battery
    const batteryText = battery ? `${battery.percent ?? '?'}% · ${batteryEstimate(battery)}` : ''
    const firstAlert = hub.alerts?.active[0]

    return (
        <div className={`app${collapsed ? ' collapsed' : ''}${open ? ' drawer-open' : ''}`}>
            <header className='topbar'>
                <Button
                    aria-label='Menu'
                    onClick={() => setOpen(true)}
                >
                    <Icon
                        name='menu'
                        size={18}
                    />
                </Button>
                <span className='brand'>
                    <Logo size={26} />
                    {system?.hostname ?? 'uConsole Hub'}
                </span>
                {battery && battery.percent !== null && (
                    <a
                        href={hrefOf('power')}
                        className={`badge plain ${batteryTone(battery.percent)}`}
                    >
                        {battery.percent}%
                    </a>
                )}
                <span className='topbar-controls'>
                    <ScreenControl
                        ctl={controls}
                        size={18}
                    />
                    <SoundControl
                        ctl={controls}
                        size={18}
                    />
                </span>
                <span
                    className={`live${live}`}
                    title={liveText}
                />
            </header>
            <div
                className='scrim'
                onClick={() => setOpen(false)}
            />
            <aside className='sidebar'>
                <div className='brand'>
                    <Logo />
                    <span className='label'>uConsole Hub</span>
                    <Button
                        variant='ghost'
                        className='close-btn mobile-only'
                        aria-label='Close menu'
                        onClick={() => setOpen(false)}
                    >
                        <Icon name='close' />
                    </Button>
                </div>
                <nav className='nav'>
                    {NAV.filter((item) => item.page !== 'labels' || hub.printing).map((item) => {
                        const mark = badge(item.page)
                        return (
                            <React.Fragment key={item.page}>
                                {item.section && <div className='section'>{collapsed ? '·' : item.section}</div>}
                                <a
                                    href={hrefOf(item.page)}
                                    onClick={(e) => {
                                        setOpen(false)
                                        // the section one is in: back to its start; the web console keeps its shell
                                        if (item.page === page && page !== 'console' && !e.metaKey && !e.ctrlKey && !e.shiftKey) {
                                            e.preventDefault()
                                            goSectionHome(page)
                                        }
                                    }}
                                    className={page === item.page ? 'active' : ''}
                                    aria-current={page === item.page ? 'page' : undefined}
                                    title={item.label}
                                >
                                    <span className='icon'>
                                        <Icon
                                            name={item.icon}
                                            size={18}
                                        />
                                    </span>
                                    <span className='grow label'>{item.label}</span>
                                    {mark && (
                                        <Badge
                                            count
                                            tone={mark.kind}
                                            title={mark.title}
                                        >
                                            {mark.count}
                                        </Badge>
                                    )}
                                </a>
                            </React.Fragment>
                        )
                    })}
                </nav>
                <div className='foot'>
                    <div className='foot-row'>
                        {/* the dot is the connection, the words are the version: they give way only when something is wrong */}
                        <a
                            className={`live${live}`}
                            href={REPOSITORY}
                            target='_blank'
                            rel='noreferrer'
                            title={`${liveText} · uConsole Hub ${VERSION}: open the project on GitHub`}
                            aria-label={`${liveText}. uConsole Hub ${VERSION} on GitHub`}
                        >
                            <span className='label'>{live ? liveText : `v${VERSION}`}</span>
                        </a>
                        <span className='foot-actions'>
                            <ScreenControl
                                ctl={controls}
                                className='foot-btn'
                                size={14}
                            />
                            <SoundControl
                                ctl={controls}
                                className='foot-btn'
                                size={14}
                            />
                            {document.fullscreenEnabled && (
                                <Button
                                    variant='ghost'
                                    className='foot-btn'
                                    title={fullscreen.on ? 'Exit full screen (Esc)' : 'Full screen'}
                                    aria-label={fullscreen.on ? 'Exit full screen' : 'Full screen'}
                                    onClick={fullscreen.toggle}
                                >
                                    <Icon
                                        name={fullscreen.on ? 'exitFullscreen' : 'fullscreen'}
                                        size={14}
                                    />
                                </Button>
                            )}
                            <Button
                                variant='ghost'
                                className='foot-btn'
                                title={theme === 'dark' ? 'Light theme' : 'Dark theme'}
                                aria-label={theme === 'dark' ? 'Switch to the light theme' : 'Switch to the dark theme'}
                                onClick={() => toggleTheme()}
                            >
                                <Icon
                                    name={theme === 'dark' ? 'sun' : 'moon'}
                                    size={14}
                                />
                            </Button>
                            {!hub.local && (
                                <Button
                                    variant='ghost'
                                    className='foot-btn'
                                    title='Sign out'
                                    aria-label='Sign out'
                                    onClick={hub.signOut}
                                >
                                    <Icon
                                        name='logout'
                                        size={14}
                                    />
                                </Button>
                            )}
                        </span>
                    </div>
                    <div className='label foot-line'>{system ? `${system.hostname} · up ${formatDuration(system.uptime)}` : ''}</div>
                    <a
                        href={hrefOf('power')}
                        className='label foot-line quiet'
                    >
                        {batteryText && `Battery ${batteryText}`}
                    </a>
                </div>
                <Button
                    variant='ghost'
                    className='collapse desktop-only'
                    onClick={() => setCollapsed((v) => !v)}
                    title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
                    aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
                >
                    <Icon
                        name={collapsed ? 'expand' : 'collapse'}
                        size={14}
                    />
                    <span className='label'>Collapse</span>
                </Button>
            </aside>
            <main className='main'>
                {(firstAlert || hub.offline || battery?.warning) && (
                    <div className='banners'>
                        {firstAlert && (
                            <a
                                href={hrefOf('noaa')}
                                className='banner red'
                            >
                                <Icon
                                    name='warning'
                                    size={16}
                                />
                                <strong>{hub.alerts!.active.length === 1 ? firstAlert.name : `${hub.alerts!.active.length} active alerts`}</strong>
                                <span>{firstAlert.areas.map((a) => a.label).join(', ')}</span>
                            </a>
                        )}
                        {battery?.warning && (
                            <a
                                href={hrefOf('power')}
                                className='banner amber'
                            >
                                <Icon
                                    name='battery'
                                    size={16}
                                />
                                <strong>Low battery: {battery.percent}%</strong>
                                <span>Plug in the charger. The device turns off at {battery.shutdownPercent}%.</span>
                            </a>
                        )}
                        {hub.offline && (
                            <div className='banner gray'>
                                <Icon
                                    name='alert'
                                    size={16}
                                />
                                <strong>The device is not responding</strong>
                                <span>The figures on screen are the last ones received. Retrying…</span>
                            </div>
                        )}
                    </div>
                )}
                {children}
            </main>
        </div>
    )
}
