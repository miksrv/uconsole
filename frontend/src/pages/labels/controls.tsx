import React, { useEffect, useRef, useState } from 'react'

import type { IconName } from '../../components/Icon'
import { Button, useToast } from '../../components/ui'
import { api } from '../../lib/api'

export const Check: React.FC<{ on: boolean; onChange: (on: boolean) => void; children: React.ReactNode }> = ({ on, onChange, children }) => (
    <label className='check'>
        <input
            type='checkbox'
            checked={on}
            onChange={(e) => onChange(e.target.checked)}
        />
        {children}
    </label>
)

export const Range: React.FC<{ name: string; value: number; min: number; max: number; step?: number; unit?: string; onChange: (value: number) => void }> = ({
    name,
    value,
    min,
    max,
    step = 5,
    unit = '',
    onChange
}) => (
    <label className='field'>
        <span className='field-label'>
            {name} <span className='dim'>{`${value > 0 && min < 0 ? '+' : ''}${value}${unit}`}</span>
        </span>
        <input
            type='range'
            min={min}
            max={max}
            step={step}
            value={value}
            onChange={(e) => onChange(Number(e.target.value))}
            // back to the middle with a double click
            onDoubleClick={() => min < 0 && onChange(0)}
        />
    </label>
)

/** A button of the bar that is on or off (bold, a side). It does not take the cursor out of the text. */
export const Tool: React.FC<{ icon: IconName; label: string; on?: boolean; disabled?: boolean; onClick: () => void }> = ({
    icon,
    label,
    on,
    disabled,
    onClick
}) => (
    <Button
        size='sm'
        variant='ghost'
        icon={icon}
        className={on ? 'on' : undefined}
        aria-label={label}
        aria-pressed={on}
        disabled={disabled}
        onMouseDown={(e) => e.preventDefault()}
        onClick={onClick}
    />
)

/**
 * Whether these controls are still on the page. A change that comes after a wait (a picture sent, the hotspot
 * asked) is for the block the controls were opened for: with another block in their place it is dropped.
 */
export const useAlive = (): React.RefObject<boolean> => {
    const alive = useRef(true)
    useEffect(() => {
        alive.current = true
        return () => {
            alive.current = false
        }
    }, [])
    return alive
}

/** A pair pasted into either field ("37.8, -122.4") fills both. Only pasted: typed, "55,75" is one number with a comma. */
export const pair = (value: string): [number, number] | undefined => {
    const parts = value.trim().split(/[\s,;]+/)
    const [lat, lon] = parts.map(Number)
    return parts.length === 2 && parts.every((part) => /\d/.test(part)) && Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180
        ? [lat, lon]
        : undefined
}

/** Controls side by side on one line, sharing its width; a button with only an icon keeps its square. */
export const Line: React.FC<{ children: React.ReactNode }> = ({ children }) => <div className='label-line'>{children}</div>

const short = (degrees: number): string => degrees.toFixed(5)

/**
 * The points saved on the map as a list; the one the block stands at is shown chosen. One control of a `Line`.
 * `before`: the name of the point that was chosen until now.
 */
export const PlacePicker: React.FC<{
    at?: { lat: number; lon: number }
    onPick: (lat: number, lon: number, name: string, before?: string) => void
}> = ({ at, onPick }) => {
    const toast = useToast()
    const [places, setPlaces] = useState<Array<{ id: string; lat: number; lon: number; name: string }>>()
    useEffect(() => {
        api.places.list().then(
            ({ features }) =>
                setPlaces(
                    features.flatMap(({ id, geometry, properties }) =>
                        geometry.type === 'Point' ? [{ id: String(id), lat: geometry.coordinates[1], lon: geometry.coordinates[0], name: properties.name ?? '' }] : []
                    )
                ),
            (e: Error) => {
                toast(e.message, 'error')
                setPlaces([])
            }
        )
        // asked once, when the controls open
    }, [])
    const current = at && places?.find((place) => short(place.lat) === short(at.lat) && short(place.lon) === short(at.lon))
    return (
        <select
            aria-label='A point saved on the map'
            title='Take a point saved on the map'
            value={current?.id ?? ''}
            disabled={!places?.length}
            onChange={(e) => {
                const place = places?.find((one) => one.id === e.target.value)
                if (place) {
                    onPick(place.lat, place.lon, place.name, current?.name)
                }
            }}
        >
            <option value=''>{places && !places.length ? 'No saved points' : 'Saved point'}</option>
            {places?.map((place) => (
                <option
                    key={place.id}
                    value={place.id}
                >
                    {place.name || `Point ${place.id}`}
                </option>
            ))}
        </select>
    )
}
