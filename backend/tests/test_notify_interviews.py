# SPDX-License-Identifier: Apache-2.0
"""Alerts before interviews and timed reminders, and what the digest says about jobs that
changed. All data is made up."""

from __future__ import annotations

import json
import uuid
from datetime import UTC, date, datetime, time, timedelta
from typing import Any
from zoneinfo import ZoneInfo

import httpx
import pytest
from sqlalchemy import select, update

from careerline import db as dbmod
from careerline.ai.models import JobScore
from careerline.config import Settings
from careerline.discovery.models import JobPosting, QueuedJob
from careerline.models import User
from careerline.notify import senders, service
from careerline.notify.models import NotificationLog, NotificationSettings
from careerline.notify.upcoming import upcoming
from careerline.tracker.models import Application, ApplicationEvent, Reminder
from careerline.worker import (
    handlers,  # noqa: F401  (registers the notification jobs)
    queue,
)
from careerline.worker.runner import drain, schedule_due
from tests.fake_web import FakeWeb
from tests.test_discovery_api import worker

N = "/api/v1/notifications"
NTFY = {"ntfy_enabled": True, "ntfy_url": "https://ntfy.example.com/careerline-jordan"}
TZ = "America/Los_Angeles"


@pytest.fixture
def web() -> FakeWeb:
    return FakeWeb({"ntfy.example.com/": (200, {"id": "x"}, {})})


async def _setup(c: httpx.AsyncClient, **kw: Any) -> uuid.UUID:
    r = await c.put(f"{N}/settings", json={"timezone": TZ, **NTFY, **kw})
    assert r.status_code == 200, r.text
    async with dbmod.get_sessionmaker()() as s:
        uid = await s.scalar(select(User.id))
    assert uid is not None
    return uid


async def _application(uid: uuid.UUID) -> uuid.UUID:
    async with dbmod.get_sessionmaker()() as s:
        app = Application(
            id=uuid.uuid4(), user_id=uid, title="Budget Analyst", company="Northwind Health"
        )
        s.add(app)
        await s.commit()
        return app.id


async def _interview(uid: uuid.UUID, app: uuid.UUID, at: datetime) -> None:
    async with dbmod.get_sessionmaker()() as s:
        s.add(
            ApplicationEvent(
                user_id=uid,
                application_id=app,
                kind="interview",
                occurred_at=at,
                title="Panel interview",
                data={"interview_format": "video", "with_whom": "Sam Ortiz"},
            )
        )
        await s.commit()


async def _reminder(uid: uuid.UUID, at: datetime, **kw: Any) -> None:
    local = at.astimezone(ZoneInfo(TZ))
    values: dict[str, Any] = {"due_time": time(local.hour, local.minute), "title": "Call Sam", **kw}
    async with dbmod.get_sessionmaker()() as s:
        s.add(Reminder(user_id=uid, due_on=local.date(), **values))
        await s.commit()


def _sent(web: FakeWeb) -> list[dict[str, Any]]:
    return [json.loads(r.content) for r in web.requests]


async def test_settings(user_client: httpx.AsyncClient) -> None:
    c = user_client
    out = (await c.get(f"{N}/settings")).json()
    assert (out["interviews_enabled"], out["interview_lead_minutes"]) == (True, 60)
    assert out["changes_enabled"] is True
    saved = {"interviews_enabled": False, "interview_lead_minutes": 120, "changes_enabled": False}
    out = (await c.put(f"{N}/settings", json=saved)).json()
    assert {k: out[k] for k in saved} == saved
    for bad in (14, 1441):
        r = await c.put(f"{N}/settings", json={"interview_lead_minutes": bad})
        assert r.status_code == 422


