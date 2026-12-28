import type { IconName } from '../../components/Icon'
import type { Label } from '../../lib/api'

import { columns } from './blocks/columns'
import { image } from './blocks/image'
import { list } from './blocks/list'
import { line } from './blocks/line'
import { map } from './blocks/map'
import { qr } from './blocks/qr'
import { space } from './blocks/space'
import { text, today } from './blocks/text'
import { EMPTY } from './model'
import type { BlockContext } from './plugin'

/** A label with nothing on it but a line to type into: what the page opens with. */
export const blank = (): Label => ({ ...EMPTY, blocks: [text('')] })

export interface Template {
    key: string
    name: string
    icon: IconName
    hint: string
    /** nothing: the user gave up (a photo with no file chosen) */
    make: (context: BlockContext) => Label | undefined | Promise<Label | undefined>
}

/** Ready beginnings: the kinds of label people make most. The words in them are meant to be typed over. */
export const TEMPLATES: Template[] = [
    { key: 'blank', name: 'Blank', icon: 'add', hint: 'An empty sheet', make: blank },
    {
        key: 'text',
        name: 'Text label',
        icon: 'text',
        hint: 'A word across the label, a line under it',
        make: () => ({ ...EMPTY, frame: 'round', blocks: [text('LABEL', { size: 'fit', bold: true }), text('A line of smaller text', { size: 16 })] })
    },
    { key: 'link', name: 'Link', icon: 'external', hint: 'A QR code that opens a page', make: () => ({ ...EMPTY, blocks: [text('Scan me', { size: 26, bold: true }), qr('url')] }) },
    {
        key: 'card',
        name: 'Business card',
        icon: 'mention',
        hint: 'A code that adds the contact to a phone',
        make: () => ({
            ...EMPTY,
            frame: 'thin',
            blocks: [text('Your Name', { size: 36, bold: true }), text('What you do', { size: 16 }), line(), qr('contact', {}, { side: 'beside', caption: 'Scan to save\nmy contact' })]
        })
    },
    {
        key: 'wifi',
        name: 'Wi-Fi',
        icon: 'network',
        hint: 'A code that joins a network',
        make: () => ({ ...EMPTY, frame: 'bold', blocks: [text('Wi-Fi', { size: 'fit', bold: true, invert: true }), qr('wifi'), text('Point the camera at the code', { size: 14 })] })
    },
    {
        key: 'place',
        name: 'Place',
        icon: 'location',
        hint: 'A map of a point and a code that opens it',
        make: () => ({ ...EMPTY, blocks: [text('Meet here', { size: 26, bold: true }), map(), qr('geo', {}, { caption: 'Open in the maps of a phone', module: 4 })] })
    },
    {
        key: 'photo',
        name: 'Photo',
        icon: 'picture',
        hint: 'A picture with a line under it',
        make: async (context) => {
            const id = await context.choosePicture()
            return id ? { ...EMPTY, blocks: [image(id), text('')] } : undefined
        }
    },
    {
        key: 'logo',
        name: 'Logo and text',
        icon: 'columns',
        hint: 'A picture at the left, lines next to it',
        make: async (context) => {
            const id = await context.choosePicture()
            return id ? { ...EMPTY, blocks: [columns(25, [image(id)], [text('Name', { size: 26, bold: true, align: 'left' }), text('A line under it', { size: 14, align: 'left' })], 'middle')] } : undefined
        }
    },
    {
        key: 'todo',
        name: 'Things to do',
        icon: 'checklist',
        hint: 'A heading and boxes to tick',
        make: () => ({ ...EMPTY, blocks: [text('To do', { size: 36, bold: true }), list('The first thing\nThe second thing\nThe third thing', { style: 'check' })] })
    },
    {
        key: 'badge',
        name: 'Name badge',
        icon: 'smile',
        hint: 'Hello, my name is',
        make: () => ({
            ...EMPTY,
            frame: 'bold',
            blocks: [text('HELLO', { size: 'fit', bold: true, invert: true }), text('my name is', { size: 20 }), text('Name', { size: 'fit', bold: true }), space(2)]
        })
    },
    {
        key: 'address',
        name: 'Address',
        icon: 'house',
        hint: 'To and from, for a parcel',
        make: () => ({
            ...EMPTY,
            frame: 'thin',
            blocks: [
                text('TO', { size: 14, bold: true, align: 'left' }),
                text('Name\nStreet and house\nCity, postcode', { size: 26, bold: true, align: 'left' }),
                line('dashed'),
                text('From: name, address', { size: 14, align: 'left' })
            ]
        })
    },
    {
        key: 'jar',
        name: 'What is inside',
        icon: 'bookmark',
        hint: 'A box, a jar, a cable: a name and the date',
        make: () => ({ ...EMPTY, frame: 'double', blocks: [text('CONTENTS', { size: 'fit', bold: true }), line(), text(today(), { size: 16 })] })
    },
    {
        key: 'note',
        name: 'Note',
        icon: 'journal',
        hint: 'A title, the date and a few lines',
        make: () => ({
            ...EMPTY,
            blocks: [text('Note', { size: 36, bold: true, align: 'left' }), text(today(), { size: 14, align: 'left' }), line('bold'), text('First line\nSecond line', { size: 20, align: 'left', font: 'mono' })]
        })
    }
]
