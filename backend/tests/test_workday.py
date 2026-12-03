# SPDX-License-Identifier: Apache-2.0
"""The Workday career-site source: sitemap + JSON-LD only, robots.txt first, gentle.

All data is fictional, shaped like real Workday career sites (checked December 2026).
"""

from __future__ import annotations

import json
from collections.abc import Iterator

import httpx
import pytest

from careerline.discovery import workday
from careerline.discovery.adapters import ADAPTERS, SourceError, run_adapter
from careerline.worker import handlers  # noqa: F401  (registers the jobs)
from careerline.worker.runner import drain
from tests.fake_web import FakeWeb
from tests.test_discovery_api import worker

HOST = "northwind.wd1.myworkdayjobs.com"
SITE_URL = f"https://{HOST}/en-US/External"
JOB = f"https://{HOST}/External/job"
ROBOTS = (
    "User-agent: *\n"
    "Allow: /External/\n"
    "Disallow: /External/job/Hidden-Washington/\n"
    "Disallow: /refreshFacet/\n"
)


def sitemap(*links: str) -> str:
    locs = "".join(f"<url><loc>{link}</loc></url>" for link in links)
    return f'<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">{locs}</urlset>'


def job_page(ld: dict[str, object] | None) -> str:
    block = (
        f'<script type="application/ld+json">{json.dumps(ld).replace("</", "<" + chr(92) + "/")}</script>'
        if ld is not None
        else ""
    )
    return f"<html><head><title>Job</title>{block}</head><body><div id=root></div></body></html>"


ANALYST_LD = {
    "@context": "http://schema.org",
    "@type": "JobPosting",
    "title": "Budget Analyst 2",
    "hiringOrganization": {"@type": "Organization", "name": "Northwind Health"},
    "jobLocation": {"@type": "Place", "address": {"addressLocality": "Main Campus"}},
    "datePosted": "2026-12-01",
    "validThrough": "2026-12-20T23:59:59.000Z",
    "employmentType": "FULL_TIME",
    "identifier": {"@type": "PropertyValue", "value": "R1001"},
    "description": "<p>Prepare budgets.</p><ul><li>3 years of experience in budgeting</li></ul>"
    '<script>alert("x")</script>',
    "baseSalary": {
        "@type": "MonetaryAmount",
        "currency": "USD",
        "value": {
            "@type": "QuantitativeValue",
            "minValue": 41.5,
            "maxValue": 58,
            "unitText": "HOUR",
        },
    },
}


@pytest.fixture(autouse=True)
def no_pause(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    monkeypatch.setattr(workday, "PAUSE_SECONDS", 0)
    monkeypatch.setattr(workday, "RETRY_WAIT", 0)
    monkeypatch.setattr(workday, "MAX_RETRY_WAIT", 0)
    yield


def site(extra: dict[str, tuple[int, object, dict[str, str]]] | None = None) -> FakeWeb:
    html = {"content-type": "text/html; charset=utf-8"}
    routes: dict[str, tuple[int, object, dict[str, str]]] = {
        f"{HOST}/robots.txt": (200, ROBOTS, {"content-type": "text/plain"}),
        f"{HOST}/External/siteMap.xml": (
            200,
            sitemap(
                f"{JOB}/Tacoma-Washington/Budget-Analyst-2_R1001",
                f"{JOB}/Gig-Harbor-Washington/Registered-Nurse---ICU_R1002",
                f"{JOB}/Tacoma-WA/Senior-Financial-Analyst_R1003",
                f"{JOB}/Hidden-Washington/Budget-Analyst-Hidden_R1004",
                "https://evil.example/External/job/Tacoma-Washington/Analyst_R9999",
                f"{JOB}/Tacoma-Washington/Budget-Analyst-2_R1001",  # listed twice
            ),
            {"content-type": "application/xml"},
        ),
        f"{HOST}/External/job/Tacoma-Washington/Budget-Analyst-2_R1001": (
            200,
            job_page(ANALYST_LD),
            html,
        ),
        f"{HOST}/External/job/Tacoma-WA/Senior-Financial-Analyst_R1003": (
            200,
            job_page(None),
            html,
        ),
        f"{HOST}/External/job/Gig-Harbor-Washington/Registered-Nurse---ICU_R1002": (
            200,
            job_page(None),
            html,
        ),
    }
    routes.update(extra or {})
    return FakeWeb(routes)


def opened(web: FakeWeb) -> list[str]:
    return [r.url.path for r in web.requests if "/job/" in r.url.path]


# --- addresses -------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("url", "expected"),
    [
        (SITE_URL, (f"https://{HOST}", "External")),
        (f"https://{HOST}/External", (f"https://{HOST}", "External")),
        (f"https://{HOST}/External/job/x/y_R1", (f"https://{HOST}", "External")),
        (
            "https://multicare.wd1.myworkdayjobs.com/multicare",
            ("https://multicare.wd1.myworkdayjobs.com", "multicare"),
        ),
    ],
)
def test_site_url(url: str, expected: tuple[str, str]) -> None:
    assert workday.site_url(url) == expected


