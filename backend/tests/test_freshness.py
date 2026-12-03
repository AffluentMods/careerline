# SPDX-License-Identifier: Apache-2.0
"""Freshness checks (is a saved job still open?) and closing-date reminders."""

from __future__ import annotations

import json
from collections.abc import Iterator
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any

import httpx
import pytest
from sqlalchemy import select, update

from careerline import db as dbmod
from careerline.ai.models import JobScore
from careerline.config import Settings
from careerline.discovery import freshness
from careerline.discovery.freshness import Verdict, check_url, judge, reminder_bucket
from careerline.discovery.models import JobPosting
from careerline.net import FetchResult
from careerline.notify.models import NotificationSettings
from careerline.tracker.models import Application, ApplicationEvent
from careerline.worker import (
    handlers,  # noqa: F401  (registers the jobs)
    queue,
)
from careerline.worker.runner import drain, schedule_due
from tests.fake_web import FakeWeb
from tests.test_discovery_api import worker

PAGES = Path(__file__).parent / "fixtures" / "job_pages"
HTML = {"content-type": "text/html; charset=utf-8"}
URL = "https://boards.example.com/northwind/jobs/4012345"


def page(name: str) -> str:
    return (PAGES / name).read_text(encoding="utf-8")


def result(
    status: int = 200, body: str = "", url: str = URL, ctype: str = "text/html"
) -> FetchResult:
    return FetchResult(url=url, status=status, headers={}, body=body.encode(), content_type=ctype)


# --- detection rules -------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("name", "phrase"),
    [
        ("closed_greenhouse.html", "the job you are looking for is no longer"),
        ("closed_lever.html", "sorry, this job has been removed"),
        ("closed_usajobs.html", "this job announcement has closed"),
        ("closed_smartquote.html", "this position is no longer available"),
    ],
)
def test_closed_phrases(name: str, phrase: str) -> None:
    assert judge(URL, result(body=page(name))) == Verdict("closed", f'The page says "{phrase}".')


def test_open_pages() -> None:
    # "not accepting applications from staffing agencies" isn't a closed job.
    assert judge(URL, result(body=page("open_greenhouse.html"))).state == "open"
    # Text inside <script> isn't what the page shows.
    assert judge(URL, result(body=page("closed_hidden_script.html"))).state == "open"


@pytest.mark.parametrize("status", [404, 410])
def test_gone_pages_are_closed(status: int) -> None:
    v = judge(URL, result(status=status, body="Not found"))
    assert v == Verdict("closed", f"The job page is gone (HTTP {status}).")


@pytest.mark.parametrize("status", [403, 429, 500, 503])
def test_other_errors_tell_us_nothing(status: int) -> None:
    assert judge(URL, result(status=status)).state == "unknown"


@pytest.mark.parametrize(
    ("final", "state"),
    [
        ("https://boards.example.com/northwind", "closed"),  # job id gone from the link
        ("https://boards.example.com/careers/", "closed"),  # a generic careers path
        ("https://boards.example.com/northwind?error=true", "closed"),
        ("https://boards.example.com/northwind/jobs?gh_error=job_not_found", "closed"),
        ("https://boards.example.com/northwind/jobs/4012345/", "open"),  # same job
        ("https://boards.example.com/northwind/jobs/4012345?lang=en", "open"),
    ],
)
def test_redirects(final: str, state: str) -> None:
    assert judge(URL, result(body=page("open_greenhouse.html"), url=final)).state == state


def test_markers_live_in_a_data_file() -> None:
    data = json.loads((Path(freshness.__file__).with_name("closed_markers.json")).read_text())
    assert "no longer accepting applications" in data["phrases"]
    assert freshness.markers()["phrases"] == [p.lower() for p in data["phrases"]]


# --- fetching, under robots.txt ----------------------------------------------------------


def _web(extra: dict[str, Any] | None = None) -> FakeWeb:
    routes: dict[str, Any] = {
        "boards.example.com/robots.txt": (200, "User-agent: *\nAllow: /\n", {}),
        "boards.example.com/northwind/jobs/4012345": (200, page("closed_greenhouse.html"), HTML),
        "boards.example.com/northwind/jobs/4099999": (200, page("open_greenhouse.html"), HTML),
        "www.linkedin.example/robots.txt": (200, "User-agent: *\nDisallow: /\n", {}),
        "www.linkedin.example/jobs/view/4012345678/": (200, page("open_greenhouse.html"), HTML),
        "jobs.example.org/robots.txt": (404, "", {}),
        "jobs.example.org/job/77777": (302, "", {"location": "https://jobs.example.org/careers"}),
        "jobs.example.org/careers": (200, "<h1>Careers</h1>", HTML),
    }
    routes.update(extra or {})
    return FakeWeb(routes)


