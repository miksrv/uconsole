"""SAME (Specific Area Message Encoding) header parsing for NOAA Weather Radio / EAS.

Header: ZCZC-ORG-EEE-PSSCCC-PSSCCC+TTTT-JJJHHMM-LLLLLLLL-
  ORG  originator, EEE event, PSSCCC area (P part, SS state FIPS, CCC county FIPS, 000 = whole state),
  TTTT valid for HHMM, JJJHHMM issue time (day of year + UTC), LLLLLLLL station id.
"""

import datetime as dt
import functools
import json
import re
from pathlib import Path

HEADER_RE = re.compile(
    r'ZCZC-(?P<org>[A-Z]{3})-(?P<event>[A-Z]{3})-(?P<areas>(?:\d{6}-?)+)\+(?P<duration>\d{4})-'
    r'(?P<issued>\d{7})-(?P<sender>[^-]{1,8})-?')

ORIGINATORS = {
    'WXR': 'National Weather Service', 'EAS': 'EAS participant', 'CIV': 'Civil authorities',
    'PEP': 'Primary Entry Point (national)',
}

# event code -> (name, level): level is warning | watch | statement | test
EVENTS = {
    'EAN': ('Emergency Action Notification', 'warning'), 'NPT': ('National Periodic Test', 'test'),
    'RWT': ('Required Weekly Test', 'test'), 'RMT': ('Required Monthly Test', 'test'),
    'DMO': ('Practice/Demo', 'test'), 'ADR': ('Administrative Message', 'statement'),
    'TOR': ('Tornado Warning', 'warning'), 'TOA': ('Tornado Watch', 'watch'),
    'SVR': ('Severe Thunderstorm Warning', 'warning'), 'SVA': ('Severe Thunderstorm Watch', 'watch'),
    'SVS': ('Severe Weather Statement', 'statement'), 'SPS': ('Special Weather Statement', 'statement'),
    'FFW': ('Flash Flood Warning', 'warning'), 'FFA': ('Flash Flood Watch', 'watch'),
    'FFS': ('Flash Flood Statement', 'statement'), 'FLW': ('Flood Warning', 'warning'),
    'FLA': ('Flood Watch', 'watch'), 'FLS': ('Flood Statement', 'statement'),
    'WSW': ('Winter Storm Warning', 'warning'), 'WSA': ('Winter Storm Watch', 'watch'),
    'BZW': ('Blizzard Warning', 'warning'), 'HWW': ('High Wind Warning', 'warning'),
    'HWA': ('High Wind Watch', 'watch'), 'EWW': ('Extreme Wind Warning', 'warning'),
    'HUW': ('Hurricane Warning', 'warning'), 'HUA': ('Hurricane Watch', 'watch'),
    'HLS': ('Hurricane Local Statement', 'statement'), 'TRW': ('Tropical Storm Warning', 'warning'),
    'TRA': ('Tropical Storm Watch', 'watch'), 'SSW': ('Storm Surge Warning', 'warning'),
    'SSA': ('Storm Surge Watch', 'watch'), 'TSW': ('Tsunami Warning', 'warning'),
    'TSA': ('Tsunami Watch', 'watch'), 'CFW': ('Coastal Flood Warning', 'warning'),
    'CFA': ('Coastal Flood Watch', 'watch'), 'SMW': ('Special Marine Warning', 'warning'),
    'DSW': ('Dust Storm Warning', 'warning'), 'FRW': ('Fire Warning', 'warning'),
    'EQW': ('Earthquake Warning', 'warning'), 'VOW': ('Volcano Warning', 'warning'),
    'AVW': ('Avalanche Warning', 'warning'), 'AVA': ('Avalanche Watch', 'watch'),
    'CEM': ('Civil Emergency Message', 'warning'), 'EVI': ('Evacuation Immediate', 'warning'),
    'SPW': ('Shelter in Place Warning', 'warning'), 'HMW': ('Hazardous Materials Warning', 'warning'),
    'NUW': ('Nuclear Power Plant Warning', 'warning'), 'RHW': ('Radiological Hazard Warning', 'warning'),
    'LAE': ('Local Area Emergency', 'warning'), 'LEW': ('Law Enforcement Warning', 'warning'),
    'CDW': ('Civil Danger Warning', 'warning'), 'CAE': ('Child Abduction Emergency', 'warning'),
    'BLU': ('Blue Alert', 'warning'), 'TOE': ('911 Telephone Outage', 'statement'),
    'EVA': ('Evacuation Watch', 'watch'), 'FZW': ('Freeze Warning', 'warning'),
    'EHW': ('Extreme Heat Warning', 'warning'), 'EHA': ('Extreme Heat Watch', 'watch'),
    'NMN': ('Network Message Notification', 'statement'),
}

