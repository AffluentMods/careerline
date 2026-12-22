# SPDX-License-Identifier: Apache-2.0
"""Import one job from a URL the user pasted, or from pasted text.

The page is fetched once through the SSRF-safe fetcher, only if robots.txt
allows it, and never from sites whose terms forbid automated access (the user
is asked to paste the description instead). Structured schema.org
``JobPosting`` data is preferred; otherwise the page's text is used.
"""

from __future__ import annotations

import contextlib
import hashlib
import json
from html.parser import HTMLParser
from typing import Any
from urllib.parse import urlsplit

from careerline.discovery.normalize import (
    NormalizedPosting,
    cents_of,
    clip,
    guess_period,
    html_to_text,
    parse_datetime,
    parse_pay,
    pay_unit,
    to_period,
)
from careerline.net import FetchError, RedirectCheck, SafeFetcher, robots_checker

# Sites whose terms of service prohibit automated access. Paste the text instead.
BLOCKED_DOMAINS = (
    "linkedin.com",
    "indeed.com",
    "glassdoor.com",
    "ziprecruiter.com",
    "monster.com",
    "simplyhired.com",
    "dice.com",
    "careerbuilder.com",
)

MAX_PAGE_BYTES = 3_000_000


class ImportRefused(Exception):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


class _PageParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.ld_json: list[str] = []
        self.meta: dict[str, str] = {}
        self.title = ""
        self._in_ld = False
        self._in_title = False
        self._svg = 0
        self._buf: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        a = {k.lower(): (v or "") for k, v in attrs}
        kind = a.get("type", "").split(";")[0].strip().lower()
        if tag == "script" and kind == "application/ld+json":
            self._in_ld, self._buf = True, []
        elif tag == "svg":
            self._svg += 1
        elif tag == "title" and not self._svg and not self.title:  # icons have titles too
            self._in_title, self._buf = True, []
        elif tag == "meta":
            key = (a.get("property") or a.get("name") or "").lower()
            if key in {"og:title", "og:site_name", "og:description", "description"}:
                self.meta[key] = a.get("content", "")

    def handle_endtag(self, tag: str) -> None:
        if tag == "script" and self._in_ld:
            self.ld_json.append("".join(self._buf))
            self._in_ld = False
        elif tag == "svg" and self._svg:
            self._svg -= 1
        elif tag == "title" and self._in_title:
            self.title = "".join(self._buf).strip()
            self._in_title = False

    def handle_data(self, data: str) -> None:
        if self._in_ld or self._in_title:
            self._buf.append(data)


def _job_postings(node: Any) -> list[dict[str, Any]]:
    found: list[dict[str, Any]] = []
    if isinstance(node, list):
        for item in node:
            found.extend(_job_postings(item))
    elif isinstance(node, dict):
        kind = node.get("@type")
        kinds = kind if isinstance(kind, list) else [kind]
        if "JobPosting" in kinds:
            found.append(node)
        for key in ("@graph", "mainEntity", "itemListElement"):
            if key in node:
                found.extend(_job_postings(node[key]))
    return found


def _s(value: Any) -> str:
    if isinstance(value, dict):
        return _s(value.get("name") or value.get("@value") or "")
    if isinstance(value, list):
        return ", ".join(_s(v) for v in value if _s(v))
    return value if isinstance(value, str) else "" if value is None else str(value)


def _location(value: Any) -> str:
    items = value if isinstance(value, list) else [value]
    out = []
    for item in items:
        address = item.get("address") if isinstance(item, dict) else None
        if isinstance(address, dict):
            parts = [_s(address.get(k)) for k in ("addressLocality", "addressRegion")]
            text = ", ".join(p for p in parts if p) or _s(address.get("addressCountry"))
            if text:
                out.append(text)
    return "; ".join(out)


def _obj(value: Any) -> dict[str, Any]:
    return value if isinstance(value, dict) else {}


def salary_of(data: dict[str, Any]) -> tuple[int | None, int | None, str | None, str]:
    """(from, to, period, currency) from schema.org ``baseSalary``. Sites write it as an
    object, a list, a plain number, or a sentence."""
    raw = data.get("baseSalary")
    raw = raw[0] if isinstance(raw, list) and raw else raw
    if isinstance(raw, str) and (pay := parse_pay(raw)):
        return *pay, "USD"
    if not isinstance(raw, dict):
        raw = {"value": raw}
    value = raw.get("value")
    if isinstance(value, str) and (pay := parse_pay(value)):
        return *pay, "USD"
    if not isinstance(value, dict):
        value = {"value": value, "minValue": raw.get("minValue"), "maxValue": raw.get("maxValue")}
    lo = cents_of(value.get("minValue")) or cents_of(value.get("value"))
    hi = cents_of(value.get("maxValue")) or lo
    said = _s(value.get("unitText") or raw.get("unitText"))
    unit = pay_unit(said) if said else guess_period(hi or lo or 0)
    currency = _s(raw.get("currency") or value.get("currency")) or "USD"
    return *to_period(lo, hi, unit), currency


