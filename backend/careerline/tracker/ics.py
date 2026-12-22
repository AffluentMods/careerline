# SPDX-License-Identifier: Apache-2.0
"""The user's dates as an iCalendar file (RFC 5545), for any calendar app.

Every value the user typed is escaped, so text can never start a new calendar line. Ids are
built from row ids, so importing the file again updates entries instead of doubling them.
Notes, contact details, and pay are left out: calendars are often shared or synced.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from careerline.tracker.models import (
    OPEN_STAGES,
    Application,
    ApplicationEvent,
    Offer,
    Referral,
    Reminder,
)
from careerline.vault.textclean import clean_text

DAYS_BACK = 30
_FORMATS = {"phone": "Phone", "video": "Video", "onsite": "On site"}


@dataclass(frozen=True)
class Entry:
    uid: str
    title: str
    # A moment, or the user's own calendar day and optional clock time.
    at: datetime | date
    clock: time | None = None
    minutes: int = 30
    description: str = ""
    updated: datetime | None = None


def _escape(text: str) -> str:
    text = clean_text(text).replace("\r\n", "\n").replace("\r", "\n")
    # Other line breaks some readers honor. They must not end a line either.
    text = text.replace("\u2028", "\n").replace("\u2029", "\n").replace("\x85", "\n")
    for char, escaped in (("\\", "\\\\"), (";", "\\;"), (",", "\\,"), ("\n", "\\n")):
        text = text.replace(char, escaped)
    return text


def _fold(line: str) -> str:
    """At most 75 bytes a line, never splitting a character."""
    out: list[str] = []
    current, size = "", 0
    for char in line:
        width = len(char.encode())
        if size + width > 75:
            out.append(current)
            current, size = " ", 1
        current += char
        size += width
    out.append(current)
    return "\r\n".join(out)


def _utc(moment: datetime) -> str:
    return moment.astimezone(UTC).strftime("%Y%m%dT%H%M%SZ")


def _when(entry: Entry, zone: ZoneInfo) -> list[str]:
    if isinstance(entry.at, datetime):
        start = entry.at
    elif entry.clock is not None:
        start = datetime.combine(entry.at, entry.clock, tzinfo=zone)
    else:
        day_after = entry.at + timedelta(days=1)
        return [
            f"DTSTART;VALUE=DATE:{entry.at:%Y%m%d}",
            f"DTEND;VALUE=DATE:{day_after:%Y%m%d}",
            "TRANSP:TRANSPARENT",
        ]
    end = start.astimezone(UTC) + timedelta(minutes=entry.minutes)
    return [f"DTSTART:{_utc(start)}", f"DTEND:{_utc(end)}"]


def calendar(entries: list[Entry], zone: ZoneInfo, now: datetime) -> str:
    lines = [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//CareerLine//Tracker//EN",
        "CALSCALE:GREGORIAN",
        "METHOD:PUBLISH",
        "X-WR-CALNAME:CareerLine",
    ]
    for e in entries:
        stamp = _utc(e.updated or now)
        lines += ["BEGIN:VEVENT", f"UID:{e.uid}@careerline", f"DTSTAMP:{_utc(now)}"]
        lines += [f"LAST-MODIFIED:{stamp}", *_when(e, zone), f"SUMMARY:{_escape(e.title)}"]
        if e.description:
            lines.append(f"DESCRIPTION:{_escape(e.description)}")
        lines.append("END:VEVENT")
    lines.append("END:VCALENDAR")
    return "\r\n".join(_fold(line) for line in lines) + "\r\n"


async def entries(db: AsyncSession, user_id: uuid.UUID, today: date) -> list[Entry]:
    """Interviews, open reminders, referral follow-ups, and deadlines from 30 days back on."""
    since = today - timedelta(days=DAYS_BACK)
    apps = {
        a.id: a for a in await db.scalars(select(Application).where(Application.user_id == user_id))
    }

    def job(app_id: uuid.UUID | None) -> str:
        app = apps.get(app_id) if app_id else None
        if app is None:
            return ""
        return f"{app.title} at {app.company}" if app.company else app.title

    def with_job(title: str, app_id: uuid.UUID | None) -> str:
        name = job(app_id)
        return f"{title}: {name}" if name else title

    out: list[Entry] = []
    for event in await db.scalars(
        select(ApplicationEvent).where(
            ApplicationEvent.user_id == user_id,
            ApplicationEvent.kind == "interview",
            ApplicationEvent.occurred_at >= datetime.combine(since, time.min, tzinfo=UTC),
        )
    ):
        who = str(event.data.get("with_whom") or "")
        parts = [
            _FORMATS.get(str(event.data.get("interview_format") or ""), ""),
            f"With {who}" if who else "",
        ]
        out.append(
            Entry(
                uid=f"interview-{event.id}",
                title=with_job(event.title or "Interview", event.application_id),
                at=event.occurred_at,
                minutes=60,
                description=". ".join(p for p in parts if p),
                updated=event.updated_at,
            )
        )
    for r in await db.scalars(
        select(Reminder).where(
            Reminder.user_id == user_id, Reminder.done_at.is_(None), Reminder.due_on >= since
        )
    ):
        out.append(
            Entry(
                uid=f"reminder-{r.id}",
                title=r.title,
                at=r.due_on,
                clock=r.due_time,
                description=job(r.application_id),
                updated=r.updated_at,
            )
        )
    for a in apps.values():
        if a.deadline and a.deadline >= since and a.stage in OPEN_STAGES and a.stage != "offer":
            out.append(
                Entry(
                    f"apply-by-{a.id}", f"Apply by: {job(a.id)}", a.deadline, updated=a.updated_at
                )
            )
    for o in await db.scalars(
        select(Offer).where(Offer.user_id == user_id, Offer.deadline >= since)
    ):
        app = apps.get(o.application_id)
        if o.deadline and app is not None and app.stage == "offer":
            title = f"Offer decision: {job(app.id)}"
            out.append(Entry(f"offer-{o.id}", title, o.deadline, updated=o.updated_at))
    for ref in await db.scalars(
        select(Referral).where(
            Referral.user_id == user_id,
            Referral.follow_up_on >= since,
            Referral.status.not_in(("submitted", "declined")),
        )
    ):
        app = apps.get(ref.application_id)
        if ref.follow_up_on and app is not None and app.stage in OPEN_STAGES:
            title = f"Follow up on referral: {job(app.id)}"
            out.append(Entry(f"referral-{ref.id}", title, ref.follow_up_on, updated=ref.updated_at))
    return out