STATES = {
    '01': 'AL', '02': 'AK', '04': 'AZ', '05': 'AR', '06': 'CA', '08': 'CO', '09': 'CT', '10': 'DE',
    '11': 'DC', '12': 'FL', '13': 'GA', '15': 'HI', '16': 'ID', '17': 'IL', '18': 'IN', '19': 'IA',
    '20': 'KS', '21': 'KY', '22': 'LA', '23': 'ME', '24': 'MD', '25': 'MA', '26': 'MI', '27': 'MN',
    '28': 'MS', '29': 'MO', '30': 'MT', '31': 'NE', '32': 'NV', '33': 'NH', '34': 'NJ', '35': 'NM',
    '36': 'NY', '37': 'NC', '38': 'ND', '39': 'OH', '40': 'OK', '41': 'OR', '42': 'PA', '44': 'RI',
    '45': 'SC', '46': 'SD', '47': 'TN', '48': 'TX', '49': 'UT', '50': 'VT', '51': 'VA', '53': 'WA',
    '54': 'WV', '55': 'WI', '56': 'WY', '72': 'PR',
}

PARTS = {'0': '', '1': 'NW ', '2': 'N ', '3': 'NE ', '4': 'W ', '5': 'central ', '6': 'E ', '7': 'SW ',
         '8': 'S ', '9': 'SE '}


@functools.cache
def _counties() -> dict:
    """County names by state + county FIPS code (US Census Bureau, 2020 list; public domain)."""
    try:
        return json.loads((Path(__file__).parent / 'data' / 'counties.json').read_text())
    except (OSError, ValueError):
        return {}


def area_label(code: str) -> str:
    """`006001` -> "Alameda County, CA"; the first digit is a part of the county (0 = all of it)."""
    part, state, county = code[0], code[1:3], code[3:]
    state_name = STATES.get(state, f'state {state}')
    if state + county == '00000':
        return 'all of the United States'
    if county == '000':
        return f"{PARTS.get(part, '')}all of {state_name}"
    name = _counties().get(state + county)
    return f"{PARTS.get(part, '')}{name}, {state_name}" if name else f"{PARTS.get(part, '')}county {state}{county} ({state_name})"


def parse(header: str) -> dict | None:
    match = HEADER_RE.search(header)
    if not match:
        return None
    event = match['event']
    name, level = EVENTS.get(event, (f'Unknown event {event}', 'warning' if event.endswith('W') else 'statement'))

    areas = [{'code': code, 'label': area_label(code)} for code in filter(None, match['areas'].split('-'))]

    issued = _issued(match['issued'])
    hours, minutes = int(match['duration'][:2]), int(match['duration'][2:])
    expires = issued + dt.timedelta(hours=hours, minutes=minutes) if issued else None
    return {
        'header': match.group(0),
        'originator': ORIGINATORS.get(match['org'], match['org']),
        'event': event,
        'name': name,
        'level': level,
        'areas': areas,
        'issued': issued.timestamp() if issued else None,
        'expires': expires.timestamp() if expires else None,
        'sender': match['sender'].strip(),
    }


def _issued(jjjhhmm: str) -> dt.datetime | None:
    """Day-of-year + UTC time; the year is the current one (or the previous one around New Year)."""
    try:
        day, hour, minute = int(jjjhhmm[:3]), int(jjjhhmm[3:5]), int(jjjhhmm[5:7])
        now = dt.datetime.now(dt.timezone.utc)
        def at(year: int) -> dt.datetime:
            return dt.datetime(year, 1, 1, hour, minute, tzinfo=dt.timezone.utc) + dt.timedelta(days=day - 1)

        when = at(now.year)
        if when - now > dt.timedelta(days=180):
            when = at(now.year - 1)  # counted again: the same day number is another date in a leap year
        return when
    except ValueError:
        return None
