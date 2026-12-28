import React, { useEffect, useState } from 'react'

import { Icon } from '../../components/Icon'
import { api, type LabelBlock, type LabelPlace } from '../../lib/api'
import { useDebounced } from '../../lib/useDebounced'

import { pluginOf } from './blocks'
import { PAPER } from './model'

// what the hub drew of an element, by the element in words: picking, moving or typing elsewhere asks nothing again
const drawnElements = new Map<string, { url: string; place: LabelPlace; type: string }>()
const KEPT_ELEMENTS = 60

/**
 * An element the browser does not draw itself (a picture, a QR code, a map, a line), as the hub draws it: the very
 * dots of the printer, asked for this element alone.
 */
export const DrawnElement: React.FC<{ block: LabelBlock; room: number }> = ({ block, room }) => {
    const plugin = pluginOf(block.type)
    // drawn as wide as its place (the sheet inside a frame, a column): the very dots the printer puts there
    const now = `${room}:${JSON.stringify(block)}`
    const key = useDebounced(now, 150)
    const [last, setLast] = useState(() => drawnElements.get(now))
    useEffect(() => {
        const have = drawnElements.get(key)
        if (have) {
            // used again: the last to be forgotten
            drawnElements.delete(key)
            drawnElements.set(key, have)
            setLast(have)
            return
        }
        const abort = new AbortController()
        api.labels
            .preview({ name: '', frame: 'none', density: 'medium', blocks: [JSON.parse(key.slice(key.indexOf(':') + 1)) as LabelBlock] }, abort.signal, parseInt(key))
            .then(({ picture, layout }) => {
                const place = layout[0]
                if (!place) {
                    return
                }
                const entry = { url: URL.createObjectURL(picture), place, type: block.type }
                drawnElements.set(key, entry)
                if (drawnElements.size > KEPT_ELEMENTS) {
                    const [oldest, old] = drawnElements.entries().next().value as [string, { url: string }]
                    drawnElements.delete(oldest)
                    URL.revokeObjectURL(old.url)
                }
                setLast(entry)
            })
            .catch(() => undefined) // the window of printing says what is wrong
        return () => abort.abort()
    }, [key])
    // an element moved to this place of the sheet shows at once when it was drawn before; while a changed one is
    // drawn, the picture of before stays
    // (not the picture of another kind of element: a place on the sheet is not an element)
    const shown = drawnElements.get(now) ?? (last?.type === block.type ? last : undefined)
    if (!shown) {
        return (
            <div
                className='label-el-wait'
                style={{ height: plugin.waitHeight?.(block) ?? 120 }}
            >
                <Icon
                    name={plugin.icon}
                    size={18}
                />
            </div>
        )
    }
    return (
        <div
            className='label-el-drawn'
            style={{ height: shown.place.h }}
        >
            <img
                src={shown.url}
                alt={plugin.label}
                draggable={false}
                style={{ width: PAPER, marginLeft: -shown.place.x, marginTop: -shown.place.y }}
            />
        </div>
    )
}
