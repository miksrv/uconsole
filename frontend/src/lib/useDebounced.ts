import { useEffect, useState } from 'react'

/** `value` once it stood still for `ms`: a search box asks the hub when the typing pauses, not on every key. */
export const useDebounced = <T>(value: T, ms = 300): T => {
    const [settled, setSettled] = useState(value)
    useEffect(() => {
        const timer = window.setTimeout(() => setSettled(value), ms)
        return () => window.clearTimeout(timer)
    }, [value, ms])
    return settled
}
