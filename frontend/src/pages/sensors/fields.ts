import type { SensorKind } from '../../lib/api'
import { SENSOR_COLORS } from '../../map/colors'

/**
 * rtl_433's value fields as words: its field names carry the unit (`temperature_C`, `wind_avg_km_h`,
 * `pressure_hPa`), so the label and the unit come from the name. A field nobody listed keeps its name.
 */

// longest first: `_mm_h` before `_mm`, `_m_s` before `_m`
const SUFFIXES: Array<[string, string]> = [
    ['_mm_h', 'mm/h'],
    ['_in_h', 'in/h'],
    ['_km_h', 'km/h'],
    ['_mi_h', 'mph'],
    ['_m_s', 'm/s'],
    ['_kWh', 'kWh'],
    ['_inHg', 'inHg'],
    ['_hPa', 'hPa'],
    ['_kPa', 'kPa'],
    ['_psi', 'psi'],
    ['_bar', 'bar'],
    ['_deg', '°'],
    ['_lux', 'lx'],
    ['_ppm', 'ppm'],
    ['_pct', '%'],
    ['_mm', 'mm'],
    ['_in', 'in'],
    ['_cm', 'cm'],
    ['_mV', 'mV'],
    ['_dB', 'dB'],
    ['_C', '°C'],
    ['_F', '°F'],
    ['_W', 'W'],
    ['_V', 'V'],
    ['_A', 'A'],
    ['_m', 'm']
]

const PLAIN: Record<string, string> = {
    humidity: '%',
    moisture: '%',
    battery_pct: '%'
}

// what shows first in a row: the weather, then the rest
const ORDER = ['temperature', 'humidity', 'pressure', 'wind_avg', 'wind_max', 'wind_dir', 'rain', 'uv', 'light']

interface FieldInfo {
    label: string
    unit: string
}

export const fieldInfo = (key: string): FieldInfo => {
    let base = key
    let unit = PLAIN[key] ?? ''
    if (!unit) {
        const suffix = SUFFIXES.find(([s]) => key.endsWith(s) && key.length > s.length)
        if (suffix) {
            base = key.slice(0, -suffix[0].length)
            unit = suffix[1]
        }
    }
    const words = base.replace(/_/g, ' ').trim()
    return { label: words.charAt(0).toUpperCase() + words.slice(1), unit }
}

export const formatValue = (key: string, value: number): string => {
    const { unit } = fieldInfo(key)
    const number = Number.isInteger(value) ? String(value) : value.toFixed(Math.abs(value) >= 100 ? 0 : 1)
    return unit ? `${number}${unit === '°' || unit === '%' || unit.startsWith('°') ? '' : ' '}${unit}` : number
}

/** Weather first, the rest after (for sorting the values of a sensor). */
export const rank = (key: string): number => {
    const at = ORDER.findIndex((prefix) => key.startsWith(prefix))
    return at < 0 ? ORDER.length : at
}

/** The values worth a glance, weather first; the battery has its own badge. */
export const mainValues = (values: Record<string, number>): Array<[string, number]> =>
    Object.entries(values)
        .filter(([key]) => key !== 'battery_ok')
        .sort((a, b) => rank(a[0]) - rank(b[0]))

/** What is usually heard there, for the settings. */
export const PRESET_NOTES: Record<number, string> = {
    315_000_000: 'Car key fobs, tire pressure sensors (TPMS), garage remotes',
    319_500_000: 'Interlogix (GE) home alarm sensors',
    345_000_000: 'Honeywell home alarm sensors',
    433_920_000: 'Weather stations, thermometers, doorbells, remote sockets',
    915_000_000: 'Weather stations (Ambient Weather, La Crosse), some utility meters'
}

/** Who sent it: the user's name, else the model. */
export const sensorTitle = (sensor: { name: string | null; model: string }): string => sensor.name || sensor.model

/** model · id · channel, the parts it has */
export const sensorIdentity = (sensor: { model: string; ident: string | null; channel: string | null }, withModel: boolean): string =>
    [withModel ? sensor.model : '', sensor.ident ? `id ${sensor.ident}` : '', sensor.channel ? `channel ${sensor.channel}` : '']
        .filter(Boolean)
        .join(' · ')

// rtl_433's own fields about the transmission, not about what the sensor says
const META = new Set([
    'time',
    'model',
    'id',
    'channel',
    'subtype',
    'mic',
    'protocol',
    'rssi',
    'snr',
    'noise',
    'freq',
    'freq1',
    'freq2',
    'mod',
    'bits',
    'codes',
    'raw_msg',
    'message_type',
    'sequence_num',
    'flags',
    'type'
])

/**
 * What a sensor says in words (a remote's command, a door's state): its text fields as "name: value".
 * `command` + `value` read as one ("fan direction: counter-clockwise").
 */
export const textValues = (event: Record<string, unknown>): string[] => {
    const words = (v: string) => v.replace(/_/g, ' ')
    const out: string[] = []
    const fields = Object.entries(event).filter(([key, v]) => !META.has(key) && typeof v === 'string' && v !== '')
    const command = event.command
    for (const [key, v] of fields) {
        if (key === 'command' && typeof event.value === 'string') {
            out.push(`${words(String(command))}: ${words(event.value)}`)
        } else if (!(key === 'value' && typeof command === 'string')) {
            out.push(`${fieldInfo(key).label.toLowerCase()}: ${words(String(v))}`)
        }
    }
    return out
}

/** Everything a transmission said, as a name and a value each: the figures first, then the words. */
export const eventFields = (event: Record<string, unknown>): Array<[string, string]> => {
    const figures: Record<string, number> = {}
    for (const [key, v] of Object.entries(event)) {
        if (!META.has(key) && typeof v === 'number') {
            figures[key] = v
        }
    }
    const said = mainValues(figures).map(([key, v]) => [fieldInfo(key).label, formatValue(key, v)] as [string, string])
    const words = textValues(event).map((text) => {
        const at = text.indexOf(': ')
        return [text.slice(0, at), text.slice(at + 2)] as [string, string]
    })
    return [...said, ...words]
}

/** How a transmission was checked: a CRC rarely passes on noise, a plain checksum or parity can. */
export const checkWords = (mic: unknown): string =>
    mic === 'CRC' ? 'CRC (strong)' : mic === 'CHECKSUM' ? 'checksum (weak)' : mic === 'PARITY' ? 'parity (weak)' : mic ? String(mic) : 'none'

/** Heard once with no strong check: likely noise that a decoder took for a sensor. */
export const maybeNoise = (sensor: { count: number; event: Record<string, unknown> }): boolean => sensor.count === 1 && sensor.event.mic !== 'CRC'

/** heard in the last two minutes */
export const FRESH_SECONDS = 120

/** The sensor types of the hub (sensorsdb.kind), in the order of the filter */
export const KINDS: { value: SensorKind; label: string; color: string }[] = [
    { value: 'tpms', label: 'Tire pressure', color: SENSOR_COLORS.tpms },
    { value: 'weather', label: 'Weather', color: SENSOR_COLORS.weather },
    { value: 'security', label: 'Alarm', color: SENSOR_COLORS.security },
    { value: 'remote', label: 'Remote', color: SENSOR_COLORS.remote },
    { value: 'meter', label: 'Meter', color: SENSOR_COLORS.meter },
    { value: 'other', label: 'Other', color: SENSOR_COLORS.other }
]

export const kindLabel = (kind: SensorKind): string => KINDS.find((k) => k.value === kind)?.label ?? kind
