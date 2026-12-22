# SPDX-License-Identifier: Apache-2.0
"""Build careerline/discovery/us_places.txt.gz from the Census Bureau's Gazetteer.

Only needed to refresh the bundled file. Download the national "Places" file (public domain)
from https://www.census.gov/geographies/reference-files/time-series/geo/gazetteer-files.html
and pass the zip:

    python scripts/build_places.py 2024_Gaz_place_national.zip
"""

from __future__ import annotations

import csv
import gzip
import io
import re
import sys
import zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from careerline.discovery.places import DATA, place_key

MAX_BYTES = 50_000_000
# What the Census Bureau adds after a name: "Tacoma city", "Lakewood CDP".
_KIND = re.compile(
    r"\s+(?:city and borough|consolidated government|metropolitan government|metro government|"
    r"unified government|urban county|metro township|charter township|zona urbana|comunidad|"
    r"municipality|corporation|borough|village|town|city|CDP)$"
)


def names(raw: str) -> list[str]:
    """The names people use for a place. The first is its own; the rest are short forms that
    never replace another place's own name."""
    name = re.sub(r"\s*\(.*\)$", "", raw).strip()
    merged = "government" in name or "urban county" in name or "(balance)" in raw
    name = _KIND.sub("", name)
    out = [name]
    if merged or " County" in name:  # "Nashville-Davidson", "Louisville/Jefferson County"
        out.append(re.split(r"[-/]", name)[0])
    if name.endswith(" City"):  # "Boise City"
        out.append(name[: -len(" City")])
    if name.startswith("Urban "):  # "Urban Honolulu"
        out.append(name[len("Urban ") :])
    return out


def build(archive: Path) -> str:
    with zipfile.ZipFile(archive) as z:
        info = next(i for i in z.infolist() if i.filename.endswith(".txt"))
        if info.file_size > MAX_BYTES:
            raise SystemExit("That file is far larger than a Gazetteer file.")
        text = z.read(info).decode("utf-8")
    rows = list(csv.DictReader(io.StringIO(text), delimiter="\t", quoting=csv.QUOTE_NONE))
    # Real cities before census-designated places, then the larger area: the first wins.
    rows.sort(key=lambda r: (r["FUNCSTAT"] == "S", -int(r["ALAND"])))
    found: dict[tuple[str, str], str] = {}
    for short in (False, True):
        for r in rows:
            lon = next(v for k, v in r.items() if k and k.strip() == "INTPTLONG")
            spot = f"{float(r['INTPTLAT']):.3f}\t{float(lon):.3f}"
            for name in names(r["NAME"])[1:] if short else names(r["NAME"])[:1]:
                key = place_key(name)
                if key:
                    found.setdefault((r["USPS"].lower(), key), spot)
    lines = [f"# {info.filename}, US Census Bureau (public domain): name, latitude, longitude"]
    state = ""
    for (st, key), spot in sorted(found.items()):
        if st != state:
            state = st
            lines.append(f"={st}")
        lines.append(f"{key}\t{spot}")
    return "\n".join(lines) + "\n"


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    DATA.write_bytes(gzip.compress(build(Path(sys.argv[1])).encode("utf-8"), 9, mtime=0))
    print(f"{DATA}: {DATA.stat().st_size:,} bytes")
