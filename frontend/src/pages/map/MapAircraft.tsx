/**
 * Aircraft on the general map, drawn like on the ADS-B map (shape by category, colour by altitude).
 * Loaded on demand: only when ADS-B runs, the layer is on and something is heard.
 */
import React, { useMemo } from 'react'

import type { MapLive } from '../../lib/api'
import { type MapPlane, PlanesLayer, usePlaneMotion } from '../../map/adsbLayers'
import { aircraftName } from '../adsb/util'

const MapAircraft: React.FC<{ aircraft: MapLive['aircraft'] }> = ({ aircraft }) => {
    const planes = useMemo<MapPlane[]>(
        () =>
            aircraft.map((a) => ({
                hex: a.hex,
                lat: a.lat,
                lon: a.lon,
                alt: typeof a.alt === 'number' ? a.alt : null,
                ground: Boolean(a.ground),
                heading: a.track,
                gs: a.speed ?? null,
                posAt: a.posAt ?? null,
                category: a.category ?? null,
                // callsign and flight level, as on a radar screen
                label: aircraftName(a),
                sub: a.ground ? 'gnd' : typeof a.alt === 'number' ? `${Math.round(a.alt / 100)}` : undefined,
                emergency: Boolean(a.emergency)
            })),
        [aircraft]
    )
    const motion = usePlaneMotion(planes)
    return (
        <PlanesLayer
            planes={planes}
            motion={motion}
        />
    )
}

export default MapAircraft
