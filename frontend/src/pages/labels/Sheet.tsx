import React, { useEffect, useRef, useState } from 'react'

import { Icon } from '../../components/Icon'
import type { Label, LabelBlock, LabelColumns } from '../../lib/api'

import { pluginOf } from './blocks'
import { DrawnElement } from './DrawnElement'
import { INSET, PAPER } from './model'
import type { SheetProps } from './plugin'
import { COLUMN_GAP, columnWidths, type Path, samePath, type Side } from './tree'

interface Props {
    label: Label
    picked: Path | null
    typeOver: boolean
    /** what the empty sheet says */
    hint: string
    onPick: (path: Path | null) => void
    /** the plus of an empty column was pressed: the list of blocks opens at it, for that column */
    onAdd: (path: Path, at: HTMLElement) => void
    onPatch: (path: Path, patch: Partial<LabelBlock>) => void
    onRemove: (path: Path) => void
    /** the block `from` of the label goes to the place `to` of it */
    onMove: (from: number, to: number) => void
}

const SIDES: Side[] = ['left', 'right']

/**
 * The desk and the sheet on it: 384 px of paper, each element in its place. An element is picked by a press,
 * removed by its cross or Delete, moved by the handle at its left. What an element looks like is its plugin's;
 * columns are laid out here, with the elements of each column inside.
 */
