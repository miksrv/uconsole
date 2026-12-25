import React from 'react'

import type { HazardNear } from '../lib/api'
import { messageTime, timeAgo } from '../lib/format'
import { useHub } from '../lib/hub'
import { usePrefs } from '../lib/prefs'
import { Button, Notice } from './ui'

const PREFS_KEY = 'hub.hazards'
const SHOWN = 3

/** Closed banners, per browser: a wildfire nearby lasts for weeks, one look is enough. */
interface Prefs {
    dismissed: string[]
}

/** What a closed banner is remembered by: one that got worse, or came again, is shown again. */
const mark = (item: HazardNear) => [item.id, item.level, item.since].filter(Boolean).join(':')

const TONE = { alert: 'error', warning: 'warn', notice: 'info' } as const

/** The line under a hazard's title, with its time: how long ago an earthquake was, until when the rest lasts. */
export const hazardText = (item: HazardNear): string => {
    const when = item.kind === 'quake' ? (item.time ? timeAgo(item.time) : undefined) : item.until ? `until ${messageTime(item.until)}` : undefined
    return [item.text, when].filter(Boolean).join(' · ')
}

/** Under a list cut short (this banner, the Alerts card): the rest is on the map. */
export const MoreOnMap: React.FC<{ count: number }> = ({ count }) =>
    count > 0 ? (
        <a
            className='dim small'
            href='#/map'
        >
            and {count} more on the map
        </a>
    ) : null

/**
 * What is near the device right now (hub/hazards.py): a weather alert for this place, an earthquake or a
 * wildfire close by, at the `alert` and `warning` levels only. One strip each, the gravest first, with a link
 * to it on the map. On the Overview only; the Alerts card lists everything in effect.
 */
export const HazardBanner: React.FC = () => {
    const hub = useHub()
    const [prefs, update] = usePrefs<Prefs>(PREFS_KEY, { dismissed: [] })
    // only what calls for action now: advisories and statements (`notice`) are in the Alerts card
    const near = (hub.hazards?.near ?? []).filter((item) => item.level !== 'notice' && !prefs.dismissed.includes(mark(item)))
    if (!near.length) {
        return null
    }
    const rest = near.length - SHOWN
    return (
        <div className='hazard-banner'>
            {near.slice(0, SHOWN).map((item) => (
                <Notice
                    key={item.id}
                    tone={TONE[item.level]}
                    title={item.title}
                    action={
                        <Button
                            size='sm'
                            icon='map'
                            href={item.link}
                        >
                            Map
                        </Button>
                    }
                    // the list of closed ones stays short: old ids fall out
                    onClose={() => update({ dismissed: [...prefs.dismissed.slice(-40), mark(item)] })}
                >
                    {hazardText(item)}
                </Notice>
            ))}
            <MoreOnMap count={rest} />
        </div>
    )
}
