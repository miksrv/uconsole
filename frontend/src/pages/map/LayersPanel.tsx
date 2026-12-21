import React, { useState } from 'react'

import { Icon } from '../../components/Icon'
import { Button, ErrorLine, Field, Switch, useConfirm, useToast } from '../../components/ui'
import { api, type TileSource } from '../../lib/api'
import { formatBytes } from '../../lib/format'
import { type Basemap, FLAVORS, type Flavor } from '../../map/engine'
import { COORD_FORMATS, type CoordFormat } from '../../map/geo'
import { COLORS, WEATHER_COLOR } from '../../map/colors'
import type { TerrainShow } from '../../map/terrain'

export type LayerKey = 'gps' | 'station' | 'nodes' | 'weather' | 'aircraft' | 'sondes' | 'tracks' | 'points' | 'routes' | 'areas'

export const LAYERS: { key: LayerKey; label: string; color: string; ring?: boolean }[] = [
    { key: 'gps', label: 'My position', color: COLORS.gps },
    { key: 'station', label: 'Saved location', color: COLORS.station, ring: true },
    { key: 'nodes', label: 'Mesh nodes', color: COLORS.node },
    { key: 'weather', label: 'Weather from mesh nodes', color: WEATHER_COLOR.light },
    { key: 'aircraft', label: 'Aircraft', color: COLORS.aircraft },
    { key: 'sondes', label: 'Weather balloons', color: COLORS.sonde },
    { key: 'tracks', label: 'Tracks', color: COLORS.track },
    { key: 'points', label: 'Points', color: COLORS.point },
    { key: 'routes', label: 'Routes', color: COLORS.route },
    { key: 'areas', label: 'Areas', color: COLORS.area }
]

interface Props {
    basemaps: Basemap[]
    current?: string
    onPick: (id: string) => void
    flavor: Flavor
    onFlavor: (flavor: Flavor) => void
    show: Record<LayerKey, boolean>
    onShow: (key: LayerKey, on: boolean) => void
    /** What a layer has to show right now, next to its name. */
    notes: Partial<Record<LayerKey, string>>
    coords: CoordFormat
    onCoords: (format: CoordFormat) => void
    sources: TileSource[]
    onSourcesChanged: () => void
    relief: TerrainShow
    onRelief: (key: keyof TerrainShow, on: boolean) => void
    /** the heat map's rows (pages/map/HeardHeat.tsx) */
    heat: React.ReactNode
    /** weather alerts, earthquakes, wildfires (pages/map/Hazards.tsx) */
    hazards: React.ReactNode
}

const RELIEF: { key: keyof TerrainShow; label: string; note: string }[] = [
    { key: 'hillshade', label: 'Hillshade', note: 'Slopes shaded as if lit from the north-west' },
    { key: 'contours', label: 'Contours', note: 'Lines of equal height, labelled in metres; closer together as you zoom in' },
    { key: 'relief', label: 'Colour by height', note: 'Green low ground, yellow and brown higher, white peaks' }
]

const AddSource: React.FC<{ onAdded: () => void }> = ({ onAdded }) => {
    const [open, setOpen] = useState(false)
    const [title, setTitle] = useState('')
    const [url, setUrl] = useState('')
    const [maxzoom, setMaxzoom] = useState(18)
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState<string>()

    if (!open) {
        return (
            <Button
                icon='add'
                onClick={() => setOpen(true)}
            >
                Add a map source
            </Button>
        )
    }
    return (
        <form
            className='stack'
            onSubmit={async (e) => {
                e.preventDefault()
                setBusy(true)
                setError(undefined)
                try {
                    await api.tiles.addSource({ title, url, maxzoom, attribution: '' })
                    setOpen(false)
                    setTitle('')
                    setUrl('')
                    onAdded()
                } catch (err) {
                    setError((err as Error).message)
                } finally {
                    setBusy(false)
                }
            }}
        >
            <Field label='Name'>
                <input
                    value={title}
                    required
                    placeholder='My topo map'
                    onChange={(e) => setTitle(e.target.value)}
                />
            </Field>
            <Field
                label='Tile address'
                hint='An XYZ raster service. Check that its terms allow storing tiles.'
            >
                <input
                    value={url}
                    required
                    placeholder='https://example.org/{z}/{x}/{y}.png'
                    onChange={(e) => setUrl(e.target.value)}
                />
            </Field>
            <Field label='Most detailed zoom'>
                <input
                    type='number'
                    min={1}
                    max={22}
                    value={maxzoom}
                    onChange={(e) => setMaxzoom(Number(e.target.value))}
                />
            </Field>
            <ErrorLine error={error} />
            <div className='row'>
                <Button
                    type='submit'
                    variant='primary'
                    busy={busy}
                >
                    Add
                </Button>
                <Button onClick={() => setOpen(false)}>Cancel</Button>
            </div>
        </form>
    )
}

