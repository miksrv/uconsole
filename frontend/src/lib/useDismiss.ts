import { useEffect, useRef } from 'react'

/**
 * A floating box (menu, popover) closes on Escape or a press anywhere outside it. `inside`: the elements
 * a press does not close it from (the box, its button). Listens only while `open`; `close` may be a new
 * function on every render.
 */
export const useDismiss = (open: boolean, inside: () => (Element | null | undefined)[], close: () => void) => {
    const latest = useRef({ inside, close })
    latest.current = { inside, close }
    useEffect(() => {
        if (!open) {
            return
        }
        const away = (e: PointerEvent) => !latest.current.inside().some((el) => el?.contains(e.target as Node)) && latest.current.close()
        const key = (e: KeyboardEvent) => e.key === 'Escape' && latest.current.close()
        document.addEventListener('pointerdown', away)
        document.addEventListener('keydown', key)
        return () => {
            document.removeEventListener('pointerdown', away)
            document.removeEventListener('keydown', key)
        }
    }, [open])
}
