import React from 'react'

import { hazardText, MoreOnMap } from '../../components/HazardBanner'
import { Badge, type BadgeTone, Card, Empty } from '../../components/ui'
import type { Alert, HazardKind, HazardLevel, HazardNear, HazardStatus, ServiceInfo } from '../../lib/api'
import { useHub } from '../../lib/hub'
import { hrefOf } from '../../lib/route'

const SHOWN = 3

const SOURCE: Record<HazardKind, string> = { alert: 'NWS', radio: 'Radio', quake: 'USGS', fire: 'Fire' }
const TONE: Record<HazardLevel, BadgeTone> = { alert: 'red', warning: 'amber', notice: 'blue' }
const RADIO_LEVEL: Record<Alert['level'], HazardLevel> = { warning: 'alert', watch: 'warning', statement: 'notice', test: 'notice' }

interface Row {
    id: string
    source: string
    level: HazardLevel
    title: string
    text: string
    link: string
}

/**
 * Everything in effect near the device, one list: what hub/hazards.py works out as near (internet alerts,
 * earthquakes, wildfires and the weather radio's alerts for this county, the same alert once), then the
 * radio's other active alerts (other counties it heard). The banner over the Overview shows only the grave
 * ones; this card shows them all.
 */
const rowsOf = (near: HazardNear[], radio: Alert[]): Row[] => {
    const rows: Row[] = near.map((item) => ({
        id: item.id,
        source: SOURCE[item.kind],
        level: item.level,
        title: item.title,
        text: hazardText(item),
        link: item.link
    }))
    const ids = new Set(rows.map((r) => r.id))
    const titles = new Set(rows.map((r) => r.title))
    for (const a of radio) {
        if (ids.has(`r-${a.id}`) || titles.has(a.name)) {
            continue
        }
        rows.push({
            id: `r-${a.id}`,
            source: SOURCE.radio,
            level: RADIO_LEVEL[a.level],
            title: a.name,
            text: a.areas.map((x) => x.label).join(', '),
            link: `#/map/hazard/r-${a.id}`
        })
    }
    return rows
}

/**
 * The radio's state from its service, not from `alerts.watching`: that one follows the watcher's file (gone
 * 8 s after a stop, polled every 10 s), the service list changes the moment Start or Stop answers.
 */
type Radio = 'on' | 'starting' | 'paused' | 'off'

const radioOf = (noaa: ServiceInfo | undefined): Radio => {
    if (!noaa || noaa.disabled) {
        return 'off'
    }
    switch (noaa.state) {
        case 'running':
        case 'partial':
            return 'on'
        case 'starting':
            return 'starting'
        case 'stopped':
            return 'paused'
        default:
            return 'off'
    }
}

const radioLine = (radio: Radio, frequency: number | undefined): string =>
    radio === 'on'
        ? frequency
            ? `Radio ${frequency.toFixed(3)} MHz`
            : 'Radio on'
        : radio === 'starting'
          ? 'Radio starting'
          : radio === 'paused'
            ? 'Radio paused (dongle busy)'
            : 'Radio off'

const internetLine = (hazards: HazardStatus | undefined): string => {
    if (!hazards) {
        return ''
    }
    switch (hazards.reason) {
        case null:
            return 'Internet on'
        case 'off':
            return 'Internet off'
        case 'offline':
            return 'No internet'
        case 'no-position':
            return 'Internet: no position'
        case 'outside':
            return 'Internet: outside the US'
        default:
            return 'Internet starting'
    }
}

export const AlertsCard: React.FC = () => {
    const hub = useHub()
    const noaa = hub.services?.find((x) => x.id === 'noaa')
    const rows = rowsOf(hub.hazards?.near ?? [], hub.alerts?.active ?? [])
    const grave = rows.filter((r) => r.level !== 'notice').length
    const radio = radioOf(noaa)
    const watching = radio === 'on' || radio === 'starting'
    const online = hub.hazards?.reason === null
    return (
        <Card
            title='Alerts'
            icon='noaa'
            color='red'
            aside={
                rows.length ? (
                    <Badge tone={grave ? 'red' : 'blue'}>{rows.length} in effect</Badge>
                ) : watching || online ? (
                    <span className='live'>Watching</span>
                ) : (
                    <span className='live idle'>Off</span>
                )
            }
            foot={
                <>
                    <span>{[radioLine(radio, hub.alerts?.frequency), internetLine(hub.hazards)].filter(Boolean).join(' · ')}</span>
                    <span className='card-foot-links'>
                        <a href={hrefOf('noaa')}>NOAA</a>
                        <a href='#/map'>Map</a>
                    </span>
                </>
            }
        >
            {rows.length ? (
                <>
                    {rows.slice(0, SHOWN).map((r) => (
                        <a
                            key={r.id}
                            className='last-message hazard-row'
                            href={r.link}
                        >
                            <span className='hazard-row-head'>
                                <Badge tone={TONE[r.level]}>{r.source}</Badge>
                                <strong className='ellipsis'>{r.title}</strong>
                            </span>
                            {r.text && <span className='dim small ellipsis'>{r.text}</span>}
                        </a>
                    ))}
                    <MoreOnMap count={rows.length - SHOWN} />
                </>
            ) : (
                <Empty inline>
                    {watching || online ? 'Nothing in effect here.' : 'Not watching. Start NOAA or turn on Hazards from the internet in Settings.'}
                </Empty>
            )}
        </Card>
    )
}
