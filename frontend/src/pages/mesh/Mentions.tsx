/**
 * "@" in the message line of a channel: a list of the nodes that wrote in it, the one that wrote last first,
 * narrowed by what is typed after the "@". Meshtastic has no field for a mention: it is plain text, "@" and the
 * node's short name, which is what the hub (and the apps) look for in a message.
 */
import React, { useEffect, useRef } from 'react'

import type { MeshNodeRef } from '../../lib/api'
import { timeAgo } from '../../lib/format'

export type Sender = MeshNodeRef & { time: number }

/** how many nodes the list offers at once */
const SHOWN = 20

/** The "@word" the caret stands at the end of (not inside): where its "@" is and what follows it. */
export const mentionAt = (text: string, caret: number): { start: number; query: string } | null => {
    if (/^\S/.test(text.slice(caret))) {
        return null
    }
    const found = /(?:^|\s)@([^\s@]*)$/.exec(text.slice(0, caret))
    return found ? { start: caret - found[1].length - 1, query: found[1] } : null
}

/** What goes into the message for a node. */
export const mentionText = (node: MeshNodeRef) => `@${node.short?.trim() || node.name}`

const startsWith = (node: MeshNodeRef, q: string) => [node.short ?? '', node.name].some((n) => n.toLowerCase().startsWith(q))

/** Enter names this node without it being chosen: a name that only holds the word may not be what was meant. */
export const isObvious = (node: MeshNodeRef, query: string) => startsWith(node, query.toLowerCase())

/** The nodes a query leaves: a name that starts with it first, then one that holds it; the order of the list otherwise. */
export const matchSenders = (senders: Sender[], query: string): Sender[] => {
    const q = query.toLowerCase()
    if (!q) {
        return senders.slice(0, SHOWN)
    }
    const rank = (s: Sender) => (startsWith(s, q) ? 0 : [s.short ?? '', s.name].some((n) => n.toLowerCase().includes(q)) ? 1 : 2)
    return senders
        .map((s) => ({ s, r: rank(s) }))
        .filter((x) => x.r < 2)
        .sort((a, b) => a.r - b.r)
        .map((x) => x.s)
        .slice(0, SHOWN)
}

export const mentionOptionId = (listId: string, index: number) => `${listId}-${index}`

/** The list over the message line. The keys stay with the line: it tells which row is `active` (-1: none). */
export const MentionList: React.FC<{
    id: string
    senders: Sender[]
    active: number
    onActive: (index: number) => void
    onPick: (sender: Sender) => void
}> = ({ id, senders, active, onActive, onPick }) => {
    const list = useRef<HTMLDivElement>(null)
    useEffect(() => {
        list.current?.children[active]?.scrollIntoView({ block: 'nearest' })
    }, [active])
    return (
        <div
            ref={list}
            id={id}
            className='mention-pop'
            role='listbox'
            aria-label='Nodes that wrote in this chat'
            // the line keeps the focus, whatever part of the list is pressed
            onMouseDown={(e) => e.preventDefault()}
        >
            {senders.map((s, index) => (
                <div
                    key={s.id}
                    id={mentionOptionId(id, index)}
                    className={`mention-option${index === active ? ' active' : ''}`}
                    role='option'
                    aria-selected={index === active}
                    onMouseMove={() => index !== active && onActive(index)}
                    onClick={() => onPick(s)}
                >
                    <span className='ellipsis grow'>
                        {s.name}
                        {s.short && s.short !== s.name && <span className='dim'> · {s.short}</span>}
                    </span>
                    <span className='dim small'>{timeAgo(s.time)}</span>
                </div>
            ))}
        </div>
    )
}
