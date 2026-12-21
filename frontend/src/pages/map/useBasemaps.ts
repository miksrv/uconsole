import { useMemo } from 'react'

import { api, type MapOnline, type MapRegion, type TileSource } from '../../lib/api'
import { MAP_PREFS_KEY, readPrefs } from '../../lib/prefs'
import { usePoll } from '../../lib/usePoll'
import type { Basemap, Flavor } from '../../map/engine'
import type { LngLat } from '../../map/geo'
import type { TerrainShow } from '../../map/terrain'

/** The one vector map: online while there is internet, else a map stored in Offline maps. */
const VECTOR = 'vector'

const inside = ([lon, lat]: LngLat, [west, south, east, north]: [number, number, number, number]) =>
    lon >= west && lon <= east && lat >= south && lat <= north

/**
 * The maps to choose from. Stored vector maps are not choices of their own (user's choice 2026-12-16):
 * there is one "Vector map", drawn from the internet while the hub has it and from the uConsole without
 * it (the stored map around `near`, else the latest stored one). Stored maps are managed in Offline maps.
 * Height tiles (`overlay`) are relief, never a basemap.
 */
export const basemapList = (online: MapOnline | null | undefined, regions: MapRegion[], sources: TileSource[], near?: LngLat): Basemap[] => {
    const list: Basemap[] = []
    const stored = (near && regions.find((r) => inside(near, r.bbox))) ?? [...regions].sort((a, b) => (b.downloaded ?? 0) - (a.downloaded ?? 0))[0]
    if (online) {
        list.push({
            id: VECTOR,
            kind: 'vector',
            title: 'Vector map',
            note: `The whole world, sharp at any zoom. Online now${regions.length ? '; without internet the maps stored in Offline maps are drawn' : ''}.`,
            url: `/maps/online/${online.build}`,
            maxzoom: online.maxzoom
        })
    } else if (stored) {
        list.push({
            id: VECTOR,
            kind: 'vector',
            title: 'Vector map',
            note: `No internet: the map stored on the uConsole (${stored.title ?? stored.name}, zoom ${stored.maxzoom}).`,
            url: `/maps/${stored.name}.pmtiles`,
            maxzoom: stored.maxzoom,
            bbox: stored.bbox
        })
    }
    for (const s of sources.filter((s) => !s.overlay)) {
        list.push({
            id: `raster:${s.id}`,
            kind: 'raster',
            title: s.title,
            note: s.note,
            source: s.id,
            maxzoom: s.maxzoom,
            attribution: s.attribution
        })
    }
    return list
}

/** The chosen map if it is still there (the old ids of single vector maps mean the vector map); else the vector map, any stored raster. */
export const pickBasemap = (list: Basemap[], chosen: string | undefined, sources: TileSource[]): Basemap | undefined =>
    list.find((b) => b.id === (chosen?.startsWith('vector') ? VECTOR : chosen)) ??
    list.find((b) => b.id === VECTOR) ??
    list.find((b) => b.kind === 'raster' && (sources.find((s) => s.id === b.source)?.tiles ?? 0) > 0) ??
    list[0]

/** Whether the map is drawn from the internet right now. */
export const fromInternet = (basemap: Basemap | undefined, online: MapOnline | null | undefined) =>
    basemap?.kind === 'vector' ? basemap.url.startsWith('/maps/online/') : Boolean(online)

const NO_RELIEF: TerrainShow = { hillshade: false, contours: false, relief: false }

/**
 * The basemap for a small map on another page: the one chosen on the Map page if it is still there,
 * else the vector map (online or stored), any stored raster. With it the Map page's theme and relief
 * (hillshade, contours, colour by height), so every map looks the same: switched on the Map page only.
 */
export const useBasemap = (): { basemap?: Basemap; flavor: Flavor; relief: TerrainShow; ready: boolean } => {
    const maps = usePoll(api.maps.list, 60000)
    const tiles = usePoll(api.tiles.list, 60000)
    const ready = Boolean((maps.data || maps.error) && (tiles.data || tiles.error))

    return useMemo(() => {
        const chosen = readPrefs<{ basemap?: string; flavor?: Flavor; relief?: Partial<TerrainShow>; view?: { center: LngLat } }>(MAP_PREFS_KEY, {})
        const sources = tiles.data?.sources ?? []
        const list = basemapList(maps.data?.online, maps.data?.regions ?? [], sources, chosen.view?.center)
        return {
            basemap: ready ? pickBasemap(list, chosen.basemap, sources) : undefined,
            flavor: chosen.flavor ?? 'auto',
            relief: { ...NO_RELIEF, ...chosen.relief },
            ready
        }
    }, [ready, maps.data, tiles.data])
}
