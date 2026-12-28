import React from 'react'

import { Icon, type IconName } from '../../../components/Icon'
import { Tabs } from '../../../components/ui'
import type { LabelColumns, LabelLeaf } from '../../../lib/api'

import type { BlockPlugin, ControlsProps } from '../plugin'

export const columns = (split: LabelColumns['split'] = 50, left: LabelLeaf[] = [], right: LabelLeaf[] = [], valign: LabelColumns['valign'] = 'top'): LabelColumns => ({
    type: 'columns',
    split,
    valign,
    left,
    right
})

/** the left column's share and the right one's (COLUMN_SPLITS of hub/labels.py) */
const SPLITS: Array<{ value: string; label: string }> = [
    { value: '25', label: '25/75' },
    { value: '33', label: '33/67' },
    { value: '50', label: '50/50' },
    { value: '67', label: '67/33' },
    { value: '75', label: '75/25' }
]

// where the shorter column stands against the taller one: the three icons of a text editor
const stand = (value: LabelColumns['valign'], icon: IconName, title: string) => ({
    value,
    title,
    label: (
        <Icon
            name={icon}
            size={16}
        />
    )
})
const VALIGN = [
    stand('top', 'alignTop', 'The shorter column at the top'),
    stand('middle', 'alignMiddle', 'The shorter column in the middle'),
    stand('bottom', 'alignBottom', 'The shorter column at the bottom')
]

const ColumnsControls: React.FC<ControlsProps<LabelColumns>> = ({ block, onChange }) => (
    <>
        <Tabs
            label='How the width is shared by the two columns'
            items={SPLITS}
            value={String(block.split)}
            onChange={(split) => onChange({ split: Number(split) as LabelColumns['split'] })}
        />
        <Tabs
            label='Where the shorter column stands'
            items={VALIGN}
            value={block.valign}
            onChange={(valign) => onChange({ valign })}
        />
    </>
)

export const columnsPlugin: BlockPlugin<'columns'> = {
    type: 'columns',
    shape: columns(),
    label: 'Columns',
    icon: 'columns',
    inserts: [{ key: 'columns', label: 'Columns', icon: 'columns', make: () => columns() }],
    container: true,
    Controls: ColumnsControls
}
