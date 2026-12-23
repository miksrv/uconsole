/**
 * `#/map/sensor/<id>`: every place where one sensor was heard (Sensors window > Where > Map, Places in the
 * map's sensor popup). Its own heat map: a soft spot per place coloured by how strong the signal was there
 * (blue weak, red strong, on the scale of this sensor's own weakest and strongest), a small dot in the middle
 * of each, the strongest one larger: the best guess of where the sensor itself is. The heat map of everything
 * is hidden meanwhile (pages/Map.tsx).
 */
import type * as GeoJSON from 'geojson'
import type { ExpressionSpecification } from 'maplibre-gl'
import React, { useMemo } from 'react'

import { Button } from '../../components/ui'
import type { SensorDetail, SensorPlace } from '../../lib/api'
import { plural, timeAgo } from '../../lib/format'
import { HEAT_RAMP, HEAT_RAMP_CSS, SENSOR_COLORS } from '../../map/colors'
import { type Bbox, boundsOf, type LngLat } from '../../map/geo'
import { EMPTY, useMapLayers } from '../../map/MapView'
import { KindChip } from '../sensors/KindChip'
import { sensorTitle } from '../sensors/fields'

export interface SensorOnMap {
    id: number
    sensor: SensorDetail
    places: SensorPlace[]
}

const strongest = (places: SensorPlace[]) =>
    places.reduce<SensorPlace | undefined>((best, p) => (!best || (p.rssi ?? -999) > (best.rssi ?? -999) ? p : best), undefined)

/** The weakest and the strongest signal among the places, dB; undefined when none has a figure. */
const signalRange = (places: SensorPlace[]): [number, number] | undefined => {
    const levels = places.flatMap((p) => (p.rssi === null ? [] : [p.rssi]))
    return levels.length ? [Math.min(...levels), Math.max(...levels)] : undefined
}

/** The view that shows every place. */
export const sensorBounds = (places: SensorPlace[]): Bbox | undefined => boundsOf(places.map((p) => [p.lon, p.lat] as LngLat))

export const SensorPlacesLayer: React.FC<{ shown?: SensorOnMap }> = ({ shown }) => {
    const color = shown ? SENSOR_COLORS[shown.sensor.kind] : SENSOR_COLORS.other
    const best = shown && strongest(shown.places)
    const spots = useMemo<GeoJSON.FeatureCollection>(() => {
        if (!shown) {
            return EMPTY
        }
        const range = signalRange(shown.places)
        // 0 weakest .. 1 strongest; one level only (or none known): all in the middle of the scale
        const level = (p: SensorPlace) => (!range || p.rssi === null ? 0 : range[1] > range[0] ? (p.rssi - range[0]) / (range[1] - range[0]) : 0.6)
        return {
            type: 'FeatureCollection',
            // the weak first: where the sensor was heard both weak and strong, the strong shows
            features: [...shown.places]
                .sort((a, b) => level(a) - level(b))
                .map((p) => ({
                    type: 'Feature',
                    geometry: { type: 'Point', coordinates: [p.lon, p.lat] },
                    // (the colour travels with the data: the layers are built once, before the sensor is known)
                    properties: { s: level(p), best: p === best, color }
                }))
        }
    }, [shown, best, color])
    useMapLayers(
        'sensor-places',
        spots,
        (dark) => [
            // the soft spot under each dot: the signal there
            {
                id: 'sensor-heat',
                type: 'circle',
                paint: {
                    'circle-radius': ['interpolate', ['exponential', 1.6], ['zoom'], 11, 8, 15, 20, 18, 46, 20, 80],
                    'circle-blur': 0.9,
                    'circle-opacity': 0.9,
                    'circle-color': ['interpolate', ['linear'], ['get', 's'], ...HEAT_RAMP.flatMap(([at, c]) => [(at - 0.12) / 0.88, c])] as ExpressionSpecification
                }
            },
            {
                id: 'sensor-places',
                type: 'circle',
                paint: {
                    'circle-radius': ['case', ['get', 'best'], 6.5, 3],
                    'circle-color': ['get', 'color'],
                    'circle-stroke-color': dark ? '#000' : '#fff',
                    'circle-stroke-width': ['case', ['get', 'best'], 2, 1]
                }
            }
        ],
        Boolean(shown)
    )
    return null
}

/** The bar at the bottom of the map while a sensor's places are shown: what it is, how many, close. */
export const SensorPlacesBar: React.FC<{ shown?: SensorOnMap; loading: boolean; onClose: () => void }> = ({ shown, loading, onClose }) => {
    const best = shown && strongest(shown.places)
    const range = shown && signalRange(shown.places)
    return (
        <div className='map-drawbar floating sensor-bar'>
            <span className='row drawbar-figures'>
                {shown ? (
                    <>
                        <KindChip kind={shown.sensor.kind} />
                        <strong>{sensorTitle(shown.sensor)}</strong>
                        {shown.places.length
                            ? `${plural(shown.places.length, 'place')}${best ? `, strongest ${timeAgo(best.time)}` : ''}`
                            : 'not placed yet'}
                        {range && (
                            <span
                                className='heat-legend sensor-legend'
                                title='The colour of a spot: how strong the signal of this sensor was there'
                            >
                                <span>{Math.round(range[0]) || 0}</span>
                                <i style={{ background: HEAT_RAMP_CSS }} />
                                <span>{Math.round(range[1]) || 0} dB</span>
                            </span>
                        )}
                    </>
                ) : loading ? (
                    'Reading where the sensor was heard…'
                ) : (
                    'No such sensor'
                )}
            </span>
            <Button
                icon='close'
                onClick={onClose}
            >
                Close
            </Button>
        </div>
    )
}
