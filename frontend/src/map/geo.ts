/** Geometry on the globe: distances, bearings, areas and how coordinates are written. No map library needed. */

/** [longitude, latitude], the GeoJSON order. */
export type LngLat = [number, number]
/** [west, south, east, north] */
export type Bbox = [number, number, number, number]

const R = 6371008.8
const rad = (deg: number) => (deg * Math.PI) / 180
const deg = (r: number) => (r * 180) / Math.PI

/** Great-circle distance in metres. */
export const distance = (a: LngLat, b: LngLat): number => {
    const p1 = rad(a[1])
    const p2 = rad(b[1])
    const h = Math.sin((p2 - p1) / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(rad(b[0] - a[0]) / 2) ** 2
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)))
}

/** Initial bearing from a to b, degrees from true north, 0..360. */
export const bearing = (a: LngLat, b: LngLat): number => {
    const p1 = rad(a[1])
    const p2 = rad(b[1])
    const dl = rad(b[0] - a[0])
    const y = Math.sin(dl) * Math.cos(p2)
    const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl)
    return (deg(Math.atan2(y, x)) + 360) % 360
}

export const pathLength = (points: LngLat[]): number =>
    points.slice(1).reduce((sum, point, index) => sum + distance(points[index], point), 0)

/** Area of a ring on the sphere, square metres. The ring may be open or closed. */
export const ringArea = (ring: LngLat[]): number => {
    if (ring.length < 3) {
        return 0
    }
    let sum = 0
    for (let i = 0; i < ring.length; i++) {
        const a = ring[i]
        const b = ring[(i + 1) % ring.length]
        sum += rad(b[0] - a[0]) * (2 + Math.sin(rad(a[1])) + Math.sin(rad(b[1])))
    }
    return Math.abs((sum * R * R) / 2)
}

export const formatDistance = (m: number): string =>
    m >= 100000 ? `${Math.round(m / 1000)} km` : m >= 1000 ? `${(m / 1000).toFixed(2)} km` : `${Math.round(m)} m`

export const formatArea = (m2: number): string =>
    m2 >= 1e6 ? `${(m2 / 1e6).toFixed(2)} km²` : m2 >= 1e4 ? `${(m2 / 1e4).toFixed(2)} ha` : `${Math.round(m2)} m²`

const WINDS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW']

/** "047° NE": three digits as on a compass, and the wind it points to. True north. */
export const formatBearing = (degrees: number): string =>
    `${String(Math.round(degrees) % 360).padStart(3, '0')}° ${WINDS[Math.round(degrees / 22.5) % 16]}`

export type CoordFormat = 'dd' | 'dms' | 'utm'

export const COORD_FORMATS: { value: CoordFormat; label: string }[] = [
    { value: 'dd', label: 'Decimal degrees' },
    { value: 'dms', label: 'Degrees, minutes, seconds' },
    { value: 'utm', label: 'UTM' }
]

const dms = (value: number, positive: string, negative: string) => {
    // rounded first and then divided: never 60.0″
    const tenths = Math.round(Math.abs(value) * 36000)
    const d = Math.floor(tenths / 36000)
    const m = Math.floor((tenths % 36000) / 600)
    const s = (tenths % 600) / 10
    return `${d}°${String(m).padStart(2, '0')}′${s.toFixed(1).padStart(4, '0')}″${value >= 0 ? positive : negative}`
}

/** WGS84 to metres east and north in a UTM zone. */
const grid = (lat: number, lon: number, zone: number): [number, number] => {
    const a = 6378137
    const f = 1 / 298.257223563
    const k0 = 0.9996
    const e2 = f * (2 - f)
    const ep2 = e2 / (1 - e2)
    const phi = rad(lat)
    const n = a / Math.sqrt(1 - e2 * Math.sin(phi) ** 2)
    const t = Math.tan(phi) ** 2
    const c = ep2 * Math.cos(phi) ** 2
    const A = Math.cos(phi) * rad(lon - ((zone - 1) * 6 - 180 + 3))
    const m =
        a *
        ((1 - e2 / 4 - (3 * e2 ** 2) / 64 - (5 * e2 ** 3) / 256) * phi -
            ((3 * e2) / 8 + (3 * e2 ** 2) / 32 + (45 * e2 ** 3) / 1024) * Math.sin(2 * phi) +
            ((15 * e2 ** 2) / 256 + (45 * e2 ** 3) / 1024) * Math.sin(4 * phi) -
            ((35 * e2 ** 3) / 3072) * Math.sin(6 * phi))
    const easting = k0 * n * (A + ((1 - t + c) * A ** 3) / 6 + ((5 - 18 * t + t ** 2 + 72 * c - 58 * ep2) * A ** 5) / 120) + 500000
    const northing =
        k0 *
        (m +
            n *
                Math.tan(phi) *
                (A ** 2 / 2 + ((5 - t + 9 * c + 4 * c ** 2) * A ** 4) / 24 + ((61 - 58 * t + t ** 2 + 600 * c - 330 * ep2) * A ** 6) / 720))
    return [easting, northing]
}

/** "10S 551234 4163456". Outside 80°S..84°N there is no UTM. */
const utm = (lat: number, lon: number): string | undefined => {
    if (lat < -80 || lat > 84) {
        return undefined
    }
    const zone = Math.min(60, Math.floor((lon + 180) / 6) + 1)
    const [easting, north] = grid(lat, lon, zone)
    const northing = lat < 0 ? north + 10000000 : north
    const band = 'CDEFGHJKLMNPQRSTUVWXX'[Math.floor((lat + 80) / 8)]
    return `${zone}${band} ${Math.round(easting)} ${Math.round(northing)}`
}

