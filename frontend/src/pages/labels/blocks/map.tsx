import React, { useEffect, useRef, useState } from 'react'

import { Icon } from '../../../components/Icon'
import { Button } from '../../../components/ui'
import { PlaceIcon, placeIconTitle } from '../../../map/placeIcons'
import { PlaceIconPicker } from '../../map/PlaceIconPicker'

import { Line, Range } from '../controls'
import { DOTS_A_MM, type MapBlock } from '../model'
import { PlaceFields } from '../PlaceFields'
import type { BlockPlugin, ControlsProps } from '../plugin'

export const map = (patch: Partial<MapBlock> = {}): MapBlock => ({ type: 'map', lat: 0, lon: 0, wide: 2, height: 240, name: '', icon: '', mark: '', ...patch })

/** km across the label (MAP_WIDE of hub/labels.py) */
const WIDE = [0.5, 1, 2, 5, 10, 25, 100]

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
            <PlaceFields
                lat={unset ? undefined : block.lat}
                lon={unset ? undefined : block.lon}
                // a field emptied or half typed leaves the map where it was
                // the caption that came with a saved point leaves with it
                onChange={({ lat = block.lat, lon = block.lon }, name, before) =>
                    (lat !== block.lat || lon !== block.lon || name !== undefined) &&
                    onChange({ lat, lon, name: name ?? (before && block.name === before ? '' : block.name) })
                }
            />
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