async def test_one_alert_before_an_interview(
    user_client: httpx.AsyncClient, settings: Settings, web: FakeWeb
) -> None:
    uid = await _setup(user_client)
    app = await _application(uid)
    at = (queue.utcnow() + timedelta(minutes=40)).replace(second=0, microsecond=0)
    await _interview(uid, app, at)
    # The same interview on the reminder list doesn't alert twice.
    await _reminder(uid, at, application_id=app, kind="interview", title="Interview")
    await _interview(uid, app, at + timedelta(hours=5))  # not yet
    ctx = worker(web, settings)
    for _ in range(3):
        await schedule_due(ctx)
        await drain(ctx)
    [msg] = _sent(web)
    text = json.dumps(msg)
    assert "Interview in " in text and "minutes" in text
    clock = at.astimezone(ZoneInfo(TZ)).strftime("%I:%M %p").lstrip("0")
    assert clock in text and "Panel interview" in text and "Budget Analyst" in text
    assert "Sam Ortiz" in text
    async with dbmod.get_sessionmaker()() as s:
        assert list(await s.scalars(select(NotificationLog.kind))) == ["interview"]
        # Moved to another time: a new alert.
        moved = at + timedelta(minutes=10)
        await s.execute(
            update(ApplicationEvent)
            .where(ApplicationEvent.occurred_at == at)
            .values(occurred_at=moved)
        )
        await s.execute(update(Reminder).values(done_at=queue.utcnow()))
        await s.commit()
    await schedule_due(ctx)
    await drain(ctx)
    assert len(_sent(web)) == 2


async def test_timed_reminders_in_the_users_zone(user_client: httpx.AsyncClient) -> None:
    uid = await _setup(user_client)
    now = datetime(2026, 11, 3, 1, 30, tzinfo=UTC)  # the evening before in Los Angeles
    soon = now + timedelta(minutes=30)
    await _reminder(uid, soon)
    await _reminder(uid, soon, title="Done", done_at=now)
    await _reminder(uid, soon, title="All day", due_time=None)
    await _reminder(uid, now - timedelta(minutes=5), title="Past")
    await _reminder(uid, now + timedelta(hours=3), title="Later")
    async with dbmod.get_sessionmaker()() as s:
        row = await s.get(NotificationSettings, uid)
        assert row is not None
        [item] = await upcoming(s, row, now, timedelta(minutes=60))
    assert item.title == "Call Sam" and item.at == soon and item.at.hour == 18


async def test_alerts_can_be_off_and_need_a_channel(
    user_client: httpx.AsyncClient, settings: Settings, web: FakeWeb
) -> None:
    ctx = worker(web, settings)
    uid = await _setup(user_client, interviews_enabled=False)
    await _reminder(uid, queue.utcnow() + timedelta(minutes=30))
    await schedule_due(ctx)
    await _setup(user_client, ntfy_enabled=False)
    await schedule_due(ctx)
    async with dbmod.get_sessionmaker()() as s:
        rows = await s.scalars(select(QueuedJob).where(QueuedJob.kind == "notify_interview"))
        assert list(rows) == []


async def test_a_cancelled_interview_isnt_announced(
    user_client: httpx.AsyncClient, settings: Settings, web: FakeWeb
) -> None:
    uid = await _setup(user_client)
    await _reminder(uid, queue.utcnow() + timedelta(minutes=30))
    ctx = worker(web, settings)
    await schedule_due(ctx)
    async with dbmod.get_sessionmaker()() as s:
        await s.execute(update(Reminder).values(done_at=queue.utcnow()))
        await s.commit()
    await drain(ctx)
    assert _sent(web) == []


# --- the digest and match alerts ---------------------------------------------------------------


async def _posting(uid: uuid.UUID, title: str, *, score: int = 90, **kw: Any) -> None:
    now = queue.utcnow()
    values: dict[str, Any] = {
        "status": "new", "first_seen_at": now - timedelta(days=5), "last_seen_at": now, **kw,
    }  # fmt: skip
    async with dbmod.get_sessionmaker()() as s:
        p = JobPosting(id=uuid.uuid4(), user_id=uid, fingerprint=title, title=title, **values)
        s.add(p)
        await s.flush()
        s.add(JobScore(user_id=uid, posting_id=p.id, score=score, method="rules", vault_hash="x"))
        await s.commit()


def _change(field: str, old: str, new: str, ago: timedelta = timedelta(hours=1)) -> dict[str, str]:
    at = (queue.utcnow() - ago).isoformat()
    return {"field": field, "old": old, "new": new, "at": at}


