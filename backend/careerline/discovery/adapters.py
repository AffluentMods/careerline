# SPDX-License-Identifier: Apache-2.0
"""Job source adapters. Each one calls an official API or a public feed.

Adapters never scrape pages. Each declares its config (validated), the secrets
it needs (stored encrypted), and a link to the provider's terms. Generic RSS
feeds are checked against robots.txt before fetching.
"""

from __future__ import annotations

import asyncio
import re
from collections.abc import Awaitable, Callable, Iterable
from dataclasses import dataclass, field, replace
from datetime import date
from typing import Any, Literal
from urllib.parse import quote

import defusedxml.ElementTree as SafeET
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from careerline.discovery import email_alerts, workday
from careerline.discovery.normalize import (
    NO_CLEARANCE,
    NormalizedPosting,
    Postings,
    cents_of,
    clip,
    guess_period,
    html_to_text,
    parse_datetime,
    parse_pay,
    pay_unit,
    to_period,
    words,
)
from careerline.discovery.page_import import blocked_domain, redirect_guard
from careerline.net import FetchError, SafeFetcher, robots_allows

MAX_POSTINGS_PER_FETCH = 500
# One company's own board is read whole: a job missing from it has been taken down.
MAX_BOARD_POSTINGS = 2_000
MAX_BOARD_BYTES = 20_000_000

Slug = Field(pattern=r"^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$")


class SourceError(Exception):
    """A fetch failed in a way worth showing the user (bad key, unknown board...).
    ``retryable`` ones (a timeout, a busy server) may work if tried again soon."""

    def __init__(self, message: str, *, retryable: bool = False) -> None:
        super().__init__(message)
        self.retryable = retryable