async def test_robots_blocked_pages_are_never_fetched() -> None:
    web = _web()
    v = await check_url(web.fetcher(), "https://www.linkedin.example/jobs/view/4012345678/")
    assert v.state == "unverified"
    assert [r.url.path for r in web.requests] == ["/robots.txt"]


async def test_check_url_follows_redirects_and_reads_pages() -> None:
    web = _web()
    assert (await check_url(web.fetcher(), URL)).state == "closed"
    assert (
        await check_url(web.fetcher(), "https://boards.example.com/northwind/jobs/4099999")
    ) == (Verdict("open"))
    v = await check_url(web.fetcher(), "https://jobs.example.org/job/77777")
    assert v == Verdict("closed", "The job link now redirects to a general careers page.")
    gone = await check_url(web.fetcher(), "https://jobs.example.org/job/88888")  # 404
    assert gone.state == "closed"


# --- the scheduled check ------------------------------------------------------------------


@pytest.fixture
def no_pause() -> Iterator[None]:
    old = freshness.PAUSE_SECONDS
    freshness.PAUSE_SECONDS = 0
    yield
    freshness.PAUSE_SECONDS = old


async def _import(c: httpx.AsyncClient, title: str, url: str) -> str:
    r = await c.post(
        "/api/v1/discovery/import",
        json={"title": title, "company": "Northwind Tools", "text": f"{title} role.", "url": ""},
    )
    assert r.status_code in (200, 201), r.text
    posting_id: str = r.json()["id"]
    async with dbmod.get_sessionmaker()() as db:
        await db.execute(update(JobPosting).where(JobPosting.id == posting_id).values(url=url))
        await db.commit()
    return posting_id


async def _posting(posting_id: str) -> JobPosting:
    async with dbmod.get_sessionmaker()() as db:
        p = await db.get(JobPosting, posting_id)
        assert p is not None
        return p


async def test_scheduled_checks(
    user_client: httpx.AsyncClient, settings: Settings, no_pause: None
) -> None:
    c = user_client
    web = _web()
    closed = await _import(c, "Data Analyst", URL)
    still_open = await _import(
        c, "Data Engineer", "https://boards.example.com/northwind/jobs/4099999"
    )
    blocked = await _import(c, "SOC Analyst", "https://www.linkedin.example/jobs/view/4012345678/")
    weak_new = await _import(c, "Clerk", "https://jobs.example.org/job/77777")
    for pid in (still_open, blocked):
        assert (
            await c.patch(f"/api/v1/discovery/postings/{pid}", json={"status": "saved"})
        ).is_success
    r = await c.post(f"/api/v1/discovery/postings/{closed}/track")
    assert r.status_code in (200, 201), r.text
    ctx = worker(web, settings)
    await drain(ctx)  # scoring after the imports
    async with dbmod.get_sessionmaker()() as db:
        await db.execute(update(JobScore).values(score=10))  # the new posting scores low
        await db.commit()

    await schedule_due(ctx)
    await drain(ctx)

    p = await _posting(closed)
    assert p.freshness == "closed" and p.status == "tracked"
    assert p.closed_reason == 'The page says "the job you are looking for is no longer".'
    assert (await _posting(still_open)).freshness == "open"
    b = await _posting(blocked)
    assert b.freshness == "unverified" and b.checked_at is not None
    # A weak new match isn't checked at all.
    w = await _posting(weak_new)
    assert w.freshness is None and w.checked_at is None
    assert not any(r.headers["host"] == "jobs.example.org" for r in web.requests)
    assert not any(r.url.path.startswith("/jobs/view") for r in web.requests)

    # The application isn't touched, just flagged with a note.
    async with dbmod.get_sessionmaker()() as db:
        app = await db.get(Application, p.application_id)
        assert app is not None and app.stage == "saved"
        notes = list(
            await db.scalars(
                select(ApplicationEvent).where(ApplicationEvent.application_id == app.id)
            )
        )
        flagged = [e for e in notes if e.data.get("posting_closed")]
        assert len(flagged) == 1 and flagged[0].title == "The job posting looks closed"

    # Closed postings get their own view, and aren't checked again.
    data = (await c.get("/api/v1/discovery/postings", params={"view": "closed"})).json()
    assert [i["id"] for i in data["items"]] == [closed]
    assert data["items"][0]["freshness"] == "closed" and data["counts"]["closed"] == 1
    saved = (await c.get("/api/v1/discovery/postings", params={"view": "saved"})).json()
    by_id = {i["id"]: i for i in saved["items"]}
    assert by_id[blocked]["freshness"] == "unverified"

    before = len(web.requests)
    await schedule_due(ctx)
    await drain(ctx)
    assert len(web.requests) == before  # nothing due again within 24 hours

    # A strong new match is checked (every 72 hours).
    async with dbmod.get_sessionmaker()() as db:
        await db.execute(update(JobScore).values(score=95))
        await db.commit()
    await schedule_due(ctx)
    await drain(ctx)
    w = await _posting(weak_new)
    assert w.freshness == "closed"
    assert w.closed_reason == "The job link now redirects to a general careers page."


