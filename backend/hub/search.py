"""Search on the map: addresses, streets, cities and named things, and the address of a saved point.

First the stored maps: an index next to each one, made by `search_index.py` in the background. It works with no
internet. Only what is not found there is asked on the internet, when there is any: Photon (komoot) for a typed
address, Nominatim (OpenStreetMap) for the address of a point the user saved. The page never says which it was.

What leaves the device (the user's exception of 2026-12-24 to the privacy rule): the text typed in the search with
the part of the world in view (whole degrees), and the coordinates of a saved point. Never the GPS position or the
station by themselves.
"""

import asyncio
import json
import logging
import math
import re
import sqlite3
import sys
import time
import unicodedata
from collections import OrderedDict
from difflib import SequenceMatcher

from . import features, geo, maps, proc, search_index
from .config import STATE_DIR
from .state import read_json, write_json

INDEX_DIR = STATE_DIR / 'search'
PHOTON = 'https://photon.komoot.io/api/'
NOMINATIM = 'https://nominatim.openstreetmap.org/reverse'
USER_AGENT = 'uconsole-hub/1.0'  # neutral: nothing about the user or the device

LIMIT = 8
BUILD_SECONDS = 3 * 3600         # a very large map on a busy device
WEAK = 5                         # of each side, when neither the stored maps nor the internet is sure
LOOK_SECONDS = 60                # a look at the stored maps: a directory and a few stats
RETRY_SECONDS = 3600             # after a build that failed
NEAR_M = 60                      # a point this near to a house has its address
GAP_M = 1500                     # between two known houses of a street a missing one is placed no further apart than this
ONLINE_GAP = 1.1                 # seconds between two questions to a server: Nominatim allows one a second
DOWN_SECONDS = 30                # Photon is not asked again so soon after it did not answer
ONLINE_DAY = 100                 # addresses of points asked in a day: an import of a thousand is not for a free server
ONLINE_KEPT = 20                 # of these for points saved just now, whatever an import has used
TRIES = 3                        # a map that cannot be indexed is left alone after this many

# how streets are written, and how the map has them: always in full
SHORT = {
    'st': ('street', 'saint'), 'ave': ('avenue',), 'av': ('avenue',), 'blvd': ('boulevard',), 'rd': ('road',), 'dr': ('drive', 'doctor'),
    'ln': ('lane',), 'ct': ('court',), 'pl': ('place',), 'hwy': ('highway',), 'pkwy': ('parkway',), 'cir': ('circle',),
    'ter': ('terrace',), 'sq': ('square',), 'expy': ('expressway',), 'fwy': ('freeway',), 'aly': ('alley',), 'plz': ('plaza',),
    'trl': ('trail',), 'mt': ('mount', 'mountain'), 'ft': ('fort',), 'n': ('north',), 's': ('south',), 'e': ('east',), 'w': ('west',),
    'jr': ('junior',), 'sr': ('senior',), 'ne': ('northeast',), 'nw': ('northwest',), 'se': ('southeast',), 'sw': ('southwest',),
}
ORDINAL = ('first', '1st'), ('second', '2nd'), ('third', '3rd'), ('fourth', '4th'), ('fifth', '5th'), ('sixth', '6th'), \
    ('seventh', '7th'), ('eighth', '8th'), ('ninth', '9th'), ('tenth', '10th')
# a highway is asked for in many ways, the map has "I 580", "US 101", "CA 84"
ROAD = {'hwy', 'highway', 'interstate', 'freeway', 'fwy', 'route', 'rte', 'sr', 'i', 'us', 'ca'}
WAYS = {**SHORT, **{a: (b,) for a, b in ORDINAL}, **{b: (a,) for a, b in ORDINAL}, 'roadnumber': ('i', 'us', 'ca', 'highway', 'route')}
# said after a city; the map has cities only
STATE = {'ca', 'california', 'usa', 'us', 'united', 'states'}

ASCII_WORD = re.compile('[a-z0-9]+')

log = logging.getLogger('search')


