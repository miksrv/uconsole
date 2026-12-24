/**
 * Weather balloons on the general map: only the sondes in the air, each a mark with its serial and height.
 * Their paths, the landing forecast and old flights are on the Sondes page's own map.
 */
import React, { useMemo } from 'react'

import type { MapLive } from '../../lib/api'
import { type MapSonde, SondesLayer } from '../../map/sondeLayers'
import { formatHeight } from '../sondes/util'

const MapSondes: React.FC<{ sondes: MapLive['sondes'] }> = ({ sondes }) => {
    const marks = useMemo<MapSonde[]>(
        () => sondes.map((s) => ({ id: s.id, lat: s.lat, lon: s.lon, label: `${s.serial}\n${formatHeight(s.alt)}`, falling: s.phase === 'descent' })),
        [sondes]
    )
    return <SondesLayer sondes={marks} />
}

export default MapSondes
