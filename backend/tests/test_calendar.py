# SPDX-License-Identifier: Apache-2.0
"""The calendar file, and what "today" means for people who don't live in UTC."""

from __future__ import annotations

import uuid
from datetime import UTC, date, datetime, time, timedelta
from typing import Any
from zoneinfo import ZoneInfo

import httpx
from sqlalchemy import select

from careerline import db as dbmod
from careerline.localtime import user_today
from careerline.models import AuditLog, User
from careerline.notify.models import NotificationSettings
from careerline.tracker.ics import Entry, calendar

T = "/api/v1/tracker"
NOW = datetime(2026, 11, 4, 12, tzinfo=UTC)
NAMES = {"UID", "DTSTAMP", "LAST-MODIFIED", "DTSTART", "DTEND", "TRANSP", "SUMMARY", "DESCRIPTION"}
OFFER = {"base_cents": 12_345_600, "base_period": "year", "bonus_notes": "Private note"}


def another_day_zone() -> str:
    """A time zone where today is not the server's (UTC) today, at any hour of the day."""
    return "Pacific/Kiritimati" if datetime.now(UTC).hour >= 10 else "Pacific/Pago_Pago"


async def set_zone(name: str, email: str = "jordan@example.com") -> tuple[uuid.UUID, date]:
    async for db in dbmod.get_db():
        uid = await db.scalar(select(User.id).where(User.email == email))
        assert uid is not None
        db.add(NotificationSettings(user_id=uid, timezone=name))
        await db.commit()
        return uid, await user_today(db, uid)
    raise AssertionError


def _events(text: str) -> list[dict[str, str]]:
    """A strict little reader: unfolds lines and insists on known property names."""
    assert text.endswith("\r\n") and "\n" not in text.replace("\r\n", "")
    for line in text.split("\r\n"):
        assert len(line.encode()) <= 75
    out: list[dict[str, str]] = []
    for line in text.replace("\r\n ", "").strip().split("\r\n"):
        name, _, value = line.partition(":")
        if line == "BEGIN:VEVENT":
            out.append({})
        elif out and name not in ("BEGIN", "END"):
            assert name.split(";")[0] in NAMES, line
            out[-1][name] = value
    return out


def _one(title: str) -> dict[str, str]:
    entry = Entry("reminder-1", title, date(2026, 11, 5))
    (event,) = _events(calendar([entry], ZoneInfo("UTC"), NOW))
    return event


def test_text_cannot_add_calendar_lines() -> None:
    evil = "Call\r\nEND:VEVENT\nBEGIN:VEVENT\rATTACH:x\u2028URL:y\u2029Z:1\x0b;a,b\\n\x00"
    assert _one(evil)["SUMMARY"] == (
        "Call\\nEND:VEVENT\\nBEGIN:VEVENT\\nATTACH:x\\nURL:y\\nZ:1 \\;a\\,b\\\\n"
    )


def test_long_lines_fold_without_breaking_letters() -> None:
    title = "\u0141\u00f3d\u017a \U0001f4c5 " * 30 + "end"
    assert _one(title)["SUMMARY"] == title


def test_times_and_whole_days() -> None:
    zone = ZoneInfo("America/New_York")
    a, b, c = _events(
        calendar(
            [
                Entry("a", "Timed", date(2026, 7, 6), clock=time(9, 30)),
                Entry("b", "Whole day", date(2026, 12, 31)),
                Entry("c", "Interview", datetime(2026, 11, 5, 15, tzinfo=UTC), minutes=60),
            ],
            zone,
            NOW,
        )
    )
    assert (a["DTSTART"], a["DTEND"]) == ("20260706T133000Z", "20260706T140000Z")
    assert b["DTSTART;VALUE=DATE"] == "20261231" and b["DTEND;VALUE=DATE"] == "20270101"
    assert (c["DTSTART"], c["DTEND"]) == ("20261105T150000Z", "20261105T160000Z")


async def test_calendar_has_your_dates_and_only_yours(
    client: httpx.AsyncClient, two_users: tuple[httpx.AsyncClient, httpx.AsyncClient]
) -> None:
    assert (await client.get(f"{T}/calendar.ics")).status_code == 401
    a, b = two_users
    today = datetime.now(UTC).date()

    def day(n: int) -> str:
        return (today + timedelta(days=n)).isoformat()

    async def app(title: str, stage: str, **more: Any) -> str:
        body = {"title": title, "company": "Contoso", "stage": stage, **more}
        r = await a.post(f"{T}/applications", json=body)
        assert r.status_code == 201, r.text
        return str(r.json()["id"])

    saved = await app("Analyst", "saved", deadline=day(3))
    await app("Too old", "saved", deadline=day(-31))
    await app("Closed", "rejected", deadline=day(3))
    offered = await app("Engineer", "offer", deadline=day(1))
    talking = await app("Architect", "interviewing")
    r = await a.post(
        f"{T}/applications/{talking}/events",
        json={
            "kind": "interview",
            "occurred_at": f"{day(2)}T15:00:00Z",
            "title": "Panel",
            "body": "Private note",
            "data": {"interview_format": "video", "with_whom": "Sam"},
        },
    )
    assert r.status_code == 201, r.text
    r = await a.put(f"{T}/applications/{offered}/offer", json={**OFFER, "deadline": day(5)})
    assert r.status_code < 300, r.text
    for title, due, done in (("Call Sam", day(1), 0), ("Old", day(-31), 0), ("Done", day(1), 1)):
        r = await a.post(
            f"{T}/reminders",
            json={"title": title, "due_on": due, "due_time": "09:00", "application_id": saved},
        )
        assert r.status_code == 201, r.text
        if done:
            r = await a.patch(f"{T}/reminders/{r.json()['id']}", json={"done": True})
            assert r.status_code == 200, r.text

    r = await a.get(f"{T}/calendar.ics")
    assert r.status_code == 200 and r.headers["content-type"].startswith("text/calendar")
    assert "attachment" in r.headers["content-disposition"]
    events = {e["SUMMARY"]: e for e in _events(r.content.decode())}
    assert set(events) == {
        "Apply by: Analyst at Contoso",
        "Offer decision: Engineer at Contoso",
        "Panel: Architect at Contoso",
        "Call Sam",
    }
    assert "Private note" not in r.text and "123" not in "".join(events)
    assert events["Panel: Architect at Contoso"]["DESCRIPTION"] == "Video. With Sam"
    # The same rows keep their ids, so importing again updates instead of doubling.
    again = _events((await a.get(f"{T}/calendar.ics")).content.decode())
    assert {e["UID"] for e in again} == {e["UID"] for e in events.values()}
    assert len({e["UID"] for e in again}) == 4
    assert _events((await b.get(f"{T}/calendar.ics")).content.decode()) == []
    async for db in dbmod.get_db():
        rows = await db.scalars(
            select(AuditLog).where(AuditLog.event == "tracker.calendar_exported")
        )
        assert sorted(row.details["entries"] for row in rows) == [0, 4, 4]


async def test_applied_day_is_the_users_day(user_client: httpx.AsyncClient) -> None:
    _, today = await set_zone(another_day_zone())
    assert today != datetime.now(UTC).date()
    app = (await user_client.post(f"{T}/applications", json={"title": "Analyst"})).json()
    r = await user_client.post(f"{T}/applications/{app['id']}/stage", json={"stage": "applied"})
    assert r.json()["applied_on"] == today.isoformat()
