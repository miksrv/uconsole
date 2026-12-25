import { useSyncExternalStore } from 'react'

/** Whether a media query holds now. For what must not be mounted at all; what only looks different is for the stylesheet. */
export const useMedia = (query: string): boolean =>
    useSyncExternalStore(
        (changed) => {
            const media = window.matchMedia(query)
            media.addEventListener('change', changed)
            return () => media.removeEventListener('change', changed)
        },
        () => window.matchMedia(query).matches
    )
