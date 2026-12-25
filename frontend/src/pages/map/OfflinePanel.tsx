import type { Map as MapLibre } from 'maplibre-gl'
import React, { useEffect, useState } from 'react'

import { Icon } from '../../components/Icon'
import { Button, ErrorLine, Field, Meter, useConfirm } from '../../components/ui'
import { api, type MapDownload, type MapRegion, type TileArea, type TileDownload, type TileSource } from '../../lib/api'
import { formatBytes, timeAgo } from '../../lib/format'
import { around, type Bbox, boxOf, formatBox, type LngLat } from '../../map/geo'
import { slug } from './util'

interface Props {
    map: MapLibre | null
    /** The area picked for a download. */
    box?: Bbox
    onBox: (box?: Bbox) => void
    /** Start picking the area with two clicks on the map. */
    onPick: () => void
    picking: boolean
    /** Where the device is, for "around me". */
    here?: LngLat
    regions: MapRegion[]
    vectorJob: MapDownload | null
    sources: TileSource[]
    areas: TileArea[]
    rasterJob: TileDownload | null
    onChanged: () => void
    /** Move the map to an area and make the outlines visible. */
    onShow: (bbox: Bbox) => void
}

const VECTOR = ':vector'

/** From the least to the most detailed: each level also holds everything above it, and weighs more. */
const VECTOR_DETAIL = [
    { zoom: 10, label: 'Low: towns and main roads' },
    { zoom: 12, label: 'Medium: all roads' },
    { zoom: 14, label: 'High: streets and buildings' },
    { zoom: 15, label: 'Highest: house numbers' }
]

/** What a raster zoom adds, for the Detail list. */
const RASTER_HINT: Record<number, string> = {
    8: 'region',
    9: 'region',
    10: 'towns',
    11: 'towns',
    12: 'roads',
    13: 'roads',
    14: 'streets',
    15: 'streets, buildings',
    16: 'paths, buildings',
    17: 'paths, buildings',
    18: 'house numbers',
    19: 'house numbers'
}

