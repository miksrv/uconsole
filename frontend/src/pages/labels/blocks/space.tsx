import React from 'react'

import { Range } from '../controls'
import { DOTS_A_MM, type SpaceBlock } from '../model'
import type { BlockPlugin, ControlsProps, SheetProps } from '../plugin'

export const space = (mm = 2): SpaceBlock => ({ type: 'space', height: mm * DOTS_A_MM })

/** White paper: nothing for the hub to draw. */
const SpaceElement: React.FC<SheetProps<SpaceBlock>> = ({ block }) => <div style={{ height: block.height }} />

// a slider, as the other heights of a label are set (a map, the indent of a list)
const SpaceControls: React.FC<ControlsProps<SpaceBlock>> = ({ block, onChange }) => (
    <Range
        name='Height'
        value={Math.round(block.height / DOTS_A_MM)}
        min={1}
        max={50}
        step={1}
        unit=' mm'
        onChange={(mm) => onChange({ height: mm * DOTS_A_MM })}
    />
)

export const spacePlugin: BlockPlugin<'space'> = {
    type: 'space',
    shape: space(),
    label: 'Space',
    icon: 'fit',
    inserts: [{ key: 'space', label: 'Space', icon: 'fit', make: () => space() }],
    Sheet: SpaceElement,
    Controls: SpaceControls
}
