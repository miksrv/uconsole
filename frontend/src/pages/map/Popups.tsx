import React, { useEffect, useState } from 'react'

import { Icon } from '../../components/Icon'
import { Button, Skeleton, useToast } from '../../components/ui'
import type { Place } from '../../lib/api'
import { copyText } from '../../lib/clipboard'
import { bearing, type CoordFormat, distance, formatBearing, formatCoord, formatDistance, type LngLat } from '../../map/geo'
import { FEATURE_COLORS, KIND_COLOR } from '../../map/colors'
import { KIND_LABEL, measureOf } from './util'

/** Where things are measured from: the GPS fix, else the saved station. */
export interface Origin {
    at: LngLat
    label: string
}

export const PopupHead: React.FC<{ title: React.ReactNode; lead?: React.ReactNode; onClose: () => void }> = ({ title, lead, onClose }) => (
    <div className='popup-head'>
        {lead}
        <strong className='grow ellipsis'>{title}</strong>
        <Button
            variant='ghost'
            className='close-btn'
            aria-label='Close'
            onClick={onClose}
        >
            <Icon name='close' />
        </Button>
    </div>
)

/** The coordinates as text in a format, and a function that copies them and says so. */
const useCoords = (at: LngLat, format: CoordFormat): [string, () => Promise<void>] => {
    const toast = useToast()
    const text = formatCoord(at[1], at[0], format)
    const copy = async () => {
        if (await copyText(text)) {
            toast(`Copied ${text}`)
        } else {
            toast('This browser does not let the page copy. Select the text instead.', 'error')
        }
    }
    return [text, copy]
}

/** Coordinates as a read-only field: a click on the text switches the format, the button copies. */
const Coords: React.FC<{ at: LngLat; format: CoordFormat; onFormat: () => void }> = ({ at, format, onFormat }) => {
    const [text, copy] = useCoords(at, format)
    return (
        <div className='coords'>
            <button
                type='button'
                className='coords-text'
                title='Switch the coordinate format'
                onClick={onFormat}
            >
                {text}
            </button>
            <button
                type='button'
                className='coords-copy'
                aria-label='Copy the coordinates'
                title='Copy'
                onClick={() => void copy()}
            >
                <Icon
                    name='copy'
                    size={14}
                />
            </button>
        </div>
    )
}

/** Coordinates inside a line of text: they look like a link, a click copies them. */
export const CoordsInline: React.FC<{ at: LngLat; format?: CoordFormat }> = ({ at, format = 'dd' }) => {
    const [text, copy] = useCoords(at, format)
    return (
        <button
            type='button'
            className='coords-inline'
            title='Copy the coordinates'
            onClick={() => void copy()}
        >
            {text}
        </button>
    )
}

/** How far a point is and in which direction: one line, nothing without an origin. `plain`: inside a block that is already gray and small. */
export const FromOrigin: React.FC<{ at: LngLat; origin?: Origin; plain?: boolean }> = ({ at, origin, plain }) =>
    origin ? (
        <div className={plain ? undefined : 'dim small'}>
            From {origin.label}: {formatDistance(distance(origin.at, at))}, azimuth {formatBearing(bearing(origin.at, at))}
        </div>
    ) : null

interface LocationProps {
    at: LngLat
    format: CoordFormat
    onFormat: () => void
    origin?: Origin
    onSave: (name: string) => Promise<void>
    onMeasure: () => void
    onClose: () => void
}

/** The height of the ground there, from the hub's height tiles (stored or fetched): a skeleton while it comes. */
const Height: React.FC<{ at: LngLat }> = ({ at }) => {
    const [height, setHeight] = useState<number | null>()
    useEffect(() => {
        let gone = false
        setHeight(undefined)
        // loaded on demand: this file is also used outside the maps (CoordsInline), where MapLibre must not come along
        void import('../../map/terrain').then((terrain) => terrain.heightAt(at[0], at[1])).then((h) => !gone && setHeight(h ?? null))
        return () => {
            gone = true
        }
    }, [at[0], at[1]]) // eslint-disable-line react-hooks/exhaustive-deps
    if (height === null) {
        return <div className='dim small'>Height: unknown here (no height tile stored and no internet)</div>
    }
    return (
        <div className='dim small'>
            Height:{' '}
            {height === undefined ? (
                <Skeleton width='6ch' />
            ) : (
                <>
                    {Math.round(height).toLocaleString()} m <span className='dim'>({Math.round(height * 3.28084).toLocaleString()} ft)</span>
                </>
            )}
        </div>
    )
}

