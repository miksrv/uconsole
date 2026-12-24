/**
 * MapLibre set up once for the whole app, and the styles of the basemaps.
 *
 * A basemap is either vector (Protomaps PMTiles: the areas stored on the device, drawn as one map by
 * stored.ts, or the online planet build through the hub) or raster (a tile service cached by the hub: /tiles/<source>/z/x/y).
 */
import 'maplibre-gl/dist/maplibre-gl.css'

// the bundler moves MapLibre away from its worker file: point it at the copied worker
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url'

import { layers, namedFlavor } from '@protomaps/basemaps'
import * as maplibregl from 'maplibre-gl'
import { Protocol } from 'pmtiles'

import type { Theme } from '../lib/theme'
import { STORED, storedTile } from './stored'

maplibregl.setWorkerUrl(workerUrl)

// one pmtiles:// protocol for the whole app
const protocol = new Protocol()
maplibregl.addProtocol('pmtiles', protocol.tile)
maplibregl.addProtocol('stored', storedTile)

export { maplibregl }

const ORIGIN = window.location.origin

export type Basemap =
    | { id: string; kind: 'vector'; title: string; note?: string; url: string; maxzoom: number }
    | { id: string; kind: 'raster'; title: string; note?: string; source: string; maxzoom: number; attribution: string }

/** How a vector map is drawn. `auto` follows the theme of the hub. */
export type Flavor = 'auto' | 'light' | 'dark' | 'white' | 'grayscale' | 'black'

export const FLAVORS: { value: Flavor; label: string }[] = [
    { value: 'auto', label: 'Same as the hub' },
    { value: 'light', label: 'Light' },
    { value: 'dark', label: 'Dark' },
    { value: 'grayscale', label: 'Grayscale' },
    { value: 'white', label: 'White (for printing)' },
    { value: 'black', label: 'Black (night)' }
]

const flavorOf = (theme: Theme, flavor: Flavor) => (flavor === 'auto' ? theme : flavor)

/** Whether what is drawn is dark: overlays pick their outline from it. A raster map counts as light. */
export const isDark = (basemap: Basemap, theme: Theme, flavor: Flavor): boolean =>
    basemap.kind === 'vector' && ['dark', 'black'].includes(flavorOf(theme, flavor))

/**
 * How far the map may be zoomed in: a little past the data, where it is still readable. The vector map has one
 * limit, that of the planet build: with less detailed areas stored, going offline must not zoom the map out.
 */
export const maxZoomOf = (basemap: Basemap): number => (basemap.kind === 'vector' ? 18 : basemap.maxzoom + 2)

export const styleOf = (basemap: Basemap, theme: Theme, flavor: Flavor): maplibregl.StyleSpecification => {
    const glyphs = `${ORIGIN}/map-assets/fonts/{fontstack}/{range}.pbf`
    if (basemap.kind === 'raster') {
        return {
            version: 8,
            glyphs,
            sources: {
                base: {
                    type: 'raster',
                    tiles: [`${ORIGIN}/tiles/${basemap.source}/{z}/{x}/{y}`],
                    tileSize: 256,
                    maxzoom: basemap.maxzoom,
                    attribution: basemap.attribution
                }
            },
            layers: [
                // squares that are not cached and cannot be fetched stay this colour
                { id: 'background', type: 'background', paint: { 'background-color': theme === 'dark' ? '#22211f' : '#e4e2dc' } },
                { id: 'base', type: 'raster', source: 'base' }
            ]
        }
    }
    const name = flavorOf(theme, flavor)
    return {
        version: 8,
        glyphs,
        sprite: `${ORIGIN}/map-assets/sprites/v4/${name}`,
        sources: {
            protomaps: {
                type: 'vector',
                ...(basemap.url.startsWith(STORED)
                    ? // sparse: a tile that is not stored is cut out of the nearest one above it
                      { tiles: [`${basemap.url}/{z}/{x}/{y}`], maxzoom: basemap.maxzoom, sparse: true }
                    : { url: `pmtiles://${ORIGIN}${basemap.url}` }),
                attribution: '© OpenStreetMap contributors, Protomaps'
            }
        },
        layers: layers('protomaps', namedFlavor(name), { lang: 'en' })
    }
}