export const Sheet: React.FC<Props> = ({ label, picked, typeOver, hint, onPick, onAdd, onPatch, onRemove, onMove }) => {
    const desk = useRef<HTMLDivElement>(null)

    // the paper is shown dot for dot; on a screen narrower than it, the whole sheet is made smaller
    const [scale, setScale] = useState(1)
    useEffect(() => {
        const element = desk.current
        if (!element) {
            return
        }
        const fit = () => setScale(Math.min(1, (element.clientWidth - 24) / PAPER))
        fit()
        const watch = new ResizeObserver(fit)
        watch.observe(element)
        return () => watch.disconnect()
    }, [])

    // a face that has just come from the hub changes how wide the text is: the sheet is laid out again
    const [, setFaces] = useState(0)
    useEffect(() => {
        const again = () => setFaces((n) => n + 1)
        document.fonts.addEventListener('loadingdone', again)
        return () => document.fonts.removeEventListener('loadingdone', again)
    }, [])

    // a block of the label dragged by its handle to another place: `to` is the gap it would land in (0: on top)
    const [drag, setDrag] = useState<{ from: number; to: number }>()
    const dragStart = (e: React.PointerEvent<HTMLElement>, from: number) => {
        e.preventDefault()
        e.currentTarget.setPointerCapture(e.pointerId)
        onPick({ at: from })
        setDrag({ from, to: from })
    }
    const dragMove = (e: React.PointerEvent<HTMLElement>) => {
        if (!drag) {
            return
        }
        // the gap above the first block whose middle is under the pointer; under them all, the last gap
        const rows = [...(desk.current?.querySelectorAll('.label-sheet > .label-el') ?? [])].map((row) => row.getBoundingClientRect())
        const over = rows.findIndex((row) => e.clientY < row.top + row.height / 2)
        const to = over < 0 ? rows.length : over
        if (to !== drag.to) {
            setDrag({ from: drag.from, to })
        }
        // near an edge of the desk the sheet scrolls under the pointer
        const box = desk.current?.getBoundingClientRect()
        if (box && desk.current) {
            desk.current.scrollTop += e.clientY < box.top + 40 ? -14 : e.clientY > box.bottom - 40 ? 14 : 0
        }
    }
    const dragEnd = (drop: boolean) => {
        if (!drag) {
            return
        }
        setDrag(undefined)
        // the gaps next to the block itself leave it where it is
        const at = drag.to > drag.from ? drag.to - 1 : drag.to
        if (drop && at !== drag.from) {
            onMove(drag.from, at)
        }
    }
    const dropAt = drag && drag.to !== drag.from && drag.to !== drag.from + 1 ? drag.to : undefined

    const inset = INSET[label.frame]
    const last = label.blocks.length - 1

    /** The two columns side by side, as wide as the printer makes them; an empty one is a place to put a block. */
    const cells = (block: LabelColumns, at: number, room: number) => {
        const widths = columnWidths(room, block.split)
        return (
            <div
                className={`label-columns ${block.valign}`}
                style={{ gap: COLUMN_GAP }}
            >
                {SIDES.map((side, i) => {
                    const here = picked?.at === at && picked.side === side && picked.in === undefined
                    return (
                        <div
                            key={side}
                            className={`label-column${here ? ' here' : ''}`}
                            style={{ width: widths[i] }}
                        >
                            {block[side].map((inner, index) => element(inner, { at, side, in: index }, widths[i]))}
                            {block[side].length === 0 && (
                                <button
                                    type='button'
                                    className='label-column-empty'
                                    aria-label={`The ${side} column, empty: blocks go here`}
                                    aria-haspopup='menu'
                                    title='Put a block into this column'
                                    onMouseDown={(e) => e.stopPropagation()}
                                    onFocus={(e) => e.stopPropagation()}
                                    onClick={(e) => onAdd({ at, side }, e.currentTarget)}
                                >
                                    <Icon
                                        name='add'
                                        size={14}
                                    />
                                </button>
                            )}
                        </div>
                    )
                })}
            </div>
        )
    }

    const element = (block: LabelBlock, path: Path, room: number) => {
        const plugin = pluginOf(block.type)
        // the kind of the block and of its plugin are one: tied here for the compiler
        const Drawn = plugin.Sheet as React.FC<SheetProps<LabelBlock>> | undefined
        const top = path.side === undefined
        const index = top ? path.at : (path.in ?? 0)
        const isPicked = samePath(picked, path)
        const pick = () => !samePath(picked, path) && onPick(path)
        const classes = [
            'label-el',
            isPicked && 'picked',
            plugin.container && 'holds',
            top && drag?.from === index && 'dragged',
            top && dropAt === index && 'drop-before',
            top && dropAt === last + 1 && index === last && 'drop-after'
        ]
        return (
            <div
                // elements have no id of their own: the place on the sheet is the key
                key={index}
                className={classes.filter(Boolean).join(' ')}
                tabIndex={plugin.typed ? undefined : 0}
                aria-label={plugin.typed ? undefined : `${plugin.label}, element ${index + 1}`}
                // what happens inside columns stays there: a press on their block does not pick the columns
                onMouseDown={(e) => {
                    e.stopPropagation()
                    pick()
                }}
                onFocus={(e) => {
                    e.stopPropagation()
                    pick()
                }}
                onKeyDown={(e) => {
                    if (!plugin.typed && e.target === e.currentTarget && (e.key === 'Delete' || e.key === 'Backspace')) {
                        e.preventDefault()
                        // the picked element, not the one the keys are in: after a move by the bar they differ
                        onRemove(picked ?? path)
                    }
                }}
            >
                {block.type === 'columns' ? (
                    cells(block, path.at, room)
                ) : Drawn ? (
                    <Drawn
                        block={block}
                        room={room}
                        picked={isPicked}
                        typeOver={typeOver}
                        onPick={pick}
                        onChange={(patch) => onPatch(path, patch)}
                        onRemove={() => onRemove(path)}
                    />
                ) : (
                    <DrawnElement
                        block={block}
                        room={room}
                    />
                )}
                {/* the handle a block is dragged by to another place of the label (a wide screen: a phone has the arrows
                    of the bar, which also take a block into columns and out of them) */}
                {top && (
                    <span
                        className='label-el-grip'
                        role='button'
                        aria-label='Drag to move the element'
                        title='Drag to move'
                        onMouseDown={(e) => e.stopPropagation()}
                        onPointerDown={(e) => dragStart(e, index)}
                        onPointerMove={dragMove}
                        onPointerUp={() => dragEnd(true)}
                        onPointerCancel={() => dragEnd(false)}
                    >
                        <Icon
                            name='grip'
                            size={16}
                        />
                    </span>
                )}
                {isPicked && (
                    <button
                        type='button'
                        className='label-el-remove'
                        aria-label='Remove the element'
                        title='Remove'
                        onMouseDown={(e) => {
                            e.preventDefault()
                            e.stopPropagation()
                        }}
                        onClick={() => onRemove(path)}
                    >
                        <Icon
                            name='close'
                            size={12}
                        />
                    </button>
                )}
            </div>
        )
    }

    return (
        <div
            ref={desk}
            className='label-desk'
            // a press on the desk next to the sheet lets the element go
            onMouseDown={(e) => e.target === e.currentTarget && onPick(null)}
        >
            <div
                className={`label-sheet frame-${label.frame}`}
                style={{ width: PAPER, padding: `${label.frame === 'none' ? 4 : inset + 2}px ${inset}px`, zoom: scale < 1 ? scale : undefined }}
            >
                {last < 0 && <span className='label-sheet-empty'>{hint}</span>}
                {label.blocks.map((block, index) => element(block, { at: index }, PAPER - 2 * inset))}
            </div>
        </div>
    )
}
