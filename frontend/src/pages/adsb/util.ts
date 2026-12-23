import { useEffect, useState } from 'react'

import type { BadgeTone } from '../../components/ui'
import type { AdsbAircraft, AdsbCountry } from '../../lib/api'
import { formatKm } from '../../lib/format'
import { readPrefs, writePrefs } from '../../lib/prefs'
import { formatBearing } from '../../map/geo'

/** What starting ADS-B takes when nothing else holds the dongle now. */
export const ADSB_IDLE_COST = 'It takes the SDR dongle: NOAA cannot listen meanwhile, SDR and Sensors cannot start.'

// preferences of the ADS-B pages, shared by the tabs (units chosen in Settings change the map at once) -------

export type Units = 'aviation' | 'metric'
export type TrailMode = 'none' | 'selected' | 'all'

interface AdsbPrefs {
    units: Units
    trails: TrailMode
    /** minutes of trail for aircraft that are not selected */
    trailMinutes: number
    labels: boolean
    airports: boolean
    rings: boolean
    range: boolean
    rangeDays: number
    /** aircraft without a position report are listed too */
    listAll: boolean
    at?: { center: [number, number]; zoom: number }
}

const KEY = 'hub.adsb'
const DEFAULTS: AdsbPrefs = {
    units: 'aviation',
    trails: 'all',
    trailMinutes: 5,
    labels: true,
    airports: true,
    rings: true,
    range: false,
    rangeDays: 1,
    listAll: false
}

let current = readPrefs(KEY, DEFAULTS)
const listeners = new Set<() => void>()

const setAdsbPrefs = (patch: Partial<AdsbPrefs>): void => {
    current = { ...current, ...patch }
    writePrefs(KEY, current)
    listeners.forEach((listener) => listener())
}

export const useAdsbPrefs = (): [AdsbPrefs, (patch: Partial<AdsbPrefs>) => void] => {
    const [prefs, setPrefs] = useState(current)
    useEffect(() => {
        const update = () => setPrefs(current)
        listeners.add(update)
        return () => {
            listeners.delete(update)
        }
    }, [])
    return [prefs, setAdsbPrefs]
}

// units ----------------------------------------------------------------------------------------------

const FT = 0.3048
const KT = 1.852

export const formatAlt = (ft: number | null | undefined, units: Units, ground = false): string => {
    if (ground) {
        return 'ground'
    }
    if (ft === null || ft === undefined) {
        return '—'
    }
    return units === 'metric' ? `${Math.round(ft * FT).toLocaleString()} m` : `${Math.round(ft).toLocaleString()} ft`
}

export const formatSpeed = (kt: number | null | undefined, units: Units): string => {
    if (kt === null || kt === undefined) {
        return '—'
    }
    return units === 'metric' ? `${Math.round(kt * KT)} km/h` : `${Math.round(kt)} kt`
}

export const formatVrate = (fpm: number | null | undefined, units: Units): string => {
    if (fpm === null || fpm === undefined) {
        return '—'
    }
    const sign = fpm > 0 ? '+' : fpm < 0 ? '−' : ''
    const value = Math.abs(fpm)
    return units === 'metric' ? `${sign}${(value * FT / 60).toFixed(1)} m/s` : `${sign}${Math.round(value).toLocaleString()} ft/min`
}

/** km in, NM or km out */
export const formatDist = (km: number | null | undefined, units: Units): string => {
    if (km === null || km === undefined) {
        return '—'
    }
    if (units === 'aviation') {
        const nm = km / KT
        return `${nm >= 10 ? nm.toFixed(0) : nm.toFixed(1)} NM`
    }
    return formatKm(km)
}

/** distance unit for range rings: steps in km */
export const ringSteps = (units: Units): { km: number; label: string }[] =>
    units === 'aviation'
        ? [25, 50, 100, 150, 200, 250].map((nm) => ({ km: nm * KT, label: `${nm} NM` }))
        : [50, 100, 200, 300, 400].map((km) => ({ km, label: `${km} km` }))

/** "047° NE", the same way as on the maps. */
export const formatDir = (deg: number | null | undefined): string => (deg === null || deg === undefined ? '—' : formatBearing(deg))

