import React from 'react'

import { Icon } from '../../components/Icon'
import { Button, Tabs } from '../../components/ui'
import type { Label, LabelBlock, LabelColumns } from '../../lib/api'

import { pluginOf } from './blocks'
import { DENSITY, FRAMES } from './model'
import type { BlockContext, ControlsProps } from './plugin'

export const MAX_COPIES = 10

interface Props {
    label: Label
    name: string
    /** "not saved", "saved" or "new" */
    state: string
    copies: number
    /** the picked block, the columns it is in (or that are picked themselves), and its place on the sheet in words */
    block?: LabelBlock
    columns?: LabelColumns
    place: string
    context: BlockContext
    onLabel: (patch: Partial<Label>) => void
    onCopies: (copies: number) => void
    onPatch: (patch: Partial<LabelBlock>) => void
    onColumns: (patch: Partial<LabelColumns>) => void
    onPrint: () => void
}

/** The panel next to the sheet: the label as a whole, then the settings of the picked block, when its kind has any. */
export const Panel: React.FC<Props> = ({ label, name, state, copies, block, columns, place, context, onLabel, onCopies, onPatch, onColumns, onPrint }) => {
    // the picked block, then the columns around it: how they share the width is at hand whatever is picked in them
    const parts: Array<{ block: LabelBlock; onChange: (patch: Partial<LabelBlock>) => void }> = [
        ...(block ? [{ block, onChange: onPatch }] : []),
        ...(columns ? [{ block: columns as LabelBlock, onChange: onColumns as (patch: Partial<LabelBlock>) => void }] : [])
    ]
    return (
        <aside className='labels-panel'>
            <section className='labels-panel-part'>
                <div className='card-head'>
                    <span className='row label-name'>{name}</span>
                    <span className='card-aside dim small'>{state}</span>
                </div>
                <div className='label-print'>
                    <label className='field'>
                        <span className='field-label'>Frame</span>
                        <select
                            value={label.frame}
                            onChange={(e) => onLabel({ frame: e.target.value as Label['frame'] })}
                        >
                            {FRAMES.map((frame) => (
                                <option
                                    key={frame.value}
                                    value={frame.value}
                                >
                                    {frame.label}
                                </option>
                            ))}
                        </select>
                    </label>
                    <div className='field'>
                        <span className='field-label'>How dark</span>
                        <Tabs
                            label='How dark the label is printed'
                            items={DENSITY}
                            value={label.density}
                            onChange={(density) => onLabel({ density })}
                        />
                    </div>
                    <div className='field'>
                        <span className='field-label'>Copies</span>
                        <div className='label-copies'>
                            <Button
                                size='sm'
                                icon='minus'
                                aria-label='One copy less'
                                disabled={copies <= 1}
                                onClick={() => onCopies(copies - 1)}
                            />
                            <span aria-live='polite'>{copies}</span>
                            <Button
                                size='sm'
                                icon='add'
                                aria-label='One copy more'
                                disabled={copies >= MAX_COPIES}
                                onClick={() => onCopies(copies + 1)}
                            />
                        </div>
                    </div>
                    <Button
                        variant='primary'
                        icon='printer'
                        disabled={label.blocks.length === 0}
                        onClick={onPrint}
                    >
                        Print
                    </Button>
                </div>
            </section>
            {parts.map(({ block, onChange }) => {
                const plugin = pluginOf(block.type)
                // the kind of the block and of its plugin are one: tied here for the compiler
                const Controls = plugin.Controls as React.FC<ControlsProps<LabelBlock>> | undefined
                return !Controls ? null : (
                <section
                    key={block.type === 'columns' ? 'columns' : 'block'}
                    className='labels-panel-part'
                >
                    <div className='card-head'>
                        <span className='row'>
                            <Icon
                                name={plugin.icon}
                                size={16}
                            />
                            {plugin.label}
                        </span>
                    </div>
                    <div className='label-block-body'>
                        <Controls
                            // another element starts its controls anew
                            key={`${place}-${block.type}`}
                            block={block}
                            context={context}
                            onChange={onChange}
                        />
                    </div>
                </section>
                )
            })}
        </aside>
    )
}
