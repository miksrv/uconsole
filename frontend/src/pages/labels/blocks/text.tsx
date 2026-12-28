import React, { useEffect, useLayoutEffect, useRef } from 'react'

import { api } from '../../../lib/api'

import { Tool } from '../controls'
import type { ListBlock, TextBlock } from '../model'
import type { BarProps, BlockPlugin, SheetProps } from '../plugin'

const SIZES = [12, 14, 16, 20, 26, 36, 48, 64, 96]

export const text = (value: string, patch: Partial<TextBlock> = {}): TextBlock => ({
    type: 'text',
    text: value,
    size: 20,
    bold: false,
    italic: false,
    underline: false,
    invert: false,
    align: 'center',
    font: 'sans',
    ...patch
})

/** Today, as it is written here: a label that says when it was made. */
export const today = (): string => new Date().toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' })

// The faces the print service draws with, asked from the hub once each: typed text then breaks into lines on the
// page as it will on paper. Without them (an old browser, a lost request) the browser's own faces stand in.
const asked = new Set<string>()
const loadFace = (font: TextBlock['font'], bold: boolean): void => {
    const key = `${font}${bold ? '-bold' : ''}`
    if (asked.has(key) || typeof FontFace === 'undefined') {
        return
    }
    asked.add(key)
    new FontFace(`Label ${font}`, `url(${api.labels.fontUrl(key)})`, { weight: bold ? '700' : '400' })
        .load()
        .then((face) => document.fonts.add(face))
        .catch(() => asked.delete(key))
}
const FALLBACK: Record<TextBlock['font'], string> = { sans: 'Verdana, sans-serif', serif: 'Georgia, serif', mono: 'monospace' }
const family = (font: TextBlock['font']): string => `'Label ${font}', ${FALLBACK[font]}`

/** The line step the print service gives a size (DejaVu: ascent and descent are 1.164 of it, and a gap). */
const lineStep = (size: number): number => Math.round(size * 1.164) + Math.max(2, Math.floor(size / 8))

let ruler: CanvasRenderingContext2D | null = null
/** "Fill the width": the largest size at which the longest line still fits, as the print service finds it. */
const fitSize = (block: TextBlock, room: number): number => {
    ruler ??= document.createElement('canvas').getContext('2d')
    if (!block.text.trim() || !ruler) {
        return 36
    }
    ruler.font = `${block.bold ? 700 : 400} 100px ${family(block.font)}`
    const context = ruler
    const widest = Math.max(...block.text.split('\n').map((line) => context.measureText(line).width))
    return widest ? Math.min(160, Math.max(10, Math.floor((100 * room) / widest))) : 36
}

/** A text of the label, typed in its place on the sheet, in the face and size it is printed in. */
const TextElement: React.FC<SheetProps<TextBlock>> = ({ block, room, picked, typeOver, onPick, onChange, onRemove }) => {
    const area = useRef<HTMLTextAreaElement>(null)
    const pad = block.invert ? 8 : 0
    const size = block.size === 'fit' ? fitSize(block, room - 2 * pad) : block.size
    const step = lineStep(size)
    useEffect(() => loadFace(block.font, block.bold), [block.font, block.bold])
    // as tall as its text
    useLayoutEffect(() => {
        const element = area.current
        if (element) {
            element.style.height = '0'
            // two dots more than its lines, as the printer makes it
            element.style.height = `${Math.max(step + 2 * pad, element.scrollHeight) + 2}px`
        }
    })
    // picked from outside (a new element, a beginning): the cursor goes into it
    useEffect(() => {
        const element = area.current
        if (picked && element && document.activeElement !== element) {
            element.focus({ preventScroll: true })
            if (typeOver) {
                element.select() // the words of a beginning are there to be typed over
            }
        }
    }, [picked])
    return (
        <textarea
            ref={area}
            className={`label-typing${block.invert ? ' invert' : ''}`}
            rows={1}
            value={block.text}
            maxLength={2000}
            placeholder='Type here'
            aria-label='Text'
            spellCheck={false}
            style={{
                padding: pad,
                fontSize: size,
                lineHeight: `${step}px`,
                fontWeight: block.bold ? 700 : 400,
                fontStyle: block.italic ? 'italic' : undefined,
                textDecoration: block.underline ? 'underline' : undefined,
                fontFamily: family(block.font),
                textAlign: block.align
            }}
            onFocus={onPick}
            onChange={(e) => onChange({ text: e.target.value })}
            onKeyDown={(e) => {
                // Backspace in a text with nothing in it takes the element away, as it takes an empty line in a document
                if (e.key === 'Backspace' && block.text === '') {
                    e.preventDefault()
                    onRemove()
                }
            }}
        />
    )
}

/**
 * The look of the picked text: face, size, bold and the like. A text has no settings beyond these. A list is set
 * in the same faces and takes the same tools (but "fit": a list has a size).
 */
export const TextBar: React.FC<BarProps<TextBlock | ListBlock>> = ({ block, onChange }) => (
    <>
        <select
            className='filter label-bar-face'
            aria-label='Face'
            disabled={!block}
            value={block?.font ?? 'sans'}
            onChange={(e) => onChange({ font: e.target.value as TextBlock['font'] })}
        >
            <option value='sans'>Sans</option>
            <option value='serif'>Serif</option>
            <option value='mono'>Typewriter</option>
        </select>
        <select
            className='filter label-bar-size'
            aria-label='Size'
            disabled={!block}
            value={String(block?.size ?? 20)}
            onChange={(e) => onChange({ size: e.target.value === 'fit' ? 'fit' : Number(e.target.value) })}
        >
            {block?.type !== 'list' && <option value='fit'>Fit</option>}
            {/* a size the list does not have (a label made elsewhere) still shows */}
            {(typeof block?.size === 'number' && !SIZES.includes(block.size) ? [...SIZES, block.size].sort((a, b) => a - b) : SIZES).map((one) => (
                <option
                    key={one}
                    value={one}
                >
                    {one}
                </option>
            ))}
        </select>
        <span className='label-bar-group'>
            <Tool
                icon='bold'
                label='Bold'
                on={block?.bold}
                disabled={!block}
                onClick={() => onChange({ bold: !block?.bold })}
            />
            <Tool
                icon='italic'
                label='Italic'
                on={block?.italic}
                disabled={!block}
                onClick={() => onChange({ italic: !block?.italic })}
            />
            <Tool
                icon='underline'
                label='Underlined'
                on={block?.underline}
                disabled={!block}
                onClick={() => onChange({ underline: !block?.underline })}
            />
        </span>
    </>
)

export const textPlugin: BlockPlugin<'text'> = {
    type: 'text',
    shape: text(''),
    label: 'Text',
    icon: 'text',
    inserts: [
        { key: 'text', label: 'Text', icon: 'text', make: () => text('') },
        { key: 'date', label: "Today's date", icon: 'date', make: () => text(today(), { size: 16 }) }
    ],
    typed: true,
    Sheet: TextElement,
    Bar: TextBar as React.FC<BarProps<TextBlock>>,
    words: (block) => block.text
}
