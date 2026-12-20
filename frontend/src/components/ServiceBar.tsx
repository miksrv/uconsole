import React, { type ReactNode } from 'react'

import { type ServiceInfo } from '../lib/api'
import { useHub } from '../lib/hub'
import { type IconName } from './Icon'
import { Button, Notice } from './ui'

/**
 * What starting the service `id` takes from the others that use the one SDR dongle, in words:
 * "It takes the SDR dongle: ADS-B will stop, NOAA will pause until you stop Sensors."
 */
export const useDongleCost = (id: string, name: string, idle: string): string => {
    const others = (useHub().services ?? []).filter((s) => s.id !== id && s.uses.includes('rtlsdr') && s.state === 'running')
    const stops = others.filter((s) => !s.fallback).map((s) => s.name)
    const pauses = others.filter((s) => s.fallback).map((s) => s.name)
    if (!stops.length && !pauses.length) {
        return idle
    }
    const parts = [stops.length ? `${stops.join(', ')} will stop` : '', pauses.length ? `${pauses.join(', ')} will pause until you stop ${name}` : '']
    return `It takes the SDR dongle: ${parts.filter(Boolean).join(', ')}.`
}

/**
 * The strip of a section whose SDR dongle does not work (`service.problem`, from the Health check). It takes
 * the place of every other strip of the page: with a dead dongle "off, Start" and "listening" both mislead.
 * A running service keeps its Stop here.
 */
export const DongleProblemBar: React.FC<{ service: ServiceInfo; onStop?: () => void }> = ({ service, onStop }) => {
    const hub = useHub()
    return (
        <Notice
            bar
            tone='error'
            title='The SDR dongle does not work: nothing is received'
            action={
                service.state !== 'stopped' && (
                    <Button
                        icon='stop'
                        busy={hub.busy?.id === service.id}
                        onClick={onStop ?? (() => void hub.control(service, 'stop'))}
                    >
                        Stop
                    </Button>
                )
            }
        >
            {service.problem}. A reboot is not enough.
        </Notice>
    )
}

/**
 * The strip under the head bar of a section whose service does not run: why, and the one button
 * that starts it. A desktop app that holds the dongle (`blockedBy`) leaves nothing to start.
 */
export const ServiceOffBar: React.FC<{
    service: ServiceInfo
    /** "Sensors is off: not listening" */
    off: string
    /** what the start gives and costs */
    children: ReactNode
    /** what to do while a desktop app holds the dongle */
    blocked: string
    start: string
    icon?: IconName
}> = ({ service, off, children, blocked, start, icon = 'play' }) => {
    const hub = useHub()
    const failed = service.state === 'failed'
    return (
        <Notice
            bar
            tone={failed ? 'error' : 'info'}
            title={service.blockedBy ? `The SDR dongle is in use by ${service.blockedBy}` : failed ? `${service.name} failed` : off}
            action={
                !service.blockedBy && (
                    <Button
                        variant='start'
                        icon={icon}
                        busy={hub.busy?.id === service.id || service.state === 'starting'}
                        onClick={() => void hub.control(service, 'start')}
                    >
                        {start}
                    </Button>
                )
            }
        >
            {service.blockedBy ? blocked : children}
        </Notice>
    )
}