# The stored maps -----------------------------------------------------------------------------------------

def _words(text: str) -> list[str]:
    # as the index cuts them: "O'Neill" is two words, "Cañada" is "canada"
    text = text.lower()
    if text.isascii():      # nearly every name, thousands for a short word
        return ASCII_WORD.findall(text)[:12]
    plain = ''.join(c for c in unicodedata.normalize('NFKD', text) if not unicodedata.combining(c))
    return re.findall(r'[^\W_]+', plain)[:12]


def _asked_words(text: str) -> list[str]:
    """The words of what was typed, without what no map has: the flat, the last digits of a postcode, the end of "100-102"."""
    text = re.sub(r'\b(\d{5})-\d{4}\b', r'\1', text)
    text = re.sub(r'^\s*(\d{1,6})\s*[-–]\s*\d{1,6}\b', r'\1', text)
    if re.match(r'\s*\d', text):
        text = re.sub(r'(?i)(\b(apt|apartment|unit|suite|ste)\b\.?\s*#?|#)\s*(\d+\w?|[a-z]\d*)\b', ' ', text)
    words = _words(text)
    if len(words) > 1 and words[0] in ROAD and re.fullmatch(r'\d{1,3}[a-z]?', words[1]):
        words[0] = 'roadnumber'
    return words


def _is_spot(text: str) -> bool:
    """Coordinates in any of the hub's formats. They are for the page to read, and are never sent out: they may be the
    user's own."""
    # half typed ("37.7749, -122.") counts too: the page asks at every pause. No address has a number with three decimals
    if re.search(r'\d[.,]\d{3,}', text) or (re.fullmatch(r'(?i)[\s\d.,;:()+\-−\'"’”′″nsew]+', text) and len(re.findall(r'\d+(?:\.\d*)?', text)) > 1):
        return True
    return bool('°' in text or re.search(r'(?i)\b\d{1,2}\s?[c-x]\s+\d{5,7}\D+\d{5,8}\b', text))


def _plain(words: list[str]) -> list[str]:
    """Without the state and the postcode at the end ("..., San Francisco, CA 94102"): the map knows neither."""
    words = list(words)
    while len(words) > 1 + _number(words) and (words[-1] in STATE or re.fullmatch(r'\d{5}', words[-1])):
        words.pop()
    return words


def _match(words: list[str], whole: bool) -> str:
    """The question for the index: every word there, the last one maybe not finished, one of them in the name."""
    parts = []
    for i, word in enumerate(words):
        ways = [f'"{w}"' for w in (word, *WAYS.get(word, ()))]
        if i == len(words) - 1 and not whole:
            ways[0] += '*'
        parts.append('(' + ' OR '.join(ways) + ')')
    return f'({" AND ".join(parts)}) AND name:({" OR ".join(parts)})'


def _ranker(words: list[str], whole: bool = False, house: bool = False):
    """How well a name answers the words, 0 is best: just that, that with the last word unfinished or with its city, begins
    with it, has all the words, then one worse for each word that is only in the city (and a half when only in the city
    next to it). `whole`: the last word is finished. `house`: for the street of a house, whose city may be the one next to it."""
    ways = [{w, *WAYS.get(w, ())} for w in words]
    last = len(words) - 1

    def same(i: int, word: str) -> bool:
        return word in ways[i] or i == last and not whole and word.startswith(words[i])

    def rank(name: str, city: str) -> float:
        there = _words(name)
        if len(there) >= len(words) and all(same(i, there[i]) for i in range(len(words))):
            if len(there) > len(words):
                return 2
            return 0 if there[last] in ways[last] else 1
        home, worse = _words(city), 0.0
        if there and any(len(full) == len(words) and all(same(i, w) for i, w in enumerate(full)) for full in (there + home, home + there)):
            return 3 if house else 1        # just that, and its city
        if house and there and len(there) < len(words) and all(same(i, w) for i, w in enumerate(there)):
            return 3.5                      # just that, and a city near
        for i in range(len(words)):
            if not any(same(i, w) for w in there):
                worse += 1 if any(same(i, w) for w in home) else 1.5
        return 3 + worse

    return rank


