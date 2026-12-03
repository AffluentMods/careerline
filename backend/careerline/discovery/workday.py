# SPDX-License-Identifier: Apache-2.0
"""Workday career sites (<tenant>.wdN.myworkdayjobs.com/<site>), read the way search engines
read them.

* Only what the site publishes for crawlers: its sitemap (``/<site>/siteMap.xml``) and the
  schema.org JobPosting data on each job page. Workday's internal JSON API is never used.
* robots.txt is checked before anything else, and every page is checked against it.
* The job title is in each sitemap link, so only jobs matching your keywords are opened, at
  most PAGES_PER_RUN new ones per run with a pause between, and a job already found is never
  opened again (the sitemap alone shows it's still listed).

Workday's own website terms forbid automated data gathering; whether they cover employers'
career sites isn't clear. This source exists because the user chose to accept that; it stays
gentle and robots.txt-bound, and alert emails remain the default for Workday employers.
"""

from __future__ import annotations

import asyncio
import json
import re
from contextvars import ContextVar
from typing import Any
from urllib.parse import unquote, urlsplit, urlunsplit

import defusedxml.ElementTree as SafeET
from defusedxml import DefusedXmlException
from pydantic import BaseModel, Field, field_validator

from careerline.discovery.normalize import (
    NormalizedPosting,
    clip,
    html_to_text,
    parse_datetime,
)
from careerline.net import FetchError, FetchResult, SafeFetcher, robots_checker

PAGES_PER_RUN = 25
PAUSE_SECONDS = 1.0
# When the site answers 429 (slow down): wait this long, or what Retry-After asks (at most
# MAX_RETRY_WAIT), then try once more.
RETRY_WAIT = 20.0
MAX_RETRY_WAIT = 60.0
SLOW_DOWN = "The career site asked CareerLine to slow down. It will try again at the next run."
MAX_SITEMAP_BYTES = 5_000_000
MAX_PAGE_BYTES = 3_000_000
MAX_JOBS = 2_000
# Set by the worker: the job ids this source already has, so they aren't opened again.
KNOWN_IDS: ContextVar[frozenset[str]] = ContextVar("workday_known_ids", default=frozenset())

_HOST = re.compile(r"^[a-z0-9-]{1,63}\.wd\d{1,3}\.myworkdayjobs\.com$")
_LOCALE = re.compile(r"^[a-z]{2}(?:-[A-Z]{2})?$")
_SITE = re.compile(r"^[A-Za-z0-9_-]{1,100}$")
_LD_JSON = re.compile(
    r"<script[^>]*type=[\"']application/ld\+json[\"'][^>]*>(.*?)</script>", re.S | re.I
)


class SourceProblem(Exception):
    """Shown to the user as the source's error."""


class WorkdayConfig(BaseModel):
    url: str = Field(max_length=300)
    company: str = Field(default="", max_length=200)
    keywords: str = Field(default="", max_length=300)
    location: str = Field(default="", max_length=100)

    model_config = {"extra": "forbid", "str_strip_whitespace": True}

    @field_validator("url")
    @classmethod
    def _career_site(cls, value: str) -> str:
        site_url(value)  # raises ValueError with a readable message
        return value


def site_url(url: str) -> tuple[str, str]:
    """(origin, site) for a Workday career-site address, e.g.
    https://acme.wd1.myworkdayjobs.com/en-US/careers -> ("https://acme.wd1...", "careers").
    """
    parts = urlsplit(url.strip())
    host = (parts.hostname or "").lower()
    if parts.scheme != "https" or not _HOST.match(host) or parts.port:
        raise ValueError(
            "Enter the career site's address, like https://acme.wd1.myworkdayjobs.com/careers."
        )
    segments = [s for s in parts.path.split("/") if s]
    if segments and _LOCALE.match(segments[0]):
        segments = segments[1:]
    if not segments or not _SITE.match(segments[0]) or segments[0] in ("job", "wday"):
        raise ValueError("The address must include the site name, like .../careers.")
    return urlunsplit(("https", host, "", "", "")), segments[0]


def _phrases(text: str) -> list[str]:
    return [p.strip().lower() for p in text.split(",") if p.strip()]


def _matches(text: str, phrases: list[str]) -> bool:
    low = text.lower()
    return not phrases or any(
        re.search(rf"(?<![a-z0-9]){re.escape(p)}(?![a-z0-9])", low) for p in phrases
    )


