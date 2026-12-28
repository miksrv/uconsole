import React from 'react'

import type { LineBlock } from '../model'
import type { BlockPlugin, ControlsProps } from '../plugin'

export const line = (style: LineBlock['style'] = 'solid'): LineBlock => ({ type: 'line', style })

const LINES: Array<{ value: LineBlock['style']; label: string }> = [
    { value: 'solid', label: 'Thin' },
    { value: 'bold', label: 'Thick' },
    { value: 'double', label: 'Double' },
    { value: 'dashed', label: 'Dashes' },
    { value: 'dotted', label: 'Dots' }
]

const LineControls: React.FC<ControlsProps<LineBlock>> = ({ block, onChange }) => (
    <>
        <select
            aria-label='Kind of line'
            value={block.style}
            onChange={(e) => onChange({ style: e.target.value as LineBlock['style'] })}
        >
            {LINES.map((one) => (
                <option
                    key={one.value}
                    value={one.value}
                >
                    {one.label}
                </option>
            ))}
        </select>
    </>
)

export const linePlugin: BlockPlugin<'line'> = {
    type: 'line',
    shape: line(),
    label: 'Line',
    icon: 'minus',
    inserts: [{ key: 'line', label: 'Line', icon: 'minus', make: () => line() }],
    waitHeight: () => 14,
    Controls: LineControls
}
