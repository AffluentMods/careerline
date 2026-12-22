# SPDX-License-Identifier: Apache-2.0
"""Alerts shortly before an interview, or a reminder that has a time."""

from __future__ import annotations

import uuid
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from careerline.config import Settings
from careerline.notify.models import NotificationSettings
from careerline.notify.senders import Message
from careerline.notify.service import day_text, link_to, zone
from careerline.tracker.models import Application, ApplicationEvent, Reminder

_FORMATS = {"phone": "By phone", "video": "Video call", "onsite": "On site"}


@dataclass(frozen=True)
class Upcoming:
    source: str  # event | reminder
    id: uuid.UUID
    kind: str  # interview | follow_up | deadline | task
    title: str
    at: datetime  # in the user's zone
    application_id: uuid.UUID | None = None
    job: str = ""
    detail: str = ""

    @property
    def key(self) -> str:
        """The same for the same item at the same time, so moving it alerts again."""
        return f"interview:{self.id}:{self.at:%Y-%m-%dT%H:%M}"


def _reminder_time(r: Reminder, tz: ZoneInfo) -> datetime | None:
    if r.due_time is None:
        return None
    return datetime.combine(r.due_on, r.due_time.replace(tzinfo=None), tzinfo=tz)


async def upcoming(
    db: AsyncSession, row: NotificationSettings, now: datetime, within: timedelta
) -> list[Upcoming]:
    """Interviews and timed reminders that start between ``now`` and ``now + within``."""
    tz = zone(row.timezone)
    until = now + within
    events = list(
        await db.scalars(
            select(ApplicationEvent).where(
                ApplicationEvent.user_id == row.user_id,
                ApplicationEvent.kind == "interview",
                ApplicationEvent.occurred_at > now,
                ApplicationEvent.occurred_at <= until,
            )
        )
    )
    reminders = list(
        await db.scalars(
            select(Reminder).where(
                Reminder.user_id == row.user_id,
                Reminder.done_at.is_(None),
                Reminder.due_time.is_not(None),
                Reminder.due_on >= now.astimezone(tz).date(),
                Reminder.due_on <= until.astimezone(tz).date(),
            )
        )
    )
    jobs = await _jobs(
        db,
        row.user_id,
        [*(e.application_id for e in events), *(r.application_id for r in reminders)],
    )
    out: list[Upcoming] = []
    for e in events:
        who = str(e.data.get("with_whom") or "")
        how = _FORMATS.get(str(e.data.get("interview_format") or ""), "")
        out.append(
            Upcoming(
                source="event",
                id=e.id,
                kind="interview",
                title=e.title or "Interview",
                at=e.occurred_at.astimezone(tz),
                application_id=e.application_id,
                job=jobs.get(e.application_id, ""),
                detail=". ".join(x for x in (how, f"With {who}" if who else "") if x),
            )
        )
    taken = {(i.application_id, i.at) for i in out}
    for r in reminders:
        at = _reminder_time(r, tz)
        if at is None or not now < at <= until:
            continue
        # An interview that's also on the reminder list is one interview.
        if r.application_id is not None and (r.application_id, at) in taken:
            continue
        out.append(
            Upcoming(
                source="reminder",
                id=r.id,
                kind=r.kind,
                title=r.title,
                at=at,
                application_id=r.application_id,
                job=jobs.get(r.application_id, "") if r.application_id else "",
            )
        )
    return sorted(out, key=lambda i: i.at)


async def _jobs(
    db: AsyncSession, user_id: uuid.UUID, ids: Iterable[uuid.UUID | None]
) -> dict[uuid.UUID, str]:
    wanted = {i for i in ids if i is not None}
    if not wanted:
        return {}
    rows = await db.execute(
        select(Application.id, Application.title, Application.company).where(
            Application.user_id == user_id, Application.id.in_(wanted)
        )
    )
    return {i: f"{title} at {company}" if company else title for i, title, company in rows.all()}


def _in(left: timedelta) -> str:
    minutes = max(1, round(left.total_seconds() / 60))
    hours, minutes = divmod(minutes, 60)
    parts = [
        f"{n} {unit}{'' if n == 1 else 's'}"
        for n, unit in ((hours, "hour"), (minutes, "minute"))
        if n
    ]
    return "in " + " ".join(parts)


def _clock(at: datetime) -> str:
    return at.strftime("%I:%M %p").lstrip("0")


def build_upcoming(item: Upcoming, settings: Settings, now: datetime) -> Message:
    """What to send about one interview or reminder."""
    today = now.astimezone(item.at.tzinfo).date()
    what = "Interview" if item.kind == "interview" else "Reminder"
    lines = [f"{day_text(item.at.date(), today)} at {_clock(item.at)}: {item.title}"]
    lines += [x for x in (item.job, item.detail) if x and x not in item.title]
    path = (
        f"/tracker/applications/{item.application_id}" if item.application_id else "/tracker/agenda"
    )
    return Message(
        kind="interview",
        title=f"CareerLine: {what} {_in(item.at - now)}",
        lines=lines,
        link=link_to(settings, path),
    )
