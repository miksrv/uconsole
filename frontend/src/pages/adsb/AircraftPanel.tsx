import React from 'react'

import { Badge, Button } from '../../components/ui'
import type { AdsbAircraft, AdsbPhoto, AdsbRoute } from '../../lib/api'
import { CoordsInline } from '../map/Popups'
import { AircraftPhoto, RouteLine } from './online'
import {
    altColor,
    aircraftName,
    CATEGORIES,
    EMERGENCY_SQUAWK,
    flag,
    formatAlt,
    formatDir,
    formatDist,
    formatRssi,
    formatSpeed,
    formatVrate,
    rssiTone,
    SOURCES,
    type Units
} from './util'

const Figure: React.FC<{ label: string; children: React.ReactNode; title?: string }> = ({ label, children, title }) => (
    <div
        className='ac-figure'
        title={title}
    >
        <span className='ac-figure-label'>{label}</span>
        <span className='ac-figure-value'>{children}</span>
    </div>
)

/** The aircraft picked on the map: who it is, where it flies, and its live figures. */
export const AircraftPanel: React.FC<{
    aircraft: AdsbAircraft
    units: Units
    photo: AdsbPhoto | null
    route: AdsbRoute | null
    following: boolean
    onFollow: () => void
    onDetails: () => void
}> = ({ aircraft: a, units, photo, route, following, onFollow, onDetails }) => {
    const emergency = a.emergency
    const vr = a.vrate ?? 0
    const climb = Math.abs(vr) < 250 ? '' : vr > 0 ? '↗ ' : '↘ '
    return (
        <div className='ac-panel'>
            <div className='ac-title'>
                <i
                    className='dot'
                    style={{ background: altColor(a.alt, a.ground) }}
                />
                <strong className='ac-name'>{aircraftName(a)}</strong>
                {a.flight && a.reg && <span className='dim'>{a.reg}</span>}
                <span className='grow' />
                {a.country && (
                    <span
                        className='ac-flag'
                        title={a.country.name}
                    >
                        {flag(a.country)}
                    </span>
                )}
            </div>
            <div className='ac-badges'>
                {emergency && (
                    <Badge
                        tone='red'
                        pulse
                    >
                        {emergency}
                    </Badge>
                )}
                {a.military && <Badge tone='amber'>military</Badge>}
                {a.source && a.source !== 'adsb_icao' && <Badge plain>{SOURCES[a.source] ?? a.source}</Badge>}
                <Badge plain>{a.hex.toUpperCase()}</Badge>
            </div>
            {(a.type || a.desc) && (
                <div>
                    {a.type && <strong>{a.type}</strong>}
                    {a.desc ? `${a.type ? ' · ' : ''}${a.desc}` : ''}
                </div>
            )}
            {a.owner && <div className='dim ellipsis'>{a.owner}</div>}
            {!a.type && !a.owner && a.category && <div className='dim'>{CATEGORIES[a.category] ?? a.category}</div>}
            <RouteLine route={route} />
            <AircraftPhoto photo={photo} />
            <div className='ac-figures'>
                <Figure label='Altitude'>
                    {climb}
                    {formatAlt(a.alt, units, a.ground)}
                </Figure>
                <Figure label='Vertical'>{formatVrate(a.vrate, units)}</Figure>
                <Figure
                    label='Ground speed'
                    title={a.ias !== null || a.tas !== null ? `IAS ${formatSpeed(a.ias, units)}, TAS ${formatSpeed(a.tas, units)}` : undefined}
                >
                    {formatSpeed(a.gs, units)}
                    {a.mach ? <span className='dim'> · M{a.mach.toFixed(2)}</span> : null}
                </Figure>
                <Figure label='Track'>{formatDir(a.track ?? a.heading)}</Figure>
                <Figure label='Squawk'>
                    <span className={a.squawk && EMERGENCY_SQUAWK[a.squawk] ? 'tone-red' : ''}>{a.squawk ?? '—'}</span>
                </Figure>
                <Figure label='Distance'>
                    {formatDist(a.dist, units)}
                    {a.dir !== null && <span className='dim'> · {formatDir(a.dir)}</span>}
                </Figure>
                <Figure label='Signal'>
                    <span className={`tone-${rssiTone(a.rssi)}`}>{formatRssi(a.rssi)}</span>
                </Figure>
                <Figure label='Messages'>
                    {a.messages.toLocaleString()}
                    <span className='dim'> · {a.seen < 1 ? 'now' : `${Math.round(a.seen)} s ago`}</span>
                </Figure>
                {a.navAlt !== null && <Figure label='Selected altitude'>{formatAlt(a.navAlt, units)}</Figure>}
                {a.navHeading !== null && <Figure label='Selected heading'>{formatDir(a.navHeading)}</Figure>}
                {a.navQnh !== null && <Figure label='Altimeter (QNH)'>{a.navQnh.toFixed(1)} hPa</Figure>}
                {a.wind && (
                    <Figure label='Wind'>
                        {formatDir(a.wind[0])} · {formatSpeed(a.wind[1], units)}
                    </Figure>
                )}
                {a.oat !== null && <Figure label='Outside air'>{a.oat} °C</Figure>}
                {a.altGeom !== null && <Figure label='GPS altitude'>{formatAlt(a.altGeom, units)}</Figure>}
            </div>
            {a.lat !== null && a.lon !== null && (
                <div className='small'>
                    <CoordsInline at={[a.lon, a.lat]} />
                    {a.seenPos !== null && a.seenPos > 5 && <span className='dim'> · position {Math.round(a.seenPos)} s old</span>}
                </div>
            )}
            <div className='popup-actions'>
                <Button
                    icon='locate'
                    aria-pressed={following}
                    variant={following ? 'primary' : undefined}
                    disabled={a.lat === null}
                    onClick={onFollow}
                >
                    {following ? 'Following' : 'Follow'}
                </Button>
                <Button
                    icon='about'
                    onClick={onDetails}
                >
                    History
                </Button>
            </div>
        </div>
    )
}
