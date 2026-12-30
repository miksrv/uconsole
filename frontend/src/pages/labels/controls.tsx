import React, { useEffect, useRef, useState } from 'react'

import type { IconName } from '../../components/Icon'
import { Button } from '../../components/ui'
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

/** A point saved on the map, as the controls of a place need it. */
export interface SavedPoint {
    id: string
    lat: number
    lon: number
    name: string
}

/** The points saved on the map, and the one that stands at `at`. Asked when the controls open. */
export const useSavedPoints = (at?: { lat: number; lon: number }) => {
    const [points, setPoints] = useState<SavedPoint[]>()
    const [failed, setFailed] = useState(false)
    const load = () =>
        api.places.list().then(
            ({ features }) => {
                setFailed(false)
                setPoints(
                    features.flatMap(({ id, geometry, properties }) =>
                        geometry.type === 'Point' ? [{ id: String(id), lat: geometry.coordinates[1], lon: geometry.coordinates[0], name: properties.name ?? '' }] : []
                    )
                )
            },
            () => setFailed(true)
        )
    useEffect(() => {
        void load()
    }, [])
    const current = at && points?.find((point) => short(point.lat) === short(at.lat) && short(point.lon) === short(at.lon))
    return { points, failed, load, current }
}

/** The points saved on the map as a list; the one the block stands at is shown chosen. One control of a `Line`. */
export const PlacePicker: React.FC<{ saved: ReturnType<typeof useSavedPoints>; onPick: (point: SavedPoint) => void }> = ({
    saved: { points, failed, load, current },
    onPick
}) => (
    <select
        aria-label='A point saved on the map'
        title='Take a point saved on the map'
        value={current?.id ?? ''}
        disabled={!failed && !points?.length}
        // the hub did not answer: a press asks again
        onFocus={() => failed && void load()}
        onChange={(e) => {
            const point = points?.find((one) => one.id === e.target.value)
            if (point) {
                onPick(point)
            }
        }}
    >
        <option value=''>{failed ? 'Not loaded: try again' : points && !points.length ? 'No saved points' : 'Saved point'}</option>
        {points?.map((point) => (
            <option
                key={point.id}
                value={point.id}
            >
                {point.name || `Point ${point.id}`}
            </option>
        ))}
    </select>
)
