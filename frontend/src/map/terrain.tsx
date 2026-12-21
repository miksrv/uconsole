/**
 * Relief over any basemap, from the hub's height tiles (`/tiles/terrain`, hub/tiles.py: Terrain Tiles on
 * AWS, Terrarium PNG, cached by the hub and stored with an offline area). Three looks, each its own switch:
 * hillshade (slopes lit from the north-west), contours (lines of equal height with labels, made in the
 * browser by maplibre-contour from the same tiles) and colour by height. `heightAt` reads one point.
 *
 * The layers go above the basemap's own areas and lines but under its labels and under everything the
 * hub draws on top (layers.tsx): relief is background, it must not hide a road name or a node.
 */
import mlcontour from 'maplibre-contour'
import type { LayerSpecification, Map as MapLibre } from 'maplibre-gl'
import { useEffect } from 'react'

import { TERRAIN_COLORS } from './colors'
import { maplibregl } from './engine'
import { useMap } from './MapView'

/** Stored and served up to this zoom (about 30 m a pixel, the resolution of SRTM); the map stretches it beyond. */
const TERRAIN_MAXZOOM = 12
const URL = `${window.location.origin}/tiles/terrain/{z}/{x}/{y}`

// one DEM source for the whole app: the contours, the hillshade and heightAt share its decoded tiles
let dem: InstanceType<typeof mlcontour.DemSource> | undefined
const demSource = () => {
    if (!dem) {
        dem = new mlcontour.DemSource({ url: URL, encoding: 'terrarium', maxzoom: TERRAIN_MAXZOOM, worker: true, cacheSize: 100 })
        dem.setupMaplibre(maplibregl)
    }
    return dem
}

export interface TerrainShow {
    hillshade: boolean
    contours: boolean
    relief: boolean
}

const DEM = 'terrain-dem'
const CONTOURS = 'terrain-contours'

/** [minor, major] metres between contour lines at a zoom: denser as the map comes closer. */
const THRESHOLDS: Record<number, [number, number]> = {
    9: [500, 1000],
    10: [200, 1000],
    11: [100, 500],
    12: [50, 250],
    13: [25, 100],
    14: [20, 100],
    15: [10, 50],
    16: [5, 25]
}

const layers = (show: TerrainShow, dark: boolean): LayerSpecification[] => [
    ...(show.relief
        ? [
              {
                  id: 'terrain-relief',
                  type: 'color-relief',
                  source: DEM,
                  paint: {
                      // under the sea level nothing: the basemap's water stays as it is
                      'color-relief-color': [
                          'interpolate',
                          ['linear'],
                          ['elevation'],
                          ...TERRAIN_COLORS.flatMap(([metres, colour]) => [metres, colour])
                      ],
                      'color-relief-opacity': dark ? 0.3 : 0.4
                  }
              } as LayerSpecification
          ]
        : []),
    ...(show.hillshade
        ? [
              {
                  id: 'terrain-hillshade',
                  type: 'hillshade',
                  source: DEM,
                  paint: {
                      'hillshade-exaggeration': dark ? 0.45 : 0.35,
                      'hillshade-shadow-color': '#000000',
                      'hillshade-highlight-color': dark ? 'rgba(255,255,255,0.25)' : '#ffffff',
                      'hillshade-accent-color': '#000000'
                  }
              } as LayerSpecification
          ]
        : []),
    ...(show.contours
        ? ([
              {
                  id: 'terrain-contours',
                  type: 'line',
                  source: CONTOURS,
                  'source-layer': 'contours',
                  paint: {
                      // minor lines faint, the major ones (labelled) stronger
                      'line-color': dark ? 'rgb(214,170,120)' : 'rgb(120,80,40)',
                      'line-opacity': ['match', ['get', 'level'], 1, dark ? 0.6 : 0.55, dark ? 0.28 : 0.25],
                      'line-width': ['match', ['get', 'level'], 1, 1.1, 0.6]
                  }
              },
              {
                  id: 'terrain-contour-labels',
                  type: 'symbol',
                  source: CONTOURS,
                  'source-layer': 'contours',
                  filter: ['>', ['get', 'level'], 0],
                  layout: {
                      'symbol-placement': 'line',
                      'text-field': ['concat', ['number-format', ['get', 'ele'], {}], ' m'],
                      'text-font': ['Noto Sans Regular'],
                      'text-size': 10,
                      'text-padding': 40
                  },
                  paint: {
                      'text-color': dark ? 'rgba(214,170,120,0.9)' : 'rgba(110,70,30,0.9)',
                      'text-halo-color': dark ? '#000000' : '#ffffff',
                      'text-halo-width': 1.2
                  }
              }
          ] as LayerSpecification[])
        : [])
]

