import { mhz } from '../../lib/format'
import { type Bookmark, MODE_LABEL, modeAt, type SdrMode } from './receiver'

type Mark = Omit<Bookmark, 'id'>

const DEFAULT_BW: Record<SdrMode, number> = { nfm: 12500, am: 8000, usb: 2700, lsb: 2700, wfm: 200000 }

/** Mode names other programs use (CHIRP: FM is 25 kHz FM, NFM 12.5 kHz; both are narrow FM here). */
const MODE_NAMES: Record<string, SdrMode> = { nfm: 'nfm', fm: 'nfm', nbfm: 'nfm', am: 'am', usb: 'usb', lsb: 'lsb', wfm: 'wfm', wbfm: 'wfm', wide: 'wfm' }

/** A number as a frequency in Hz: figures below 30 000 are MHz. */
const hertz = (value: unknown): number => {
    const n = typeof value === 'number' ? value : Number(String(value ?? '').replace(',', '.'))
    return Number.isFinite(n) && n > 0 ? Math.round(n < 30000 ? n * 1e6 : n) : NaN
}

const mark = (name: unknown, freq: unknown, mode: unknown, bw: unknown): Mark | undefined => {
    const hz = hertz(freq)
    if (!Number.isFinite(hz)) {
        return undefined
    }
    const m = MODE_NAMES[String(mode ?? '').trim().toLowerCase()] ?? modeAt(hz).mode
    const width = Number(bw)
    return { name: String(name ?? '').trim().slice(0, 40) || `${mhz(hz)} ${MODE_LABEL[m]}`, freq: hz, mode: m, bw: width > 0 ? Math.round(width) : DEFAULT_BW[m] }
}

/** One CSV line into cells; quotes may hold commas. */
const cells = (line: string): string[] => {
    const out: string[] = []
    let cell = ''
    let quoted = false
    for (let i = 0; i < line.length; i++) {
        const ch = line[i]
        if (quoted) {
            if (ch === '"' && line[i + 1] === '"') {
                cell += '"'
                i++
            } else if (ch === '"') {
                quoted = false
            } else {
                cell += ch
            }
        } else if (ch === '"') {
            quoted = true
        } else if (ch === ',' || ch === ';' || ch === '\t') {
            out.push(cell)
            cell = ''
        } else {
            cell += ch
        }
    }
    out.push(cell)
    return out.map((c) => c.trim())
}

/**
 * Bookmarks from a file: the hub's own JSON, or a CSV with a header that names the columns
 * (`Name`, `Frequency`, `Mode`, optionally `Bandwidth`): the hub's own export and CHIRP's fit.
 * Frequencies are MHz or Hz. Throws with a message for the user when nothing can be read.
 */
export const parseBookmarks = (text: string): Mark[] => {
    const trimmed = text.trim()
    let found: Array<Mark | undefined>
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
        let data: unknown
        try {
            data = JSON.parse(trimmed)
        } catch {
            throw new Error('The file is not valid JSON')
        }
        const list = Array.isArray(data) ? data : (data as { bookmarks?: unknown }).bookmarks
        if (!Array.isArray(list)) {
            throw new Error('No bookmarks in this file')
        }
        found = list.map((b: Record<string, unknown>) => mark(b.name, b.freq ?? b.frequency, b.mode, b.bw ?? b.bandwidth))
    } else {
        const lines = trimmed.split(/\r?\n/).filter((l) => l.trim())
        const head = cells(lines[0] ?? '').map((h) => h.toLowerCase())
        const column = (...names: string[]) => head.findIndex((h) => names.some((n) => h === n || h.startsWith(n)))
        const name = column('name', 'label', 'description')
        const freq = column('freq')
        const mode = column('mode', 'modulation')
        const bw = column('bandwidth', 'bw', 'width')
        if (freq < 0) {
            throw new Error('The first line must name the columns, with one called Frequency')
        }
        found = lines.slice(1).map((line) => {
            const row = cells(line)
            return mark(row[name], row[freq], row[mode], row[bw])
        })
    }
    const marks = found.filter((m): m is Mark => !!m)
    if (!marks.length) {
        throw new Error('No frequencies found in this file')
    }
    return marks
}

export const toJson = (marks: Mark[]): string =>
    JSON.stringify({ format: 'uconsole-hub-bookmarks', version: 1, bookmarks: marks.map(({ name, freq, mode, bw }) => ({ name, freq, mode, bw })) }, null, 2)

const quote = (text: string): string => (/[",;\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text)

/** Frequency in MHz, mode names as radios call them: opens in a spreadsheet, reads back here. */
export const toCsv = (marks: Mark[]): string =>
    ['Name,Frequency,Mode,Bandwidth', ...marks.map((m) => `${quote(m.name)},${mhz(m.freq, 6)},${MODE_LABEL[m.mode]},${m.bw}`)].join('\n') + '\n'

export const download = (name: string, text: string, type: string): void => {
    const url = URL.createObjectURL(new Blob([text], { type }))
    const link = document.createElement('a')
    link.href = url
    link.download = name
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
}
