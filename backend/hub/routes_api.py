"""Routes to a point of the map, computed on the device (hub/routing.py). The contract is in docs/notes/routes.md."""

import asyncio

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from . import auth, features, location, routing
from .web import snapshot

router = APIRouter(dependencies=[Depends(auth.require_auth)])

# a fix this old still says where one stands: the GPS drops out for some seconds under trees and in the street
FIX_SECONDS = 30


class RouteBody(BaseModel):
    to: list[float]
    label: str = ''
    profile: str
    start: list[float] | None = Field(None, alias='from')


class FollowBody(BaseModel):
    place: int
    profile: str | None = None


@router.get('/api/route')
def get_route(request: Request):
    # polled, and a long line is 100 kB: compressed, and 304 while nothing changed
    return snapshot(request, {**routing.book.view(), 'job': routing.engine.status()})


@router.post('/api/route')
async def start_route(body: RouteBody):
    """Starts a job; one that runs is replaced."""
    start = body.start
    if start is None:
        fix = location.live(FIX_SECONDS)
        if not fix:
            raise HTTPException(status_code=409, detail='no_fix')
        start = [fix['lon'], fix['lat']]
    try:
        return await routing.engine.start(start, body.to, body.profile, body.label)
    except routing.RouteError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.post('/api/route/follow')
async def follow_route(body: FollowBody):
    """A route saved in Places becomes the active one, as it was saved. `profile`: for a drawn one."""
    active = routing.book.active
    if active and active.get('place') == body.place and body.profile in (None, active['profile']):
        return {'id': active['id']}
    place = await asyncio.to_thread(features.get, body.place)
    if not place:
        raise HTTPException(status_code=404, detail='No such route')
    try:
        route = await asyncio.to_thread(routing.from_place, place, body.profile)
    except routing.RouteError as e:
        raise HTTPException(status_code=400, detail=str(e))
    await routing.engine.cancel()
    routing.engine.forget()
    return {'id': (await routing.book.add(route))['id']}


@router.post('/api/route/cancel')
async def cancel_route():
    await routing.engine.cancel()
    return {'ok': True}


@router.post('/api/route/end')
async def end_route():
    ended = await routing.book.end()
    if ended is None:
        raise HTTPException(status_code=404, detail='No active route')
    routing.engine.forget()
    return {'id': ended}


@router.post('/api/route/{route_id}/open')
async def open_route(route_id: int):
    if not await routing.book.open(route_id):
        raise HTTPException(status_code=404, detail='No such route')
    routing.engine.forget()
    return {'id': route_id}


@router.post('/api/route/{route_id}/save')
async def save_route(route_id: int):
    route = routing.book.find(route_id)
    if not route:
        raise HTTPException(status_code=404, detail='No such route')
    try:
        place = await asyncio.to_thread(routing.save_to_places, route)
        await routing.book.saved(route_id, place)
        return {'id': place}
    except features.FeatureError as e:
        raise HTTPException(status_code=400, detail=str(e))
