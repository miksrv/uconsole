import React from 'react'

import { Range } from '../controls'
import { DOTS_A_MM, type ListBlock } from '../model'
import type { BarProps, BlockPlugin, ControlsProps } from '../plugin'

import { TextBar } from './text'

export const list = (text = '', patch: Partial<ListBlock> = {}): ListBlock => ({
    type: 'list',
    text,
    style: 'disc',
    indent: 0,
    size: 20,
    bold: false,
    italic: false,
    underline: false,
    font: 'sans',
    ...patch
})

/** the mark before every item (LIST_STYLES of hub/labels.py) */
const STYLES: Array<{ value: ListBlock['style']; mark: string; name: string }> = [
    { value: 'disc', mark: '●', name: 'Discs' },
    { value: 'square', mark: '■', name: 'Squares' },
    { value: 'dash', mark: '—', name: 'Dashes' },
    { value: 'check', mark: '☐', name: 'Boxes to tick' },
    { value: 'number', mark: '1.', name: 'Numbers' }
]

/** The items are typed here, one a line: on the sheet the list is the printer's own dots. Its face and size are the bar's. */
const ListControls: React.FC<ControlsProps<ListBlock>> = ({ block, onChange }) => (
    <>
        <textarea
            rows={Math.min(12, Math.max(4, block.text.split('\n').length + 1))}
            value={block.text}
            maxLength={2000}
            autoFocus={!block.text}
            aria-label='The items of the list, one a line'
            placeholder='One item a line'
            onChange={(e) => onChange({ text: e.target.value })}
        />
        {/* the mark, then what it is called: a list, as the marks are many and their names say more than a row of signs */}
        <select
            aria-label='The mark before every item'
            title='The mark before every item'
            value={block.style}
            onChange={(e) => onChange({ style: e.target.value as ListBlock['style'] })}
        >
            {STYLES.map((style) => (
                <option
                    key={style.value}
                    value={style.value}
                >
                    {`${style.mark}\u2003${style.name}`}
                </option>
            ))}
        </select>
        <Range
            name='Indent'
            value={Math.round(block.indent / DOTS_A_MM)}
            min={0}
            max={12}
            step={1}
            unit=' mm'
            onChange={(mm) => onChange({ indent: mm * DOTS_A_MM })}
        />
    </>
)

export const listPlugin: BlockPlugin<'list'> = {
    type: 'list',
    shape: list(),
    label: 'List',
    icon: 'list',
    inserts: [
        { key: 'list', label: 'List', icon: 'list', make: () => list() },
        { key: 'todo', label: 'Things to do', icon: 'checklist', make: () => list('', { style: 'check' }) }
    ],
    // a line of an item at its size, and the air between items
    waitHeight: (block) => Math.max(1, block.text.split('\n').filter((item) => item.trim()).length) * Math.round(block.size * 1.5),
    Controls: ListControls,
    // the tools of a text, the very same ones: the bar shows them once
    Bar: TextBar as React.FC<BarProps<ListBlock>>,
    words: (block) => block.text
}