@pytest.mark.parametrize(
    "url",
    [
        f"http://{HOST}/External",  # https only
        f"https://{HOST}/",  # no site name
        f"https://{HOST}/en-US/",
        f"https://{HOST}:8443/External",
        "https://evil.example/External",
        "https://northwind.wd1.myworkdayjobs.com.evil.example/External",
        f"https://{HOST}/wday/cxs/northwind/External/jobs",  # the internal API: never
    ],
)
def test_rejects_other_addresses(url: str) -> None:
    with pytest.raises(ValueError):
        workday.site_url(url)


@pytest.mark.parametrize(
    ("slug", "place"),
    [
        ("Tacoma-Washington", "Tacoma, Washington"),
        ("Gig-Harbor-Washington", "Gig Harbor, Washington"),
        ("Seattle-WA", "Seattle, WA"),
        ("New-York-New-York", "New York, New York"),
        ("Remote", "Remote"),
        ("2-Locations", "2 Locations"),
    ],
)
def test_location_from_link(slug: str, place: str) -> None:
    assert workday.slug_place(slug) == place


# --- fetching --------------------------------------------------------------------------------


async def test_reads_sitemap_and_job_details() -> None:
    web = site()
    config = {"url": SITE_URL, "company": "Northwind Health", "keywords": "analyst"}
    out = await run_adapter(web.fetcher(), "workday", config, {})
    by_id = {p.external_id: p for p in out}
    assert set(by_id) == {"R1001", "R1003"}  # the nurse job doesn't match; R1004 is disallowed
    p = by_id["R1001"]
    assert (p.title, p.company, p.location) == (
        "Budget Analyst 2",
        "Northwind Health",
        "Tacoma, Washington",
    )
    assert (p.pay_min_cents, p.pay_max_cents, p.pay_period) == (4150, 5800, "hour")
    assert p.employment_type == "Full Time"
    assert str(p.closes_on) == "2026-12-20" and p.posted_at is not None
    assert "Prepare budgets." in p.description and "alert(" not in p.description
    assert p.url == f"{JOB}/Tacoma-Washington/Budget-Analyst-2_R1001"
    # No JSON-LD on the page: still listed from the link.
    assert (by_id["R1003"].title, by_id["R1003"].location) == (
        "Senior Financial Analyst",
        "Tacoma, WA",
    )
    # Never the internal API, never the disallowed job, never another site.
    paths = [r.url.path for r in web.requests]
    assert not any(path.startswith("/wday/") for path in paths)
    assert not any("Hidden" in path for path in paths)
    assert all(r.headers["host"] == HOST for r in web.requests)
    assert sorted(opened(web)) == sorted(
        [
            "/External/job/Tacoma-Washington/Budget-Analyst-2_R1001",
            "/External/job/Tacoma-WA/Senior-Financial-Analyst_R1003",
        ]
    )


async def test_known_jobs_are_not_opened_again() -> None:
    web = site()
    token = workday.KNOWN_IDS.set(frozenset({"R1001"}))
    try:
        out = await run_adapter(
            web.fetcher(), "workday", {"url": SITE_URL, "keywords": "analyst"}, {}
        )
    finally:
        workday.KNOWN_IDS.reset(token)
    assert {p.external_id for p in out} == {"R1001", "R1003"}  # R1001 still reported as listed
    assert opened(web) == ["/External/job/Tacoma-WA/Senior-Financial-Analyst_R1003"]
    known = next(p for p in out if p.external_id == "R1001")
    assert known.company == "Northwind"  # no company set: the site's tenant name


