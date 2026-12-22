import React from 'react'

import type { SensorKind } from '../../lib/api'
import { SENSOR_COLORS } from '../../map/colors'
import { kindLabel } from './fields'

/** The type of a sensor: its map colour as a dot, and the word (a colour never stands alone). */
export const KindChip: React.FC<{ kind: SensorKind }> = ({ kind }) => (
    <span className='kind-chip'>
        <i
            className='dot'
            style={{ background: SENSOR_COLORS[kind] }}
        />
        {kindLabel(kind)}
    </span>
)
