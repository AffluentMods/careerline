# SPDX-License-Identifier: Apache-2.0
"""Insights (analytics) and demo mode."""

from __future__ import annotations

import uuid
from collections.abc import Callable
from datetime import UTC, date, datetime

import httpx
import pytest
from sqlalchemy import update

from careerline import db
from careerline.config import Settings
from careerline.demo import DEMO_EMAIL, DEMO_PASSWORD, seed_demo
from careerline.insights.service import AppFacts, load, summarize
from careerline.net import FetchError, OfflineFetcher
from careerline.security.crypto import FieldCipher
from careerline.tracker.models import ApplicationEvent
from tests.test_calendar import set_zone

TODAY = date(2026, 11, 4)


def _f(
    source: str, stage: str, applied: str | None, reached: set[str], first: str | None = None
) -> AppFacts:
    return AppFacts(
        source=source,
        stage=stage,
        applied_on=date.fromisoformat(applied) if applied else None,
        reached={stage, *reached},
        first_response=date.fromisoformat(first) if first else None,
    )


def test_summary_math() -> None:
    facts = [
        _f(
            "Referral",
            "offer",
            "2026-10-01",
            {"applied", "screening", "interviewing"},
            "2026-10-06",
        ),
        _f("Referral", "interviewing", "2026-10-10", {"applied"}, "2026-10-24"),
        _f("Job board", "rejected", "2026-10-01", {"applied"}, "2026-10-29"),
        _f("Job board", "applied", "2026-09-01", set()),  # quiet for 2 months
        _f("Job board", "withdrawn", "2026-10-20", {"applied"}),
        _f("", "saved", None, set()),
    ]
    out = summarize(facts, TODAY)
    totals = out["totals"]
    assert isinstance(totals, dict)
    assert totals["tracked"] == 6 and totals["applied"] == 5
    assert totals["responded"] == 3 and totals["positive"] == 2
    assert totals["interviews"] == 2 and totals["offers"] == 1
    assert totals["quiet"] == 1 and totals["withdrawn"] == 1
    assert out["response_rate"] == 0.6
    assert out["median_days_to_response"] == 14.0  # 5, 14, 28
    funnel = {s["stage"]: s for s in out["funnel"]}  # type: ignore[attr-defined]
    assert funnel["applied"]["count"] == 5
    assert funnel["screening"]["count"] == 2  # an interview implies getting past screening
    assert funnel["offer"]["rate_from_previous"] == 0.5
    sources = {s["source"]: s for s in out["sources"]}  # type: ignore[attr-defined]
    assert sources["Referral"]["response_rate"] == 1.0
    assert sources["Job board"]["response_rate"] == pytest.approx(0.333)
    assert "Not set" not in sources  # never applied, so not counted
    buckets = {b["bucket"]: b["count"] for b in out["response_times"]}  # type: ignore[attr-defined]
    assert sum(buckets.values()) == 3
    assert sum(w["applied"] for w in out["weekly"]) == 5  # type: ignore[attr-defined]


def test_empty_summary() -> None:
    out = summarize([], TODAY)
    assert out["response_rate"] is None and out["median_days_to_response"] is None


async def test_insights_api(two_users: tuple[httpx.AsyncClient, httpx.AsyncClient]) -> None:
    a, b = two_users
    T = "/api/v1/tracker"
    for source, stages in [
        ("Referral", ["applied", "screening", "interviewing"]),
        ("Job board", ["applied", "rejected"]),
        ("Job board", ["applied"]),
    ]:
        app = (
            await a.post(f"{T}/applications", json={"title": "Analyst", "source": source})
        ).json()
        for stage in stages:
            await a.post(f"{T}/applications/{app['id']}/stage", json={"stage": stage})
    r = await a.get("/api/v1/insights")
    assert r.status_code == 200
    data = r.json()
    assert data["totals"]["applied"] == 3 and data["totals"]["responded"] == 2
    assert data["median_days_to_response"] == 0.0
    assert [s["source"] for s in data["sources"]] == ["Job board", "Referral"]
    assert (await a.get("/api/v1/insights?days=0")).status_code == 422
    assert (await a.get("/api/v1/insights?days=30")).json()["totals"]["applied"] == 3
    # Another user's numbers are their own.
    assert (await b.get("/api/v1/insights")).json()["totals"]["tracked"] == 0