def _open() -> list[sqlite3.Connection]:
    found = []
    for path in sorted(INDEX_DIR.glob('*.db')):
        try:
            db = sqlite3.connect(f'file:{path}?mode=ro&immutable=1', uri=True)
        except sqlite3.Error:
            continue
        db.row_factory = sqlite3.Row
        found.append(db)
    return found


def _find(db: sqlite3.Connection, words: list[str], near: tuple[float, float], limit: int, streets: bool = False,
          whole: bool = False) -> list[sqlite3.Row]:
    """Names with all the words: the best answers first, of those cities, streets, the rest, and of those the nearest."""
    db.create_function('fits', 2, _ranker(words, whole, streets), deterministic=True)
    lon, lat = round(near[0] * 1e5), round(near[1] * 1e5)
    squeeze = math.cos(math.radians(near[1])) ** 2
    return db.execute(
        f"""SELECT p.*, fits(p.name, p.city) AS fit FROM names JOIN place p ON p.id = names.rowid
            WHERE names MATCH ? {"AND p.kind = 'street'" if streets else ''}
            ORDER BY fit, CASE WHEN p.kind = 'city' AND p.size > 0 THEN 0 WHEN p.kind = 'street' THEN 1 ELSE 2 END,
                     (p.lon - ?) * (p.lon - ?) * ? + (p.lat - ?) * (p.lat - ?) LIMIT ?""",
        (_match(words, whole), lon, lon, squeeze, lat, lat, limit)).fetchall()


def _result(row: sqlite3.Row) -> dict:
    box = [row[k] / 1e5 for k in 'wsen'] if row['w'] is not None else None
    return {'kind': row['kind'], 'sub': row['sub'], 'name': row['name'], 'detail': row['city'],
            'lon': row['lon'] / 1e5, 'lat': row['lat'] / 1e5, 'box': box, 'approx': False, 'rank': row['fit']}


def _between(db: sqlite3.Connection, street: int, number: int) -> tuple[float, float] | None:
    """Where a house the map does not have should stand: between the nearest numbers of its side of the street."""
    def side(way: str, order: str):
        return db.execute(f"SELECT num, lon, lat FROM house WHERE s1 = ? AND typeof(num) = 'integer' AND num {way} ? AND num % 2 = ? "
                          f'ORDER BY num {order} LIMIT 1', (street, number, number % 2)).fetchone()

    low, high = side('<', 'DESC'), side('>', 'ASC')
    if low and high and geo.distance_m(low[2] / 1e5, low[1] / 1e5, high[2] / 1e5, high[1] / 1e5) <= GAP_M:
        part = (number - low[0]) / (high[0] - low[0])
        return (low[1] + (high[1] - low[1]) * part) / 1e5, (low[2] + (high[2] - low[2]) * part) / 1e5
    near = min((h for h in (low, high) if h), key=lambda h: abs(h[0] - number), default=None)
    if near and abs(near[0] - number) <= 100:   # the same block
        return near[1] / 1e5, near[2] / 1e5
    return None


