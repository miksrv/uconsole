import React, { useEffect, useRef, useState } from 'react'

import { Icon } from '../../../components/Icon'
import { lazyPage } from '../../../components/PageGuard'
import { Button, Dialog, Loading } from '../../../components/ui'
import { PlaceIcon, placeIconTitle } from '../../../map/placeIcons'
import { PlaceIconPicker } from '../../map/PlaceIconPicker'

import { Line, PlacePicker, Range } from '../controls'
import { DOTS_A_MM, type MapBlock } from '../model'
import type { BlockPlugin, ControlsProps } from '../plugin'

export const map = (patch: Partial<MapBlock> = {}): MapBlock => ({ type: 'map', lat: 0, lon: 0, wide: 2, height: 240, name: '', icon: '', mark: '', ...patch })

/** km across the label (MAP_WIDE of hub/labels.py) */
const WIDE = [0.5, 1, 2, 5, 10, 25, 100]

/** A pair pasted into either field ("37.8, -122.4") fills both. Only pasted: typed, "55,75" is one number with a comma. */
const pair = (value: string): [number, number] | undefined => {
    const parts = value.trim().split(/[\s,;]+/)
    const [lat, lon] = parts.map(Number)
    return parts.length === 2 && parts.every((part) => /\d/.test(part)) && Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180
        ? [lat, lon]
        : undefined
}

/**
 * The field of a latitude or a longitude. What is typed takes effect at once, not when the field is left:
 * a press on the sheet takes these controls away before the field could say it was left.
 */
const Coordinate: React.FC<{
    name: string
    /** which of a pasted pair is this field's: 0 the latitude, 1 the longitude */
    part: 0 | 1
    value: number | undefined
    limit: number
    onChange: (value: number) => void
    onPair: (lat: number, lon: number) => void
}> = ({ name, part, value, limit, onChange, onPair }) => {
    const [text, setText] = useState(value === undefined ? '' : String(value))
    const typing = useRef(false)
    // the place changed from outside (a saved point was chosen): the field follows
    useEffect(() => {
        if (!typing.current) {
            setText(value === undefined ? '' : String(value))
        }
    }, [value])
    return (
        <>
            <input
                type='text'
                inputMode='text'
                value={text}
                aria-label={name}
                title={name}
                placeholder={name}
                onFocus={() => (typing.current = true)}
                onBlur={() => (typing.current = false)}
                onPaste={(e) => {
                    const both = pair(e.clipboardData.getData('text'))
                    if (both) {
                        e.preventDefault()
                        setText(String(both[part]))
                        onPair(both[0], both[1])
                    }
                }}
                onChange={(e) => {
                    const typed = e.target.value
                    setText(typed)
                    const n = Number(typed.replace(',', '.'))
                    // "-", "37." and the like are a number on its way: nothing changes until it is one
                    if (/\d/.test(typed) && Number.isFinite(n) && Math.abs(n) <= limit) {
                        onChange(n)
                    }
                }}
            />
        </>
    )
}

const MapPicker = lazyPage(() => import('../MapPicker'))

/** The window with the map: a click puts the place, "Use this place" takes it to the label. */
const PlaceOnMap: React.FC<{ at?: { lat: number; lon: number }; onUse: (lat: number, lon: number) => void; onClose: () => void }> = ({
    at,
    onUse,
    onClose
}) => {
    const [place, setPlace] = useState(at)
    return (
        <Dialog
            title='The place of the map'
            icon='map'
            wide
            onClose={onClose}
            foot={
                <>
                    <span className='dim small grow'>
                        {place ? `${place.lat.toFixed(5)}, ${place.lon.toFixed(5)}` : 'Click the map where the mark is to stand.'}
                    </span>
                    <Button onClick={onClose}>Cancel</Button>
                    <Button
                        variant='primary'
                        disabled={!place}
                        onClick={() => {
                            if (place) {
                                onUse(Number(place.lat.toFixed(5)), Number(place.lon.toFixed(5)))
                            }
                            onClose()
                        }}
                    >
                        Use this place
                    </Button>
                </>
            }
        >
            <div className='label-map-pick'>
                <React.Suspense fallback={<Loading>Loading the map…</Loading>}>
                    <MapPicker
                        at={place}
                        onPick={(lat, lon) => setPlace({ lat, lon })}
                    />
                </React.Suspense>
            </div>
        </Dialog>
    )
}

/**
 * The icon as the printer gets it: the print service cannot draw the icons of the page, so the page draws the
 * chosen one into a small picture (48 x 48, black on nothing) and the label carries it.
 */