/**
 * Where relief goes: right under the basemap's first label, so roads, water and land stay under it and every
 * name and everything the hub draws stay above. A raster basemap has no labels: right above the picture.
 */
export const anchor = (map: MapLibre): string | undefined => {
    const style = map.getStyle().layers
    const base = style.findIndex((l) => 'source' in l && (l.source === 'protomaps' || l.source === 'base'))
    const label = style.find((l, i) => i >= base && l.type === 'symbol' && 'source' in l && l.source === 'protomaps')
    if (label) {
        return label.id
    }
    // the first layer above the basemap
    const last = style.reduce((found, l, i) => ('source' in l && (l.source === 'protomaps' || l.source === 'base') ? i : found), -1)
    return style[last + 1]?.id
}

/** The relief layers on the map around it; nothing is fetched while all three are off. */
export const TerrainLayer: React.FC<{ show: TerrainShow }> = ({ show }) => {
    const { map, epoch, dark } = useMap()
    const any = show.hillshade || show.contours || show.relief
    useEffect(() => {
        if (!any) {
            return
        }
        const source = demSource()
        const added = layers(show, dark)
        try {
            if (!map.getSource(DEM)) {
                map.addSource(DEM, {
                    type: 'raster-dem',
                    tiles: [source.sharedDemProtocolUrl],
                    encoding: 'terrarium',
                    tileSize: 256,
                    maxzoom: TERRAIN_MAXZOOM
                })
            }
            if (show.contours && !map.getSource(CONTOURS)) {
                map.addSource(CONTOURS, {
                    type: 'vector',
                    tiles: [
                        source.contourProtocolUrl({
                            thresholds: THRESHOLDS,
                            elevationKey: 'ele',
                            levelKey: 'level',
                            contourLayer: 'contours',
                            overzoom: 1
                        })
                    ],
                    maxzoom: 16
                })
            }
            // under the heat map when it is on (pages/map/HeardHeat.tsx), else under the first label
            const before = map.getLayer('heat-cells') ? 'heat-cells' : anchor(map)
            for (const layer of added) {
                map.addLayer(layer, before && map.getLayer(before) ? before : undefined)
            }
        } catch {
            // the style is being replaced: the next epoch adds them
        }
        return () => {
            try {
                for (const layer of added) {
                    if (map.getLayer(layer.id)) {
                        map.removeLayer(layer.id)
                    }
                }
                for (const id of [CONTOURS, DEM]) {
                    if (map.getSource(id)) {
                        map.removeSource(id)
                    }
                }
            } catch {
                // the map is gone
            }
        }
    }, [map, epoch, dark, any, show.hillshade, show.contours, show.relief]) // eslint-disable-line react-hooks/exhaustive-deps
    return null
}

/**
 * The height of a point in metres, from the height tile of the most detailed zoom (cached by the hub, so it
 * also works offline where the area was stored or looked at). undefined: no tile there and no internet.
 */
export const heightAt = async (lon: number, lat: number): Promise<number | undefined> => {
    const z = TERRAIN_MAXZOOM
    const n = 1 << z
    const fx = ((lon + 180) / 360) * n
    const r = (lat * Math.PI) / 180
    const fy = ((1 - Math.asinh(Math.tan(r)) / Math.PI) / 2) * n
    const x = Math.floor(fx)
    const y = Math.floor(fy)
    try {
        const tile = await demSource().getDemTile(z, x, y)
        const px = Math.min(tile.width - 1, Math.floor((fx - x) * tile.width))
        const py = Math.min(tile.height - 1, Math.floor((fy - y) * tile.height))
        const value = tile.data[py * tile.width + px]
        return Number.isFinite(value) ? value : undefined
    } catch {
        return undefined
    }
}
