import { useState } from 'react'

import type { SensorKind } from '../../lib/api'
import { readPrefs, writePrefs } from '../../lib/prefs'
import { KINDS } from './fields'

const KEY = 'hub.sensors'

interface SensorPrefs {
    /** the table: heard within (0: all time) */
    hours: number
    /** the types shown, in the table and the log alike */
    kinds: SensorKind[]
}

const DEFAULTS: SensorPrefs = { hours: 0, kinds: KINDS.map((k) => k.value) }

/** The Sensors section's choices, kept in the browser (localStorage `hub.sensors`). */
export const useSensorPrefs = () => {
    const [prefs, setState] = useState<SensorPrefs>(() => readPrefs(KEY, DEFAULTS))
    const set = (patch: Partial<SensorPrefs>) => {
        const next = { ...readPrefs(KEY, DEFAULTS), ...patch }
        setState(next)
        writePrefs(KEY, next)
    }
    // in the order of KINDS; `all` = no filter at all (a sensor of a new type shows too)
    const kinds = KINDS.map((k) => k.value).filter((k) => prefs.kinds.includes(k))
    return { prefs, set, kinds, allKinds: kinds.length === KINDS.length }
}
