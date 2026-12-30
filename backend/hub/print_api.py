"""Printing routes: the printer of Settings and the strips sent to it. Nothing prints by itself: every print is a request."""

import asyncio
import json

from fastapi import APIRouter, Body, Depends, HTTPException, Query, Request, Response
from pydantic import BaseModel

from . import auth, labels, printer, teletype

router = APIRouter(prefix='/api/printer', dependencies=[Depends(auth.require_auth)])


class AddBody(BaseModel):
    address: str
    name: str = ''


class ToggleBody(BaseModel):
    on: bool


async def _do(action):
    try:
        return await action
    except printer.PrinterError as e:
        # 503: the hub is fine, the printer (or Bluetooth) is not; the words are for the user
        raise HTTPException(status_code=503, detail=str(e))


@router.get('')
def get_printer():
    return printer.describe()


@router.post('/search')
async def search_printers():
    return {'devices': await _do(printer.search())}


@router.post('')
async def add_printer(body: AddBody):
    return await _do(printer.add(body.address, body.name))


@router.delete('')
async def remove_printer():
    return await _do(printer.remove())


@router.post('/on')
async def set_printer_on(body: ToggleBody):
    return await _do(printer.set_on(body.on))


@router.post('/check')
async def check_printer():
    return await _do(printer.check())


@router.post('/test')
async def test_print():
    """A very short strip that shows the printer works. {percent, low}: its battery."""
    return await _do(printer.print_strip({'kind': 'test'}))


class TeletypeBody(BaseModel):
    on: bool | None = None
    radio: bool | None = None
    alerts: bool | None = None
    quakes: bool | None = None
    mesh: bool | None = None


@router.get('/teletype')
async def get_teletype():
    """What prints by itself: nothing until it is turned on here."""
    return await asyncio.to_thread(teletype.describe)


@router.post('/teletype')
async def set_teletype(body: TeletypeBody):
    return await asyncio.to_thread(teletype.save, body.model_dump(exclude_none=True))


PNG = {'Cache-Control': 'no-store'}


@router.get('/presets/{kind}.png')
async def preset_preview(kind: str, hours: float | None = Query(None, ge=1, le=168)):
    """A preset (summary, overall, mesh, adsb, sensors) as it would be printed now. `hours`: the period of the
    summary (24 when left out)."""
    return Response(await _do(printer.preview(kind, None, hours)), media_type='image/png', headers=PNG)


@router.post('/presets/{kind}')
async def print_preset(kind: str, hours: float | None = Query(None, ge=1, le=168)):
    """Print a preset. {percent, low}: the battery of the printer."""
    return await _do(printer.print_out(kind, None, hours))


@router.get('/cards/{kind}/{ident}.png')
async def card_preview(kind: str, ident: str):
    """One thing as it would be printed: `kind` is track, node, channel, aircraft, sensor, point,
    sonde or hazard, `ident` its id."""
    return Response(await _do(printer.preview(kind, ident)), media_type='image/png', headers=PNG)


@router.post('/cards/{kind}/{ident}')
async def print_card(kind: str, ident: str):
    return await _do(printer.print_out(kind, ident))


# Labels: the user's own strips (text, pictures, QR codes), put together on the Labels page ----------------------


def _label(action):
    try:
        return action()
    except labels.LabelError as e:
        raise HTTPException(status_code=400, detail=str(e))


async def _label_strip(label: dict, width: int | None = None) -> dict:
    """The label as the print service draws it: checked, with its pictures and the ground of its maps inside.
    Refused while printing is off: nothing of it runs then, the tiles of a map are not asked either."""
    try:
        printer.ready()
    except printer.PrinterError as e:
        raise HTTPException(status_code=503, detail=str(e))
    return await labels.with_tiles(await asyncio.to_thread(_label, lambda: labels.strip(label, width)))


@router.get('/labels')
async def list_labels():
    """The saved labels, the last changed first: {id, name, updated, blocks}."""
    return await asyncio.to_thread(labels.listing)


@router.post('/labels')
async def save_label(label: dict = Body(...)):
    """Save a label (a new one without `id`). The label as it is kept."""
    return await asyncio.to_thread(_label, lambda: labels.save(label))


@router.post('/labels/preview')
async def preview_label(label: dict = Body(...), width: int | None = Query(None, ge=32, le=384)):
    """The label as it would be printed: a PNG 384 dots wide. Nothing is saved. `X-Label-Layout`: where each block
    came out ({x, y, w, h}, a text also {size, step, pad}; null for a block that was not drawn). `width`: the
    blocks are drawn this many dots wide, as a block inside a column is."""
    picture, layout = await _do(printer.preview_strip(await _label_strip(label, width)))
    return Response(picture, media_type='image/png', headers={**PNG, 'X-Label-Layout': json.dumps(layout or [], separators=(',', ':'))})


@router.post('/labels/print')
async def print_label(label: dict = Body(...), copies: int = Query(1, ge=1, le=10)):
    """Print the label, `copies` times one after another, as dark as it says. {percent, low}: the battery."""
    return await _do(printer.print_strip({**await _label_strip(label), 'copies': copies}))


@router.post('/labels/images')
async def add_label_image(request: Request):
    """A picture for a label: the body is the file (JPEG, PNG or WebP, made small by the page). {id}."""
    # counted as it comes: the length a client names is not what it sends
    data = bytearray()
    async for chunk in request.stream():
        data += chunk
        if len(data) > labels.IMAGE_BYTES:
            raise HTTPException(status_code=413, detail='The picture is too large')
    data = bytes(data)
    return {'id': await asyncio.to_thread(_label, lambda: labels.add_image(data))}


@router.get('/labels/images/{ident}')
async def label_image(ident: str):
    found = await asyncio.to_thread(labels.image, ident)
    if not found:
        raise HTTPException(status_code=404, detail='No such picture')
    return Response(found[0], media_type=found[1], headers={'Cache-Control': 'private, max-age=31536000, immutable'})


@router.get('/labels/fonts/{name}')
async def label_font(name: str):
    """A face of the labels, the very file the print service draws with: the page types with it, so a line breaks
    on the page where it breaks on paper."""
    data = await asyncio.to_thread(labels.font, name)
    if not data:
        raise HTTPException(status_code=404, detail='No such face')
    return Response(data, media_type='font/ttf', headers={'Cache-Control': 'private, max-age=2592000'})


@router.get('/labels/{ident}')
async def get_label(ident: str):
    label = await asyncio.to_thread(labels.read, ident)
    if not label:
        raise HTTPException(status_code=404, detail='No such label')
    return label


@router.delete('/labels/{ident}')
async def delete_label(ident: str):
    await asyncio.to_thread(labels.remove, ident)
    return await asyncio.to_thread(labels.listing)
