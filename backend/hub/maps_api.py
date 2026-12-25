"""Map routes: offline regions and the online map, raster tiles, places, the live map, GPS and tracks."""

import asyncio
import re
import time

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fastapi.responses import FileResponse
from pydantic import BaseModel

from . import adsb_api, auth, btinfo, companions, features, gps, heard, location, maps, meshdb, sondes_api, tiles, trackheard, trackrec
from .mesh_api import _mesh_db
from .web import snapshot

router = APIRouter()


class RegionBody(BaseModel):
    bbox: list[float]
    maxzoom: int


class DownloadBody(RegionBody):
    name: str
    title: str


class FeatureBody(BaseModel):
    kind: str
    geometry: dict
    name: str = ''
    note: str = ''
    color: str = ''
    icon: str = ''


class FeaturePatch(BaseModel):
    name: str | None = None
    note: str | None = None
    color: str | None = None
    icon: str | None = None
    geometry: dict | None = None


class TileSourceBody(BaseModel):
    title: str
    url: str
    maxzoom: int = 18
    attribution: str = ''


class TileAreaBody(BaseModel):
    source: str
    bbox: list[float]
    maxzoom: int
    minzoom: int = 0
    title: str = ''
    # the heights of the same area too (relief over the map)
    terrain: bool = False


class TrackStartBody(BaseModel):
    name: str | None = None


class BluetoothMineBody(BaseModel):
    address: str
    action: str          # add | remove | dismiss
    name: str | None = None


class TrackSettingsBody(BaseModel):
    wifi: bool | None = None
    bluetooth: bool | None = None
    radio: str | None = None
    targets: list[dict] | None = None


# Offline maps, live GPS, tracks ----------------------------------------------------------

@router.get('/api/maps', dependencies=[Depends(auth.require_auth)])
def get_maps():
    return {'regions': maps.regions(), 'download': maps.downloader.status(), 'online': maps.online()}


@router.post('/api/maps/estimate', dependencies=[Depends(auth.require_auth)])
async def estimate_map(body: RegionBody):
    try:
        return await maps.estimate(body.bbox, body.maxzoom)
    except (maps.MapError, OSError) as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.post('/api/maps/download', dependencies=[Depends(auth.require_auth)])
async def download_map(body: DownloadBody):
    try:
        return await maps.downloader.start(body.name, body.title, body.bbox, body.maxzoom)
    except (maps.MapError, OSError) as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.post('/api/maps/download/cancel', dependencies=[Depends(auth.require_auth)])
async def cancel_map_download():
    await maps.downloader.cancel()
    return {'ok': True}


@router.delete('/api/maps/{name}', dependencies=[Depends(auth.require_auth)])
def delete_map(name: str):
    try:
        maps.delete(name)
    except maps.MapError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return {'ok': True}


@router.get('/maps/online/{build}', dependencies=[Depends(auth.require_auth)])
async def map_online(build: str, request: Request):
    """A piece of the online map (Protomaps planet build), fetched by the hub: see maps.fetch_online."""
    try:
        status, headers, body = await maps.fetch_online(build, request.headers.get('range'))
    except maps.MapError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:  # no internet, timeout
        raise HTTPException(status_code=502, detail=f'Online map: {e}')
    if status not in (200, 206):
        raise HTTPException(status_code=502, detail=f'Online map: HTTP {status}')
    return Response(content=body, status_code=status, media_type='application/octet-stream',
                    headers={**headers, 'Cache-Control': 'private, max-age=86400'})


@router.get('/maps/{name}.pmtiles', dependencies=[Depends(auth.require_auth)])
def map_file(name: str):
    try:
        path = maps.file_path(name)
    except maps.MapError:
        raise HTTPException(status_code=404)
    if not path.exists():
        raise HTTPException(status_code=404)
    # FileResponse answers HTTP Range requests (PMTiles reads the archive in pieces)
    return FileResponse(path, media_type='application/octet-stream')