def _houses(db: sqlite3.Connection, number: str, words: list[str], near: tuple[float, float], whole: bool = False) -> list[dict]:
    streets = {r['id']: r for r in _find(db, words, near, 300, True, whole)}
    if not streets:
        return []
    base = db.execute("SELECT value FROM meta WHERE key = 'streets'").fetchone()[0]
    num = int(number) if number.isdigit() else number
    hits: dict[int, list[tuple]] = {}    # street: [(which of the nearest streets it is to the house, lon, lat)]
    for house in db.execute('SELECT lon, lat, s1, s2, s3 FROM house WHERE num = ?', (num,)):
        for rank, street in enumerate((house['s1'], house['s2'], house['s3'])):
            if street and street + base in streets:
                hits.setdefault(street + base, []).append((rank, house['lon'] / 1e5, house['lat'] / 1e5))
    rank_0 = min(r['fit'] for r in streets.values())
    found = []
    for at, (street, row) in enumerate(streets.items()):
        if row['fit'] >= (rank_0 + 1 if rank_0 < 3 else 5 + max(0, int(rank_0) - 4)):
            break           # sorted by it: from here the names have less of the words than the best one
        same = hits.get(street, [])
        same = [h for h in same if h[0] == min(same)[0]]
        hit = same[0] if same else None
        if len(same) > 1 and isinstance(num, int):
            # a house of a parallel street has the same number: the right one stands among its neighbours
            about = _between(db, street - base, num)
            if about:
                hit = min(same, key=lambda h: geo.distance_m(h[2], h[1], about[1], about[0]))
        # the house stands nearer to another street: it may be a house of that one
        approx = hit is None or hit[0] > 0
        spot = hit[1:] if hit else _between(db, street - base, num) if at < 20 and isinstance(num, int) else None
        if spot:
            found.append({'kind': 'house', 'sub': '', 'name': f'{number.upper()} {row["name"]}', 'detail': row['city'],
                          'lon': round(spot[0], 5), 'lat': round(spot[1], 5), 'box': None, 'approx': approx, 'rank': row['fit'], 'order': (int(row['fit'] - rank_0), approx, hit is None, at)})
    found.sort(key=lambda r: r['order'])
    return [{k: v for k, v in r.items() if k != 'order'} for r in found[:LIMIT]]


def _city(result: dict) -> str:
    # the internet says the state too
    return result['detail'].split(',')[0].strip().lower()


def _join(results: list[dict]) -> list[dict]:
    """Without repeats: two stored maps may overlap, a street over the border of a city is there twice."""
    kept: list[dict] = []
    for r in results:
        # a lake is a "place" and "water"
        if not any(k['name'].lower() == r['name'].lower() and k['kind'].replace('water', 'place') == r['kind'].replace('water', 'place') and
                   (r['kind'] == 'street' and _city(k) == _city(r) or
                    geo.distance_m(k['lat'], k['lon'], r['lat'], r['lon']) < (10000 if r['kind'] == 'city' else 150)) for k in kept):
            kept.append(r)
    return kept


def _number(words: list[str]) -> bool:
    return len(words) > 1 and bool(re.fullmatch(r'\d{1,6}[a-z]?', words[0]))


def local(text: str, near: tuple[float, float]) -> dict:
    """{results, more}: what the stored maps have; `more` when the internet may know better."""
    answer = _local(text, near)
    return {'results': _bare(answer['results']), 'more': answer['more']}


def _bare(results: list[dict]) -> list[dict]:
    return [{k: v for k, v in r.items() if k not in ('rank', 'number', 'street')} for r in results]


def _sure(results: list[dict]) -> bool:
    """Just that name, or that house. "Paris Way" is no answer to "paris"."""
    if results and results[0]['kind'] == 'house':
        return not results[0]['approx']
    return any(r['rank'] < 2 for r in results if r['kind'] != 'house')


def _look(databases: list[sqlite3.Connection], words: list[str], near: tuple[float, float]) -> list[dict]:
    """What the stored maps have for the words, the best first."""
    plain = _plain(words)
    found: list[dict] = []
    # with a state at the end: without it, and as a name that has it ("Hotel California"), which is better by a little
    for asked, whole, worse in ([(words, False, 0)] if plain == words else [(plain, True, 0.3), (words, True, 0)]):
        for db in databases:
            try:
                rows = _houses(db, asked[0], asked[1:], near, whole) if _number(asked) else []
                rows += [_result(r) for r in _find(db, asked, near, LIMIT, whole=whole)]
                found += [{**r, 'rank': r['rank'] + worse} for r in rows]
            except sqlite3.Error as e:    # a damaged index must not take the others with it
                log.warning('search index: %s', e)
    if len(databases) > 1 or plain != words:
        # each gave its own best first: one order for all of them
        order = {'city': 0, 'street': 1}
        found.sort(key=lambda r: (r['kind'] != 'house', int(r['rank']) if r['kind'] == 'house' else 0, r['approx'], r['rank'],
                                  order.get(r['kind'], 2), geo.distance_m(near[1], near[0], r['lat'], r['lon'])))
    return found


