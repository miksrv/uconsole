/** The one emoji picker: a popover with a search, the last used ones, then all of them. */
import React, { useEffect, useRef, useState } from 'react'

import { type Emoji, EMOJI, emojiUsed, recentEmoji, searchEmoji } from '../lib/emoji'
import { Icon } from './Icon'
import { Popover } from './Popover'
import { Empty } from './ui'

/** cells in a row, as in `.emoji-grid` */
const COLUMNS = 9

const Grid: React.FC<{ emoji: Emoji[]; onPick: (char: string) => void; children?: React.ReactNode }> = ({ emoji, onPick, children }) => (
    <div className='emoji-grid'>
        {emoji.map(({ char, name }) => (
            <button
                key={char}
                type='button'
                title={name}
                aria-label={name}
                onClick={() => onPick(char)}
            >
                {char}
            </button>
        ))}
        {children}
    </div>
)

const Full: React.FC<{ onPick: (char: string) => void }> = ({ onPick }) => {
    const [query, setQuery] = useState('')
    // read once: the row does not move while the picker is open
    const [recent] = useState(() => recentEmoji(COLUMNS))
    const search = useRef<HTMLInputElement>(null)
    useEffect(() => {
        // on a touch screen the focus would open the keyboard over the emoji.
        // A frame later: until it is placed the popover is hidden and takes no focus
        if (!window.matchMedia('(hover: hover)').matches) return
        const frame = requestAnimationFrame(() => search.current?.focus({ preventScroll: true }))
        return () => cancelAnimationFrame(frame)
    }, [])
    const found = query.trim() ? searchEmoji(query) : undefined
    return (
        <>
            <input
                ref={search}
                type='search'
                placeholder='Search'
                aria-label='Search emoji'
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                        e.preventDefault()
                        if (found?.length) onPick(found[0].char)
                    }
                }}
            />
            <div className='emoji-list'>
                {!found ? (
                    <>
                        <Grid
                            emoji={recent}
                            onPick={onPick}
                        />
                        <hr />
                        <Grid
                            emoji={EMOJI}
                            onPick={onPick}
                        />
                    </>
                ) : found.length ? (
                    <Grid
                        emoji={found}
                        onPick={onPick}
                    />
                ) : (
                    <Empty inline>No such emoji</Empty>
                )}
            </div>
        </>
    )
}

export const EmojiPicker: React.FC<{
    anchor: HTMLElement
    label: string
    /** opens as one row of the last used ones, with an arrow to the full picker */
    short?: boolean
    /** the picker closes itself after a choice */
    onPick: (char: string) => void
    onClose: () => void
}> = ({ anchor, label, short = false, onPick, onClose }) => {
    const [full, setFull] = useState(!short)
    const [recent] = useState(() => recentEmoji(COLUMNS - 1))
    const pick = (char: string) => {
        emojiUsed(char)
        onClose()
        onPick(char)
    }
    return (
        <Popover
            anchor={anchor}
            className='emoji-pop'
            label={label}
            onClose={onClose}
        >
            {full ? (
                <Full onPick={pick} />
            ) : (
                <Grid
                    emoji={recent}
                    onPick={pick}
                >
                    <button
                        type='button'
                        className='emoji-more'
                        title='All emoji'
                        aria-label='All emoji'
                        aria-expanded={false}
                        onClick={() => setFull(true)}
                    >
                        <Icon name='dropdown' />
                    </button>
                </Grid>
            )}
        </Popover>
    )
}