async def test_location_filter_and_page_cap(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(workday, "PAGES_PER_RUN", 1)
    web = site()
    out = await run_adapter(
        web.fetcher(), "workday", {"url": SITE_URL, "location": "gig harbor"}, {}
    )
    assert [p.external_id for p in out] == ["R1002"]
    web = site()
    out = await run_adapter(web.fetcher(), "workday", {"url": SITE_URL}, {})
    assert len(out) == 1 and len(opened(web)) == 1  # the rest wait for the next run


@pytest.mark.parametrize(
    ("robots", "message"),
    [
        ("User-agent: *\nDisallow: /\n", "robots.txt doesn't allow"),
        ("User-agent: *\nDisallow: /External/\n", "robots.txt doesn't allow"),
    ],
)
async def test_robots_txt_is_respected(robots: str, message: str) -> None:
    web = site({f"{HOST}/robots.txt": (200, robots, {"content-type": "text/plain"})})
    with pytest.raises(SourceError, match=message):
        await run_adapter(web.fetcher(), "workday", {"url": SITE_URL}, {})
    assert [r.url.path for r in web.requests] == ["/robots.txt"]


async def test_unreachable_robots_means_no() -> None:
    web = site({f"{HOST}/robots.txt": (503, "down", {})})
    with pytest.raises(SourceError, match=r"robots\.txt"):
        await run_adapter(web.fetcher(), "workday", {"url": SITE_URL}, {})


async def test_missing_or_broken_sitemap() -> None:
    web = site({f"{HOST}/External/siteMap.xml": (404, "nope", {})})
    with pytest.raises(SourceError, match="no sitemap"):
        await run_adapter(web.fetcher(), "workday", {"url": SITE_URL}, {})
    web = site({f"{HOST}/External/siteMap.xml": (200, "<urlset><url><loc>", {})})
    with pytest.raises(SourceError, match="couldn't be read"):
        await run_adapter(web.fetcher(), "workday", {"url": SITE_URL}, {})
    # XML entity tricks are refused by the safe parser.
    bomb = '<?xml version="1.0"?><!DOCTYPE x [<!ENTITY a "aaaa">]><urlset>&a;</urlset>'
    web = site({f"{HOST}/External/siteMap.xml": (200, bomb, {})})
    with pytest.raises(SourceError):
        await run_adapter(web.fetcher(), "workday", {"url": SITE_URL}, {})


# --- through the app ---------------------------------------------------------------------------


async def test_workday_source_end_to_end(user_client: httpx.AsyncClient, settings: object) -> None:
    c = user_client
    adapters = {a["kind"]: a for a in (await c.get("/api/v1/discovery/adapters")).json()}
    assert adapters["workday"]["min_interval_hours"] == 12
    assert adapters["workday"]["terms_url"].startswith("https://www.workday.com/")
    r = await c.post(
        "/api/v1/discovery/sources",
        json={"kind": "workday", "name": "Northwind", "config": {"url": "https://evil.example/x"}},
    )
    assert r.status_code == 422
    r = await c.post(
        "/api/v1/discovery/sources",
        json={
            "kind": "workday",
            "name": "Northwind",
            "config": {"url": SITE_URL, "company": "Northwind Health", "keywords": "analyst"},
        },
    )
    assert r.status_code == 201, r.text
    sid = r.json()["id"]
    web = site()
    ctx = worker(web, settings)  # type: ignore[arg-type]
    await drain(ctx)
    jobs = (await c.get("/api/v1/discovery/postings", params={"view": "all"})).json()["items"]
    assert {j["title"] for j in jobs} == {"Budget Analyst 2", "Senior Financial Analyst"}
    first = len(opened(web))

    # Second run: both jobs are known, so no job page is opened again.
    await c.post(f"/api/v1/discovery/sources/{sid}/run")
    await drain(ctx)
    assert len(opened(web)) == first
    source = next(s for s in (await c.get("/api/v1/discovery/sources")).json() if s["id"] == sid)
    assert source["last_status"] == "ok" and source["last_found"] == 2 and source["last_new"] == 0
    assert "workday" in ADAPTERS


async def test_slow_down_is_honored() -> None:
    """429 once: wait and retry. 429 again: a clear message, no hammering."""
    web = site({f"{HOST}/External/siteMap.xml": (429, "slow down", {"retry-after": "5"})})
    with pytest.raises(SourceError, match="slow down"):
        await run_adapter(web.fetcher(), "workday", {"url": SITE_URL}, {})
    assert [r.url.path for r in web.requests].count("/External/siteMap.xml") == 2

    # A 429 on a job page stops opening pages for this run but keeps what was read.
    web = site(
        {
            f"{HOST}/External/job/Tacoma-WA/Senior-Financial-Analyst_R1003": (429, "slow", {}),
        }
    )
    out = await run_adapter(web.fetcher(), "workday", {"url": SITE_URL, "keywords": "analyst"}, {})
    assert [p.external_id for p in out] == ["R1001"]


async def test_retry_after_once_then_success() -> None:
    calls = {"n": 0}
    web = site()
    original = web.handler

    def flaky(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("siteMap.xml") and calls["n"] == 0:
            calls["n"] += 1
            web.requests.append(request)
            return httpx.Response(429, text="slow down")
        return original(request)

    web.handler = flaky  # type: ignore[method-assign]
    out = await run_adapter(web.fetcher(), "workday", {"url": SITE_URL, "keywords": "analyst"}, {})
    assert {p.external_id for p in out} == {"R1001", "R1003"}
