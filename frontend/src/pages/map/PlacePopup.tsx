import React, { useEffect, useState } from 'react'

import { Icon } from '../../components/Icon'
import { Popover } from '../../components/Popover'
import { Button } from '../../components/ui'
import type { Place, RouteProfile } from '../../lib/api'
import { FEATURE_COLORS, KIND_COLOR } from '../../map/colors'
import type { CoordFormat, LngLat } from '../../map/geo'
import { PLACE_ICONS, PlaceIcon, placeIconTitle, PlaceMark } from '../../map/placeIcons'
import { Coords, FromOrigin, type Origin, PopupHead, RouteHere, RouteWays } from './Popups'
import { profileOf, timeAndClimb } from './useRoute'
import { KIND_LABEL, measureOf } from './util'

/** All the icons in one grid, the first cell takes the icon away. No search, no last used ones (the user's choice). */
const PlaceIconPicker: React.FC<{ anchor: HTMLElement; current: string; onPick: (icon: string) => void; onClose: () => void }> = ({
    anchor,
    current,
    onPick,
    onClose
}) => (
    <Popover
        anchor={anchor}
        className='emoji-pop'
        label='Icon of the point'
        onClose={onClose}
    >
        <div className='emoji-list'>
            <div className='emoji-grid'>
                {['', ...PLACE_ICONS].map((name) => (
                    <button
                        key={name}
                        type='button'
                        className={name === current ? 'active' : undefined}
                        title={name ? placeIconTitle(name) : 'No icon'}
                        aria-label={name ? placeIconTitle(name) : 'No icon'}
                        aria-pressed={name === current}
                        onClick={() => {
                            onClose()
                            onPick(name)
                        }}
                    >
                        {name ? (
                            <PlaceIcon
                                name={name}
                                size={18}
                            />
                        ) : (
                            <Icon name='close' />
                        )}
                    </button>
                ))}
            </div>
        </div>
    </Popover>
)

interface PlaceProps {
    place: Place
    at: LngLat
    format: CoordFormat
    onFormat: () => void
    origin?: Origin
    onChange: (patch: { name?: string; note?: string; color?: string; icon?: string }) => Promise<void>
    /** make a saved route the active one; `profile` for one drawn by hand */
    onFollow: (profile?: RouteProfile) => void
    onDelete: () => void
    onClose: () => void
    /** ask for the place again: its address comes a moment after it was saved */
    onRefresh: () => void
}

/** The hub finds the address of a new point in a second or two; with no internet it may stay unknown. */
const ADDRESS_ASKS = 4

/** A saved point, route or area: its figures, name, note, colour and, for a point, its icon. */
export const PlacePopup: React.FC<PlaceProps> = ({ place, at, format, onFormat, origin, onChange, onFollow, onDelete, onClose, onRefresh }) => {
    const props = place.properties
    const [name, setName] = useState(props.name)
    const [note, setNote] = useState(props.note)
    const [choosing, setChoosing] = useState<HTMLElement>()
    const [asks, setAsks] = useState(0)
    // only for one just saved: the address of an older one is known, or comes with the next look at the places
    const waiting = props.kind === 'point' && !props.address && asks < ADDRESS_ASKS && Date.now() / 1000 - props.created < 60
    useEffect(() => {
        if (!waiting) {
            return
        }
        const timer = window.setTimeout(() => {
            setAsks((n) => n + 1)
            onRefresh()
        }, 1500)
        return () => window.clearTimeout(timer)
    }, [waiting, asks]) // eslint-disable-line react-hooks/exhaustive-deps
    const dirty = name.trim() !== props.name || note.trim() !== props.note
    const current = props.color || KIND_COLOR[props.kind]
    return (
        <div className='popup'>
            <PopupHead
                title={KIND_LABEL[props.kind]}
                onClose={onClose}
            />
            {props.address && <div className='place-address'>{props.address}</div>}
            {props.kind === 'point' ? (
                <Coords
                    at={at}
                    format={format}
                    onFormat={onFormat}
                />
            ) : (
                <div>{props.route ? `${measureOf(place, format).split(' · ')[0]} · ${timeAndClimb(props.route)}` : measureOf(place, format)}</div>
            )}
            <FromOrigin
                at={at}
                origin={origin}
            />
            {props.kind === 'point' && (
                <RouteHere
                    at={at}
                    label={props.name}
                />
            )}
            {props.kind === 'route' &&
                (props.route ? (
                    <Button
                        icon={profileOf(props.route.profile).icon}
                        title='Follow this route'
                        onClick={() => onFollow()}
                    >
                        Route
                    </Button>
                ) : (
                    <RouteWays
                        title='Follow this route'
                        onPick={onFollow}
                    />
                ))}
            <form
                className='popup-fields'
                onSubmit={(e) => {
                    e.preventDefault()
                    void onChange({ name, note })
                }}
            >
                <div className='place-name'>
                    {props.kind === 'point' && (
                        <button
                            type='button'
                            title='Choose an icon'
                            aria-label='Choose an icon'
                            aria-expanded={Boolean(choosing)}
                            onClick={(e) => setChoosing(choosing ? undefined : e.currentTarget)}
                        >
                            <PlaceMark
                                color={props.color}
                                icon={props.icon}
                            />
                        </button>
                    )}
                    <input
                        value={name}
                        aria-label='Name'
                        onChange={(e) => setName(e.target.value)}
                    />
                </div>
                {choosing && (
                    <PlaceIconPicker
                        anchor={choosing}
                        current={props.icon}
                        onPick={(icon) => void onChange({ icon })}
                        onClose={() => setChoosing(undefined)}
                    />
                )}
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
