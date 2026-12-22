# SPDX-License-Identifier: Apache-2.0
"""Where a job's city is, so distance works for postings that only name the place.

The coordinates are the US Census Bureau's Gazetteer of places (public domain), bundled as
us_places.txt.gz by scripts/build_places.py. Nothing is looked up online. A place needs its
state ("Tacoma, WA"), except for a few cities everyone means the same one by.
"""

from __future__ import annotations

import gzip
import math
import re
from functools import cache, lru_cache
from pathlib import Path

from careerline.discovery.normalize import place_of, split_places, words

DATA = Path(__file__).with_name("us_places.txt.gz")

# Cities people write without a state.
_MAJOR = {
    "atlanta": "ga", "austin": "tx", "baltimore": "md", "boston": "ma", "chicago": "il",
    "cincinnati": "oh", "cleveland": "oh", "dallas": "tx", "denver": "co", "detroit": "mi",
    "fort worth": "tx", "honolulu": "hi", "houston": "tx", "indianapolis": "in",
    "las vegas": "nv", "los angeles": "ca", "memphis": "tn", "miami": "fl", "milwaukee": "wi",
    "minneapolis": "mn", "nashville": "tn", "new orleans": "la", "new york": "ny",
    "oklahoma city": "ok", "omaha": "ne", "philadelphia": "pa", "phoenix": "az",
    "pittsburgh": "pa", "raleigh": "nc", "sacramento": "ca", "salt lake city": "ut",
    "san antonio": "tx", "san diego": "ca", "san francisco": "ca", "san jose": "ca",
    "seattle": "wa", "tampa": "fl", "tucson": "az", "tulsa": "ok", "brooklyn": "ny",
    "manhattan": "ny",
}  # fmt: skip
# Names that aren't places of their own in the census file.
_EXTRA: dict[tuple[str, str], tuple[float, float]] = {
    ("ny", "manhattan"): (40.78, -73.97),
    ("ny", "brooklyn"): (40.65, -73.95),
    ("ny", "queens"): (40.72, -73.80),
    ("ny", "bronx"): (40.85, -73.87),
    ("ny", "the bronx"): (40.85, -73.87),
    ("ny", "staten island"): (40.58, -74.15),
    ("wa", "joint base lewis mcchord"): (47.09, -122.55),
}


def place_key(city: str) -> str:
    """One spelling for a city name: "St. Louis" and "Saint Louis", "Ft. Worth" and "Fort
    Worth". The build script uses the same function."""
    name = words(city)
    for short, full in (("st", "saint"), ("ft", "fort"), ("mt", "mount")):
        name = re.sub(rf"^{short} (?=\S)", f"{full} ", name)
    return name


@cache
def _places() -> dict[tuple[str, str], tuple[float, float]]:
    out: dict[tuple[str, str], tuple[float, float]] = {}
    state = ""
    for line in gzip.decompress(DATA.read_bytes()).decode("utf-8").splitlines():
        if line.startswith("#"):
            continue
        if line.startswith("="):
            state = line[1:]
            continue
        name, lat, lon = line.split("\t")
        out[(state, name)] = (float(lat), float(lon))
    out.update(_EXTRA)
    return out


def _find(place: str) -> tuple[float, float] | None:
    city, state = place_of(place)
    key = place_key(city)
    if not key or key == "remote":
        return None
    state = state or _MAJOR.get(key, "")
    if not state:
        return None
    hit = _places().get((state, key))
    if hit is None and " - " in place:
        # "Thurston County - Lacey, WA"
        tail = place.rsplit(" - ", 1)[1]
        hit = _places().get((state, place_key(place_of(tail)[0])))
    return hit


@lru_cache(maxsize=20_000)
def locate(location: str) -> tuple[tuple[float, float], ...]:
    """Coordinates of each US city named in a location. Empty when none is recognized."""
    found = (_find(p) for p in split_places(location[:500])[:10])
    return tuple(dict.fromkeys(f for f in found if f is not None))


def miles_between(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = 3958.8
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(min(1.0, math.sqrt(a)))


def nearest_miles(lat: float, lon: float, location: str) -> float | None:
    """Miles to the closest place in a location with several ("Tacoma, WA; Boise, ID")."""
    spots = locate(location)
    return min((miles_between(lat, lon, *s) for s in spots), default=None)
