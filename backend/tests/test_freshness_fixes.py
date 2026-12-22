# SPDX-License-Identifier: Apache-2.0
"""Freshness checks: closed jobs can come back, and one odd page costs only itself.
All data is made up."""

from __future__ import annotations

from datetime import timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import select, update

from careerline import db as dbmod
from careerline.config import Settings
from careerline.discovery import freshness
from careerline.discovery.freshness import Verdict, check_url
from careerline.discovery.models import JobPosting
from careerline.discovery.service import BOARD_REMOVED
from careerline.worker import (
    handlers,  # noqa: F401  (registers the jobs)
    queue,
)
from careerline.worker.runner import drain
from tests.fake_web import FakeWeb
from tests.test_discovery_api import D, worker

HTML = {"content-type": "text/html"}
HOST = "https://jobs.example.com"


@pytest.fixture(autouse=True)
def no_pause(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(freshness, "PAUSE_SECONDS", 0)


async def _saved(c: httpx.AsyncClient, *titles: str) -> None:
    for n, title in enumerate(titles):
        body = {"title": title, "company": "Contoso", "text": "Work.", "url": f"{HOST}/job/{n}1000"}
        r = await c.post(f"{D}/import", json=body)
        assert r.status_code == 201, r.text
    await _set(status="saved")


async def _set(title: str | None = None, **values: Any) -> None:
    async with dbmod.get_sessionmaker()() as s:
        stmt = update(JobPosting).values(**values)
        await s.execute(stmt.where(JobPosting.title == title) if title else stmt)
        await s.commit()


async def _check(settings: Settings, web: FakeWeb | None = None) -> dict[str, JobPosting]:
    async with dbmod.get_sessionmaker()() as s:
        uid = await s.scalar(select(JobPosting.user_id))
        await queue.enqueue(s, "check_freshness", {}, user_id=uid)
        await s.commit()
    await drain(worker(web or FakeWeb({}), settings))
    async with dbmod.get_sessionmaker()() as s:
        return {p.title: p for p in await s.scalars(select(JobPosting))}


async def test_a_page_that_comes_back_reopens_the_job(
    user_client: httpx.AsyncClient, settings: Settings
) -> None:
    await _saved(user_client, "Clerk", "Welder")
    web = FakeWeb({})  # every page answers 404
    out = await _check(settings, web)
    assert {p.freshness for p in out.values()} == {"closed"}
    for path in ("01000", "11000"):
        web.routes[f"jobs.example.com/job/{path}"] = (200, "<h1>Apply now</h1>", HTML)
    await _set(checked_at=queue.utcnow() - timedelta(days=2))
    # The company's own board said this one is gone, so its page isn't asked.
    await _set("Welder", closed_reason=BOARD_REMOVED)
    out = await _check(settings, web)
    clerk = out["Clerk"]
    assert clerk.freshness == "open" and clerk.reopened_at is not None and clerk.closed_at is None
    assert clerk.changes[0]["field"] == "reopened" and out["Welder"].freshness == "closed"

    # It doesn't flip back and forth: after closing again it stays closed for a while.
    del web.routes["jobs.example.com/job/01000"]
    await _set("Clerk", checked_at=None)
    assert (await _check(settings, web))["Clerk"].freshness == "closed"
    web.routes["jobs.example.com/job/01000"] = (200, "<h1>Apply now</h1>", HTML)
    await _set("Clerk", checked_at=None)
    assert (await _check(settings, web))["Clerk"].freshness == "closed"


async def test_one_odd_page_costs_only_itself(
    user_client: httpx.AsyncClient, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def odd(fetcher: Any, url: str) -> Verdict:
        if url.endswith("11000"):
            raise ValueError("odd page")
        return Verdict("open")

    monkeypatch.setattr(freshness, "check_url", odd)
    await _saved(user_client, "Clerk", "Welder", "Painter")
    out = await _check(settings)
    assert {t: p.freshness for t, p in out.items()} == {
        "Clerk": "open",
        "Welder": None,
        "Painter": "open",
    }
    assert all(p.checked_at is not None for p in out.values())


async def test_redirects_to_sign_in_or_blocked_sites() -> None:
    web = FakeWeb(
        {
            "jobs.example.com/job/1000": (302, "", {"location": "/login?next=/job/1000"}),
            "jobs.example.com/login": (200, "<h1>Sign in</h1>", HTML),
            "jobs.example.com/job/2000": (
                302,
                "",
                {"location": "https://www.linkedin.com/jobs/view/2000"},
            ),
        }
    )
    assert (await check_url(web.fetcher(), f"{HOST}/job/1000")).state == "unknown"
    assert (await check_url(web.fetcher(), f"{HOST}/job/2000")).state == "unverified"
    assert not any("linkedin" in r.headers["host"] for r in web.requests)