/** Which map is drawn, how, and what is shown on top of it. */
export const LayersPanel: React.FC<Props> = ({
    basemaps,
    current,
    onPick,
    flavor,
    onFlavor,
    show,
    onShow,
    notes,
    coords,
    onCoords,
    sources,
    onSourcesChanged,
    relief,
    onRelief,
    heat,
    hazards
}) => {
    const confirm = useConfirm()
    const toast = useToast()
    const active = basemaps.find((b) => b.id === current)
    return (
        <div className='rows'>
            <div className='rows-title'>Map</div>
            {basemaps.map((basemap) => {
                const source = basemap.kind === 'raster' ? sources.find((s) => s.id === basemap.source) : undefined
                return (
                    <div
                        key={basemap.id}
                        className={`pick-row${current === basemap.id ? ' active' : ''}`}
                    >
                        <button
                            type='button'
                            className='pick'
                            aria-pressed={current === basemap.id}
                            onClick={() => onPick(basemap.id)}
                        >
                            <span className='ellipsis'>{basemap.title}</span>
                            <span className='dim small'>
                                {basemap.note}
                                {source && source.tiles > 0 && ` ${source.tiles.toLocaleString()} tiles stored (${formatBytes(source.size)}).`}
                            </span>
                        </button>
                        {source?.custom && (
                            <Button
                                variant='ghost'
                                className='close-btn'
                                aria-label={`Remove ${basemap.title}`}
                                title='Remove this source and its stored tiles'
                                onClick={async () => {
                                    if (
                                        await confirm({
                                            title: 'Remove this map source?',
                                            message: `"${basemap.title}" and its stored tiles are removed from the uConsole.`,
                                            confirm: 'Remove',
                                            danger: true,
                                            icon: 'delete'
                                        })
                                    ) {
                                        try {
                                            await api.tiles.removeSource(source.id)
                                            onSourcesChanged()
                                        } catch (e) {
                                            toast((e as Error).message, 'error')
                                        }
                                    }
                                }}
                            >
                                <Icon name='delete' />
                            </Button>
                        )}
                    </div>
                )
            })}
            <div className='pane-body'>
                {active?.kind === 'vector' && (
                    <Field label='Look of the vector map'>
                        <select
                            value={flavor}
                            onChange={(e) => onFlavor(e.target.value as Flavor)}
                        >
                            {FLAVORS.map((f) => (
                                <option
                                    key={f.value}
                                    value={f.value}
                                >
                                    {f.label}
                                </option>
                            ))}
                        </select>
                    </Field>
                )}
                <AddSource onAdded={onSourcesChanged} />
            </div>

            <div className='rows-title'>Shown on the map</div>
            {LAYERS.map((layer) => (
                <div
                    key={layer.key}
                    className='layer-row'
                >
                    <i
                        className='dot'
                        style={layer.ring ? { border: `2px solid ${layer.color}` } : { background: layer.color }}
                    />
                    <span className='grow ellipsis'>
                        {layer.label}
                        {notes[layer.key] && <span className='dim small'> · {notes[layer.key]}</span>}
                    </span>
                    <Switch
                        on={show[layer.key]}
                        onChange={(on) => onShow(layer.key, on)}
                        label={layer.label}
                    />
                </div>
            ))}
            <div className='rows-title'>Hazards</div>
            {hazards}
            <div className='rows-title'>Heard on the way</div>
            {heat}
            <div className='rows-title'>Relief</div>
            {RELIEF.map((r) => (
                <div
                    key={r.key}
                    className='layer-row'
                    title={r.note}
                >
                    <Icon
                        name='relief'
                        size={14}
                    />
                    <span className='grow ellipsis'>{r.label}</span>
                    <Switch
                        on={relief[r.key]}
                        onChange={(on) => onRelief(r.key, on)}
                        label={r.label}
                    />
                </div>
            ))}
            <div className='pane-body dim small'>
                Heights from Terrain Tiles (SRTM, USGS): kept on the uConsole once looked at, and stored with an offline area when "With relief" is
                ticked there.
            </div>
            <div className='pane-body'>
                <Field label='Coordinates'>
                    <select
                        value={coords}
                        onChange={(e) => onCoords(e.target.value as CoordFormat)}
                    >
                        {COORD_FORMATS.map((f) => (
                            <option
                                key={f.value}
                                value={f.value}
                            >
                                {f.label}
                            </option>
                        ))}
                    </select>
                </Field>
            </div>
        </div>
    )
}