/** A right click on the map: where it is, how high, how far, and what to do with it. */
export const LocationPopup: React.FC<LocationProps> = ({ at, format, onFormat, origin, onSave, onMeasure, onClose }) => {
    const [name, setName] = useState('')
    const [busy, setBusy] = useState(false)
    return (
        <div className='popup'>
            <PopupHead
                title='Location'
                onClose={onClose}
            />
            <Coords
                at={at}
                format={format}
                onFormat={onFormat}
            />
            <Height at={at} />
            <FromOrigin
                at={at}
                origin={origin}
            />
            <form
                className='popup-form'
                onSubmit={async (e) => {
                    e.preventDefault()
                    setBusy(true)
                    try {
                        await onSave(name)
                    } finally {
                        setBusy(false)
                    }
                }}
            >
                <input
                    value={name}
                    placeholder='Name of the point'
                    aria-label='Name of the point'
                    onChange={(e) => setName(e.target.value)}
                />
                <Button
                    type='submit'
                    variant='primary'
                    busy={busy}
                >
                    Save
                </Button>
            </form>
            <Button
                icon='ruler'
                onClick={onMeasure}
            >
                Measure from here
            </Button>
        </div>
    )
}

interface PlaceProps {
    place: Place
    at: LngLat
    format: CoordFormat
    onFormat: () => void
    origin?: Origin
    onChange: (patch: { name?: string; note?: string; color?: string }) => Promise<void>
    onDelete: () => void
    onClose: () => void
}

/** A saved point, route or area: its figures, name, note and colour. */
export const PlacePopup: React.FC<PlaceProps> = ({ place, at, format, onFormat, origin, onChange, onDelete, onClose }) => {
    const props = place.properties
    const [name, setName] = useState(props.name)
    const [note, setNote] = useState(props.note)
    const dirty = name.trim() !== props.name || note.trim() !== props.note
    const current = props.color || KIND_COLOR[props.kind]
    return (
        <div className='popup'>
            <PopupHead
                title={KIND_LABEL[props.kind]}
                onClose={onClose}
            />
            {props.kind === 'point' ? (
                <Coords
                    at={at}
                    format={format}
                    onFormat={onFormat}
                />
            ) : (
                <div>{measureOf(place, format)}</div>
            )}
            <FromOrigin
                at={at}
                origin={origin}
            />
            <form
                className='popup-fields'
                onSubmit={(e) => {
                    e.preventDefault()
                    void onChange({ name, note })
                }}
            >
                <input
                    value={name}
                    aria-label='Name'
                    onChange={(e) => setName(e.target.value)}
                />
                <textarea
                    value={note}
                    rows={2}
                    placeholder='Note: water, shelter, hazard…'
                    aria-label='Note'
                    onChange={(e) => setNote(e.target.value)}
                />
                <div className='swatches'>
                    {FEATURE_COLORS.map((color, index) => (
                        <button
                            key={color}
                            type='button'
                            className={`swatch${current === color ? ' active' : ''}`}
                            style={{ background: color }}
                            aria-label={`Colour ${index + 1}`}
                            aria-pressed={current === color}
                            onClick={() => void onChange({ color })}
                        />
                    ))}
                </div>
                <div className='row between'>
                    <Button
                        icon='delete'
                        onClick={onDelete}
                    >
                        Delete
                    </Button>
                    <span className='row'>
                        <Button
                            href={`/api/features/export?format=gpx&ids=${props.id}`}
                            title='Download as GPX'
                        >
                            GPX
                        </Button>
                        <Button
                            type='submit'
                            variant='primary'
                            disabled={!dirty}
                        >
                            Save
                        </Button>
                    </span>
                </div>
            </form>
        </div>
    )
}

interface InfoProps {
    title: string
    /** what it is about, in the plain text colour */
    lines: (string | undefined | false)[]
    /** the rest (ids, times, details), gray and small, under the main lines */
    notes?: (string | undefined | false)[]
    at: LngLat
    format: CoordFormat
    onFormat: () => void
    origin?: Origin
    onClose: () => void
    children?: React.ReactNode
}

/** Where a point is, as a gray line under its facts: the coordinates copy on a click, then how far it is. */
export const PointPlace: React.FC<{ at: LngLat; format: CoordFormat; origin?: Origin }> = ({ at, format, origin }) => (
    <div className='popup-place dim small'>
        <div>
            <CoordsInline
                at={at}
                format={format}
            />
        </div>
        <FromOrigin
            at={at}
            origin={origin}
            plain
        />
    </div>
)

/** A point on a map (aircraft, track, hazard, something heard): read only. */
export const InfoPopup: React.FC<InfoProps> = ({ title, lines, notes, at, format, origin, onClose, children }) => {
    const shown = notes?.filter(Boolean) ?? []
    return (
        <div className='popup'>
            <PopupHead
                title={title}
                onClose={onClose}
            />
            {lines.filter(Boolean).map((line) => (
                <div key={String(line)}>{line}</div>
            ))}
            {shown.length > 0 && (
                <div className='popup-notes dim small'>
                    {shown.map((line) => (
                        <div key={String(line)}>{line}</div>
                    ))}
                </div>
            )}
            <PointPlace
                at={at}
                format={format}
                origin={origin}
            />
            {children}
        </div>
    )
}
