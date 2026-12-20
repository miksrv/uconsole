/**
 * Help next to a thing: a small "?" button that opens a card saying what it means.
 * Use it instead of a long `title` tooltip or a hint line (DESIGN.md, Components).
 */
import React, { useRef, useState } from 'react'

import { Icon } from './Icon'
import { Popover } from './Popover'

export const HelpButton: React.FC<{
    /** the card's heading, also its accessible name */
    title: string
    /** what the button opens, read by a screen reader; the heading by default */
    label?: string
    /** the tooltip of the button; the heading by default */
    hint?: string
    children: React.ReactNode
}> = ({ title, label, hint, children }) => {
    const button = useRef<HTMLButtonElement>(null)
    const [open, setOpen] = useState(false)
    return (
        <>
            <button
                ref={button}
                type='button'
                className='plain-btn help-btn'
                title={hint ?? title}
                aria-label={label ?? title}
                aria-expanded={open}
                onClick={() => setOpen(!open)}
            >
                <Icon
                    name='help'
                    size={13}
                />
            </button>
            {open && button.current && (
                <Popover
                    anchor={button.current}
                    className='info-pop'
                    label={title}
                    onClose={() => setOpen(false)}
                >
                    <h4>{title}</h4>
                    {children}
                </Popover>
            )}
        </>
    )
}