def _local(text: str, near: tuple[float, float]) -> dict:
    words = _asked_words(text)
    if len(''.join(words)) < 2 or _is_spot(text):
        return {'results': [], 'more': False}
    found: list[dict] = []
    databases = _open()
    try:
        found = _look(databases, words, near)
        at = next((i for i, w in enumerate(words) if i and re.fullmatch(r'\d{1,6}[a-z]?', w)), 0)
        if not found and at and len(words) > 2:
            # "Market Street 1200", "San Francisco, 1200 Market Street"
            found = _look(databases, [words[at], *words[:at], *words[at + 1:]], near)
        if not found and _number(words) and not words[0].isdigit():
            # no 12b: beside 12
            found = [{**r, 'approx': True, 'name': r['name'].replace(words[0][:-1], words[0].upper(), 1)} if r['kind'] == 'house' else r
                     for r in _look(databases, [words[0][:-1], *words[1:]], near)]
    finally:
        for db in databases:
            db.close()
    results = _join(found)[:LIMIT]
    return {'results': results, 'more': not _sure(results) and len(''.join(words)) > 3 and proc.has_route()}


def house_at(lon: float, lat: float) -> str:
    """The address of the house at a spot, by the stored maps; empty when none is near."""
    dy = NEAR_M / 111320
    dx = dy / max(0.05, math.cos(math.radians(lat)))
    best = None
    databases = _open()
    try:
        for db in databases:
            try:
                rows = db.execute("""SELECT h.num, h.lon, h.lat, p.name, p.city FROM house h
                    JOIN place p ON p.id = h.s1 + (SELECT value FROM meta WHERE key = 'streets')
                    WHERE h.lat BETWEEN ? AND ? AND h.lon BETWEEN ? AND ?""",
                                  (round((lat - dy) * 1e5), round((lat + dy) * 1e5), round((lon - dx) * 1e5), round((lon + dx) * 1e5)))
                for r in rows:
                    off = geo.distance_m(lat, lon, r['lat'] / 1e5, r['lon'] / 1e5)
                    if off <= NEAR_M and (best is None or off < best[0]):
                        best = (off, ', '.join(p for p in (f'{str(r["num"]).upper()} {r["name"]}', r['city']) if p))
            except sqlite3.Error as e:
                log.warning('search index: %s', e)
    finally:
        for db in databases:
            db.close()
    return best[1] if best else ''


# The internet --------------------------------------------------------------------------------------------

_client = None
# by server: one question at a time to each, a slow one does not hold the other
_gates = {PHOTON: asyncio.Lock(), NOMINATIM: asyncio.Lock()}
_asked = dict.fromkeys(_gates, 0.0)
_known: OrderedDict = OrderedDict()   # answers of Photon: the same words are not asked twice
_newest = 0                           # question typed: an older one still waiting for its turn is not asked at all
_down = 0.0                           # Photon does not answer: until then it is left alone, the search does not wait for it


async def _get(url: str, params: dict, wanted=lambda: True):
    """The JSON answer, one question at a time and not faster than the servers allow; None when it is not `wanted` any
    more. OSError or ValueError."""
    import httpx

    global _client
    if _client is None:
        _client = httpx.AsyncClient(timeout=httpx.Timeout(8, connect=3), headers={'User-Agent': USER_AGENT, 'Accept-Language': 'en'})
    async with _gates[url]:
        if wanted():
            await asyncio.sleep(max(0.0, _asked[url] + ONLINE_GAP - time.monotonic()))
        if not wanted():
            return None
        _asked[url] = time.monotonic()
        try:
            response = await _client.get(url, params=params)
        except httpx.HTTPError as e:
            raise OSError(str(e) or type(e).__name__)
    if response.status_code != 200:
        # the question itself is refused, or the server is busy or does not want us
        raise (ValueError if response.status_code in (400, 404, 422) else OSError)(f'HTTP {response.status_code}')
    return response.json()


