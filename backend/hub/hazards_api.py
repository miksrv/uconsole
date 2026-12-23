"""The hazards routes: what is near (the banner, notifications), the map layers, the settings (hub/hazards.py)."""

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel

from . import auth, hazards
from .web import snapshot

router = APIRouter(prefix='/api/hazards', dependencies=[Depends(auth.require_auth)])


class SettingsBody(BaseModel):
    online: bool | None = None
    quakeMagnitude: float | None = None
    quakeKm: float | None = None
    fireKm: float | None = None


@router.get('/status')
def get_status():
    return hazards.status()


@router.get('/map')
def get_map(request: Request):
    return snapshot(request, hazards.map_data())


@router.get('/alert/{alert_id}')
def get_alert(alert_id: str):
    found = hazards.alert(alert_id)
    if not found:
        raise HTTPException(status_code=404, detail='This alert is no longer in effect')
    return found


@router.post('/settings')
def set_settings(body: SettingsBody):
    try:
        hazards.save_settings({k: v for k, v in body.model_dump().items() if v is not None})
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return hazards.status()


@router.post('/check')
def check_now():
    """Ask every source now, whatever its interval (nothing is asked while the setting is off)."""
    hazards.poke(force=True)
    return {'ok': True}
