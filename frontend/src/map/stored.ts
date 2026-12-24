/**
 * Every vector area stored on the uConsole as one map: a MapLibre protocol `stored://<set>/{z}/{x}/{y}`.
 *
 * An area is a PMTiles file cut from the Protomaps planet build: whole tiles, from zoom 0 to the area's
 * own maxzoom. So a tile is the same in every area that has it, areas join and overlap without clipping,
 * and any of them can answer. A tile no area has is answered as a 404: the source is `sparse`
 * (engine.ts), so MapLibre cuts the piece out of the nearest tile above that is there, labels included.
 * That fills in for a less detailed area next to a detailed one, and for the land around the areas.
 */
import { AJAXError, type RequestParameters } from 'maplibre-gl'
import { PMTiles, SharedPromiseCache } from 'pmtiles'

import type { MapRegion } from '../lib/api'
import type { Bbox } from './geo'

export const STORED = 'stored://'

interface Area {
    url: string
    bbox?: Bbox
    maxzoom: number
}

/** What the planet build goes to: an area stored without its details may be as deep. */
const PLANET_MAXZOOM = 15

// a set of areas never changes: a new list is a new set with a new address, so the map draws itself again
const sets = new Map<string, Area[]>()
const setIds = new Map<string, string>()

// headers and directories of all the files together, the least used go first
const directories = new SharedPromiseCache(200)
const archives = new Map<string, PMTiles>()

/** The stored areas as one map; undefined when there are none. The same areas always give the same address. */
export const storedMap = (regions: MapRegion[]): { url: string; maxzoom: number } | undefined => {
    if (!regions.length) {
        return undefined
    }
    // the newest build first: where areas overlap, the fresher map is drawn whatever the order of downloads
    const areas = [...regions]
        .sort((a, b) => (b.build ?? '').localeCompare(a.build ?? '') || (b.downloaded ?? 0) - (a.downloaded ?? 0) || a.name.localeCompare(b.name))
        .map((r): Area => ({
            // an area stored again under its old name is another file: its old directories must not be used
            url: `/maps/${encodeURIComponent(r.name)}.pmtiles?v=${Math.round(r.downloaded ?? r.size)}`,
            bbox: r.bbox,
            maxzoom: r.maxzoom ?? PLANET_MAXZOOM
        }))
    const key = JSON.stringify(areas)
    let id = setIds.get(key)
    if (!id) {
        id = String(setIds.size + 1)
        setIds.set(key, id)
        sets.set(id, areas)
    }
    return { url: `${STORED}${id}`, maxzoom: Math.max(...areas.map((a) => a.maxzoom)) }
}

const tileX = (lon: number, z: number) => ((lon + 180) / 360) * 2 ** z
const tileY = (lat: number, z: number) => ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * 2 ** z

/** Whether the area can have the tile: spares reading the directories of the files that are elsewhere. */
const covers = ({ bbox, maxzoom }: Area, z: number, x: number, y: number): boolean => {
    if (z > maxzoom) {
        return false
    }
    if (!bbox) {
        return true
    }
    const [west, south, east, north] = bbox
    return x + 1 >= tileX(west, z) && x <= tileX(east, z) && y + 1 >= tileY(north, z) && y <= tileY(south, z)
}

const readTile = async (url: string, z: number, x: number, y: number, signal: AbortSignal): Promise<ArrayBuffer | undefined> => {
    let archive = archives.get(url)
    if (!archive) {
        archive = new PMTiles(url, directories)
        archives.set(url, archive)
    }
    try {
        return (await archive.getZxy(z, x, y, signal))?.data
    } catch (error) {
        if (!signal.aborted) {
            // pmtiles keeps a header or directory that failed to load as failed for good: read them again next time
            for (const key of directories.cache.keys()) {
                if (key === url || key.startsWith(`${url}|`)) {
                    directories.cache.delete(key)
                }
            }
        }
        throw error
    }
}

/** Answers MapLibre's requests for `stored://` tiles. */
export const storedTile = async ({ url }: RequestParameters, { signal }: AbortController): Promise<{ data: ArrayBuffer }> => {
    const [id, z, x, y] = url.slice(STORED.length).split('/')
    let failure: unknown
    for (const area of sets.get(id) ?? []) {
        if (!covers(area, +z, +x, +y)) {
            continue
        }
        try {
            const data = await readTile(area.url, +z, +x, +y, signal)
            if (data) {
                return { data }
            }
        } catch (error) {
            signal.throwIfAborted()
            // a deleted file is a tile that is not there; anything else is a failure, unless another area has the tile
            if (!(error instanceof Error && error.message.endsWith('response code: 404'))) {
                failure = error
            }
        }
    }
    throw failure ?? new AJAXError(404, 'Not stored', url, new Blob())
}