# Raster map sources and their tile cache (hub/tiles.py) ----------------------------------

@router.get('/api/tiles', dependencies=[Depends(auth.require_auth)])
def get_tiles():
    return {'sources': tiles.catalog(), 'areas': tiles.areas(), 'download': tiles.bulk.status()}


@router.post('/api/tiles/sources', dependencies=[Depends(auth.require_auth)])
def add_tile_source(body: TileSourceBody):
    try:
        return {'id': tiles.add_source(body.title, body.url, body.maxzoom, body.attribution)}
    except tiles.TileError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.delete('/api/tiles/sources/{source_id}', dependencies=[Depends(auth.require_auth)])
def remove_tile_source(source_id: str):
    try:
        tiles.remove_source(source_id)
    except tiles.TileError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return {'ok': True}


@router.post('/api/tiles/estimate', dependencies=[Depends(auth.require_auth)])
def estimate_tiles(body: TileAreaBody):
    try:
        return tiles.estimate(body.source, body.bbox, body.minzoom, body.maxzoom, body.terrain)
    except tiles.TileError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.post('/api/tiles/download', dependencies=[Depends(auth.require_auth)])
async def download_tiles(body: TileAreaBody):
    try:
        return await tiles.bulk.start(body.source, body.title, body.bbox, body.minzoom, body.maxzoom, body.terrain)
    except tiles.TileError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.post('/api/tiles/download/cancel', dependencies=[Depends(auth.require_auth)])
async def cancel_tile_download():
    tiles.bulk.cancel()
    return {'ok': True}


@router.delete('/api/tiles/areas/{area_id}', dependencies=[Depends(auth.require_auth)])
def remove_tile_area(area_id: int, tiles_too: bool = Query(False, alias='tiles')):
    # tiles=true: its tiles go too (the heights stored with an offline map)
    return {'ok': True, 'deleted': tiles.remove_area(area_id, tiles_too)}


@router.delete('/api/tiles/cache/{source_id}', dependencies=[Depends(auth.require_auth)])
def clear_tile_cache(source_id: str):
    try:
        tiles.source(source_id)
        tiles.clear(source_id)
    except tiles.TileError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return {'ok': True}


@router.get('/tiles/{source_id}/{z}/{x}/{y}', dependencies=[Depends(auth.require_auth)])
async def map_tile(source_id: str, z: int, x: int, y: int):
    """A raster tile: from the cache, else fetched from the service and cached."""
    try:
        data = await tiles.tile(source_id, z, x, y)
    except tiles.TileError:
        raise HTTPException(status_code=404)
    if not data:
        # not cached and not reachable: the map leaves the square empty
        raise HTTPException(status_code=404)
    return Response(content=data, media_type=tiles.media_type(data) or 'application/octet-stream',
                    headers={'Cache-Control': 'private, max-age=3600'})


# Points, routes and areas of the user (hub/features.py) ----------------------------------

def _ids(value: str | None) -> list[int] | None:
    return [int(v) for v in value.split(',') if v.strip().isdigit()] if value else None


@router.get('/api/features', dependencies=[Depends(auth.require_auth)])
def get_features():
    return features.collection()


@router.post('/api/features', dependencies=[Depends(auth.require_auth)])
def create_feature(body: FeatureBody):
    try:
        return features.create(body.kind, body.name, body.geometry, body.note, body.color, body.icon)
    except features.FeatureError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.get('/api/features/export', dependencies=[Depends(auth.require_auth)])
def export_features(format: str = 'gpx', ids: str | None = None):
    stamp = time.strftime('%Y%m%d-%H%M')
    if format == 'geojson':
        return Response(features.to_geojson(_ids(ids)), media_type='application/geo+json',
                        headers={'Content-Disposition': f'attachment; filename="uconsole-places-{stamp}.geojson"'})
    return Response(features.to_gpx(_ids(ids)), media_type='application/gpx+xml',
                    headers={'Content-Disposition': f'attachment; filename="uconsole-places-{stamp}.gpx"'})