export const formatCoord = (lat: number, lon: number, format: CoordFormat = 'dd'): string => {
    if (format === 'dms') {
        return `${dms(lat, 'N', 'S')} ${dms(lon, 'E', 'W')}`
    }
    if (format === 'utm') {
        return utm(lat, lon) ?? `${lat.toFixed(5)}, ${lon.toFixed(5)}`
    }
    return `${lat.toFixed(5)}, ${lon.toFixed(5)}`
}

const fromUtm = (zone: number, south: boolean, easting: number, northing: number): LngLat => {
    const north = south ? northing - 10000000 : northing
    let lat = north / 110600
    let lon = zone * 6 - 183
    // the way back by trying: each step leaves a small part of the error
    for (let i = 0; i < 12; i++) {
        const [e, n] = grid(lat, lon, zone)
        lat = Math.max(-85, Math.min(85, lat + (north - n) / 111000))
        lon += (easting - e) / (111320 * Math.cos(rad(lat)))
    }
    return [lon, lat]
}

/** Coordinates typed or pasted in any of the hub's formats, latitude first. "12 34" is no place: decimals are needed. */
export const parseCoord = (typed: string): LngLat | undefined => {
    let at: LngLat | undefined
    // "(37.77, −122.41)": copied from a text
    const text = typed.replace(/[−–]/g, '-').replace(/^\s*[([]|[)\]]\s*$/g, '')
    const plain = /^\s*(-?\d{1,2}(?:\.\d+)?)°?\s*[,;\s]\s*(-?\d{1,3}(?:\.\d+)?)°?\s*$/.exec(text)
    // "N37.77 W122.41", "N37 46.500 W122 25.100": the letter first, as GPS receivers and geocaches write it
    const part = `(\\d{1,3}(?:\\.\\d+)?)(?:[\\s°]+(\\d{1,2}(?:\\.\\d+)?)['′’]?)?°?`
    const lettered = new RegExp(`^\\s*([NS])\\s*${part}[\\s,;]+([EW])\\s*${part}\\s*$`, 'i').exec(text)
    const grade = `(\\d{1,3}(?:\\.\\d+)?)\\s*°\\s*(?:(\\d{1,2}(?:\\.\\d+)?)\\s*['′’]\\s*)?(?:(\\d{1,2}(?:\\.\\d+)?)\\s*(?:["″”]|'')\\s*)?`
    const degrees = new RegExp(`^\\s*${grade}([NS])[\\s,;]*${grade}([EW])\\s*$`, 'i').exec(text)
    const metres = /^\s*(\d{1,2})\s?([C-HJ-NP-X])\s+(\d{6})(?:\.\d+)?[\s,]+(\d{1,8})(?:\.\d+)?\s*$/i.exec(text)
    if (plain && text.includes('.')) {
        at = [Number(plain[2]), Number(plain[1])]
    } else if (lettered && text.includes('.')) {
        const value = (i: number) => Number(lettered[i]) + Number(lettered[i + 1] ?? 0) / 60
        at = [value(5) * (/w/i.test(lettered[4]) ? -1 : 1), value(2) * (/s/i.test(lettered[1]) ? -1 : 1)]
    } else if (degrees) {
        const value = (i: number) => Number(degrees[i]) + Number(degrees[i + 1] ?? 0) / 60 + Number(degrees[i + 2] ?? 0) / 3600
        at = [value(5) * (/w/i.test(degrees[8]) ? -1 : 1), value(1) * (/s/i.test(degrees[4]) ? -1 : 1)]
    } else if (metres && Number(metres[1]) >= 1 && Number(metres[1]) <= 60) {
        at = fromUtm(Number(metres[1]), metres[2].toUpperCase() < 'N', Number(metres[3]), Number(metres[4]))
    }
    return at && Math.abs(at[1]) <= 85 && Math.abs(at[0]) <= 180 ? at : undefined
}

const round4 = (v: number) => Math.round(v * 1e4) / 1e4

/** The box around a point, radius in km. */
export const around = (lat: number, lon: number, km: number): Bbox => {
    const dLat = km / 111.32
    const dLon = km / (111.32 * Math.cos(rad(lat)))
    return [lon - dLon, lat - dLat, lon + dLon, lat + dLat].map(round4) as Bbox
}

/** The box between two corners, in any order, kept inside what web maps cover. */
export const boxOf = (a: LngLat, b: LngLat): Bbox =>
    [
        Math.max(-180, Math.min(a[0], b[0])),
        Math.max(-85, Math.min(a[1], b[1])),
        Math.min(180, Math.max(a[0], b[0])),
        Math.min(85, Math.max(a[1], b[1]))
    ].map(round4) as Bbox

export const boxRing = ([west, south, east, north]: Bbox): LngLat[] => [
    [west, south],
    [east, south],
    [east, north],
    [west, north],
    [west, south]
]

/** "42 × 31 km" */
export const formatBox = ([west, south, east, north]: Bbox): string => {
    const mid = (south + north) / 2
    const w = distance([west, mid], [east, mid])
    const h = distance([west, south], [west, north])
    const km = (m: number) => (m >= 10000 ? Math.round(m / 1000) : (m / 1000).toFixed(1))
    return `${km(w)} × ${km(h)} km`
}

export const boundsOf = (points: LngLat[]): Bbox | undefined => {
    if (!points.length) {
        return undefined
    }
    const box: Bbox = [Infinity, Infinity, -Infinity, -Infinity]
    for (const [lon, lat] of points) {
        box[0] = Math.min(box[0], lon)
        box[1] = Math.min(box[1], lat)
        box[2] = Math.max(box[2], lon)
        box[3] = Math.max(box[3], lat)
    }
    return box
}
