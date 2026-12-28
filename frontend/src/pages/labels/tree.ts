import type { LabelBlock, LabelColumns, LabelLeaf } from '../../lib/api'

export type Side = 'left' | 'right'

/**
 * A place on the sheet: the block `at` of the label; inside columns the block `in` of their `side`; with a `side`
 * and no `in`, the column itself (an empty one is picked so that a block can be put into it).
 */
export interface Path {
    at: number
    side?: Side
    in?: number
}

/** What the hub keeps of a label and of a column (MAX_BLOCKS, MAX_CELL of hub/labels.py): the rest it drops. */
export const MAX_BLOCKS = 40
export const MAX_CELL = 12

/** The gap between two columns, dots (GAP of hub/print_label.py). */
export const COLUMN_GAP = 8

/** How wide the two columns are in `room` dots (column_widths of hub/print_label.py). */
export const columnWidths = (room: number, split: number): [number, number] => {
    // a half goes up, on the hub too
    const left = Math.floor(((room - COLUMN_GAP) * split) / 100 + 0.5)
    return [left, room - COLUMN_GAP - left]
}

export const samePath = (a: Path | null, b: Path | null): boolean => (a && b ? a.at === b.at && a.side === b.side && a.in === b.in : a === b)

const isColumns = (block: LabelBlock | undefined): block is LabelColumns => block?.type === 'columns'

/** The columns a path is in or at, if any. */
export const columnsAt = (blocks: LabelBlock[], path: Path | null): LabelColumns | undefined => {
    const block = path ? blocks[path.at] : undefined
    return isColumns(block) ? block : undefined
}

/** The block a path names; nothing for a column picked as such. */
export const blockAt = (blocks: LabelBlock[], path: Path | null): LabelBlock | undefined => {
    if (!path) {
        return undefined
    }
    if (path.side === undefined) {
        return blocks[path.at]
    }
    return path.in === undefined ? undefined : columnsAt(blocks, path)?.[path.side][path.in]
}

/** Every block that is drawn by itself, those inside columns too, in the order of the paper. */
export const leaves = (blocks: LabelBlock[]): LabelLeaf[] => blocks.flatMap((block) => (isColumns(block) ? [...block.left, ...block.right] : [block]))

const withTop = (blocks: LabelBlock[], at: number, change: (block: LabelBlock) => LabelBlock): LabelBlock[] =>
    blocks.map((block, i) => (i === at ? change(block) : block))

const withCell = (blocks: LabelBlock[], at: number, side: Side, change: (cell: LabelLeaf[]) => LabelLeaf[]): LabelBlock[] =>
    withTop(blocks, at, (block) => (isColumns(block) ? { ...block, [side]: change(block[side]) } : block))

export const patchAt = (blocks: LabelBlock[], path: Path, change: Partial<LabelBlock>): LabelBlock[] =>
    path.side === undefined
        ? withTop(blocks, path.at, (block) => ({ ...block, ...change }) as LabelBlock)
        : withCell(blocks, path.at, path.side, (cell) => cell.map((block, i) => (i === path.in ? ({ ...block, ...change } as LabelLeaf) : block)))

type Moved = [LabelBlock[], Path | null]

const put = <T>(list: T[], at: number, one: T): T[] => [...list.slice(0, at), one, ...list.slice(at)]
const drop = <T>(list: T[], at: number): T[] => list.filter((_, i) => i !== at)

/** Without the block of a path. What is picked then: the block before it, as Backspace goes up a document. */
export const removeAt = (blocks: LabelBlock[], path: Path): Moved => {
    const { at, side } = path
    if (side === undefined) {
        const next = drop(blocks, at)
        return [next, next.length ? { at: Math.max(0, at - 1) } : null]
    }
    if (path.in === undefined) {
        return [blocks, path]
    }
    const index = path.in
    return [withCell(blocks, at, side, (cell) => drop(cell, index)), index > 0 ? { at, side, in: index - 1 } : { at, side }]
}

/**
 * A new block goes under the picked one, into a picked column at its end, and to the end of the label when nothing
 * is picked. Columns do not go into columns: they land under the ones the pick is in. Nothing: the place is full.
 */
export const insertAt = (blocks: LabelBlock[], path: Path | null, block: LabelBlock): Moved | undefined => {
    const inside = columnsAt(blocks, path)
    if (path && path.side !== undefined && inside && !isColumns(block)) {
        const { at, side } = path
        const index = path.in === undefined ? inside[side].length : path.in + 1
        return inside[side].length >= MAX_CELL ? undefined : [withCell(blocks, at, side, (cell) => put(cell, index, block)), { at, side, in: index }]
    }
    const to = path ? path.at + 1 : blocks.length
    return blocks.length >= MAX_BLOCKS ? undefined : [put(blocks, to, block), { at: to }]
}

/**
 * One step up or down the paper. A block walks through columns on its way: down into the left one, from its end
 * into the right one, from that one's end out under the columns; up the same way back. Nothing: it cannot go.
 */
export const moveBy = (blocks: LabelBlock[], path: Path, by: -1 | 1): Moved | undefined => {
    const { at, side } = path
    const block = blockAt(blocks, path)
    if (!block) {
        return undefined
    }
    if (side === undefined) {
        const to = at + by
        const next = blocks[to]
        if (!next) {
            return undefined
        }
        const without = drop(blocks, at)
        if (isColumns(next) && !isColumns(block)) {
            // into the columns next to it: at the top of the left one, or at the end of the right one
            const columns = by > 0 ? at : to
            const into: Side = by > 0 ? 'left' : 'right'
            const index = by > 0 ? 0 : next.right.length
            return next[into].length >= MAX_CELL ? undefined : [withCell(without, columns, into, (cell) => put(cell, index, block)), { at: columns, side: into, in: index }]
        }
        return [put(without, to, block), { at: to }]
    }
    const columns = columnsAt(blocks, path)
    const index = path.in
    if (!columns || index === undefined || isColumns(block)) {
        return undefined
    }
    const cell = columns[side]
    const to = index + by
    if (to >= 0 && to < cell.length) {
        return [withCell(blocks, at, side, (now) => put(drop(now, index), to, block)), { at, side, in: to }]
    }
    const taken = withCell(blocks, at, side, (now) => drop(now, index))
    const other: Side | undefined = by > 0 && side === 'left' ? 'right' : by < 0 && side === 'right' ? 'left' : undefined
    if (other) {
        const end = by > 0 ? 0 : columns[other].length
        return columns[other].length >= MAX_CELL ? undefined : [withCell(taken, at, other, (now) => put(now, end, block)), { at, side: other, in: end }]
    }
    // out of the columns: above them, or under them
    const out = by > 0 ? at + 1 : at
    return blocks.length >= MAX_BLOCKS ? undefined : [put(taken, out, block), { at: out }]
}

/** A block of the label itself goes to another place of it (dragged there). */
export const moveTop = (blocks: LabelBlock[], from: number, to: number): LabelBlock[] => put(drop(blocks, from), to, blocks[from])
