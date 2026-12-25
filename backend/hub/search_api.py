"""Search routes: the words typed on the map (search.py)."""

from fastapi import APIRouter, Depends, Query

from . import auth, search

router = APIRouter(dependencies=[Depends(auth.require_auth)])

Text = Query(max_length=200)
Lon = Query(ge=-180, le=180)
Lat = Query(ge=-90, le=90)


@router.get('/api/search')
def find(q: str = Text, lon: float = Lon, lat: float = Lat):
    """What the stored maps have, the middle of the view first. `more`: ask /api/search/online too."""
    return search.local(q, (lon, lat))


@router.get('/api/search/online')
async def find_online(q: str = Text, lon: float = Lon, lat: float = Lat):
    return {'results': await search.online(q, (lon, lat))}
