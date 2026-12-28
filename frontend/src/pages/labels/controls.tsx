import React, { useEffect, useRef, useState } from 'react'

import type { IconName } from '../../components/Icon'
import { Button, useToast } from '../../components/ui'
import { api, type Place } from '../../lib/api'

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

/** The points saved on the map, asked when a block wants one. */
const usePlaces = () => {
    const toast = useToast()
    const [places, setPlaces] = useState<Place[]>()
    const [busy, setBusy] = useState(false)
    const load = async () => {
        setBusy(true)
        try {
            const points = (await api.places.list()).features.filter((p) => p.geometry.type === 'Point')
            setPlaces(points)
            if (!points.length) {
                toast('No points are saved on the map yet.')
            }
        } catch (e) {
            toast((e as Error).message, 'error')
        } finally {
            setBusy(false)
        }
    }
    return { places, busy, load }
}

/** Controls side by side on one line, sharing its width; a button with only an icon keeps its square. */
export const Line: React.FC<{ children: React.ReactNode }> = ({ children }) => <div className='label-line'>{children}</div>

/** Pick one of the points saved on the map: a button first, the list once it was asked. One control of a `Line`. */
export const PlacePicker: React.FC<{ onPick: (lat: number, lon: number, name: string) => void }> = ({ onPick }) => {
    const { places, busy, load } = usePlaces()
    return places?.length ? (
        <select
            aria-label='A point saved on the map'
            value=''
            onChange={(e) => {
                const place = places.find((p) => String(p.id) === e.target.value)
                if (place?.geometry.type === 'Point') {
                    const [lon, lat] = place.geometry.coordinates
                    onPick(lat, lon, place.properties.name ?? '')
                }
            }}
        >
            <option value=''>Saved point…</option>
            {places.map((place) => (
                <option
                    key={place.id}
                    value={place.id}
                >
                    {place.properties.name || `Point ${place.id}`}
                </option>
            ))}
        </select>
    ) : (
        <Button
            icon='location'
            busy={busy}
            title='Take a point saved on the map'
            onClick={() => void load()}
        >
            Saved point
        </Button>
    )
}
