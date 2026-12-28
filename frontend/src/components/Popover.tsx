/** A small floating box next to a button: closes on Escape or a click elsewhere. */
import React, { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

import { useDismiss } from '../lib/useDismiss'

/** A popover next to its button, inside the window: below a button in the top half, above one in the bottom half. */
export const Popover: React.FC<{
    anchor: HTMLElement
    label: string
    /** its look: `ctl-pop` (a slider row), `info-pop` (a small card of facts) */
    className: string
    /** `end`: its right edge under the button's (a menu at the right of a head), `start`: its left edge; centred by default */
    align?: 'center' | 'end' | 'start'
    onClose: () => void
    children: React.ReactNode
}> = ({ anchor, label, className, align = 'center', onClose, children }) => {
    const box = useRef<HTMLDivElement>(null)
    const [place, setPlace] = useState<React.CSSProperties>({ visibility: 'hidden' })
    useLayoutEffect(() => {
        const put = () => {
            const a = anchor.getBoundingClientRect()
            const width = box.current?.offsetWidth ?? 240
            const height = box.current?.offsetHeight ?? 60
            const wanted = align === 'end' ? a.right - width : align === 'start' ? a.left : a.left + a.width / 2 - width / 2
            const left = Math.max(8, Math.min(wanted, window.innerWidth - width - 8))
            const beside = a.top + a.height / 2 < window.innerHeight / 2 ? a.bottom + 6 : a.top - height - 6
            // a low window (a phone with its keyboard open): over the button rather than cut off
            const top = Math.max(8, Math.min(beside, window.innerHeight - height - 8))
            // a scroll fires this many times a second: the same place draws nothing
            setPlace((was) => (was.left === left && was.top === top ? was : { left, top }))
        }
        put()
        // placed again when its content grows (an answer arrived) or the page under it scrolls
        const sized = new ResizeObserver(put)
        if (box.current) sized.observe(box.current)
        window.addEventListener('resize', put)
        window.addEventListener('scroll', put, true)
        return () => {
            sized.disconnect()
            window.removeEventListener('resize', put)
            window.removeEventListener('scroll', put, true)
        }
    }, [anchor, align])
    // from the keyboard: into the box, and back to its button when it closes
    const placed = place.visibility === undefined
    useLayoutEffect(() => {
        const element = box.current
        if (!placed || !element) {
            return
        }
        const from = document.activeElement
        if (from instanceof HTMLElement && anchor.contains(from)) {
            element.querySelector<HTMLElement>('button, input, select, a[href]')?.focus({ preventScroll: true })
        }
        return () => {
            if (from instanceof HTMLElement && element.contains(document.activeElement)) {
                from.focus({ preventScroll: true })
            }
        }
    }, [placed, anchor])
    useDismiss(true, () => [box.current, anchor], onClose)
    // on the page body: a box inside a faded or clipped parent (a chat bubble) would take its look
    return createPortal(
        <div
            ref={box}
            className={className}
            role='dialog'
            aria-label={label}
            style={place}
        >
            {children}
        </div>,
        document.body
    )
}