def _photon(feature: dict) -> dict | None:
    p = feature.get('properties') or {}
    try:
        lon, lat = (float(v) for v in feature['geometry']['coordinates'][:2])
    except (KeyError, TypeError, ValueError):
        return None
    street, number = p.get('street') or '', p.get('housenumber') or ''
    name = p.get('name') or ''
    address = f'{number} {street}'.strip()
    kind = {'house': 'house', 'street': 'street', 'city': 'city', 'district': 'city', 'locality': 'city'}.get(p.get('type'), 'place')
    if kind == 'house' and (name or not number):
        kind = 'place'
    detail = [address if name and number else '', p.get('city') or p.get('county') or '', p.get('state') or '',
              '' if p.get('countrycode') == 'US' else p.get('country') or '']
    if not (name or address):
        return None
    extent = p.get('extent')
    box = [extent[0], extent[3], extent[2], extent[1]] if isinstance(extent, list) and len(extent) == 4 and kind in ('street', 'city') else None
    return {'kind': kind, 'sub': '' if p.get('osm_value') == 'yes' else str(p.get('osm_value') or ''), 'name': name or address, 'number': number, 'street': street,
            'detail': ', '.join(d for d in dict.fromkeys(detail) if d and d != name), 'lon': lon, 'lat': lat, 'box': box, 'approx': False}


def _same_street(street: str, words: list[str]) -> bool:
    """Whether the words name this street: its own words are there ("valley"), give or take a letter. What it is (avenue)
    and the city do not count: written in too many ways."""
    kinds = {way for ways in SHORT.values() for way in ways} | set(SHORT)
    there = _words(street)
    own = [w for w in there if w not in kinds] or there

    def typed(word: str) -> bool:
        return any(word in (w, *WAYS.get(w, ())) or abs(len(w) - len(word)) <= 1 and SequenceMatcher(None, w, word).ratio() >= 0.8
                   for w in words[1:])

    return bool(own) and all(typed(w) for w in own)


async def _online(text: str, near: tuple[float, float]) -> list[dict]:
    """What the internet has for the words; nothing when it does not answer: nothing is said about it."""
    global _newest, _down
    _newest += 1
    mine = _newest
    if _is_spot(text):
        return []
    words = _asked_words(text)
    # whole degrees: enough to prefer the right part of the world, too rough to say where anybody is
    lon, lat = round(near[0]), round(near[1])
    key = (' '.join(words), lon, lat)
    if key in _known:
        _known.move_to_end(key)
        return _known[key]
    if len(''.join(words)) < 4 or time.monotonic() < _down or not proc.has_route():
        return []
    try:
        answer = await _get(PHOTON, {'q': text.strip()[:200], 'limit': LIMIT, 'lang': 'en', 'lon': lon, 'lat': lat, 'zoom': 7,
                                     # a famous place far away before its namesake around the corner
                                     'location_bias_scale': 0.6}, lambda: mine == _newest and time.monotonic() >= _down)
        if answer is None:
            return []
        found = [r for r in map(_photon, answer.get('features') or []) if r]
    except (OSError, ValueError, AttributeError, TypeError) as e:
        if isinstance(e, OSError):
            _down = time.monotonic() + DOWN_SECONDS
        log.info('online search: %s', e)
        return []
    if _number(words):
        for r in found:
            address = f'{r["number"]} {r["street"]}'
            if r['kind'] == 'place' and r['number'].lower() == words[0] and _same_street(r['street'], words) and address != r['name']:
                # a house with a name (a town hall) when its address was typed: it is that house
                r.update(kind='house', name=address, detail=r['detail'].replace(address, r['name'], 1))
        # the server answers with anything alike: that number of another street, another number of that one
        found = [r for r in found if r['kind'] != 'house' or r['number'].lower() == words[0] and _same_street(r['street'], words)]
    rank = _ranker(_plain(words))
    results = _join([{**r, 'rank': rank(r['name'], r['detail'])} for r in found])
    _known[key] = results
    if len(_known) > 200:
        _known.popitem(last=False)
    return results