/** Store a part of a map on the device, and see and manage what is stored. */
export const OfflinePanel: React.FC<Props> = ({
    map,
    box,
    onBox,
    onPick,
    picking,
    here,
    regions,
    vectorJob,
    sources,
    areas,
    rasterJob,
    onChanged,
    onShow
}) => {
    const confirm = useConfirm()
    const [sourceId, setSourceId] = useState(VECTOR)
    const [maxzoom, setMaxzoom] = useState(14)
    const [radius, setRadius] = useState(25)
    const [title, setTitle] = useState('')
    // the heights of the same area too: the relief (hillshade, contours, colour) works there offline
    const [terrain, setTerrain] = useState(true)
    const [estimate, setEstimate] = useState<{ bytes: number; tiles?: number; limit?: number }>()
    const [busy, setBusy] = useState<string>()
    const [error, setError] = useState<string>()

    const maps = sources.filter((s) => !s.overlay)
    const source = maps.find((s) => s.id === sourceId)
    const top = source ? source.maxzoom : 15
    const zoom = Math.min(maxzoom, top)
    const running = vectorJob?.state === 'running' || rasterJob?.state === 'running'

    // The downloads started here (by their start time): when they have all ended well, the picked area
    // is no longer a pick but a stored map, drawn with the other stored outlines. A failed one keeps it
    // for another try.
    const [mine, setMine] = useState<{ vector?: number; raster?: number }>({})
    useEffect(() => {
        const ended = (job: MapDownload | TileDownload | null, started?: number) =>
            started === undefined || (job !== null && job.started === started && job.state !== 'running')
        if ((mine.vector === undefined && mine.raster === undefined) || !ended(vectorJob, mine.vector) || !ended(rasterJob, mine.raster)) {
            return
        }
        const failed = [mine.vector !== undefined && vectorJob, mine.raster !== undefined && rasterJob].some((job) => job && job.state === 'failed')
        setMine({})
        if (!failed) {
            onBox(undefined)
        }
    }, [vectorJob, rasterJob, mine]) // eslint-disable-line react-hooks/exhaustive-deps
    const boxKey = box?.join(',')

    // a raster estimate is arithmetic on the device: keep it current; a vector one asks the internet, on request
    useEffect(() => {
        setEstimate(undefined)
        setError(undefined)
        if (!box || !source) {
            return
        }
        // an answer for the box or zoom left behind must not count: the estimate also says whether Download is allowed
        let gone = false
        const timer = window.setTimeout(() => {
            api.tiles
                .estimate({ source: source.id, bbox: box, maxzoom: zoom, terrain })
                .then((answer) => !gone && setEstimate(answer))
                .catch((e: Error) => !gone && setError(e.message))
        }, 300)
        return () => {
            gone = true
            window.clearTimeout(timer)
        }
    }, [boxKey, sourceId, zoom, terrain]) // eslint-disable-line react-hooks/exhaustive-deps

    const run = async (key: string, action: () => Promise<void>) => {
        setBusy(key)
        setError(undefined)
        try {
            await action()
        } catch (e) {
            setError((e as Error).message)
        } finally {
            setBusy(undefined)
        }
    }

    /** A change of what is stored or running: a failure is shown, and the lists are read again either way. */
    const change = (key: string, action: () => Promise<unknown>) =>
        run(key, async () => {
            try {
                await action()
            } finally {
                onChanged()
            }
        })

    const viewBox = () => {
        if (map) {
            const b = map.getBounds()
            onBox(boxOf([b.getWest(), b.getSouth()], [b.getEast(), b.getNorth()]))
        }
    }

    const tooMany = estimate?.tiles !== undefined && estimate.limit !== undefined && estimate.tiles > estimate.limit
    const defaultTitle = `${source ? source.title : 'Map'} ${new Date().toLocaleDateString()}`

    /** The file name of a new map. Another area never replaces a stored one, only the same map downloaded again does. */
    const fileFor = (name: string) => {
        const base = slug(name)
        let file = base
        for (let n = 2; regions.some((r) => r.name === file && !((r.title ?? r.name) === name && sameBox(r.bbox, box!))); n++) {
            file = `${base}-${n}`
        }
        return file
    }

    const download = () =>
        run('download', async () => {
            const name = title.trim() || defaultTitle
            if (source) {
                const job = await api.tiles.download({ source: source.id, bbox: box!, maxzoom: zoom, title: name, terrain })
                setMine({ raster: job.started })
            } else {
                const job = await api.maps.download({ name: fileFor(name), title: name, bbox: box!, maxzoom: zoom })
                // the vector map comes from its own job; the heights go the raster way at the same time
                const heights = terrain ? await api.tiles.download({ source: 'terrain', bbox: box!, maxzoom: zoom, title: name }) : undefined
                setMine({ vector: job.started, raster: heights?.started })
            }
            setTitle('')
            onChanged()
        })

    // The heights stored with a map are part of that map: not a row of their own, counted in its size and
    // deleted with it. They are found by the map's name and area (the download gives both the same).
    const terrainSource = sources.find((s) => s.overlay)
    // while they load, they and their vector map are one download: one size, one progress, one Cancel
    const alive = (job: MapDownload | TileDownload) => job.state === 'running' || job.state === 'done'
    const together =
        running &&
        vectorJob !== null &&
        rasterJob?.source === 'terrain' &&
        rasterJob.title === vectorJob.title &&
        Math.abs(rasterJob.started - vectorJob.started) < 60 &&
        alive(vectorJob) &&
        alive(rasterJob)
    const tileBytes = terrainSource?.tiles ? terrainSource.size / terrainSource.tiles : 40_000
    const mapJob = together
        ? { title: vectorJob.title, done: vectorJob.done + rasterJob.done * tileBytes, total: vectorJob.total + rasterJob.total * tileBytes }
        : vectorJob?.state === 'running'
          ? vectorJob
          : undefined
    const heights = areas.filter((a) => a.source === 'terrain')
    const sameBox = (a: number[], b: number[]) => a.every((v, i) => Math.abs(v - b[i]) < 1e-4)
    const heightsOf = (title: string | undefined, bbox: number[]) => heights.filter((h) => h.title === title && sameBox(h.bbox, bbox))
    const heightBytes = (list: TileArea[]) =>
        terrainSource && terrainSource.tiles > 0 ? Math.round((list.reduce((n, h) => n + h.tiles, 0) * terrainSource.size) / terrainSource.tiles) : 0
    const paired = new Set([
        ...regions.flatMap((r) => heightsOf(r.title ?? r.name, r.bbox)),
        ...areas.flatMap((a) => (a.source === 'terrain' ? [] : heightsOf(a.title, a.bbox)))
    ])
    // heights whose map is gone stay listed, so they can be removed
    const shownAreas = areas.filter((a) => a.source !== 'terrain' || !paired.has(a))
    const dropHeights = (list: TileArea[]) => Promise.all(list.map((h) => api.tiles.removeArea(h.id, true)))

    const remove = async (what: string, message: string, action: () => Promise<unknown>) => {
        if (await confirm({ title: `${what}?`, message, confirm: 'Delete', danger: true, icon: 'delete' })) {
            await change('remove', action)
        }
    }

    return (
        <div className='rows'>
            <div className='pane-body'>
                <div className='stack'>
                    <span className='field-label'>Area</span>
                    <div className='row wrap'>
                        <Button
                            variant={picking ? 'primary' : undefined}
                            icon='area'
                            aria-pressed={picking}
                            title='Click two opposite corners on the map'
                            onClick={onPick}
                        >
                            {picking ? 'Click two corners…' : 'Draw on the map'}
                        </Button>
                        <Button
                            disabled={!map}
                            title='The part of the map on the screen'
                            onClick={viewBox}
                        >
                            Map view
                        </Button>
                        <span className='btn-group'>
                            <Button
                                disabled={!here}
                                title={here ? 'A square around the uConsole' : 'No GPS fix and no station location'}
                                onClick={() => here && onBox(around(here[1], here[0], radius))}
                            >
                                Around me
                            </Button>
                            <select
                                className='filter'
                                aria-label='Radius'
                                value={radius}
                                onChange={(e) => {
                                    setRadius(Number(e.target.value))
                                    if (here) {
                                        onBox(around(here[1], here[0], Number(e.target.value)))
                                    }
                                }}
                            >
                                {[5, 10, 25, 50, 100, 200].map((r) => (
                                    <option
                                        key={r}
                                        value={r}
                                    >
                                        {r} km
                                    </option>
                                ))}
                            </select>
                        </span>
                    </div>
                    <div className='dim small'>
                        {box ? (
                            <>
                                Selected: <strong>{formatBox(box)}</strong>, outlined on the map.{' '}
                                <button
                                    type='button'
                                    className='link'
                                    onClick={() => onBox(undefined)}
                                >
                                    Clear
                                </button>
                            </>
                        ) : (
                            'Pick the area to store: it is outlined on the map before anything is downloaded.'
                        )}
                    </div>
                </div>
                <div className='form-grid'>
                    <Field label='Map'>
                        <select
                            value={sourceId}
                            onChange={(e) => setSourceId(e.target.value)}
                        >
                            <option value={VECTOR}>Vector map (Protomaps)</option>
                            {maps.map((s) => (
                                <option
                                    key={s.id}
                                    value={s.id}
                                    disabled={!s.bulk}
                                >
                                    {s.title}
                                    {s.bulk ? '' : ' (stored while browsing only)'}
                                </option>
                            ))}
                        </select>
                    </Field>
                    <Field
                        label='Detail'
                        hint='Down the list: more detail, a bigger download.'
                    >
                        <select
                            value={zoom}
                            onChange={(e) => setMaxzoom(Number(e.target.value))}
                        >
                            {source
                                ? Array.from({ length: top - 7 }, (_, i) => i + 8).map((z) => (
                                      <option
                                          key={z}
                                          value={z}
                                      >
                                          Zoom {z}
                                          {RASTER_HINT[z] ? `: ${RASTER_HINT[z]}` : ''}
                                          {z === 8 ? ' (least detail)' : z === top ? ' (most detail)' : ''}
                                      </option>
                                  ))
                                : VECTOR_DETAIL.map((d) => (
                                      <option
                                          key={d.zoom}
                                          value={d.zoom}
                                      >
                                          {d.label}
                                      </option>
                                  ))}
                        </select>
                    </Field>
                    <label
                        className='check wide'
                        title='Heights of the same area: hillshade, contours and colour by height work there offline'
                    >
                        <input
                            type='checkbox'
                            checked={terrain}
                            onChange={(e) => setTerrain(e.target.checked)}
                        />
                        <span>
                            With relief <span className='dim small'>(a few MB more)</span>
                        </span>
                    </label>
                    <Field
                        label='Name'
                        className='wide'
                    >
                        <input
                            value={title}
                            placeholder={defaultTitle}
                            onChange={(e) => setTitle(e.target.value)}
                        />
                    </Field>
                </div>
                <div className='row between wrap'>
                    <span className={`small ${tooMany ? 'warn-text' : 'dim'}`}>
                        {!box
                            ? 'No area selected.'
                            : estimate
                              ? tooMany
                                  ? `${estimate.tiles!.toLocaleString()} tiles: over the limit of ${estimate.limit!.toLocaleString()}. Pick a smaller area or less detail.`
                                  : `About ${formatBytes(estimate.bytes)}${estimate.tiles !== undefined ? ` · ${estimate.tiles.toLocaleString()} tiles` : ''}`
                              : source
                                ? 'Counting…'
                                : 'Check the size before downloading.'}
                    </span>
                    <span className='row'>
                        {!source && (
                            <Button
                                busy={busy === 'estimate'}
                                disabled={!box}
                                onClick={() =>
                                    run('estimate', async () => {
                                        const [vector, heights] = await Promise.all([
                                            api.maps.estimate(box!, zoom),
                                            terrain ? api.tiles.estimate({ source: 'terrain', bbox: box!, maxzoom: zoom }) : undefined
                                        ])
                                        setEstimate({ bytes: vector.bytes + (heights?.bytes ?? 0) })
                                    })
                                }
                            >
                                Size
                            </Button>
                        )}
                        <Button
                            variant='primary'
                            icon='download'
                            busy={busy === 'download'}
                            disabled={!box || running || tooMany}
                            onClick={download}
                        >
                            Download
                        </Button>
                    </span>
                </div>
                {mapJob && (
                    <div className='stack'>
                        <Meter
                            value={(100 * mapJob.done) / Math.max(mapJob.total, 1)}
                            tone='ink'
                            label='Download'
                        />
                        <div className='row between'>
                            <span className='dim small'>
                                {mapJob.title}: {formatBytes(mapJob.done)} of {formatBytes(mapJob.total)}
                            </span>
                            <Button
                                size='sm'
                                onClick={() =>
                                    void change('cancel', async () => {
                                        await Promise.all([
                                            vectorJob?.state === 'running' && api.maps.cancel(),
                                            together && rasterJob.state === 'running' && api.tiles.cancel()
                                        ])
                                        if (together) {
                                            // the heights that came down belong to a map that will not be there
                                            const stored = (await api.tiles.list()).areas
                                            await dropHeights(
                                                stored.filter(
                                                    (a) => a.source === 'terrain' && a.title === rasterJob.title && a.time >= rasterJob.started
                                                )
                                            )
                                        }
                                    })
                                }
                            >
                                Cancel
                            </Button>
                        </div>
                    </div>
                )}
                {!together && rasterJob?.state === 'running' && (
                    <div className='stack'>
                        <Meter
                            value={(100 * rasterJob.done) / Math.max(rasterJob.total, 1)}
                            tone='ink'
                            label='Download'
                        />
                        <div className='row between'>
                            <span className='dim small'>
                                {rasterJob.title}: {rasterJob.done.toLocaleString()} of {rasterJob.total.toLocaleString()} tiles
                                {rasterJob.failed > 0 && `, ${rasterJob.failed} failed`}
                            </span>
                            <Button
                                size='sm'
                                onClick={() => void change('cancel', api.tiles.cancel)}
                            >
                                Cancel
                            </Button>
                        </div>
                    </div>
                )}
                {vectorJob?.state === 'failed' && <ErrorLine error={`Download failed: ${String(vectorJob.error)}`} />}
                {rasterJob?.state === 'failed' && <ErrorLine error={`Download failed: ${String(rasterJob.error)}`} />}
                {rasterJob?.state === 'done' && rasterJob.failed > 0 && (
                    <div className='dim small'>
                        {rasterJob.title}: {rasterJob.failed} tiles could not be fetched. Download the same area again to fill the gaps.
                    </div>
                )}
                <ErrorLine error={error} />
                <div className='dim small'>Needs internet. What is stored works anywhere. Maps you look at are stored too, square by square.</div>
            </div>

            <div className='rows-title'>Stored on the uConsole</div>
            {regions.map((r) => (
                <div
                    key={`v-${r.name}`}
                    className='pick-row'
                >
                    <button
                        type='button'
                        className='pick'
                        title='Show on the map'
                        onClick={() => onShow(r.bbox)}
                    >
                        <span className='ellipsis'>{r.title ?? r.name}</span>
                        <span className='dim small'>
                            Vector · {formatBytes(r.size + heightBytes(heightsOf(r.title ?? r.name, r.bbox)))} · zoom {r.maxzoom}
                            {r.downloaded ? ` · ${timeAgo(r.downloaded)}` : ''}
                            {r.roads === 'missing' && ' · finishing when online'}
                        </span>
                    </button>
                    <Button
                        variant='ghost'
                        size='sm'
                        aria-label={`Delete ${r.title ?? r.name}`}
                        title='Delete'
                        onClick={() =>
                            remove(
                                'Delete this map',
                                `"${r.title ?? r.name}" (${formatBytes(r.size + heightBytes(heightsOf(r.title ?? r.name, r.bbox)))}) is removed from the uConsole.`,
                                () => Promise.all([api.maps.remove(r.name), dropHeights(heightsOf(r.title ?? r.name, r.bbox))])
                            )
                        }
                    >
                        <Icon name='delete' />
                    </Button>
                </div>
            ))}
            {shownAreas.map((a) => (
                <div
                    key={`r-${a.id}`}
                    className='pick-row'
                >
                    <button
                        type='button'
                        className='pick'
                        title='Show on the map'
                        onClick={() => onShow(a.bbox)}
                    >
                        <span className='ellipsis'>{a.title}</span>
                        <span className='dim small'>
                            {sources.find((s) => s.id === a.source)?.title ?? a.source} · {a.tiles.toLocaleString()} tiles · zoom {a.maxzoom}
                            {!a.complete && ' · incomplete'} · {timeAgo(a.time)}
                        </span>
                    </button>
                    <Button
                        variant='ghost'
                        size='sm'
                        aria-label={`Forget ${a.title}`}
                        title='Remove the outline. The tiles stay until the map source is cleared.'
                        onClick={() =>
                            void change('forget', () =>
                                Promise.all([
                                    api.tiles.removeArea(a.id, a.source === 'terrain'),
                                    dropHeights(a.source === 'terrain' ? [] : heightsOf(a.title, a.bbox))
                                ])
                            )
                        }
                    >
                        <Icon name='close' />
                    </Button>
                </div>
            ))}
            {sources
                .filter((s) => s.tiles > 0 && !s.overlay)
                .map((s) => (
                    <div
                        key={`c-${s.id}`}
                        className='layer-row'
                    >
                        <span className='grow ellipsis'>
                            {s.title}
                            <span className='dim small'>
                                {' '}
                                · {s.tiles.toLocaleString()} tiles · {formatBytes(s.size)}
                            </span>
                        </span>
                        <Button
                            size='sm'
                            title='Delete every stored tile of this map'
                            onClick={() =>
                                remove(
                                    `Clear ${s.title}`,
                                    `${s.tiles.toLocaleString()} stored tiles (${formatBytes(s.size)}) are removed from the uConsole.`,
                                    () => api.tiles.clear(s.id)
                                )
                            }
                        >
                            Clear
                        </Button>
                    </div>
                ))}
            {regions.length === 0 && shownAreas.length === 0 && !sources.some((s) => s.tiles > 0 && !s.overlay) && (
                <div className='pane-body dim small'>Nothing is stored for offline use yet.</div>
            )}
        </div>
    )
}
