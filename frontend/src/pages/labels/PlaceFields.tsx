import React, { useEffect, useRef, useState } from 'react'

import { lazyPage } from '../../components/PageGuard'
import { Button, Dialog, Loading } from '../../components/ui'

import { Line, pair, PlacePicker, useSavedPoints } from './controls'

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
    /** undefined: emptied, or not a coordinate (yet) */
    onChange: (value: number | undefined) => void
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
                    onChange(/\d/.test(typed) && Number.isFinite(n) && Math.abs(n) <= limit ? n : undefined)
                }}
            />
        </>
    )
}

const MapPicker = lazyPage(() => import('./MapPicker'))

/** The window with the map: a click puts the place, "Use this place" takes it to the label. */
const PlaceOnMap: React.FC<{ at?: { lat: number; lon: number }; locate?: boolean; onUse: (lat: number, lon: number) => void; onClose: () => void }> = ({
    at,
    locate,
    onUse,
    onClose
}) => {
    const [place, setPlace] = useState(at)
    return (
        <Dialog
            title='The place'
            icon='map'
            wide
            onClose={onClose}
            foot={
                <>
                    <span className='dim small grow'>
                        {place ? `${place.lat.toFixed(5)}, ${place.lon.toFixed(5)}` : 'Click the map to choose the place.'}
                    </span>
                    <Button onClick={onClose}>Cancel</Button>
                    <Button
                        variant='primary'
                        disabled={!place}
                        onClick={() => {
                            if (place) {
                                onUse(short(place.lat), short(place.lon))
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
                        locate={locate}
                        onPick={(lat, lon) => setPlace({ lat, lon })}
                    />
                </React.Suspense>
            </div>
        </Dialog>
    )
}

const short = (degrees: number): number => Number(degrees.toFixed(5))

/**
 * The place of a block: chosen on a map, taken from the points saved on the map, or typed. One for every block
 * that has a place (the map, the code of a place).
 */
export const PlaceFields: React.FC<{
    lat: number | undefined
    lon: number | undefined
    /** the window with the map can ask the GPS where the uConsole is */
    locate?: boolean
    /**
     * Another place, only what changed of it; undefined: that field holds no coordinate now. `name`: of the saved
     * point, when one was taken; `before`: of the saved point the block stood at until now.
     */
    onChange: (place: { lat?: number; lon?: number }, name?: string, before?: string) => void
}> = ({ lat, lon, locate, onChange }) => {
    const [onMap, setOnMap] = useState(false)
    // an old label can hold anything that was typed: a map stops working at a latitude of 122
    const at = lat === undefined || lon === undefined || Math.abs(lat) > 90 || Math.abs(lon) > 180 ? undefined : { lat, lon }
    const saved = useSavedPoints(at)
    const change = (place: { lat?: number; lon?: number }, name?: string) => {
        const now = { lat, lon, ...place }
        // "37.80" typed over "37.8" is the same place: its name stays
        if (name !== undefined || now.lat !== lat || now.lon !== lon) {
            onChange(place, name, saved.current?.name)
        }
    }
    const both = (lat: number, lon: number) => change({ lat, lon })
    return (
        <>
            <Line>
                <Button
                    icon='map'
                    title='Choose the place on the map'
                    onClick={() => setOnMap(true)}
                >
                    On the map
                </Button>
                <PlacePicker
                    saved={saved}
                    onPick={(point) => change({ lat: short(point.lat), lon: short(point.lon) }, point.name)}
                />
            </Line>
            {onMap && (
                <PlaceOnMap
                    at={at}
                    locate={locate}
                    onUse={both}
                    onClose={() => setOnMap(false)}
                />
            )}
            <Line>
                <Coordinate
                    name='Latitude'
                    part={0}
                    value={lat}
                    limit={90}
                    onChange={(lat) => change({ lat })}
                    onPair={both}
                />
                <Coordinate
                    name='Longitude'
                    part={1}
                    value={lon}
                    limit={180}
                    onChange={(lon) => change({ lon })}
                    onPair={both}
                />
            </Line>
        </>
    )
}