async def online(text: str, near: tuple[float, float]) -> list[dict]:
    """The whole list once more, now with the internet: the house itself takes the place of a guess, its street alone does not."""
    more = await _online(text, near)
    stored = (await asyncio.to_thread(_local, text, near))['results']
    if any(r['kind'] == 'house' for r in more):
        found = more + [r for r in stored if r['kind'] != 'house']
    elif any(r['kind'] == 'house' for r in stored):
        found = stored
    else:
        # neither may have just that: some of both, the better names first
        found = sorted(stored[:WEAK] + more[:WEAK] if more else stored, key=lambda r: r['rank'])
    return _bare(_join(found))


def _address(answer: dict) -> str:
    """"1200 Market Street, San Francisco, CA 94102" from an answer of Nominatim."""
    a = answer.get('address') or {}

    def first(*keys: str) -> str:
        return next((str(a[k]) for k in keys if a.get(k)), '')

    line = f'{first("house_number")} {first("road", "pedestrian", "footway", "path", "track", "cycleway")}'.strip()
    place = first('city', 'town', 'village', 'hamlet', 'municipality') or first('county')
    state = first('state')
    code = first('ISO3166-2-lvl4')
    if code.startswith('US-'):
        state = code[3:]
    state = f'{state} {first("postcode") if line else ""}'.strip()
    country = '' if first('country_code') == 'us' else first('country')
    return ', '.join(p for p in (line, place, state, country) if p)[:200]


async def _address_online(lon: float, lat: float) -> str:
    answer = await _get(NOMINATIM, {'format': 'jsonv2', 'lat': f'{lat:.6f}', 'lon': f'{lon:.6f}', 'zoom': 18, 'addressdetails': 1})
    if not isinstance(answer, dict):
        raise ValueError('not an answer')
    return _address(answer)               # {'error': ...} at sea: no address, and it stays so


# Background jobs -------------------------------------------------------------------------------------------

def _stale() -> list[tuple]:
    """(map, index) of the stored maps whose index is missing or old; the index of a deleted map goes away."""
    INDEX_DIR.mkdir(exist_ok=True)
    sources = {path.stem: path for path in maps.MAPS_DIR.glob('*.pmtiles')}
    # also what a build cut off left behind
    for pattern in ('.db', '.db.part', '.failed'):
        for path in INDEX_DIR.glob(f'*{pattern}'):
            if path.name.removesuffix(pattern) not in sources:
                path.unlink(missing_ok=True)
    return [(path, INDEX_DIR / f'{name}.db') for name, path in sorted(sources.items()) if not _fits(path, INDEX_DIR / f'{name}.db')]


_fit: dict = {}     # an index that was looked into: not opened again every minute


def _fits(source, index) -> bool:
    try:
        now = (search_index.stamp(source), index.stat().st_mtime_ns)
    except OSError:
        return False
    if _fit.get(index) != now:
        try:
            db = sqlite3.connect(f'file:{index}?mode=ro&immutable=1', uri=True)
            try:
                row = db.execute("SELECT value FROM meta WHERE key = 'source'").fetchone()
            finally:
                db.close()
        except sqlite3.Error:
            return False
        if not row or row[0] != now[0]:
            return False
        _fit[index] = now
    return True