_STATES = [
    "Alabama",
    "Alaska",
    "Arizona",
    "Arkansas",
    "California",
    "Colorado",
    "Connecticut",
    "Delaware",
    "Florida",
    "Georgia",
    "Hawaii",
    "Idaho",
    "Illinois",
    "Indiana",
    "Iowa",
    "Kansas",
    "Kentucky",
    "Louisiana",
    "Maine",
    "Maryland",
    "Massachusetts",
    "Michigan",
    "Minnesota",
    "Mississippi",
    "Missouri",
    "Montana",
    "Nebraska",
    "Nevada",
    "New-Hampshire",
    "New-Jersey",
    "New-Mexico",
    "New-York",
    "North-Carolina",
    "North-Dakota",
    "Ohio",
    "Oklahoma",
    "Oregon",
    "Pennsylvania",
    "Rhode-Island",
    "South-Carolina",
    "South-Dakota",
    "Tennessee",
    "Texas",
    "Utah",
    "Vermont",
    "Virginia",
    "Washington",
    "West-Virginia",
    "Wisconsin",
    "Wyoming",
    "District-of-Columbia",
]


def slug_place(slug: str) -> str:
    """ "Gig-Harbor-Washington" -> "Gig Harbor, Washington"; "Tacoma-WA" -> "Tacoma, WA"."""
    for state in sorted(_STATES, key=len, reverse=True):
        if slug.lower().endswith("-" + state.lower()) and len(slug) > len(state) + 1:
            city = slug[: -len(state) - 1]
            return f"{city.replace('-', ' ')}, {state.replace('-', ' ')}"
    city, sep, abbr = slug.rpartition("-")
    if sep and len(abbr) == 2 and abbr.isupper():
        return f"{city.replace('-', ' ')}, {abbr}"
    return slug.replace("-", " ")


def parse_job_link(url: str, site: str) -> tuple[str, str, str] | None:
    """(external id, title, location) from a sitemap link like
    /<site>/job/Tacoma-Washington/Financial-Analyst-3_R12345."""
    path = unquote(urlsplit(url).path)
    segments = [s for s in path.split("/") if s]
    if segments and _LOCALE.match(segments[0]):
        segments = segments[1:]
    if len(segments) < 4 or segments[0] != site or segments[1] != "job":
        return None
    location, slug = segments[2], segments[-1]
    title, sep, req = slug.rpartition("_")
    if not sep or not req:
        title, req = slug, slug
    return req[:100], clip(title.replace("-", " "), 200), clip(slug_place(location), 200)


def _locs(body: bytes) -> tuple[list[str], list[str]]:
    """(page links, child sitemap links) from a sitemap or sitemap index."""
    root = SafeET.fromstring(body)
    pages: list[str] = []
    children: list[str] = []
    for el in root.iter():
        if el.tag.rsplit("}", 1)[-1] == "loc" and el.text:
            (children if root.tag.endswith("sitemapindex") else pages).append(el.text.strip())
    return pages, children


def _job_ld(html: str) -> dict[str, Any] | None:
    for block in _LD_JSON.findall(html[:MAX_PAGE_BYTES]):
        try:
            data = json.loads(block.strip())
        except ValueError:
            continue
        for item in data if isinstance(data, list) else [data]:
            if isinstance(item, dict) and item.get("@type") == "JobPosting":
                return item
    return None


def _text(value: Any) -> str:
    return value.strip() if isinstance(value, str) else ""


def _place(ld: dict[str, Any]) -> str:
    places = ld.get("jobLocation")
    for place in places if isinstance(places, list) else [places]:
        address = place.get("address") if isinstance(place, dict) else None
        # Without a region, the "locality" is often a building name; the link's is better.
        if isinstance(address, dict) and _text(address.get("addressRegion")):
            parts = [_text(address.get(k)) for k in ("addressLocality", "addressRegion")]
            return ", ".join(p for p in parts if p)
    return ""


def _pay(ld: dict[str, Any]) -> tuple[int | None, int | None, str | None]:
    salary = ld.get("baseSalary")
    value = salary.get("value") if isinstance(salary, dict) else None
    if not isinstance(value, dict):
        return None, None, None

    def cents(v: Any) -> int | None:
        try:
            return round(float(v) * 100) if v not in (None, "") else None
        except (TypeError, ValueError):
            return None

    lo = cents(value.get("minValue", value.get("value")))
    hi = cents(value.get("maxValue", value.get("value")))
    unit = _text(value.get("unitText")).upper()
    period = {"HOUR": "hour", "YEAR": "year"}.get(unit)
    return (lo, hi, period) if period else (None, None, None)