async def _demo_client(
    app_factory: Callable[[Settings], httpx.AsyncClient], s: Settings
) -> httpx.AsyncClient:
    c = app_factory(s)
    await c.get("/api/v1/auth/status")
    async with db.get_sessionmaker()() as session:
        assert (
            await seed_demo(session, FieldCipher(s.encryption_keys.get_secret_value())) is not None
        )
        await session.commit()
        assert await seed_demo(session, FieldCipher(s.encryption_keys.get_secret_value())) is None
    r = await c.post("/api/v1/auth/login", json={"email": DEMO_EMAIL, "password": DEMO_PASSWORD})
    assert r.status_code == 200, r.text
    return c


async def test_demo_mode(
    app_factory: Callable[[Settings], httpx.AsyncClient], make_settings: Callable[..., Settings]
) -> None:
    s = make_settings(demo_mode=True, allow_registration=True)
    c = await _demo_client(app_factory, s)
    status = (await c.get("/api/v1/auth/status")).json()
    assert status["demo"] is True and status["registration_open"] is False
    r = await c.post(
        "/api/v1/auth/register",
        json={"email": "x@example.com", "password": "a long password", "display_name": "X"},
    )
    assert r.status_code == 403

    # The seeded data is complete enough to show every page.
    summary = (await c.get("/api/v1/vault/summary")).json()
    assert summary["kinds"]["role"]["total"] == 2 and summary["stories"]["verified"] == 2
    assert summary["needs_review"] >= 1
    insights = (await c.get("/api/v1/insights")).json()
    assert insights["totals"]["applied"] == 9 and insights["totals"]["offers"] == 1
    assert insights["median_days_to_response"] is not None
    postings = (await c.get("/api/v1/discovery/postings?view=all")).json()
    assert len(postings["items"]) == 6
    assert all(p["score"] is not None for p in postings["items"])
    scam = next(p for p in postings["items"] if p["company"] == "QuickCash Rewards")
    best = max(p["score"]["score"] for p in postings["items"])
    assert scam["score"]["score"] < best
    agenda = (await c.get("/api/v1/tracker/agenda")).json()
    assert len(agenda) >= 3
    contacts = (await c.get("/api/v1/tracker/contacts")).json()
    assert {x["email"] for x in contacts} == {"jordan.avery@example.com", "sam.patel@example.com"}

    # Nothing leaves the server.
    r = await c.put("/api/v1/ai/settings", json={"provider": "anthropic", "api_key": "sk-x"})
    assert r.status_code == 403
    r = await c.post("/api/v1/discovery/import", json={"url": "https://example.com/job"})
    assert r.status_code == 403 and "demo mode" in r.text
    source = (await c.get("/api/v1/discovery/sources")).json()[0]
    r = await c.post(f"/api/v1/discovery/sources/{source['id']}/run")
    assert r.status_code == 403


async def test_offline_fetcher_refuses_everything() -> None:
    with pytest.raises(FetchError, match="demo mode"):
        await OfflineFetcher().get("https://example.com/")


async def test_response_times_come_from_real_answers(user_client: httpx.AsyncClient) -> None:
    c = user_client
    uid, _ = await set_zone("America/New_York")
    apps = "/api/v1/tracker/applications"

    async def add(title: str, stage: str) -> str:
        body = {"title": title, "stage": stage, "applied_on": "2026-10-01"}
        return str((await c.post(apps, json=body)).json()["id"])

    # Typed in after the fact: nobody knows when the employer answered.
    late = await add("Entered late", "screening")
    await c.post(f"{apps}/{late}/stage", json={"stage": "interviewing"})
    real = await add("Tracked", "applied")
    await c.post(f"{apps}/{real}/stage", json={"stage": "screening"})
    async for session in db.get_db():
        # 02:00 UTC on the 9th is still the evening of the 8th in New York.
        await session.execute(
            update(ApplicationEvent)
            .where(ApplicationEvent.application_id == uuid.UUID(real))
            .where(ApplicationEvent.data["to"].astext == "screening")
            .values(occurred_at=datetime(2026, 10, 9, 2, tzinfo=UTC))
        )
        await session.commit()
        facts = {f.stage: f for f in await load(session, uid, None)}
        assert facts["interviewing"].first_response is None and facts["interviewing"].answered
        assert facts["screening"].first_response == date(2026, 10, 8)