@router.patch('/api/features/{feature_id}', dependencies=[Depends(auth.require_auth)])
def update_feature(feature_id: int, body: FeaturePatch):
    try:
        feature = features.update(feature_id, body.name, body.note, body.color, body.geometry, body.icon)
    except features.FeatureError as e:
        raise HTTPException(status_code=400, detail=str(e))
    if not feature:
        raise HTTPException(status_code=404)
    return feature


@router.delete('/api/features/{feature_id}', dependencies=[Depends(auth.require_auth)])
def delete_feature(feature_id: int):
    features.delete(feature_id)
    return {'ok': True}


@router.post('/api/geo/import', dependencies=[Depends(auth.require_auth)])
async def import_geo(request: Request):
    """A GPX, KML or GeoJSON file as the request body: points, routes and areas go to the map, tracks to the tracks."""
    # read a piece at a time: a file that is too large is refused before it fills the memory
    body = bytearray()
    async for chunk in request.stream():
        body += chunk
        if len(body) > features.MAX_IMPORT_BYTES:
            raise HTTPException(status_code=400, detail='The file is too large')
    follower = gps.get()

    def work() -> dict:
        items, tracks = features.parse(bytes(body))
        counts = features.import_items(items)
        for track in tracks:
            follower.import_track(track['name'], track['points'])
        return {**counts, 'tracks': len(tracks)}

    try:
        # a large file takes seconds to parse and store: not on the event loop
        return await asyncio.to_thread(work)
    except features.FeatureError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.get('/api/map/live', dependencies=[Depends(auth.require_auth)])
def map_live(request: Request, follow: bool = False):
    """Everything the map draws on top of the basemap. A map that follows the uConsole keeps the GPS awake."""
    with _mesh_db() as db:
        nodes = meshdb.map_nodes(db)
    aircraft = [
        {'hex': a['hex'], 'flight': a['flight'] or '', 'reg': a['reg'], 'type': a['type'], 'lat': a['lat'], 'lon': a['lon'],
         'alt': a['alt'], 'ground': a['ground'], 'track': a['track'] if a['track'] is not None else a['heading'], 'speed': a['gs'],
         'seen': a['seenPos'], 'posAt': a['posAt'], 'category': a['category'], 'emergency': a['emergency']}
        for a in adsb_api.aircraft_now()[1] if a['lat'] is not None
    ]
    # 150 kB every 3 s with five hundred nodes: compressed, and 304 while nothing moved
    return snapshot(request, {'gps': gps.get().live(follow), 'station': location.load(), 'nodes': nodes, 'aircraft': aircraft,
                              'sondes': sondes_api.map_sondes()})


@router.get('/api/gps/debug', dependencies=[Depends(auth.require_auth)])
def gps_debug(after: int = 0):
    """The GPS page (polled every second while open): keeps the GPS awake like a map that follows."""
    return gps.get().debug(after)


@router.get('/api/tracks', dependencies=[Depends(auth.require_auth)])
def get_tracks():
    return gps.get().tracks()


@router.get('/api/tracks/current', dependencies=[Depends(auth.require_auth)])
def current_track():
    """Recording status without waking the GPS (for the desktop widget)."""
    track = gps.get().current()
    return {**track, 'layers': trackrec.layers(track)} if track else None


@router.get('/api/tracks/settings', dependencies=[Depends(auth.require_auth)])
def track_settings():
    """What a track records besides the position (hub/trackrec.py)."""
    return trackrec.describe()


@router.post('/api/tracks/settings', dependencies=[Depends(auth.require_auth)])
async def save_track_settings(body: TrackSettingsBody):
    before = trackrec.settings()
    try:
        after = trackrec.save_settings(body.model_dump(exclude_none=True))
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    notes = await trackrec.settings_saved(before, after)
    return {**trackrec.describe(), 'notes': notes}