export const formatRssi = (dbfs: number | null | undefined): string => (dbfs === null || dbfs === undefined ? '—' : `${dbfs.toFixed(1)} dBFS`)

/** readsb's signal: -3 is very strong, below -30 weak */
export const rssiTone = (dbfs: number | null | undefined): 'green' | 'amber' | 'red' | 'gray' =>
    dbfs === null || dbfs === undefined ? 'gray' : dbfs >= -28 ? 'green' : dbfs >= -33 ? 'amber' : 'red'

// names ----------------------------------------------------------------------------------------------

/** What to call an aircraft: the callsign it flies under, else its registration, else its address. */
export const aircraftName = (a: { flight?: string | null; callsign?: string | null; reg?: string | null; hex: string }): string =>
    a.flight || a.callsign || a.reg || a.hex.toUpperCase()

/** The flag of a country as emoji (two regional indicator letters); the emoji font is installed. */
export const flag = (country: AdsbCountry | null | undefined): string =>
    country?.code && /^[a-z]{2}$/.test(country.code)
        ? String.fromCodePoint(...[...country.code.toUpperCase()].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65))
        : ''

export const CATEGORIES: Record<string, string> = {
    A1: 'Light (under 7 t)',
    A2: 'Small (7 to 34 t)',
    A3: 'Large (34 to 136 t)',
    A4: 'Large, high vortex (B757)',
    A5: 'Heavy (over 136 t)',
    A6: 'High performance',
    A7: 'Helicopter',
    B1: 'Glider',
    B2: 'Lighter than air',
    B3: 'Parachutist',
    B4: 'Ultralight',
    B6: 'Drone',
    B7: 'Space vehicle',
    C1: 'Emergency vehicle',
    C2: 'Service vehicle',
    C3: 'Obstacle'
}

export const SOURCES: Record<string, string> = {
    adsb_icao: 'ADS-B',
    adsb_icao_nt: 'ADS-B (no transponder)',
    adsr_icao: 'ADS-R',
    tisb_icao: 'TIS-B',
    tisb_trackfile: 'TIS-B',
    tisb_other: 'TIS-B',
    adsb_other: 'ADS-B (other address)',
    adsr_other: 'ADS-R',
    mlat: 'MLAT',
    mode_s: 'Mode S (no position)',
    adsc: 'ADS-C',
    other: 'Other',
    unknown: 'Unknown'
}

export const EMERGENCY_SQUAWK: Record<string, string> = { '7500': 'hijack', '7600': 'radio failure', '7700': 'emergency' }

// the packet log --------------------------------------------------------------------------------------

export const KINDS: Record<string, { label: string; tone: BadgeTone }> = {
    ident: { label: 'Identification', tone: 'purple' },
    position: { label: 'Position', tone: 'green' },
    surface: { label: 'Surface position', tone: 'green' },
    velocity: { label: 'Velocity', tone: 'teal' },
    status: { label: 'Aircraft status', tone: 'amber' },
    target: { label: 'Target state', tone: 'blue' },
    opstatus: { label: 'Operational status', tone: 'gray' },
    altitude: { label: 'Altitude reply', tone: 'blue' },
    identity: { label: 'Identity reply', tone: 'blue' },
    allcall: { label: 'All-call reply', tone: 'gray' },
    acas: { label: 'ACAS', tone: 'gray' },
    commb: { label: 'Comm-B', tone: 'gray' },
    other: { label: 'Other', tone: 'gray' }
}

export const DF_NAMES: Record<number, string> = {
    0: 'Short air-air surveillance (ACAS)',
    4: 'Surveillance, altitude reply',
    5: 'Surveillance, identity reply',
    11: 'All-call reply',
    16: 'Long air-air surveillance (ACAS)',
    17: 'Extended squitter (ADS-B)',
    18: 'Extended squitter, non-transponder (TIS-B, ADS-R)',
    19: 'Military extended squitter',
    20: 'Comm-B, altitude reply',
    21: 'Comm-B, identity reply',
    24: 'Comm-D (ELM)'
}

export { ALT_LEGEND, altColor, GROUND_COLOR } from '../../map/altitude'

export const hasPosition = (a: AdsbAircraft): a is AdsbAircraft & { lat: number; lon: number } => a.lat !== null && a.lon !== null