def from_page(
    ld: dict[str, Any] | None, url: str, job_id: str, title: str, location: str, company: str
) -> NormalizedPosting:
    if ld is None:
        return NormalizedPosting(
            external_id=job_id, title=title, company=company, location=location, url=url
        ).finish()
    org = ld.get("hiringOrganization")
    org_name = _text(org.get("name")) if isinstance(org, dict) else ""
    if org_name and not company.strip():
        company = org_name
    lo, hi, period = _pay(ld)
    closes = parse_datetime(ld.get("validThrough"))
    employment = ld.get("employmentType")
    if isinstance(employment, list):
        employment = ", ".join(str(e) for e in employment)
    return NormalizedPosting(
        external_id=job_id,
        title=_text(ld.get("title")) or title,
        company=company,
        location=_place(ld) or location,
        description=html_to_text(_text(ld.get("description"))),
        url=url,
        posted_at=parse_datetime(ld.get("datePosted")),
        closes_on=closes.date() if closes else None,
        employment_type=_text(employment).replace("_", " ").title(),
        pay_min_cents=lo,
        pay_max_cents=hi,
        pay_period=period,
    ).finish()


class _SlowDown(Exception):
    pass


async def _get(f: SafeFetcher, url: str, **kw: Any) -> FetchResult:
    """GET, honoring 429 once: wait (Retry-After, capped) and retry; a second 429 stops."""
    result = await f.get(url, **kw)
    if result.status != 429:
        return result
    try:
        wait = float(result.headers.get("retry-after", "") or RETRY_WAIT)
    except ValueError:
        wait = RETRY_WAIT
    await asyncio.sleep(max(0.0, min(wait, MAX_RETRY_WAIT)))
    result = await f.get(url, **kw)
    if result.status == 429:
        raise _SlowDown
    return result


async def fetch_workday(f: SafeFetcher, config: BaseModel, _: BaseModel) -> list[NormalizedPosting]:
    assert isinstance(config, WorkdayConfig)  # noqa: S101
    origin, site = site_url(config.url)
    allowed = await robots_checker(f, origin + "/")
    sitemap = f"{origin}/{site}/siteMap.xml"
    if not allowed(sitemap):
        raise SourceProblem("This career site's robots.txt doesn't allow reading its sitemap.")
    try:
        result = await _get(f, sitemap, max_bytes=MAX_SITEMAP_BYTES)
    except _SlowDown:
        raise SourceProblem(SLOW_DOWN) from None
    if result.status == 404:
        raise SourceProblem("This career site has no sitemap. Check the address.")
    if result.status != 200:
        raise SourceProblem(f"The career site answered with status {result.status}.")
    try:
        pages, children = _locs(result.body)
        for child in children[:5]:
            if urlsplit(child).netloc == urlsplit(origin).netloc and allowed(child):
                try:
                    sub = await _get(f, child, max_bytes=MAX_SITEMAP_BYTES)
                except _SlowDown:
                    break
                if sub.status == 200:
                    pages += _locs(sub.body)[0]
    except (SafeET.ParseError, DefusedXmlException, ValueError):
        raise SourceProblem("The career site's sitemap couldn't be read.") from None

    # Without a company name, use the page's, or the site's tenant name.
    company = config.company or (urlsplit(origin).hostname or "").split(".")[0].capitalize()
    keywords, place = _phrases(config.keywords), config.location.strip().lower()
    known = KNOWN_IDS.get()
    out: list[NormalizedPosting] = []
    to_open: list[tuple[str, str, str, str]] = []
    seen: set[str] = set()
    for url in pages[:MAX_JOBS]:
        parsed = parse_job_link(url, site)
        if parsed is None or urlsplit(url).netloc != urlsplit(origin).netloc:
            continue
        job_id, title, location = parsed
        if job_id in seen or not _matches(title, keywords):
            continue
        if place and place not in location.lower():
            continue
        seen.add(job_id)
        if job_id in known:
            # Still listed: no need to open it again (keeps it from looking stale).
            out.append(
                NormalizedPosting(
                    external_id=job_id, title=title, company=company, location=location, url=url
                ).finish()
            )
        elif allowed(url):
            to_open.append((url, job_id, title, location))

    for n, (url, job_id, title, location) in enumerate(to_open[:PAGES_PER_RUN]):
        if n and PAUSE_SECONDS:
            await asyncio.sleep(PAUSE_SECONDS)
        try:
            page = await _get(f, url, max_bytes=MAX_PAGE_BYTES, headers={"Accept": "text/html"})
        except _SlowDown:
            break  # keep what we have; the rest waits for the next run
        except FetchError:
            continue
        if page.status != 200:
            continue
        out.append(from_page(_job_ld(page.text()), url, job_id, title, location, company))
    # Jobs beyond PAGES_PER_RUN are left for the next run (they aren't known yet).
    return out