def from_json_ld(data: dict[str, Any], url: str) -> NormalizedPosting:
    lo, hi, period, currency = salary_of(data)
    remote = "TELECOMMUTE" in _s(data.get("jobLocationType")).upper()
    closes = parse_datetime(data.get("validThrough"))
    return NormalizedPosting(
        external_id=url,
        title=html_to_text(_s(data.get("title"))),
        company=_s(data.get("hiringOrganization")),
        location=_location(data.get("jobLocation")) or ("Remote" if remote else ""),
        work_mode="remote" if remote else None,
        employment_type=_s(data.get("employmentType")),
        pay_min_cents=lo,
        pay_max_cents=hi,
        pay_period=period,
        currency=currency,
        description=html_to_text(_s(data.get("description"))),
        url=url,
        posted_at=parse_datetime(data.get("datePosted")),
        closes_on=closes.date() if closes else None,
    ).finish()


def _read_page(markup: str) -> _PageParser:
    parser = _PageParser()
    # Broken markup: use what was read up to there.
    with contextlib.suppress(AssertionError, ValueError):
        parser.feed(markup)
        parser.close()
    return parser


def _first_job(parser: _PageParser) -> dict[str, Any] | None:
    for block in parser.ld_json:
        try:
            postings = _job_postings(json.loads(block))
        except (ValueError, RecursionError):
            continue
        if postings:
            return postings[0]
    return None


def job_data(markup: str) -> dict[str, Any] | None:
    """The schema.org JobPosting on a page, if it has one."""
    return _first_job(_read_page(markup))


def parse_job_page(markup: str, url: str) -> NormalizedPosting:
    parser = _read_page(markup)
    job = _first_job(parser)
    if job is not None:
        return from_json_ld(job, url)
    title = parser.meta.get("og:title") or parser.title
    try:
        text = html_to_text(markup)
    except (AssertionError, ValueError):
        raise ImportRefused(
            "unreadable", "That page couldn't be read. Paste the description instead."
        ) from None
    return NormalizedPosting(
        external_id=url,
        title=html_to_text(title),
        company=parser.meta.get("og:site_name", ""),
        description=text,
        url=url,
    ).finish()


def blocked_domain(url: str) -> str | None:
    try:
        host = (urlsplit(url).hostname or "").lower().rstrip(".")
    except ValueError:
        return None  # not an address: the fetcher refuses it
    for domain in BLOCKED_DOMAINS:
        if host == domain or host.endswith("." + domain):
            return domain
    return None


def _not_allowed(domain: str) -> str:
    return (
        f"{domain} doesn't allow automated access. "
        "Open the posting, copy its text, and paste it here instead."
    )


ROBOTS_REFUSED = (
    "This site asks automated tools not to read that page. Paste the description instead."
)


def redirect_guard(fetcher: SafeFetcher) -> RedirectCheck:
    """A check for every page a link redirects to: the same rules as for the link itself.
    Raises FetchError ("site_not_allowed" or "robots_disallowed") before it's opened."""
    sites: dict[tuple[str, str], Any] = {}

    async def check(url: str) -> None:
        domain = blocked_domain(url)
        if domain:
            raise FetchError("site_not_allowed", _not_allowed(domain))
        try:
            parts = urlsplit(url)
        except ValueError:
            raise FetchError("bad_url", "That link isn't a valid web address.") from None
        site = (parts.scheme, parts.netloc)
        if site not in sites:
            sites[site] = await robots_checker(fetcher, url)
        if not sites[site](url):
            raise FetchError("robots_disallowed", ROBOTS_REFUSED)

    return check


async def import_url(fetcher: SafeFetcher, url: str) -> NormalizedPosting:
    guard = redirect_guard(fetcher)
    try:
        await guard(url)
        result = await fetcher.get(
            url,
            headers={"Accept": "text/html,application/xhtml+xml"},
            max_bytes=MAX_PAGE_BYTES,
            before_redirect=guard,
        )
    except FetchError as exc:
        raise ImportRefused(exc.code, exc.message) from None
    if result.status >= 400:
        raise ImportRefused("fetch_failed", f"The page returned an error ({result.status}).")
    if "html" not in result.content_type.lower():
        raise ImportRefused("not_html", "That link isn't a web page.")
    return parse_job_page(result.text(), result.url)


def from_text(text: str, title: str, company: str, location: str, url: str) -> NormalizedPosting:
    # Not just the link: many jobs can be pasted from one careers page.
    whole = "|".join((url, title, company, location, text))
    digest = hashlib.sha256(whole.encode("utf-8", "replace")).hexdigest()[:32]
    return NormalizedPosting(
        external_id=f"manual:{digest}",
        title=clip(title, 200),
        company=company,
        location=location,
        description=text.strip(),
        url=url,
    ).finish()