async def _digest(uid: uuid.UUID, settings: Settings) -> dict[str, list[str]]:
    async with dbmod.get_sessionmaker()() as s:
        row = await s.get(NotificationSettings, uid)
        assert row is not None
        msg = await service.build_digest(s, row, date.today(), settings)
    if msg is None:
        return {}
    return {x.heading: [f"{i.text}: {i.detail}" for i in x.items] for x in msg.sections}


async def test_digest_lists_changes(user_client: httpx.AsyncClient, settings: Settings) -> None:
    uid = await _setup(user_client)
    now = queue.utcnow()
    changed = {"changed_at": now}
    await _posting(uid, "Paid", changes=[_change("pay", "", "$60,000/yr")], **changed)
    await _posting(uid, "Raised", changes=[_change("pay", "$1/hr", "$2/hr")], **changed)
    await _posting(uid, "Renamed", changes=[_change("title", "a", "b")], **changed)
    await _posting(
        uid, "Back", score=10, status="saved", changes=[_change("reopened", "", "x")], **changed
    )
    await _posting(
        uid, "Moved", changes=[_change("closes_on", "2026-12-01", "2026-12-20")], **changed
    )
    await _posting(uid, "Weak", score=10, changes=[_change("reopened", "", "x")], **changed)
    old = _change("reopened", "", "x", timedelta(days=9))
    await _posting(uid, "Old", changes=[_change("title", "a", "b"), old], **changed)
    out = await _digest(uid, settings)
    assert list(out) == ["Changed (3)"]
    assert set(out["Changed (3)"]) == {
        "Paid: Pay added: $60,000/yr",
        "Back: Open again",
        "Moved: Closing date moved from Tue Dec 1 to Sun Dec 20",
    }
    await _setup(user_client, changes_enabled=False)
    assert await _digest(uid, settings) == {}


async def test_digest_closed_is_only_about_jobs_that_matter(
    user_client: httpx.AsyncClient, settings: Settings
) -> None:
    uid = await _setup(user_client)
    closed = {"freshness": "closed", "closed_at": queue.utcnow(), "closed_reason": "Gone."}
    await _posting(uid, "Good", **closed)
    await _posting(uid, "Weak", score=10, **closed)
    await _posting(uid, "Saved", score=10, status="saved", **closed)
    [titles] = (await _digest(uid, settings)).values()
    assert {t.split(":")[0] for t in titles} == {"Good", "Saved"}


async def test_expired_and_closed_jobs_arent_announced(
    user_client: httpx.AsyncClient, settings: Settings, web: FakeWeb
) -> None:
    uid = await _setup(user_client, matches_enabled=True)
    now = {"first_seen_at": queue.utcnow()}
    past = date.today() - timedelta(days=3)
    await _posting(uid, "Expired", closes_on=past, **now)
    await _posting(uid, "Closed", freshness="closed", **now)
    ctx = worker(web, settings)
    await schedule_due(ctx)
    await drain(ctx)
    assert _sent(web) == [] and await _digest(uid, settings) == {}
    for n in range(12):
        await _posting(uid, f"Open {n}", **now)
    await schedule_due(ctx)
    await drain(ctx)
    [msg] = _sent(web)
    text = json.dumps(msg)
    assert "12 new job matches" in text and "and 2 more" in text


async def test_one_broken_channel_doesnt_stop_the_others(
    user_client: httpx.AsyncClient,
    settings: Settings,
    web: FakeWeb,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    uid = await _setup(
        user_client,
        webhook_enabled=True,
        webhook_url="https://discord.com/api/webhooks/123/secret-token",
    )

    async def broken(*args: Any) -> None:
        raise KeyError("secret-token")

    monkeypatch.setattr(senders, "send_ntfy", broken)
    web.routes["discord.com/api/webhooks/123/secret-token"] = (204, b"", {})
    ctx = worker(web, settings)
    async with dbmod.get_sessionmaker()() as s:
        row = await s.get(NotificationSettings, uid)
        assert row is not None
        out = await service.deliver(
            s, row, ctx.cipher, settings, web.fetcher(), service.test_message(settings)
        )
    assert out["webhook"] is None and "went wrong" in str(out["ntfy"])
    assert "secret" not in str(out["ntfy"])
