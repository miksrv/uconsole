import type { Label, LabelBlock } from '../../lib/api'

export type BlockType = LabelBlock['type']
export type BlockOf<T extends BlockType> = Extract<LabelBlock, { type: T }>
export type TextBlock = BlockOf<'text'>
export type ListBlock = BlockOf<'list'>
export type ImageBlock = BlockOf<'image'>
export type QrBlock = BlockOf<'qr'>
export type MapBlock = BlockOf<'map'>
export type LineBlock = BlockOf<'line'>
export type SpaceBlock = BlockOf<'space'>

/** 8 dots of the printer make a millimetre of paper. */
export const DOTS_A_MM = 8
/** dots across the paper, shown one to one */
export const PAPER = 384
/** how far the content stands from the edge, by the frame (INSET of hub/print_label.py) */
export const INSET: Record<Label['frame'], number> = { none: 3, thin: 14, bold: 18, double: 20, round: 18, dashed: 14 }

export const FRAMES: Array<{ value: Label['frame']; label: string }> = [
    { value: 'none', label: 'No frame' },
    { value: 'thin', label: 'Thin' },
    { value: 'bold', label: 'Thick' },
    { value: 'double', label: 'Double' },
    { value: 'round', label: 'Rounded' },
    { value: 'dashed', label: 'Cut line' }
]

export const DENSITY: Array<{ value: Label['density']; label: string }> = [
    { value: 'light', label: 'Light' },
    { value: 'medium', label: 'Medium' },
    { value: 'dark', label: 'Dark' }
]

export const EMPTY: Label = { name: '', frame: 'none', density: 'medium', blocks: [] }

/** What of a label is its content: "changed" compares this with what was saved. */
export const body = (label: Label): string => JSON.stringify({ frame: label.frame, density: label.density, blocks: label.blocks })