const markOf = (svg: SVGElement): Promise<string> =>
    new Promise((resolve) => {
        const copy = svg.cloneNode(true) as SVGElement
        copy.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
        copy.setAttribute('stroke', '#000')
        copy.setAttribute('stroke-width', '2.4')
        const picture = new Image()
        picture.onload = () => {
            const canvas = document.createElement('canvas')
            canvas.width = canvas.height = 48
            canvas.getContext('2d')?.drawImage(picture, 0, 0, 48, 48)
            resolve(canvas.toDataURL('image/png').split(',')[1] ?? '')
        }
        picture.onerror = () => resolve('')
        picture.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(copy))}`
    })

const MapControls: React.FC<ControlsProps<MapBlock>> = ({ block, onChange }) => {
    const unset = block.lat === 0 && block.lon === 0
    const [onMap, setOnMap] = useState(false)
    const [icons, setIcons] = useState<HTMLElement | null>(null)
    const drawn = useRef<HTMLSpanElement>(null)
    // the icon was chosen: its picture for the printer is made from the icon drawn (unseen) here
    useEffect(() => {
        const svg = drawn.current?.querySelector('svg')
        if (!block.icon || !svg) {
            return
        }
        let gone = false
        void markOf(svg).then((mark) => !gone && mark && mark !== block.mark && onChange({ mark }))
        return () => {
            gone = true
        }
    }, [block.icon])
    return (
        <>
            {unset && <span className='label-warn small'>Choose the place the map shows.</span>}
            <Line>
                <Button
                    icon='map'
                    title='Choose the place on the map'
                    onClick={() => setOnMap(true)}
                >
                    On the map
                </Button>
                <PlacePicker onPick={(lat, lon, name) => onChange({ lat: Number(lat.toFixed(5)), lon: Number(lon.toFixed(5)), name })} />
            </Line>
            {onMap && (
                <PlaceOnMap
                    at={unset ? undefined : { lat: block.lat, lon: block.lon }}
                    onUse={(lat, lon) => onChange({ lat, lon })}
                    onClose={() => setOnMap(false)}
                />
            )}
            <Line>
                <Coordinate
                    name='Latitude'
                    part={0}
                    value={unset ? undefined : block.lat}
                    limit={90}
                    onChange={(lat) => onChange({ lat })}
                    onPair={(lat, lon) => onChange({ lat, lon })}
                />
                <Coordinate
                    name='Longitude'
                    part={1}
                    value={unset ? undefined : block.lon}
                    limit={180}
                    onChange={(lon) => onChange({ lon })}
                    onPair={(lat, lon) => onChange({ lat, lon })}
                />
            </Line>
            {/* the mark and the word under it: an icon that opens the icons, and a field */}
            <Line>
                <Button
                    className='icon-only'
                    aria-haspopup='dialog'
                    aria-label={`The mark at the place: ${block.icon ? placeIconTitle(block.icon) : 'a ring'}`}
                    onClick={(e) => setIcons(icons ? null : e.currentTarget)}
                >
                    {block.icon ? (
                        <PlaceIcon
                            name={block.icon}
                            size={16}
                        />
                    ) : (
                        <Icon
                            name='locate'
                            size={16}
                        />
                    )}
                </Button>
                <input
                    type='text'
                    value={block.name}
                    maxLength={60}
                    aria-label='Caption'
                    placeholder='Caption'
                    onChange={(e) => onChange({ name: e.target.value })}
                />
            </Line>
            {icons && (
                <PlaceIconPicker
                    anchor={icons}
                    current={block.icon}
                    onPick={(icon) => onChange(icon ? { icon } : { icon: '', mark: '' })}
                    onClose={() => setIcons(null)}
                />
            )}
            <span
                ref={drawn}
                hidden
            >
                <PlaceIcon
                    name={block.icon}
                    size={48}
                />
            </span>
            <div className='label-controls'>
                <label className='field'>
                    <span className='field-label'>Across the label</span>
                    <select
                        value={block.wide}
                        onChange={(e) => onChange({ wide: Number(e.target.value) })}
                    >
                        {WIDE.map((km) => (
                            <option
                                key={km}
                                value={km}
                            >
                                {km < 1 ? `${km * 1000} m` : `${km} km`}
                            </option>
                        ))}
                    </select>
                </label>
                <Range
                    name='Height'
                    value={Math.round(block.height / DOTS_A_MM)}
                    min={10}
                    max={60}
                    unit=' mm'
                    onChange={(mm) => onChange({ height: mm * DOTS_A_MM })}
                />
            </div>
        </>
    )
}

export const mapPlugin: BlockPlugin<'map'> = {
    type: 'map',
    shape: map(),
    label: 'Map',
    icon: 'map',
    inserts: [{ key: 'map', label: 'Map', icon: 'map', make: () => map() }],
    waitHeight: (block) => block.height,
    Controls: MapControls,
    words: (block) => block.name
}