async def _bluetooth_mine() -> dict:
    try:
        known = await btinfo.read()
    except Exception:  # BlueZ not answering: the list still has what the user added
        known = {}
    paired = {a: v for a, v in known.items() if v[1].get('paired')}
    return await asyncio.to_thread(companions.overview, gps.get().db, paired)


@router.get('/api/bluetooth/mine', dependencies=[Depends(auth.require_auth)])
async def bluetooth_mine():
    """My Bluetooth devices (kept off the maps), suggestions, and the rule for devices that move with the user (hub/companions.py)."""
    return await _bluetooth_mine()


@router.post('/api/bluetooth/mine', dependencies=[Depends(auth.require_auth)])
async def change_bluetooth_mine(body: BluetoothMineBody):
    if not re.fullmatch(r'[0-9A-Fa-f]{2}(:[0-9A-Fa-f]{2}){5}', body.address):
        raise HTTPException(status_code=400, detail='Not a Bluetooth address')
    try:
        companions.change(body.address, body.action, (body.name or '')[:40] or None)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    await asyncio.to_thread(heard.refresh, True)
    return await _bluetooth_mine()


@router.post('/api/tracks/start', dependencies=[Depends(auth.require_auth)])
async def start_track(body: TrackStartBody):
    """Starts with the saved settings: the hub page and the desktop widget record the same things."""
    track = gps.get().start_track(body.name)
    return {**track, 'notes': await trackrec.apply()}


@router.post('/api/tracks/stop', dependencies=[Depends(auth.require_auth)])
async def stop_track():
    track = gps.get().stop_track()
    await trackrec.apply()
    return track


@router.get('/api/tracks/{track_id}', dependencies=[Depends(auth.require_auth)])
def get_track(track_id: int):
    follower = gps.get()
    track = follower.track(track_id)
    if not track:
        raise HTTPException(status_code=404)
    return {**track, 'coordinates': follower.points(track_id)}


@router.get('/api/tracks/{track_id}/heard', dependencies=[Depends(auth.require_auth)])
def track_heard(track_id: int):
    """Sensor transmissions, Bluetooth and Wi-Fi scans along a track, placed by time (hub/trackheard.py)."""
    result = trackheard.heard(track_id)
    if result is None:
        raise HTTPException(status_code=404, detail='No such track')
    return result


@router.get('/api/heard/heat', dependencies=[Depends(auth.require_auth)])
def heard_heat(bbox: str, zoom: float = Query(ge=0, le=24), kinds: str = ''):
    """The heat map of a map view: how many different Wi-Fi networks, Bluetooth devices and sensors were heard
    in each screen cell, and from zoom 15 the things themselves (hub/heard.py). `bbox` = west,south,east,north."""
    try:
        west, south, east, north = (float(v) for v in bbox.split(','))
    except ValueError:
        raise HTTPException(status_code=400, detail='Bad bounding box')
    box = (max(-180.0, west), max(-90.0, south), min(180.0, east), min(90.0, north))
    if not (box[0] < box[2] and box[1] < box[3]):
        raise HTTPException(status_code=400, detail='Bad bounding box')
    return heard.heat(box, zoom, [k for k in kinds.split(',') if k])


@router.delete('/api/tracks/{track_id}', dependencies=[Depends(auth.require_auth)])
async def delete_track(track_id: int):
    gps.get().delete(track_id)
    await trackrec.apply()  # it may have been the one being recorded
    return {'ok': True}


@router.get('/api/tracks/{track_id}/gpx', dependencies=[Depends(auth.require_auth)])
def track_gpx(track_id: int):
    follower = gps.get()
    track = follower.track(track_id)
    if not track:
        raise HTTPException(status_code=404)
    filename = re.sub(r'[^A-Za-z0-9_-]+', '_', track['name']).strip('_') or 'track'
    return Response(follower.gpx(track_id), media_type='application/gpx+xml',
                    headers={'Content-Disposition': f'attachment; filename="{filename}.gpx"'})
