import React from 'react'

import type { ServiceInfo, ServiceState as State } from '../lib/api'
import type { IconName, TileColor } from './Icon'
import { Badge, type BadgeTone } from './ui'

/**
 * The icon and tile colour of each part of the hub, in one place: the sidebar, the service lists
 * and the journal all show the same thing the same way.
 */
export const SECTIONS = {
    mesh: { icon: 'mesh', color: 'green' },
    noaa: { icon: 'noaa', color: 'red' },
    adsb: { icon: 'aircraft', color: 'sky' },
    // weather alerts, earthquakes and wildfires from the internet (no page of their own: the map and the Overview)
    hazards: { icon: 'hazard', color: 'red' },
    sensors: { icon: 'sensors', color: 'purple' },
    sondes: { icon: 'sonde', color: 'blue' },
    sdr: { icon: 'radio', color: 'rose' },
    ai: { icon: 'ai', color: 'gold' },
    console: { icon: 'console', color: 'gray' },
    power: { icon: 'battery', color: 'purple' },
    // the GPS and the track look like their cards on the Overview
    gps: { icon: 'location', color: 'amber' },
    track: { icon: 'track', color: 'teal' },
    services: { icon: 'services', color: 'gray' },
    system: { icon: 'shutdown', color: 'gray' }
} satisfies Record<string, { icon: IconName; color: TileColor }>

export type SectionKey = keyof typeof SECTIONS

// service ids (services.toml) that are not the name of their section
const SERVICE_SECTION: Record<string, SectionKey> = { meshtastic: 'mesh', ollama: 'ai' }

/** The same tile for a service wherever it is listed. */
export const serviceTile = (id: string): { icon: IconName; color: TileColor } => {
    const key = SERVICE_SECTION[id] ?? id
    return key in SECTIONS ? SECTIONS[key as SectionKey] : SECTIONS.services
}

const STATE: Record<State, { label: string; tone: BadgeTone; pulse?: boolean }> = {
    running: { label: 'Running', tone: 'green' },
    stopped: { label: 'Stopped', tone: 'gray' },
    starting: { label: 'Starting', tone: 'blue', pulse: true },
    stopping: { label: 'Stopping', tone: 'blue', pulse: true },
    partial: { label: 'Partly running', tone: 'amber' },
    failed: { label: 'Failed', tone: 'red' }
}

/** The state of a service as a badge, in the same words everywhere. */
export const ServiceState: React.FC<{ service: ServiceInfo }> = ({ service }) => {
    if (service.state === 'stopped' && service.blockedBy) {
        return <Badge tone='amber'>In use by {service.blockedBy}</Badge>
    }
    // a fallback service that was started by hand but gave its hardware away for now
    if (service.state === 'stopped' && service.fallback && !service.disabled) {
        return <Badge tone='amber'>Paused</Badge>
    }
    const state = STATE[service.state]
    return (
        <Badge
            tone={state.tone}
            pulse={state.pulse}
        >
            {state.label}
        </Badge>
    )
}
