import React from 'react'

import type { GpsSatellite } from '../../lib/api'
import { satName, sortSatellites, SYSTEMS, systemOf } from './gnss'

const R = 100 // the horizon; the zenith is the centre

/** Where a satellite is drawn: elevation 90° in the centre, 0° on the ring, north up. */
const place = (el: number, az: number) => {
    const r = (R * (90 - Math.max(0, Math.min(90, el)))) / 90
    const a = (az * Math.PI) / 180
    return { x: r * Math.sin(a), y: -r * Math.cos(a) }
}

/** The sky over the receiver: every satellite in view by elevation and azimuth. Filled: used in the fix. */
export const SkyView: React.FC<{ satellites: GpsSatellite[] }> = ({ satellites }) => {
    const shown = sortSatellites(satellites).filter((s) => s.el !== undefined && s.az !== undefined)
    return (
        <svg
            className='sky-view'
            viewBox='-118 -118 236 236'
            role='img'
            aria-label={`${shown.length} satellites in view`}
        >
            {[0, 30, 60].map((el) => (
                <circle
                    key={el}
                    className='sky-ring'
                    r={(R * (90 - el)) / 90}
                />
            ))}
            <line
                className='sky-ring'
                x1={-R}
                x2={R}
                y1={0}
                y2={0}
            />
            <line
                className='sky-ring'
                x1={0}
                x2={0}
                y1={-R}
                y2={R}
            />
            {[30, 60].map((el) => (
                <text
                    key={el}
                    className='sky-tick'
                    x={(R * (90 - el)) / 90 + 2}
                    y={-3}
                >
                    {el}°
                </text>
            ))}
            {(
                [
                    ['N', 0, -R - 8],
                    ['E', R + 8, 0],
                    ['S', 0, R + 8],
                    ['W', -R - 8, 0]
                ] as const
            ).map(([label, x, y]) => (
                <text
                    key={label}
                    className='sky-compass'
                    x={x}
                    y={y}
                >
                    {label}
                </text>
            ))}
            {shown.map((sat) => {
                const { x, y } = place(sat.el!, sat.az!)
                const system = systemOf(sat)
                const heard = (sat.ss ?? 0) > 0
                return (
                    <g
                        key={`${sat.gnssid}-${sat.PRN}`}
                        className={`sky-sat${heard ? '' : ' unheard'}`}
                    >
                        <title>
                            {`${system.name} ${sat.svid ?? sat.PRN}: elevation ${sat.el}°, azimuth ${sat.az}°, signal ${sat.ss ?? 0} dB-Hz${sat.used ? ', used in the fix' : ''}`}
                        </title>
                        <circle
                            cx={x}
                            cy={y}
                            r={5}
                            style={{ stroke: system.color, fill: sat.used ? system.color : 'var(--surface)' }}
                        />
                        <text
                            className='sky-label'
                            x={x}
                            y={y - 8}
                        >
                            {satName(sat)}
                        </text>
                    </g>
                )
            })}
        </svg>
    )
}

/** The systems seen now, with their colour, and what filled / hollow / faded mean. */
export const SkyLegend: React.FC<{ satellites: GpsSatellite[] }> = ({ satellites }) => {
    const present = Object.entries(SYSTEMS).filter(([id]) => satellites.some((s) => (s.gnssid ?? -1) === Number(id)))
    return (
        <div className='sky-legend'>
            {present.map(([id, system]) => (
                <span key={id}>
                    <i
                        className='sky-dot'
                        style={{ background: system.color }}
                    />
                    {system.name} ({system.letter})
                </span>
            ))}
            <span className='dim'>filled: used in the fix · hollow: not used · faded: no signal</span>
        </div>
    )
}

/** Signal strength of each satellite in view (dB-Hz), as bars in the systems' colours. */
export const Signals: React.FC<{ satellites: GpsSatellite[] }> = ({ satellites }) => {
    const sats = sortSatellites(satellites)
    if (!sats.length) {
        return null
    }
    return (
        <div
            className='snr-bars'
            role='img'
            aria-label='Signal strength per satellite'
        >
            {sats.map((sat) => {
                const ss = sat.ss ?? 0
                const system = systemOf(sat)
                return (
                    <div
                        key={`${sat.gnssid}-${sat.PRN}`}
                        className={`snr-bar${sat.used ? ' used' : ''}`}
                        title={`${system.name} ${sat.svid ?? sat.PRN}: ${ss} dB-Hz${sat.used ? ', used in the fix' : ''}`}
                    >
                        <span className='snr-value'>{ss > 0 ? Math.round(ss) : ''}</span>
                        <span className='snr-track'>
                            <span
                                className='snr-fill'
                                style={{ height: `${Math.min(100, (ss / 50) * 100)}%`, background: system.color }}
                            />
                        </span>
                        <span className='snr-name'>{satName(sat)}</span>
                    </div>
                )
            })}
        </div>
    )
}
