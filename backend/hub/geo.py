"""Distances and bearings on the sphere, one Earth radius for the whole hub. No imports from the hub: the
daemons use it too."""

import bisect
import math

EARTH_M = 6371008.8  # mean radius
WEB_MERCATOR_LAT = 85.0511  # where the square web map ends
EQUATOR_KM = 40075.0  # around the Earth: the width of the square web map
KM_A_DEGREE = 111.32  # of latitude, and of longitude at the equator


def distance_m(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    p1, l1, p2, l2 = map(math.radians, (lat1, lon1, lat2, lon2))
    h = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin((l2 - l1) / 2) ** 2
    return 2 * EARTH_M * math.asin(min(1.0, math.sqrt(h)))


def distance_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    return distance_m(lat1, lon1, lat2, lon2) / 1000


def bearing(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """From the first point to the second, degrees from true north."""
    p1, l1, p2, l2 = map(math.radians, (lat1, lon1, lat2, lon2))
    y = math.sin(l2 - l1) * math.cos(p2)
    x = math.cos(p1) * math.sin(p2) - math.sin(p1) * math.cos(p2) * math.cos(l2 - l1)
    return (math.degrees(math.atan2(y, x)) + 360) % 360


# The square web map (web mercator): tiles of every map here, the cells of what was heard, the search index.

def mercator_y(lat: float) -> float:
    """How far down the square web map a latitude is: 0 at its northern edge, 1 at the southern."""
    lat = max(-WEB_MERCATOR_LAT, min(WEB_MERCATOR_LAT, lat))
    return (1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2


def mercator_lat(y: float) -> float:
    """The latitude that far down the square web map (0 to 1)."""
    return math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * y))))


def tile_xy(lat: float, lon: float, z: int) -> tuple[float, float]:
    """A place in tiles of a zoom, as fractions: `int()` of them is the tile, the rest the place inside it."""
    n = 1 << z
    return (lon + 180) / 360 * n, mercator_y(lat) * n


def tile_lat_lon(x: float, y: float, z: int) -> tuple[float, float]:
    """(lat, lon) of a place given in tiles of a zoom; whole numbers are a tile's north-west corner."""
    n = 1 << z
    return mercator_lat(y / n), x / n * 360 - 180


def check_bbox(bbox: list[float], max_lat: float = WEB_MERCATOR_LAT) -> tuple[float, float, float, float]:
    """west, south, east, north of a sane box, else ValueError (callers raise their own error)."""
    if len(bbox) != 4:
        raise ValueError('Bad bounding box')
    west, south, east, north = bbox
    if not (-180 <= west < east <= 180 and -max_lat <= south < north <= max_lat):
        raise ValueError('Bad bounding box')
    return west, south, east, north


# Placing something heard on a recorded track by its time (the track's map layer, the Sensors places).
TRACK_NEAR_S = 45     # the nearest point still counts as "here"
TRACK_BRIDGE_S = 120  # two points this close in time are joined by a straight line


class Placer:
    """Where a track was at a time: interpolated between the two points around it when they are close
    enough, else the nearest point within TRACK_NEAR_S, else None. Points are (time, lon, lat), sorted."""

    def __init__(self, points: list[tuple[float, float, float]]):
        self.times = [p[0] for p in points]
        self.points = points

    def at(self, t: float) -> tuple[float, float] | None:
        """(lon, lat) or None."""
        if not self.points:
            return None
        i = bisect.bisect_left(self.times, t)
        before = self.points[i - 1] if i > 0 else None
        after = self.points[i] if i < len(self.points) else None
        if before and after and after[0] - before[0] <= TRACK_BRIDGE_S:
            span = after[0] - before[0]
            k = (t - before[0]) / span if span > 0 else 0
            return before[1] + (after[1] - before[1]) * k, before[2] + (after[2] - before[2]) * k
        near = min((p for p in (before, after) if p), key=lambda p: abs(p[0] - t))
        return (near[1], near[2]) if abs(near[0] - t) <= TRACK_NEAR_S else None
