import type React from 'react'

import type { IconName } from '../../components/Icon'
import type { LabelBlock } from '../../lib/api'

import type { BlockOf, BlockType } from './model'

/** What the editor gives a block that needs more than its own fields. */
export interface BlockContext {
    /** Ask the user for a picture file and send it to the hub: its id there, or nothing when none was taken. */
    choosePicture: () => Promise<string | undefined>
    /** a picture is on its way to the hub */
    uploading: boolean
}

/** One line of the Block list of the bar: what it puts on the sheet. Nothing: the user gave up (no file chosen). */
export interface BlockInsert {
    key: string
    label: string
    icon: IconName
    make: (context: BlockContext) => LabelBlock | undefined | Promise<LabelBlock | undefined>
}

/** A block as the browser draws it on the sheet (a text is typed in its place). */
export interface SheetProps<B> {
    block: B
    /** dots across the sheet inside the frame */
    room: number
    picked: boolean
    /** picked as the words of a beginning: they are selected, to be typed over */
    typeOver: boolean
    onPick: () => void
    onChange: (patch: Partial<B>) => void
    onRemove: () => void
}

export interface ControlsProps<B> {
    block: B
    onChange: (patch: Partial<B>) => void
    context: BlockContext
}

/** Tools of the bar that belong to one kind of block; `block` is there only while such a block is picked. */
export interface BarProps<B> {
    block?: B
    onChange: (patch: Partial<B>) => void
}

/**
 * A kind of block of a label. The editor knows nothing of the kinds themselves: it lists `inserts` under the Block
 * button, draws the block with `Sheet` (without one the hub draws it, the very dots of the printer), shows
 * `Controls` in the panel and `Bar` in the bar. A new kind is a file in `blocks/` and a line in `blocks/index.ts`;
 * the hub's side of it is `_CLEAN` in `hub/labels.py` and `_DRAW` in `hub/print_label.py`.
 */
export interface BlockPlugin<T extends BlockType = BlockType> {
    type: T
    /** a block of the kind with every field it has: what a kept draft lacks (another version wrote it) is taken from here */
    shape: Extract<LabelBlock, { type: T }>
    label: string
    icon: IconName
    /** the first is the kind itself; more of them are ready-made blocks of it (today's date is a text) */
    inserts: [BlockInsert, ...BlockInsert[]]
    /** it holds other blocks (columns): the sheet lays its cells out itself and draws the blocks in them */
    container?: boolean
    /** the cursor lives inside the block (a text): the element itself takes no focus and no Delete key */
    typed?: boolean
    Sheet?: React.FC<SheetProps<BlockOf<T>>>
    /** how tall the place is kept while the hub draws the block for the first time */
    waitHeight?: (block: BlockOf<T>) => number
    Controls?: React.FC<ControlsProps<BlockOf<T>>>
    Bar?: React.FC<BarProps<BlockOf<T>>>
    /** what "white on black" of the bar is called for this kind, when it has another name (a picture: negative) */
    invertLabel?: string
    /** whether the side buttons of the bar (left, centre, right) mean anything for this block now; always, if left out */
    sided?: (block: BlockOf<T>) => boolean
    /** the words a label without a name is called by, when this block has any */
    words?: (block: BlockOf<T>) => string
}