# --- closing-date reminders ----------------------------------------------------------------

NTFY = "https://ntfy.example.com/careerline-affluent"


def test_reminder_buckets() -> None:
    today = date(2026, 12, 2)
    assert reminder_bucket(today + timedelta(days=5), today) is None
    assert reminder_bucket(today + timedelta(days=3), today) == 3
    assert reminder_bucket(today + timedelta(days=2), today) == 3
    assert reminder_bucket(today + timedelta(days=1), today) == 1
    assert reminder_bucket(today, today) == 1
    assert reminder_bucket(today - timedelta(days=1), today) is None


async def test_closing_reminders_at_local_time(
    user_client: httpx.AsyncClient, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    c = user_client
    web = FakeWeb({"ntfy.example.com/": (200, {"id": "x"}, {})})
    c._transport.app.state.fetcher_factory = web.factory()  # type: ignore[attr-defined]
    r = await c.put(
        "/api/v1/notifications/settings",
        json={
            "timezone": "America/Los_Angeles",
            "digest_hour": 6,
            "ntfy_enabled": True,
            "ntfy_url": NTFY,
        },
    )
    assert r.status_code == 200, r.text
    assert r.json()["closing_enabled"] is True

    # December: Pacific time is UTC-8. Local 05:30 on Dec 2 is 13:30 UTC.
    clock = {"now": datetime(2026, 12, 2, 13, 30, tzinfo=UTC)}
    monkeypatch.setattr(queue, "utcnow", lambda: clock["now"])
    soon = await _import(c, "Utility Technician I", "")
    later = await _import(c, "Office Assistant 2", "")
    tomorrow = await _import(c, "Environmental Specialist 3", "")
    for pid in (soon, later, tomorrow):
        assert (
            await c.patch(f"/api/v1/discovery/postings/{pid}", json={"status": "saved"})
        ).is_success
    async with dbmod.get_sessionmaker()() as db:
        for pid, closes in (
            (soon, date(2026, 12, 5)),
            (later, date(2026, 12, 20)),
            (tomorrow, date(2026, 12, 3)),
        ):
            await db.execute(
                update(JobPosting).where(JobPosting.id == pid).values(closes_on=closes)
            )
        await db.commit()

    ctx = worker(web, settings)

    def sent() -> list[dict[str, Any]]:
        return [
            json.loads(r.content) for r in web.requests if r.headers["host"] == "ntfy.example.com"
        ]

    async def tick(at: datetime) -> None:
        clock["now"] = at
        await schedule_due(ctx)
        await drain(ctx)

    await tick(datetime(2026, 12, 2, 13, 30, tzinfo=UTC))  # 05:30 local: too early
    assert sent() == []
    await tick(datetime(2026, 12, 2, 14, 5, tzinfo=UTC))  # 06:05 local
    assert len(sent()) == 1
    msg = sent()[0]
    assert msg["title"] == "CareerLine: 2 saved jobs close soon"
    assert (
        "Closes tomorrow (Thu Dec 3): Environmental Specialist 3 at Northwind Tools"
        in msg["message"]
    )
    assert "Closes in 3 days (Sat Dec 5): Utility Technician I" in msg["message"]
    assert "Office Assistant 2" not in msg["message"]
    await tick(datetime(2026, 12, 2, 16, 0, tzinfo=UTC))  # same day: once
    assert len(sent()) == 1

    # Dec 3, 06:10 local: the 3-day reminder was sent; nothing new until the day before.
    await tick(datetime(2026, 12, 3, 14, 10, tzinfo=UTC))
    assert len(sent()) == 1
    # Dec 4, 06:10 local: the day-before reminder for the Dec 5 job.
    await tick(datetime(2026, 12, 4, 14, 10, tzinfo=UTC))
    assert len(sent()) == 2
    assert "Closes tomorrow (Sat Dec 5): Utility Technician I" in sent()[1]["message"]
    assert sent()[1]["title"] == "CareerLine: 1 saved job closes soon"

    # Turned off: no reminders.
    r = await c.put(
        "/api/v1/notifications/settings",
        json={
            "timezone": "America/Los_Angeles",
            "digest_hour": 6,
            "closing_enabled": False,
            "ntfy_enabled": True,
        },
    )
    async with dbmod.get_sessionmaker()() as db:
        row = await db.scalar(select(NotificationSettings))
        assert row is not None and row.closing_enabled is False