async def keep_indexes() -> None:
    """Background job: every stored map has its index. Minutes of one core at the lowest priority, once a map."""
    wait: dict = {}
    while True:
        for source, index in await asyncio.to_thread(_stale):
            # told apart by the file: a map downloaded again is tried again
            note = index.with_suffix('.failed')
            failed = read_json(note, {})
            try:
                mark = search_index.stamp(source)
            except OSError:
                continue                    # deleted a moment ago
            tries = failed.get('tries', 0) if failed.get('map') == mark else 0
            if tries >= TRIES or time.monotonic() < wait.get(mark, 0):
                continue
            log.info('indexing the map %s for the search', source.stem)
            # counted before: a build that takes the hub down with it is a failure too
            write_json(note, {'map': mark, 'tries': tries + 1})
            try:
                code, out, err = await proc.run('nice', '-n', '19', sys.executable, '-m', 'hub.search_index', str(source), str(index),
                                                timeout=BUILD_SECONDS)
            except asyncio.CancelledError:
                write_json(note, {'map': mark, 'tries': tries})   # the hub stops: not the map's fault
                raise
            except (OSError, TimeoutError) as e:
                code, out, err = 1, '', str(e) or type(e).__name__
            if code == 0:
                note.unlink(missing_ok=True)
                log.info('search index of %s: %s', source.stem, out.strip())
            else:
                wait[mark] = time.monotonic() + RETRY_SECONDS
                log.warning('search index of %s failed: %s', source.stem, (err.strip().splitlines() or ['?'])[-1])
        await asyncio.sleep(LOOK_SECONDS)


def _guess_addresses(looked: dict) -> None:
    """The points with no address yet get one from the stored maps, each looked for once in the same maps."""
    try:
        have = tuple(sorted((p.name, p.stat().st_mtime_ns) for p in INDEX_DIR.glob('*.db')))
    except OSError:
        return
    for point in features.without_address(guessed=False) if have else ():
        if looked.get(point['id']) != (point['geometry'], have):
            looked[point['id']] = (point['geometry'], have)
            address = house_at(*point['at'])
            if address:
                features.set_address(point, address, False)


async def keep_addresses() -> None:
    """Background job: every saved point has its address. At once from the stored maps, then from the internet, which
    knows the streets better; with none it is asked later. Idle it is two questions to the database a minute."""
    day, asked = time.monotonic(), 0
    wait, pause = 0.0, 0
    looked: dict = {}
    refused: dict = {}       # a point the server has no answer for is not asked again until it moves
    loop, wanted = asyncio.get_running_loop(), asyncio.Event()
    # points are saved in worker threads
    features.point_changed = lambda: loop.call_soon_threadsafe(wanted.set)
    wanted.set()             # those left from before
    while True:
        try:
            await asyncio.wait_for(wanted.wait(), LOOK_SECONDS)
        except TimeoutError:
            pass
        wanted.clear()
        await asyncio.to_thread(_guess_addresses, looked)
        if time.monotonic() - day > 86400:
            day, asked = time.monotonic(), 0
        while time.monotonic() >= wait and proc.has_route():
            # read again before each question: one saved meanwhile comes first
            left = [p for p in await asyncio.to_thread(features.without_address) if refused.get(p['id']) != p['geometry']]
            if not left or asked >= ONLINE_DAY or asked >= ONLINE_DAY - ONLINE_KEPT and time.time() - left[0]['created'] > 10:
                break
            point = left[0]
            asked += 1
            try:
                address = await _address_online(*point['at'])
            except ValueError as e:
                refused[point['id']] = point['geometry']
                log.info('address of a point: %s', e)
            except OSError as e:
                pause = min(pause * 2 or 600, 7200)
                wait = time.monotonic() + pause
                log.info('address of a point: %s, asked again in %d min', e, pause // 60)
            else:
                pause = 0
                await asyncio.to_thread(features.set_address, point, address, True)


if __name__ == '__main__':
    # python -m hub.search 1200 market st san francisco: what the stored maps answer (near the middle of the first one)
    boxes = list(maps.boxes().values()) or [[-122, 37, -121, 38]]
    centre = ((boxes[0][0] + boxes[0][2]) / 2, (boxes[0][1] + boxes[0][3]) / 2)
    begin = time.perf_counter()
    answer = local(' '.join(sys.argv[1:]), centre)
    print(f'{(time.perf_counter() - begin) * 1000:.0f} ms, more: {answer["more"]}')
    for item in answer['results']:
        print(json.dumps(item))