class _Config(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class BoardConfig(_Config):
    board: str = Slug
    company: str = Field(default="", max_length=200)


class AdzunaConfig(_Config):
    country: str = Field(default="us", pattern=r"^[a-z]{2}$")
    what: str = Field(min_length=1, max_length=200)
    where: str = Field(default="", max_length=200)
    distance_km: int | None = Field(default=None, ge=1, le=500)
    max_days_old: int = Field(default=14, ge=1, le=90)


class AdzunaSecret(_Config):
    app_id: str = Field(min_length=1, max_length=100)
    app_key: str = Field(min_length=1, max_length=200)


class UsajobsConfig(_Config):
    keyword: str = Field(min_length=1, max_length=200)
    location: str = Field(default="", max_length=200)
    radius_miles: int | None = Field(default=None, ge=1, le=500)
    remote_only: bool = False


class UsajobsSecret(_Config):
    email: str = Field(min_length=3, max_length=320)  # USAJOBS requires it as the User-Agent
    api_key: str = Field(min_length=1, max_length=200)


class JsearchConfig(_Config):
    query: str = Field(min_length=1, max_length=200)
    date_posted: Literal["all", "today", "3days", "week", "month"] = "week"
    remote_only: bool = False


class JsearchSecret(_Config):
    api_key: str = Field(min_length=1, max_length=200)


class RssConfig(_Config):
    url: str = Field(pattern=r"^https?://", max_length=500)
    company: str = Field(default="", max_length=200)


class NoSecret(_Config):
    pass


class KeywordConfig(_Config):
    """For boards that list everything: CareerLine keeps only the postings that match."""

    keywords: str = Field(
        default="",
        max_length=300,
        description="Comma-separated; a posting is kept if it mentions any of them.",
    )
    location: str = Field(default="", max_length=100)


class HnConfig(_Config):
    keywords: str = Field(min_length=1, max_length=300)
    remote_only: bool = False


Fetch = Callable[[SafeFetcher, BaseModel, BaseModel], Awaitable[Postings]]


@dataclass(frozen=True)
class AdapterInfo:
    kind: str
    label: str
    description: str
    terms_url: str
    config_model: type[BaseModel]
    secret_model: type[BaseModel]
    fetch: Fetch
    config_fields: list[dict[str, Any]] = field(default_factory=list)
    secret_fields: list[dict[str, Any]] = field(default_factory=list)
    # "company" (one employer's board), "search", "remote", "community", or "inbox".
    group: str = "company"
    # Some providers ask to be checked only a few times a day.
    min_interval_hours: int = 1
    # Where to find the board name or key, shown in the add-source form.
    how_to: str = ""


def _check(result_status: int, what: str) -> None:
    if result_status in (401, 403):
        raise SourceError(f"{what} rejected the credentials. Check the API key.")
    if result_status == 404:
        raise SourceError(f"{what} couldn't find that board or search.")
    if result_status == 429:
        raise SourceError(
            f"{what} is rate-limiting requests. Try a longer interval.", retryable=True
        )
    if result_status >= 400:
        raise SourceError(
            f"{what} returned an error ({result_status}).", retryable=result_status >= 500
        )


def _dict(value: Any) -> dict[str, Any]:
    return value if isinstance(value, dict) else {}


def _list(value: Any) -> list[Any]:
    return value if isinstance(value, list) else []


def _str(value: Any) -> str:
    return value if isinstance(value, str) else "" if value is None else str(value)


def _date(value: Any) -> date | None:
    parsed = parse_datetime(value)
    return parsed.date() if parsed else None


def _number(value: Any) -> float | None:
    return float(value) if isinstance(value, int | float) else None


def _need(job: dict[str, Any], key: str) -> str:
    """A field a posting can't do without."""
    value = _str(job.get(key)).strip()
    if not value:
        raise ValueError(f"no {key}")
    return value


def _pay(lo: Any, hi: Any, said: str) -> dict[str, Any]:
    """Pay fields from a source's amounts and its own word for the period. Without a word, the
    size decides; a word we don't know means no pay."""
    low, high = cents_of(lo), cents_of(hi)
    unit = pay_unit(said) if said.strip() else guess_period(high or low or 0)
    low, high, period = to_period(low, high, unit)
    return {"pay_min_cents": low, "pay_max_cents": high, "pay_period": period}


Build = Callable[[dict[str, Any]], NormalizedPosting | None]


async def _collect(
    items: Iterable[Any], build: Build, out: Postings, limit: int = MAX_POSTINGS_PER_FETCH
) -> bool:
    """Build a posting from each item. One the source got wrong is skipped and counted, never
    the end of the whole fetch. Returns False when something was left out."""
    for n, item in enumerate(items):
        if len(out) >= limit:
            out.note = f"Only the first {limit:,} jobs were read. Narrow the search to see others."
            return False
        if n % 25 == 24:
            await asyncio.sleep(0)  # long descriptions take a while: let other work run
        try:
            posting = build(_dict(item))
        except (ValueError, TypeError, LookupError, AttributeError, ArithmeticError):
            out.skipped += 1
            continue
        if posting is not None:
            out.append(posting)
    if out.skipped:
        s = "s" if out.skipped != 1 else ""
        out.note = f"Skipped {out.skipped} job{s} that couldn't be read."
    return not out.skipped


async def _board(items: Any, build: Build, what: str) -> Postings:
    """One company's whole board, which is complete unless something had to be left out."""
    if not isinstance(items, list):
        raise SourceError(f"{what} returned something that isn't a list of jobs.", retryable=True)
    out = Postings()
    out.complete = await _collect(items, build, out, MAX_BOARD_POSTINGS)
    return out


# --- Greenhouse ----------------------------------------------------------------------------


async def fetch_greenhouse(f: SafeFetcher, config: BaseModel, _: BaseModel) -> Postings:
    assert isinstance(config, BoardConfig)  # noqa: S101 - narrowed for mypy
    url = f"https://boards-api.greenhouse.io/v1/boards/{quote(config.board)}/jobs"
    result = await f.get(url, params={"content": "true"}, max_bytes=MAX_BOARD_BYTES)
    _check(result.status, "Greenhouse")

    def build(job: dict[str, Any]) -> NormalizedPosting | None:
        return NormalizedPosting(
            external_id=_need(job, "id"),
            title=_need(job, "title"),
            company=config.company or _str(job.get("company_name")) or config.board,
            location=_str(_dict(job.get("location")).get("name")),
            description=html_to_text(_str(job.get("content"))),
            url=_str(job.get("absolute_url")),
            posted_at=parse_datetime(job.get("first_published") or job.get("updated_at")),
        ).finish()

    return await _board(_dict(result.json()).get("jobs"), build, "Greenhouse")


# --- Lever ---------------------------------------------------------------------------------


async def fetch_lever(f: SafeFetcher, config: BaseModel, _: BaseModel) -> Postings:
    assert isinstance(config, BoardConfig)  # noqa: S101
    result = await f.get(
        f"https://api.lever.co/v0/postings/{quote(config.board)}",
        params={"mode": "json"},
        max_bytes=MAX_BOARD_BYTES,
    )
    _check(result.status, "Lever")

    def build(job: dict[str, Any]) -> NormalizedPosting | None:
        cats = _dict(job.get("categories"))
        salary = _dict(job.get("salaryRange"))
        workplace = _str(job.get("workplaceType")).lower()
        description = _str(job.get("descriptionPlain")) or html_to_text(
            _str(job.get("description"))
        )
        for block in _list(job.get("lists")):
            block = _dict(block)
            description += (
                f"\n\n{_str(block.get('text'))}\n{html_to_text(_str(block.get('content')))}"
            )
        return NormalizedPosting(
            external_id=_need(job, "id"),
            title=_need(job, "text"),
            company=config.company or config.board,
            location=_str(cats.get("location")),
            work_mode=workplace if workplace in ("remote", "hybrid", "onsite") else None,
            employment_type=_str(cats.get("commitment")),
            **_pay(salary.get("min"), salary.get("max"), _str(salary.get("interval"))),
            currency=_str(salary.get("currency")) or "USD",
            description=description.strip(),
            url=_str(job.get("hostedUrl")),
            posted_at=parse_datetime(job.get("createdAt")),
        ).finish()

    return await _board(result.json(), build, "Lever")


# --- Ashby ---------------------------------------------------------------------------------


async def fetch_ashby(f: SafeFetcher, config: BaseModel, _: BaseModel) -> Postings:
    assert isinstance(config, BoardConfig)  # noqa: S101
    result = await f.get(
        f"https://api.ashbyhq.com/posting-api/job-board/{quote(config.board)}",
        params={"includeCompensation": "true"},
        max_bytes=MAX_BOARD_BYTES,
    )
    _check(result.status, "Ashby")

    def build(job: dict[str, Any]) -> NormalizedPosting | None:
        if job.get("isListed") is False:
            return None
        workplace = _str(job.get("workplaceType")).lower()
        mode = workplace if workplace in ("hybrid", "onsite") else None
        if job.get("isRemote") is True or workplace == "remote":
            mode = "remote"
        pay: dict[str, Any] = {}
        currency = "USD"
        comp = _dict(job.get("compensation"))
        for tier in _list(comp.get("summaryComponents")):
            tier = _dict(tier)
            if _str(tier.get("compensationType")).lower() == "salary":
                pay = _pay(tier.get("minValue"), tier.get("maxValue"), _str(tier.get("interval")))
                currency = _str(tier.get("currencyCode")) or "USD"
                break
        return NormalizedPosting(
            external_id=_need(job, "id"),
            title=_need(job, "title"),
            company=config.company or config.board,
            location=_str(job.get("location")),
            work_mode=mode,
            employment_type=_str(job.get("employmentType")),
            **pay,
            currency=currency,
            description=_str(job.get("descriptionPlain"))
            or html_to_text(_str(job.get("descriptionHtml"))),
            url=_str(job.get("jobUrl")),
            posted_at=parse_datetime(job.get("publishedAt")),
        ).finish()

    return await _board(_dict(result.json()).get("jobs"), build, "Ashby")


# --- Adzuna --------------------------------------------------------------------------------


async def fetch_adzuna(f: SafeFetcher, config: BaseModel, secret: BaseModel) -> Postings:
    assert isinstance(config, AdzunaConfig) and isinstance(secret, AdzunaSecret)  # noqa: S101
    params: dict[str, Any] = {
        "app_id": secret.app_id,
        "app_key": secret.app_key,
        "what": config.what,
        "results_per_page": 50,
        "max_days_old": config.max_days_old,
        "content-type": "application/json",
    }
    if config.where:
        params["where"] = config.where
    if config.distance_km:
        params["distance"] = config.distance_km

    def build(job: dict[str, Any]) -> NormalizedPosting | None:
        # Adzuna's predicted salaries are estimates, not posted pay; leave them out.
        predicted = _str(job.get("salary_is_predicted")) == "1"
        return NormalizedPosting(
            external_id=_need(job, "id"),
            title=html_to_text(_need(job, "title")),
            company=_str(_dict(job.get("company")).get("display_name")),
            location=_str(_dict(job.get("location")).get("display_name")),
            employment_type=_str(job.get("contract_time")),
            **({} if predicted else _pay(job.get("salary_min"), job.get("salary_max"), "year")),
            description=html_to_text(_str(job.get("description"))),
            url=_str(job.get("redirect_url")),
            posted_at=parse_datetime(job.get("created")),
            lat=_number(job.get("latitude")),
            lon=_number(job.get("longitude")),
        ).finish()

    out = Postings()
    for page in (1, 2):
        result = await f.get(
            f"https://api.adzuna.com/v1/api/jobs/{config.country}/search/{page}", params=params
        )
        _check(result.status, "Adzuna")
        jobs = _list(_dict(result.json()).get("results"))
        await _collect(jobs, build, out)
        if len(jobs) < 50:
            break
    return out


# --- USAJOBS -------------------------------------------------------------------------------

# Pay codes from the USAJOBS code list. "Without compensation" (WC) and "fee basis" (FB)
# aren't a rate, so those postings show no pay.
_USAJOBS_RATE = {
    "PA": "year",
    "PH": "hour",
    "PD": "day",
    "BW": "biweekly",
    "PM": "month",
    "SY": "year",
    "WC": "none",
    "FB": "none",
}


def _usajobs_clearance(value: str) -> str | None:
    """USAJOBS states the clearance outright, so there's no need to guess from the text."""
    low = value.strip().lower()
    if not low:
        return None
    if "top secret" in low or "compartmented" in low or low.startswith("q "):
        return "top_secret"
    if "public trust" in low:
        return "public_trust"
    if "not" not in low and ("secret" in low or "confidential" in low or low.startswith("l ")):
        return "secret"
    return NO_CLEARANCE


async def fetch_usajobs(f: SafeFetcher, config: BaseModel, secret: BaseModel) -> Postings:
    assert isinstance(config, UsajobsConfig) and isinstance(secret, UsajobsSecret)  # noqa: S101
    params: dict[str, Any] = {"Keyword": config.keyword, "ResultsPerPage": 100}
    if config.location:
        params["LocationName"] = config.location
    if config.radius_miles:
        params["Radius"] = config.radius_miles
    if config.remote_only:
        params["RemoteIndicator"] = "True"

    def build(item: dict[str, Any]) -> NormalizedPosting | None:
        d = _dict(item.get("MatchedObjectDescriptor"))
        pay = _dict((_list(d.get("PositionRemuneration")) or [{}])[0])
        rate = _str(pay.get("RateIntervalCode")).upper()
        details = _dict(_dict(d.get("UserArea")).get("Details"))
        duties = "\n".join(_str(x) for x in _list(details.get("MajorDuties")))
        clearance = _str(details.get("SecurityClearance"))
        description = "\n\n".join(
            part
            for part in (
                _str(details.get("JobSummary")),
                duties,
                _str(d.get("QualificationSummary")),
                f"Security clearance: {clearance}" if clearance else "",
            )
            if part
        )
        schedule = ", ".join(_str(_dict(s).get("Name")) for s in _list(d.get("PositionSchedule")))
        said = _USAJOBS_RATE.get(rate, rate or _str(pay.get("Description")))
        return NormalizedPosting(
            external_id=_str(item.get("MatchedObjectId")) or _need(d, "PositionID"),
            title=_need(d, "PositionTitle"),
            company=_str(d.get("OrganizationName")) or _str(d.get("DepartmentName")),
            location=_str(d.get("PositionLocationDisplay")),
            work_mode="remote" if _str(details.get("RemoteIndicator")).lower() == "true" else None,
            employment_type=schedule,
            **_pay(pay.get("MinimumRange"), pay.get("MaximumRange"), said),
            clearance=_usajobs_clearance(clearance),
            description=description,
            url=_str(d.get("PositionURI")),
            posted_at=parse_datetime(d.get("PublicationStartDate")),
            closes_on=_date(d.get("ApplicationCloseDate")),
        ).finish()

    out = Postings()
    for page in range(1, 6):
        result = await f.get(
            "https://data.usajobs.gov/api/search",
            params={**params, **({"Page": page} if page > 1 else {})},
            headers={"User-Agent": secret.email, "Authorization-Key": secret.api_key},
        )
        _check(result.status, "USAJOBS")
        items = _list(_dict(_dict(result.json()).get("SearchResult")).get("SearchResultItems"))
        await _collect(items, build, out)
        if len(items) < 100:
            break
    return out


# --- JSearch (RapidAPI) ----------------------------------------------------------------------


async def fetch_jsearch(f: SafeFetcher, config: BaseModel, secret: BaseModel) -> Postings:
    assert isinstance(config, JsearchConfig) and isinstance(secret, JsearchSecret)  # noqa: S101
    params: dict[str, Any] = {
        "query": config.query,
        "page": 1,
        "num_pages": 1,
        "date_posted": config.date_posted,
    }
    if config.remote_only:
        params["remote_jobs_only"] = "true"
    result = await f.get(
        "https://jsearch.p.rapidapi.com/search",
        params=params,
        headers={"X-RapidAPI-Key": secret.api_key, "X-RapidAPI-Host": "jsearch.p.rapidapi.com"},
    )
    _check(result.status, "JSearch")

    def build(job: dict[str, Any]) -> NormalizedPosting | None:
        location = ", ".join(
            p for p in (_str(job.get("job_city")), _str(job.get("job_state"))) if p
        )
        lo, hi = job.get("job_min_salary"), job.get("job_max_salary")
        return NormalizedPosting(
            external_id=_need(job, "job_id"),
            title=_need(job, "job_title"),
            company=_str(job.get("employer_name")),
            location=location or _str(job.get("job_country")),
            work_mode="remote" if job.get("job_is_remote") is True else None,
            employment_type=_str(job.get("job_employment_type")),
            **_pay(lo, hi, _str(job.get("job_salary_period"))),
            currency=_str(job.get("job_salary_currency")) or "USD",
            description=_str(job.get("job_description")),
            url=_str(job.get("job_apply_link")),
            posted_at=parse_datetime(job.get("job_posted_at_datetime_utc")),
        ).finish()

    out = Postings()
    await _collect(_list(_dict(result.json()).get("data")), build, out)
    return out


# --- RSS / Atom --------------------------------------------------------------------------------


def _local(tag: Any) -> str:
    # Comments and processing instructions have a function for a tag.
    return tag.rsplit("}", 1)[-1].lower() if isinstance(tag, str) else ""


def _child_text(node: Any, *names: str) -> str:
    for child in node:
        if _local(child.tag) in names:
            if _local(child.tag) == "link" and child.get("href"):
                return str(child.get("href"))
            return "".join(child.itertext()).strip()
    return ""


def parse_feed(body: bytes, company: str = "") -> Postings:
    try:
        root = SafeET.fromstring(body)
    except Exception:  # defusedxml raises several types for hostile or broken XML
        raise SourceError("The feed isn't valid RSS or Atom.") from None
    items = [n for n in root.iter() if _local(n.tag) in ("item", "entry")]
    out = Postings()
    if len(items) > MAX_POSTINGS_PER_FETCH:
        out.note = f"Only the first {MAX_POSTINGS_PER_FETCH} jobs in the feed were read."
    for node in items[:MAX_POSTINGS_PER_FETCH]:
        title = _child_text(node, "title")
        link = _child_text(node, "link")
        if not title:
            continue
        # The full text ("content:encoded") when there is one, else the summary.
        description = _child_text(node, "encoded", "content") or _child_text(
            node, "description", "summary"
        )
        posted = _child_text(node, "pubdate", "published", "updated", "date")
        out.append(
            NormalizedPosting(
                external_id=_child_text(node, "guid", "id") or link or title,
                title=html_to_text(title),
                company=company or html_to_text(_child_text(node, "author", "creator", "company")),
                location=html_to_text(_child_text(node, "location")),
                description=html_to_text(description),
                url=link,
                posted_at=parse_datetime(posted),
            ).finish()
        )
    return out


ROBOTS_FEED = "This site's robots.txt doesn't allow automated access to the feed."


async def fetch_rss(f: SafeFetcher, config: BaseModel, _: BaseModel) -> Postings:
    assert isinstance(config, RssConfig)  # noqa: S101
    domain = blocked_domain(config.url)
    if domain:
        raise SourceError(f"{domain} doesn't allow automated access. Use its alert emails instead.")
    if not await robots_allows(f, config.url):
        raise SourceError(ROBOTS_FEED)
    try:
        result = await f.get(
            config.url,
            headers={
                "Accept": "application/rss+xml, application/atom+xml, application/xml, text/xml"
            },
            before_redirect=redirect_guard(f),
        )
    except FetchError as exc:
        if exc.code == "robots_disallowed":
            raise SourceError(ROBOTS_FEED) from None
        if exc.code == "site_not_allowed":
            raise SourceError(
                "The feed now redirects to a site that doesn't allow automated access."
            ) from None
        raise
    _check(result.status, "The feed")
    return parse_feed(result.body, config.company)


# --- more company boards -------------------------------------------------------------------


def _phrases(keywords: str) -> list[str]:
    return [p.strip().lower() for p in keywords.split(",") if p.strip()]


def keep(p: NormalizedPosting, keywords: str, location: str = "") -> bool:
    """Whether a posting from a list-everything board matches the user's keywords/location."""
    phrases = [w for w in map(words, _phrases(keywords)) if w]
    if phrases:
        blob = f" {words(p.title)} {words(p.description)} "
        if not any(f" {ph} " in blob for ph in phrases):
            return False
    return not location.strip() or location.strip().lower() in p.location.lower()


async def fetch_workable(f: SafeFetcher, config: BaseModel, _: BaseModel) -> Postings:
    assert isinstance(config, BoardConfig)  # noqa: S101
    result = await f.get(
        f"https://apply.workable.com/api/v1/widget/accounts/{quote(config.board)}",
        params={"details": "true"},
        max_bytes=MAX_BOARD_BYTES,
    )
    _check(result.status, "Workable")
    data = _dict(result.json())

    def build(job: dict[str, Any]) -> NormalizedPosting | None:
        place = (_str(job.get(k)) for k in ("city", "state", "country"))
        return NormalizedPosting(
            external_id=_need(job, "shortcode"),
            title=_need(job, "title"),
            company=config.company or _str(data.get("name")) or config.board,
            location=", ".join(p for p in place if p),
            work_mode="remote" if job.get("telecommuting") is True else None,
            employment_type=_str(job.get("employment_type")),
            description=html_to_text(_str(job.get("description"))),
            url=_str(job.get("url") or job.get("shortlink")),
            posted_at=parse_datetime(job.get("published_on") or job.get("created_at")),
        ).finish()

    return await _board(data.get("jobs"), build, "Workable")


# The list has no descriptions; each job's own page does. At most this many are read per run.
SMARTRECRUITERS_DETAILS = 60
SMARTRECRUITERS_PAGE = 100


async def fetch_smartrecruiters(f: SafeFetcher, config: BaseModel, _: BaseModel) -> Postings:
    assert isinstance(config, BoardConfig)  # noqa: S101
    base = f"https://api.smartrecruiters.com/v1/companies/{quote(config.board)}/postings"
    jobs: list[Any] = []
    whole = False
    while not whole and len(jobs) < MAX_BOARD_POSTINGS:
        params = {"limit": SMARTRECRUITERS_PAGE, **({"offset": len(jobs)} if jobs else {})}
        result = await f.get(base, params=params)
        _check(result.status, "SmartRecruiters")
        page = _dict(result.json()).get("content")
        if not isinstance(page, list):
            raise SourceError(
                "SmartRecruiters returned something that isn't a list of jobs.", retryable=True
            )
        jobs += page
        whole = len(page) < SMARTRECRUITERS_PAGE

    # Descriptions already read are kept, so only new jobs need their page.
    known = workday.KNOWN_IDS.get()
    ids = [_str(_dict(j).get("id")) for j in jobs]
    unread = [jid for jid in ids if jid and jid not in known]
    descriptions: dict[str, str] = {}
    for jid in unread[:SMARTRECRUITERS_DETAILS]:
        try:
            detail = await f.get(f"{base}/{quote(jid, safe='')}")
            if detail.status == 429:
                break
            if detail.status != 200:
                continue
            sections = _dict(_dict(_dict(detail.json()).get("jobAd")).get("sections"))
        except FetchError:
            continue
        descriptions[jid] = "\n\n".join(
            html_to_text(_str(_dict(sections.get(k)).get("text")))
            for k in ("jobDescription", "qualifications", "additionalInformation")
            if _dict(sections.get(k)).get("text")
        )

    def build(job: dict[str, Any]) -> NormalizedPosting | None:
        jid = _need(job, "id")
        loc = _dict(job.get("location"))
        return NormalizedPosting(
            external_id=jid,
            title=_need(job, "name"),
            company=config.company or _str(_dict(job.get("company")).get("name")),
            location=_str(loc.get("fullLocation")).replace(", ,", ","),
            work_mode="remote" if loc.get("remote") else "hybrid" if loc.get("hybrid") else None,
            employment_type=_str(_dict(job.get("typeOfEmployment")).get("label")),
            description=descriptions.get(jid, ""),
            url=f"https://jobs.smartrecruiters.com/{quote(config.board)}/{quote(jid, safe='')}",
            posted_at=parse_datetime(job.get("releasedDate")),
        ).finish()

    out = await _board(jobs, build, "SmartRecruiters")
    out.complete = out.complete and whole
    left = len(unread) - len(descriptions)
    if left > 0 and not out.note:
        out.note = (
            f"{left} new job{'s are' if left != 1 else ' is'} listed without a description yet. "
            "More are read at each run."
        )
    return out


async def fetch_recruitee(f: SafeFetcher, config: BaseModel, _: BaseModel) -> Postings:
    assert isinstance(config, BoardConfig)  # noqa: S101
    result = await f.get(
        f"https://{quote(config.board)}.recruitee.com/api/offers/", max_bytes=MAX_BOARD_BYTES
    )
    _check(result.status, "Recruitee")

    def build(job: dict[str, Any]) -> NormalizedPosting | None:
        if job.get("status") not in (None, "published"):
            return None
        salary = _dict(job.get("salary"))
        markup = _str(job.get("description")) + "\n" + _str(job.get("requirements"))
        return NormalizedPosting(
            external_id=_need(job, "id"),
            title=_need(job, "title"),
            company=config.company or _str(job.get("company_name")) or config.board,
            location=_str(job.get("location")),
            work_mode="remote" if job.get("remote") else "hybrid" if job.get("hybrid") else None,
            employment_type=_str(job.get("employment_type_code")).replace("_", " "),
            **_pay(salary.get("min"), salary.get("max"), _str(salary.get("period"))),
            currency=_str(salary.get("currency")) or "USD",
            description=html_to_text(markup),
            url=_str(job.get("careers_url")),
            posted_at=parse_datetime(job.get("published_at") or job.get("created_at")),
        ).finish()

    return await _board(_dict(result.json()).get("offers"), build, "Recruitee")


async def fetch_personio(f: SafeFetcher, config: BaseModel, _: BaseModel) -> Postings:
    assert isinstance(config, BoardConfig)  # noqa: S101
    result = await f.get(
        f"https://{quote(config.board)}.jobs.personio.de/xml", max_bytes=MAX_BOARD_BYTES
    )
    _check(result.status, "Personio")
    try:
        root = SafeET.fromstring(result.body)
    except Exception:
        raise SourceError("Personio returned something that isn't a job feed.") from None

    def build(item: dict[str, Any]) -> NormalizedPosting | None:
        pos = item["position"]
        pid, name = _child_text(pos, "id"), _child_text(pos, "name")
        if not pid or not name:
            raise ValueError("no id or name")
        parts = []
        for jd in pos.iter("jobDescription"):
            heading, value = _child_text(jd, "name"), _child_text(jd, "value")
            parts.append(f"{heading}\n{html_to_text(value)}" if heading else html_to_text(value))
        return NormalizedPosting(
            external_id=pid,
            title=name,
            company=config.company or config.board,
            location=_child_text(pos, "office"),
            employment_type=_child_text(pos, "schedule") or _child_text(pos, "employmenttype"),
            description="\n\n".join(p for p in parts if p),
            url=f"https://{quote(config.board)}.jobs.personio.de/job/{quote(pid, safe='')}",
            posted_at=parse_datetime(_child_text(pos, "createdat")),
        ).finish()

    return await _board([{"position": p} for p in root.iter("position")], build, "Personio")


# --- remote-job boards -----------------------------------------------------------------------


async def fetch_remotive(f: SafeFetcher, config: BaseModel, _: BaseModel) -> Postings:
    assert isinstance(config, KeywordConfig)  # noqa: S101
    phrases = _phrases(config.keywords)
    params = {"search": phrases[0]} if len(phrases) == 1 else {}
    result = await f.get("https://remotive.com/api/remote-jobs", params=params)
    _check(result.status, "Remotive")

    def build(job: dict[str, Any]) -> NormalizedPosting | None:
        lo, hi, period = parse_pay(_str(job.get("salary"))) or (None, None, None)
        p = NormalizedPosting(
            external_id=_need(job, "id"),
            title=_need(job, "title"),
            company=_str(job.get("company_name")),
            location=_str(job.get("candidate_required_location")) or "Remote",
            work_mode="remote",
            employment_type=_str(job.get("job_type")).replace("_", " "),
            pay_min_cents=lo,
            pay_max_cents=hi,
            pay_period=period,
            description=html_to_text(_str(job.get("description"))) + "\n\n(Source: Remotive)",
            url=_str(job.get("url")),
            posted_at=parse_datetime(job.get("publication_date")),
        ).finish()
        return p if keep(p, config.keywords, config.location) else None

    out = Postings()
    await _collect(_list(_dict(result.json()).get("jobs")), build, out)
    return out


async def fetch_remoteok(f: SafeFetcher, config: BaseModel, _: BaseModel) -> Postings:
    assert isinstance(config, KeywordConfig)  # noqa: S101
    result = await f.get("https://remoteok.com/api")
    _check(result.status, "Remote OK")

    def build(job: dict[str, Any]) -> NormalizedPosting | None:
        if not job.get("position"):
            return None  # the first entry is the API's legal notice
        p = NormalizedPosting(
            external_id=_need(job, "id"),
            title=_need(job, "position"),
            company=_str(job.get("company")),
            location=_str(job.get("location")) or "Remote",
            work_mode="remote",
            **_pay(job.get("salary_min"), job.get("salary_max"), "year"),
            description=html_to_text(_str(job.get("description"))) + "\n\n(Source: Remote OK)",
            url=_str(job.get("url")),
            posted_at=parse_datetime(job.get("date")),
        ).finish()
        return p if keep(p, config.keywords, config.location) else None

    out = Postings()
    await _collect(_list(result.json()), build, out)
    return out


async def fetch_arbeitnow(f: SafeFetcher, config: BaseModel, _: BaseModel) -> Postings:
    assert isinstance(config, KeywordConfig)  # noqa: S101

    def build(job: dict[str, Any]) -> NormalizedPosting | None:
        p = NormalizedPosting(
            external_id=_need(job, "slug"),
            title=_need(job, "title"),
            company=_str(job.get("company_name")),
            location=_str(job.get("location")),
            work_mode="remote" if job.get("remote") is True else None,
            employment_type=", ".join(_str(t) for t in _list(job.get("job_types"))[:2]),
            description=html_to_text(_str(job.get("description"))),
            url=_str(job.get("url")),
            posted_at=parse_datetime(job.get("created_at")),
        ).finish()
        return p if keep(p, config.keywords, config.location) else None

    out = Postings()
    for page in (1, 2, 3):
        result = await f.get("https://www.arbeitnow.com/api/job-board-api", params={"page": page})
        _check(result.status, "Arbeitnow")
        data = _dict(result.json())
        await _collect(_list(data.get("data")), build, out)
        if not _dict(data.get("links")).get("next"):
            break
    return out


async def fetch_himalayas(f: SafeFetcher, config: BaseModel, _: BaseModel) -> Postings:
    assert isinstance(config, KeywordConfig)  # noqa: S101
    phrases = _phrases(config.keywords) or [""]
    out = Postings()
    seen: set[str] = set()

    def build(job: dict[str, Any]) -> NormalizedPosting | None:
        guid = _str(job.get("guid")) or _need(job, "applicationLink")
        if guid in seen:
            return None
        seen.add(guid)
        regions = [_str(x) for x in _list(job.get("locationRestrictions"))]
        p = NormalizedPosting(
            external_id=guid,
            title=_need(job, "title"),
            company=_str(job.get("companyName")),
            location=", ".join(regions) or "Remote",
            work_mode="remote",
            employment_type=_str(job.get("employmentType")),
            **_pay(job.get("minSalary"), job.get("maxSalary"), _str(job.get("salaryPeriod"))),
            currency=_str(job.get("currency")) or "USD",
            description=html_to_text(_str(job.get("description"))) + "\n\n(Source: Himalayas)",
            url=_str(job.get("applicationLink")),
            posted_at=parse_datetime(job.get("pubDate")),
        ).finish()
        return p if keep(p, "", config.location) else None

    for phrase in phrases[:5]:
        for page in (1, 2, 3):
            if phrase:
                result = await f.get(
                    "https://himalayas.app/jobs/api/search", params={"q": phrase, "page": page}
                )
            else:
                result = await f.get(
                    "https://himalayas.app/jobs/api",
                    params={"limit": 20, "offset": (page - 1) * 20},
                )
            _check(result.status, "Himalayas")
            jobs = _list(_dict(result.json()).get("jobs"))
            await _collect(jobs, build, out)
            if len(jobs) < 20:
                break
    return out


async def fetch_jobicy(f: SafeFetcher, config: BaseModel, _: BaseModel) -> Postings:
    assert isinstance(config, KeywordConfig)  # noqa: S101
    phrases = _phrases(config.keywords) or [""]
    out = Postings()
    seen: set[str] = set()

    def build(job: dict[str, Any]) -> NormalizedPosting | None:
        jid = _need(job, "id")
        if jid in seen:
            return None
        seen.add(jid)
        return NormalizedPosting(
            external_id=jid,
            title=html_to_text(_need(job, "jobTitle")),
            company=_str(job.get("companyName")),
            location=_str(job.get("jobGeo")) or "Remote",
            work_mode="remote",
            employment_type=", ".join(_str(t) for t in _list(job.get("jobType"))),
            **_pay(job.get("salaryMin"), job.get("salaryMax"), _str(job.get("salaryPeriod"))),
            currency=_str(job.get("salaryCurrency")) or "USD",
            description=html_to_text(_str(job.get("jobDescription"))) + "\n\n(Source: Jobicy)",
            url=_str(job.get("url")),
            posted_at=parse_datetime(job.get("pubDate")),
        ).finish()

    for phrase in phrases[:5]:
        params: dict[str, Any] = {"count": 50}
        if phrase:
            params["tag"] = phrase
        if config.location:
            params["geo"] = config.location.lower()
        result = await f.get("https://jobicy.com/api/v2/remote-jobs", params=params)
        _check(result.status, "Jobicy")
        await _collect(_list(_dict(result.json()).get("jobs")), build, out)
    return out


# --- Hacker News "Who is hiring?" -----------------------------------------------------------

HN_API = "https://hn.algolia.com/api/v1"


async def fetch_hn_hiring(f: SafeFetcher, config: BaseModel, _: BaseModel) -> Postings:
    """Top-level comments in this month's "Ask HN: Who is hiring?" thread, by keyword."""
    assert isinstance(config, HnConfig)  # noqa: S101
    stories = await f.get(
        f"{HN_API}/search_by_date",
        params={"tags": "story,author_whoishiring", "hitsPerPage": 10},
    )
    _check(stories.status, "Hacker News")
    story = next(
        (
            _dict(h)
            for h in _list(_dict(stories.json()).get("hits"))
            if _str(_dict(h).get("title")).startswith("Ask HN: Who is hiring?")
        ),
        None,
    )
    out = Postings()
    if story is None:
        out.note = "This month's thread wasn't found."
        return out
    story_id = _str(story.get("objectID"))

    def build(hit: dict[str, Any]) -> NormalizedPosting | None:
        if _str(hit.get("parent_id")) != story_id or not hit.get("comment_text"):
            return None  # replies, not job posts
        text = html_to_text(_str(hit["comment_text"]))
        first = text.splitlines()[0] if text else ""
        parts = [p.strip() for p in first.split("|") if p.strip()]
        if len(parts) < 2:
            return None  # not in the thread's "Company | Role | Location" format
        remote = bool(re.search(r"(?<!not )(?<!no )\bremote\b", first, re.I))
        location = next(
            (p for p in parts[2:] if not re.search(r"\b(full|part)[- ]?time\b|\$", p, re.I)),
            "Remote" if remote else "",
        )
        p = NormalizedPosting(
            external_id=f"hn-{hit.get('objectID')}",
            title=parts[1],
            company=parts[0],
            location=location,
            work_mode="remote" if remote else None,
            description=text + "\n\n(Source: Hacker News, Who is hiring?)",
            url=f"https://news.ycombinator.com/item?id={_str(hit.get('objectID'))}",
            posted_at=parse_datetime(hit.get("created_at")),
        ).finish()
        return p if keep(p, config.keywords) and (not config.remote_only or remote) else None

    for page in range(3):
        result = await f.get(
            f"{HN_API}/search",
            params={"tags": f"comment,story_{story_id}", "hitsPerPage": 1000, "page": page},
        )
        _check(result.status, "Hacker News")
        data = _dict(result.json())
        await _collect(_list(data.get("hits")), build, out)
        pages = data.get("nbPages")
        if page + 1 >= (pages if isinstance(pages, int) else 1):
            break
    return out


# --- registry ------------------------------------------------------------------------------

_BOARD_FIELDS: list[dict[str, Any]] = [
    {
        "name": "board",
        "label": "Board name",
        "required": True,
        "hint": "The company's board token from its job-board URL",
    },
    {"name": "company", "label": "Company name (optional)", "hint": "Shown on postings"},
]

ADAPTERS: dict[str, AdapterInfo] = {
    a.kind: a
    for a in [
        AdapterInfo(
            "greenhouse",
            "Greenhouse job board",
            "A company's public Greenhouse board (boards.greenhouse.io/<board>).",
            "https://developers.greenhouse.io/job-board.html",
            BoardConfig,
            NoSecret,
            fetch_greenhouse,
            _BOARD_FIELDS,
        ),
        AdapterInfo(
            "lever",
            "Lever job board",
            "A company's public Lever postings (jobs.lever.co/<company>).",
            "https://github.com/lever/postings-api",
            BoardConfig,
            NoSecret,
            fetch_lever,
            _BOARD_FIELDS,
        ),
        AdapterInfo(
            "ashby",
            "Ashby job board",
            "A company's public Ashby board (jobs.ashbyhq.com/<board>).",
            "https://developers.ashbyhq.com/docs/public-job-posting-api",
            BoardConfig,
            NoSecret,
            fetch_ashby,
            _BOARD_FIELDS,
        ),
        AdapterInfo(
            "adzuna",
            "Adzuna search",
            "Keyword and location search across many job boards. Needs a free Adzuna key.",
            "https://developer.adzuna.com/",
            AdzunaConfig,
            AdzunaSecret,
            fetch_adzuna,
            [
                {"name": "what", "label": "Keywords", "required": True},
                {"name": "where", "label": "Location (optional)"},
                {
                    "name": "country",
                    "label": "Country code",
                    "default": "us",
                    "hint": "Two letters, like us or gb",
                },
                {"name": "distance_km", "label": "Distance in km (optional)", "type": "number"},
                {
                    "name": "max_days_old",
                    "label": "Max age in days",
                    "type": "number",
                    "default": 14,
                },
            ],
            [
                {"name": "app_id", "label": "Application ID", "required": True},
                {"name": "app_key", "label": "Application key", "required": True, "secret": True},
            ],
        ),
        AdapterInfo(
            "usajobs",
            "USAJOBS search",
            "U.S. federal jobs from the official USAJOBS API. Needs a free API key.",
            "https://developer.usajobs.gov/",
            UsajobsConfig,
            UsajobsSecret,
            fetch_usajobs,
            [
                {"name": "keyword", "label": "Keywords", "required": True},
                {"name": "location", "label": "Location (optional)"},
                {"name": "radius_miles", "label": "Radius in miles (optional)", "type": "number"},
                {"name": "remote_only", "label": "Remote only", "type": "checkbox"},
            ],
            [
                {"name": "email", "label": "Email registered with USAJOBS", "required": True},
                {"name": "api_key", "label": "API key", "required": True, "secret": True},
            ],
        ),
        AdapterInfo(
            "jsearch",
            "JSearch (RapidAPI)",
            "Aggregated search through the JSearch API on RapidAPI. Needs a RapidAPI key.",
            "https://rapidapi.com/letscrape-6bRBa3QguO5/api/jsearch",
            JsearchConfig,
            JsearchSecret,
            fetch_jsearch,
            [
                {
                    "name": "query",
                    "label": "Search",
                    "required": True,
                    "hint": "For example: security engineer in Seattle, WA",
                },
                {
                    "name": "date_posted",
                    "label": "Posted within",
                    "type": "select",
                    "options": ["all", "today", "3days", "week", "month"],
                    "default": "week",
                },
                {"name": "remote_only", "label": "Remote only", "type": "checkbox"},
            ],
            [{"name": "api_key", "label": "RapidAPI key", "required": True, "secret": True}],
        ),
        AdapterInfo(
            "rss",
            "RSS or Atom feed",
            "Any public job feed. Checked against the site's robots.txt before each fetch.",
            "https://www.rfc-editor.org/rfc/rfc9309",
            RssConfig,
            NoSecret,
            fetch_rss,
            [
                {"name": "url", "label": "Feed URL", "required": True},
                {"name": "company", "label": "Company name (optional)"},
            ],
            group="search",
            how_to="Many job sites and company career pages offer an RSS feed of new jobs; "
            "paste its link.",
        ),
        AdapterInfo(
            "workable",
            "Workable job board",
            "A company's public Workable careers page (apply.workable.com/<board>).",
            "https://help.workable.com/hc/en-us/articles/115012771647",
            BoardConfig,
            NoSecret,
            fetch_workable,
            _BOARD_FIELDS,
            how_to="Open the company's careers page. If the address is apply.workable.com/acme, "
            "the board name is acme.",
        ),
        AdapterInfo(
            "smartrecruiters",
            "SmartRecruiters job board",
            "A company's public SmartRecruiters postings (jobs.smartrecruiters.com/<company>).",
            "https://developers.smartrecruiters.com/docs/posting-api",
            BoardConfig,
            NoSecret,
            fetch_smartrecruiters,
            _BOARD_FIELDS,
            how_to="Open a job on the company's careers site. If the address is "
            "jobs.smartrecruiters.com/AcmeInc/..., the board name is AcmeInc (case matters).",
        ),
        AdapterInfo(
            "recruitee",
            "Recruitee job board",
            "A company's public Recruitee careers site (<company>.recruitee.com).",
            "https://docs.recruitee.com/reference/offers",
            BoardConfig,
            NoSecret,
            fetch_recruitee,
            _BOARD_FIELDS,
            how_to="If the company's jobs are at acme.recruitee.com (or link there), the board "
            "name is acme.",
        ),
        AdapterInfo(
            "personio",
            "Personio job board",
            "A company's public Personio jobs page (<company>.jobs.personio.de), common in Europe.",
            "https://developer.personio.de/docs/retrieving-open-job-positions",
            BoardConfig,
            NoSecret,
            fetch_personio,
            _BOARD_FIELDS,
            how_to="If the jobs page is acme.jobs.personio.de, the board name is acme.",
        ),
        AdapterInfo(
            "remotive",
            "Remotive (remote jobs)",
            "Remote jobs from Remotive's public API, filtered by your keywords. Remotive asks "
            "to be checked at most four times a day, and shows jobs a day late.",
            "https://remotive.com/api-documentation",
            KeywordConfig,
            NoSecret,
            fetch_remotive,
            [
                {
                    "name": "keywords",
                    "label": "Keywords",
                    "hint": "Comma-separated, like python, data analyst",
                },
                {
                    "name": "location",
                    "label": "Location contains (optional)",
                    "hint": "Like USA or Europe",
                },
            ],
            group="remote",
            min_interval_hours=6,
        ),
        AdapterInfo(
            "remoteok",
            "Remote OK (remote jobs)",
            "Remote jobs from Remote OK's public feed, filtered by your keywords.",
            "https://remoteok.com/api",
            KeywordConfig,
            NoSecret,
            fetch_remoteok,
            [
                {"name": "keywords", "label": "Keywords", "hint": "Comma-separated"},
                {"name": "location", "label": "Location contains (optional)"},
            ],
            group="remote",
            min_interval_hours=6,
        ),
        AdapterInfo(
            "himalayas",
            "Himalayas (remote jobs)",
            "Remote jobs from Himalayas' public API, searched by your keywords.",
            "https://himalayas.app/api",
            KeywordConfig,
            NoSecret,
            fetch_himalayas,
            [
                {
                    "name": "keywords",
                    "label": "Keywords",
                    "hint": "Comma-separated; up to five are searched",
                },
                {
                    "name": "location",
                    "label": "Location contains (optional)",
                    "hint": "Like United States",
                },
            ],
            group="remote",
            min_interval_hours=6,
        ),
        AdapterInfo(
            "jobicy",
            "Jobicy (remote jobs)",
            "Remote jobs from Jobicy's public API, searched by your keywords.",
            "https://jobicy.com/jobs-rss-feed",
            KeywordConfig,
            NoSecret,
            fetch_jobicy,
            [
                {
                    "name": "keywords",
                    "label": "Keywords",
                    "hint": "Comma-separated; up to five are searched",
                },
                {
                    "name": "location",
                    "label": "Region (optional)",
                    "hint": "Like usa, canada, uk, europe",
                },
            ],
            group="remote",
            min_interval_hours=6,
        ),
        AdapterInfo(
            "arbeitnow",
            "Arbeitnow (Europe)",
            "Jobs in Germany and Europe from Arbeitnow's public API, filtered by your keywords.",
            "https://www.arbeitnow.com/blog/job-board-api",
            KeywordConfig,
            NoSecret,
            fetch_arbeitnow,
            [
                {"name": "keywords", "label": "Keywords", "hint": "Comma-separated"},
                {"name": "location", "label": "City contains (optional)", "hint": "Like Berlin"},
            ],
            group="search",
            min_interval_hours=6,
        ),
        AdapterInfo(
            "hn_hiring",
            "Hacker News: Who is hiring?",
            'This month\'s "Ask HN: Who is hiring?" thread: hundreds of tech jobs posted '
            "directly by founders and hiring managers, filtered by your keywords.",
            "https://github.com/algolia/hn-search",
            HnConfig,
            NoSecret,
            fetch_hn_hiring,
            [
                {
                    "name": "keywords",
                    "label": "Keywords",
                    "required": True,
                    "hint": "Comma-separated, like python, data",
                },
                {"name": "remote_only", "label": "Remote only", "type": "checkbox"},
            ],
            group="community",
            min_interval_hours=12,
        ),
    ]
}

for _kind in ("adzuna", "usajobs", "jsearch"):
    ADAPTERS[_kind] = replace(ADAPTERS[_kind], group="search")
ADAPTERS["email_alerts"] = AdapterInfo(
    "email_alerts",
    "Job alert emails (LinkedIn, Indeed, GovernmentJobs, Workday, and more)",
    "Reads the job-alert emails LinkedIn, Indeed, Glassdoor, ZipRecruiter, Monster, "
    "GovernmentJobs (NEOGOV), Workday career sites, Microsoft Careers, and USAJOBS send you, "
    "and adds every job in them. CareerLine never visits those sites; it only reads the alert "
    "emails, read-only (nothing is marked read, moved, or deleted).",
    "https://www.rfc-editor.org/rfc/rfc9051",
    email_alerts.EmailAlertsConfig,
    email_alerts.EmailAlertsSecret,
    email_alerts.fetch_email_alerts,
    [
        {
            "name": "host",
            "label": "Mail server (IMAP)",
            "required": True,
            "default": "imap.gmail.com",
            "hint": "Gmail: imap.gmail.com · Outlook: outlook.office365.com · iCloud: "
            "imap.mail.me.com · Yahoo: imap.mail.yahoo.com",
        },
        {"name": "port", "label": "Port", "type": "number", "default": 993, "hint": "Usually 993"},
        {
            "name": "folder",
            "label": "Folder",
            "default": "INBOX",
            "hint": "INBOX, or a label/folder your alerts go to",
        },
        {"name": "days", "label": "Look back (days)", "type": "number", "default": 7},
        {
            "name": "sites",
            "label": "Alert emails from",
            "type": "multiselect",
            "options": list(email_alerts.SITES),
        },
    ],
    [
        {"name": "username", "label": "Email address", "required": True},
        {
            "name": "password",
            "label": "App password",
            "required": True,
            "secret": True,
            "hint": "Not your normal password: create an app password in your email account's "
            "security settings.",
        },
    ],
    group="inbox",
    min_interval_hours=2,
    how_to="1. On LinkedIn (and Indeed, etc.), save a job search and turn on email alerts "
    "(daily). For city, county and state jobs, sign in at governmentjobs.com and set up job "
    "alerts or Job Interest Cards for each agency. For Workday employers (Boeing, MultiCare, "
    "Nordstrom...), create a candidate account on their careers site and turn on job alerts. "
    "For federal jobs, save a USAJOBS search with email notifications. 2. Optional: make a "
    "Gmail filter that labels them 'Job alerts' and use that as "
    "the folder. 3. Create an app password (Gmail: myaccount.google.com/apppasswords, needs "
    "2-step verification; Outlook: account.microsoft.com/security). 4. Enter it here. A "
    "separate mailbox just for alerts is the most private option.",
)


async def _fetch_workday(f: SafeFetcher, config: BaseModel, secret: BaseModel) -> Postings:
    try:
        return await workday.fetch_workday(f, config, secret)
    except workday.SourceProblem as exc:
        raise SourceError(str(exc), retryable=exc.retryable) from None


ADAPTERS["workday"] = AdapterInfo(
    "workday",
    "Workday career site (Boeing, MultiCare, Nordstrom...)",
    "One employer's Workday career site, read the way search engines read it: the sitemap "
    "the site publishes, and the job details on each matching job page, only where the "
    "site's robots.txt allows. At most 25 job pages per run, one at a time; a job whose "
    "details were read is never opened again. A Workday sitemap lists the employer's 100 "
    "newest jobs, so "
    "this catches new postings as they appear, not every opening. Workday's website terms "
    "discourage automated reading, so alert emails stay the safest and most complete way to "
    "follow Workday employers.",
    "https://www.workday.com/en-us/legal/site-terms.html",
    workday.WorkdayConfig,
    NoSecret,
    _fetch_workday,
    [
        {
            "name": "url",
            "label": "Career site address",
            "required": True,
            "hint": "Like https://multicare.wd1.myworkdayjobs.com/multicare",
        },
        {"name": "company", "label": "Company name", "hint": "Shown on each job, like MultiCare"},
        {
            "name": "keywords",
            "label": "Title keywords",
            "hint": "Comma-separated, like analyst, budget. Only matching jobs are opened. "
            "Empty opens every job, 25 per run.",
        },
        {"name": "location", "label": "Location contains (optional)", "hint": "Like Tacoma"},
    ],
    group="company",
    min_interval_hours=12,
    how_to="Open the employer's job search page. If the address looks like "
    "https://acme.wd5.myworkdayjobs.com/en-US/External_Careers, paste it as is.",
)
ADAPTERS["adzuna"] = replace(
    ADAPTERS["adzuna"],
    how_to="Get a free app ID and key at developer.adzuna.com (sign up, then Dashboard → API "
    "access details).",
)
ADAPTERS["usajobs"] = replace(
    ADAPTERS["usajobs"],
    how_to="Request a free key at developer.usajobs.gov/apirequest; it's emailed to you.",
)
ADAPTERS["jsearch"] = replace(
    ADAPTERS["jsearch"],
    description="Search Google for Jobs, which collects postings from LinkedIn, Indeed, "
    "Glassdoor, ZipRecruiter and company sites, through the JSearch API. Needs a RapidAPI "
    "key (free tier available).",
    how_to="Sign up at rapidapi.com, subscribe to JSearch (the free plan works), and copy "
    "your X-RapidAPI-Key.",
)
for _kind in ("greenhouse", "lever", "ashby"):
    host = {
        "greenhouse": "boards.greenhouse.io/acme (or job-boards.greenhouse.io/acme)",
        "lever": "jobs.lever.co/acme",
        "ashby": "jobs.ashbyhq.com/acme",
    }[_kind]
    ADAPTERS[_kind] = replace(
        ADAPTERS[_kind],
        how_to=f"Open the company's jobs page. If the address is {host}, the board name is acme.",
    )


def parse_config(kind: str, raw: dict[str, Any]) -> BaseModel:
    return ADAPTERS[kind].config_model.model_validate(raw)


def parse_secret(kind: str, raw: dict[str, Any]) -> BaseModel:
    return ADAPTERS[kind].secret_model.model_validate(raw)


# Failures of the moment, not of the source's settings.
_TRY_AGAIN = {"timeout", "connect_failed", "dns_failed", "bad_response"}


async def run_adapter(
    fetcher: SafeFetcher, kind: str, config: dict[str, Any], secret: dict[str, Any]
) -> Postings:
    info = ADAPTERS[kind]
    try:
        cfg = info.config_model.model_validate(config)
        sec = info.secret_model.model_validate(secret)
    except ValidationError:
        raise SourceError(
            "This source's settings are incomplete. Edit the source and save it again."
        ) from None
    try:
        return await info.fetch(fetcher, cfg, sec)
    except FetchError as exc:
        raise SourceError(exc.message, retryable=exc.code in _TRY_AGAIN) from None


def describe(text: str) -> str:
    return clip(re.sub(r"\s+", " ", text), 300)
