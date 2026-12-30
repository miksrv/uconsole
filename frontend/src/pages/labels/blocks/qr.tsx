import React, { useRef, useState } from 'react'

import { Button, Tabs, useToast } from '../../../components/ui'
import { api } from '../../../lib/api'

import { Check, Line, useAlive } from '../controls'
import type { QrBlock } from '../model'
import { PlaceFields } from '../PlaceFields'
import type { BlockPlugin, ControlsProps } from '../plugin'

import { placeWords, QR_KINDS, qrText, WHERE } from './qrText'

export const qr = (kind: string, fields: Record<string, string> = {}, patch: Partial<QrBlock> = {}): QrBlock => ({
    type: 'qr',
    kind,
    fields,
    text: qrText(kind, fields),
    caption: '',
    side: 'below',
    module: 0,
    align: 'center',
    ...patch
})

const QR_SIZES: Array<{ value: QrBlock['module']; label: string }> = [
    { value: 0, label: 'As large as fits' },
    { value: 8, label: 'Very large' },
    { value: 6, label: 'Large' },
    { value: 5, label: 'Medium' },
    { value: 4, label: 'Small' },
    { value: 3, label: 'Smallest a phone reads' }
]

/** A coordinate of a place code, kept as words among its fields. */
const degrees = (value = ''): number | undefined => (value.trim() && Number.isFinite(Number(value.replace(',', '.'))) ? Number(value.replace(',', '.')) : undefined)

const QrControls: React.FC<ControlsProps<QrBlock>> = ({ block, onChange }) => {
    const toast = useToast()
    const kind = QR_KINDS.find((k) => k.value === block.kind) ?? QR_KINDS[0]
    const [busy, setBusy] = useState(false)
    const alive = useAlive()
    // the fields as they are when an answer comes, not as they were when it was asked
    const fields = useRef(block.fields)
    fields.current = block.fields
    const set = (fields: Record<string, string>, more: Partial<QrBlock> = {}) => onChange({ fields, text: qrText(kind.value, fields), ...more })

    /** Another point: its coordinates and its name, where they are written in the words next to the code, change with it. */
    const setPlace = (place: Record<string, string>, name = '', before = '') => {
        const next = { ...block.fields, ...place }
        const words = block.caption.replace(placeWords(block.fields), () => placeWords(next))
        set(next, { caption: words ? words.replace(name && before && words.includes(before) ? before : WHERE, () => name || WHERE) : name })
    }

    const fromHotspot = async () => {
        setBusy(true)
        try {
            const hotspot = await api.hotspot.get()
            if (!hotspot.ssid) {
                toast('The hotspot is not set up on this uConsole.', 'error')
                return
            }
            if (alive.current) {
                set({ ...fields.current, ssid: hotspot.ssid, password: hotspot.password ?? '' })
            }
        } catch (e) {
            toast((e as Error).message, 'error')
        } finally {
            if (alive.current) {
                setBusy(false)
            }
        }
    }
    return (
        <>
            <div className='label-controls'>
                <label className='field'>
                    <span className='field-label'>Code</span>
                    <select
                        title={kind.hint}
                        value={kind.value}
                        onChange={(e) => onChange({ kind: e.target.value, text: qrText(e.target.value, block.fields) })}
                    >
                        {QR_KINDS.map((k) => (
                            <option
                                key={k.value}
                                value={k.value}
                            >
                                {k.label}
                            </option>
                        ))}
                    </select>
                </label>
                <label className='field'>
                    <span className='field-label'>Size</span>
                    <select
                        value={block.module}
                        onChange={(e) => onChange({ module: Number(e.target.value) as QrBlock['module'] })}
                    >
                        {QR_SIZES.map((size) => (
                            <option
                                key={size.value}
                                value={size.value}
                            >
                                {size.label}
                            </option>
                        ))}
                    </select>
                </label>
            </div>
            {/* the fields of a place are its own controls, below */}
            {kind.value !== 'geo' && (
                <div className='label-controls'>
                    {kind.fields.map((field) =>
                        field.type === 'check' ? (
                            <div
                                key={field.key}
                                className='field wide'
                            >
                                <Check
                                    on={block.fields[field.key] === '1'}
                                    onChange={(on) => set({ ...block.fields, [field.key]: on ? '1' : '' })}
                                >
                                    {field.label}
                                </Check>
                            </div>
                        ) : (
                            // the name of a field is its placeholder: a dozen of them fit the panel without a label each
                            <div
                                key={field.key}
                                className={`field${field.type === 'area' || kind.fields.length === 1 ? ' wide' : ''}`}
                            >
                                {field.type === 'area' ? (
                                    <textarea
                                        rows={3}
                                        maxLength={400}
                                        value={block.fields[field.key] ?? ''}
                                        aria-label={field.label}
                                        placeholder={field.label}
                                        onChange={(e) => set({ ...block.fields, [field.key]: e.target.value })}
                                    />
                                ) : (
                                    <input
                                        type={field.type ?? 'text'}
                                        value={block.fields[field.key] ?? ''}
                                        aria-label={field.label}
                                        title={field.label}
                                        placeholder={field.label}
                                        autoCapitalize={field.type === 'url' || field.type === 'email' ? 'none' : undefined}
                                        autoCorrect='off'
                                        spellCheck={false}
                                        onChange={(e) => set({ ...block.fields, [field.key]: e.target.value })}
                                    />
                                )}
                            </div>
                        )
                    )}
                </div>
            )}
            {kind.value === 'wifi' && (
                <Line>
                    <Button
                        icon='hotspot'
                        busy={busy}
                        title='Take the name and the password of the hotspot of this uConsole'
                        onClick={() => void fromHotspot()}
                    >
                        Hotspot of this uConsole
                    </Button>
                </Line>
            )}
            {kind.value === 'geo' && (
                <PlaceFields
                    lat={degrees(block.fields.lat)}
                    lon={degrees(block.fields.lon)}
                    locate
                    onChange={(place, name, before) =>
                        setPlace(Object.fromEntries(Object.entries(place).map(([key, value]) => [key, value === undefined ? '' : String(value)])), name, before)
                    }
                />
            )}
            <textarea
                rows={2}
                value={block.caption}
                aria-label='Words next to the code'
                placeholder='Words next to the code'
                onChange={(e) => onChange({ caption: e.target.value })}
            />
            <div className='label-checks'>
                {block.caption.trim() && (
                    <Tabs
                        label='Where the words stand'
                        items={[
                            { value: 'below', label: 'Under the code' },
                            { value: 'beside', label: 'Beside it' }
                        ]}
                        value={block.side}
                        onChange={(side) => onChange({ side })}
                    />
                )}
                {!block.text && <span className='label-warn small'>Nothing to put into the code yet.</span>}
            </div>
        </>
    )
}

export const qrPlugin: BlockPlugin<'qr'> = {
    type: 'qr',
    shape: qr('url'),
    label: 'QR code',
    icon: 'qr',
    inserts: [{ key: 'qr', label: 'QR code', icon: 'qr', make: () => qr('url') }],
    waitHeight: () => 120,
    Controls: QrControls,
    // with words beside it the code stands at the left
    sided: (block) => !(block.caption.trim() && block.side === 'beside'),
    words: (block) => block.caption
}
