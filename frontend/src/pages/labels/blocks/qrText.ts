/** What a QR code can do when a phone reads it, and what the user fills in for it. */
export interface QrField {
    key: string
    label: string
    placeholder?: string
    type?: 'text' | 'tel' | 'email' | 'url' | 'area' | 'check'
}

export const QR_KINDS: Array<{ value: string; label: string; hint: string; fields: QrField[] }> = [
    { value: 'url', label: 'Link', hint: 'The phone opens the page.', fields: [{ key: 'url', label: 'Address: example.org', type: 'url' }] },
    {
        value: 'contact',
        label: 'Contact',
        hint: 'The phone offers to add the contact: a business card.',
        fields: [
            { key: 'first', label: 'First name' },
            { key: 'last', label: 'Last name' },
            { key: 'org', label: 'Company' },
            { key: 'title', label: 'Position' },
            { key: 'phone', label: 'Phone', placeholder: '+1 415 555 0100', type: 'tel' },
            { key: 'email', label: 'E-mail', type: 'email' },
            { key: 'url', label: 'Website', type: 'url' },
            { key: 'address', label: 'Address' },
            { key: 'note', label: 'Note' }
        ]
    },
    {
        value: 'wifi',
        label: 'Wi-Fi',
        hint: 'The phone joins the network without typing the password.',
        fields: [
            { key: 'ssid', label: 'Network name' },
            { key: 'password', label: 'Password (none: open)' },
            { key: 'hidden', label: 'Hidden network', type: 'check' }
        ]
    },
    {
        value: 'geo',
        label: 'Place',
        hint: 'The phone opens the point in its own maps.',
        fields: [
            { key: 'lat', label: 'Latitude', placeholder: '37.80000' },
            { key: 'lon', label: 'Longitude', placeholder: '-122.40000' }
        ]
    },
    { value: 'phone', label: 'Call', hint: 'The phone offers to call the number.', fields: [{ key: 'phone', label: 'Phone', placeholder: '+1 415 555 0100', type: 'tel' }] },
    {
        value: 'sms',
        label: 'Message',
        hint: 'The phone opens a message to the number.',
        fields: [
            { key: 'phone', label: 'Phone', type: 'tel' },
            { key: 'body', label: 'Text', type: 'area' }
        ]
    },
    {
        value: 'email',
        label: 'E-mail',
        hint: 'The phone opens a letter to the address.',
        fields: [
            { key: 'email', label: 'To', type: 'email' },
            { key: 'subject', label: 'Subject' },
            { key: 'body', label: 'Text', type: 'area' }
        ]
    },
    { value: 'text', label: 'Text', hint: 'The phone shows the text.', fields: [{ key: 'text', label: 'Text', type: 'area' }] }
]

/** Stands where the name of the place goes, until it is typed over or a saved point brings its own. */
export const WHERE = 'Where it was found'

/** The coordinates of a place code as words, for the text next to it; what to put there while there are none. */
export const placeWords = (fields: Record<string, string>): string => {
    const [lat, lon] = [fields.lat?.trim(), fields.lon?.trim()]
    return lat && lon ? `${lat}, ${lon}` : 'Latitude, longitude'
}

/**
 * The words next to a place code after its place changed: the line of its coordinates and the line of its name
 * follow. Only whole lines: "30, 2" is also a part of a date. `name`: of the saved point that was taken,
 * `before`: of the saved point the code stood at; its name must not stay beside other coordinates.
 */
export const placeCaption = (caption: string, was: Record<string, string>, now: Record<string, string>, name?: string, before?: string): string => {
    const words = placeWords(was)
    const lines = caption.split('\n').map((line) => (line.trim() === words ? placeWords(now) : line))
    if (!caption.trim()) {
        return name ?? ''
    }
    const at = lines.findIndex((line) => line.trim() === WHERE || (!!before && line.trim() === before.trim()))
    if (at >= 0 && (name || lines[at].trim() !== WHERE)) {
        // a name that stood alone is simply gone
        lines[at] = name || (lines.length > 1 ? WHERE : '')
    }
    return lines.join('\n')
}

const wifiEscape = (value: string): string => value.replace(/([\\;,:"])/g, '\\$1')
const cardEscape = (value: string): string => value.replace(/([\\;,])/g, '\\$1').replace(/\r?\n/g, '\\n')
const link = (value: string): string => (!value || /^[a-z][a-z0-9+.-]*:/i.test(value) ? value : `https://${value}`)
const dial = (value: string): string => value.replace(/[^\d+*#]/g, '')

/** What the code holds: the text a phone acts on. Made here, in the browser; nothing is asked from outside. */
export const qrText = (kind: string, fields: Record<string, string>): string => {
    const f = (key: string): string => (fields[key] ?? '').trim()
    switch (kind) {
        case 'url':
            return link(f('url'))
        case 'contact': {
            const name = [f('first'), f('last')].filter(Boolean).join(' ') || f('org')
            if (!name && !f('phone') && !f('email')) {
                return ''
            }
            const lines = [
                'BEGIN:VCARD',
                'VERSION:3.0',
                `N:${cardEscape(f('last'))};${cardEscape(f('first'))};;;`,
                `FN:${cardEscape(name)}`,
                f('org') && `ORG:${cardEscape(f('org'))}`,
                f('title') && `TITLE:${cardEscape(f('title'))}`,
                f('phone') && `TEL;TYPE=CELL:${dial(f('phone'))}`,
                f('email') && `EMAIL:${f('email')}`,
                f('url') && `URL:${link(f('url'))}`,
                f('address') && `ADR:;;${cardEscape(f('address'))};;;;`,
                f('note') && `NOTE:${cardEscape(f('note'))}`,
                'END:VCARD'
            ]
            return lines.filter(Boolean).join('\r\n')
        }
        case 'wifi': {
            // the password as it was typed: a space at its end is a part of it
            const password = fields.password ?? ''
            return f('ssid') ? `WIFI:T:${password ? 'WPA' : 'nopass'};S:${wifiEscape(f('ssid'))};${password ? `P:${wifiEscape(password)};` : ''}${f('hidden') ? 'H:true;' : ''};` : ''
        }
        case 'geo': {
            const lat = Number(f('lat').replace(',', '.'))
            const lon = Number(f('lon').replace(',', '.'))
            return f('lat') && f('lon') && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? `geo:${lat.toFixed(5)},${lon.toFixed(5)}` : ''
        }
        case 'phone':
            return f('phone') ? `tel:${dial(f('phone'))}` : ''
        case 'sms':
            return f('phone') ? `SMSTO:${dial(f('phone'))}:${f('body')}` : ''
        case 'email': {
            if (!f('email')) {
                return ''
            }
            const query = [f('subject') && `subject=${encodeURIComponent(f('subject'))}`, f('body') && `body=${encodeURIComponent(f('body'))}`].filter(Boolean).join('&')
            return `mailto:${f('email')}${query ? `?${query}` : ''}`
        }
        default:
            return f('text')
    }
}
