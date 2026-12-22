# SPDX-License-Identifier: Apache-2.0
"""Worker side of notifications: when to send the digest and match alerts, and sending them."""

from __future__ import annotations

import uuid
from datetime import date, datetime, timedelta

from sqlalchemy import and_, exists, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql.elements import ColumnElement

from careerline.ai.jobs import allow_private_for
from careerline.ai.models import JobScore
from careerline.discovery.models import JobPosting, QueuedJob
from careerline.net import SafeFetcher
from careerline.notify import service
from careerline.notify.models import NotificationSettings
from careerline.notify.upcoming import build_upcoming, upcoming
from careerline.worker import queue
from careerline.worker.runner import SCHEDULE_HOOKS, PermanentError, WorkerContext, handler

# Send the digest at the chosen hour, or within this many hours after (worker downtime).
DIGEST_WINDOW_HOURS = 3
# The next digest starts a little before this one went out, so a posting saved while the
# digest was being built isn't missed (at worst it's listed twice).
DIGEST_OVERLAP = timedelta(minutes=5)


def due_day(local: datetime, hour: int, window: int) -> date | None:
    """The day whose send time ``local`` falls in, or None. A 23:00 digest sent late at
    00:30 still belongs to the day before."""
    hours_in = (local.hour - hour) % 24
    if hours_in >= window:
        return None
    return (local - timedelta(hours=hours_in)).date()


async def _fetcher(ctx: WorkerContext, db: AsyncSession, user_id: uuid.UUID) -> SafeFetcher:
    fetcher = ctx.fetcher_factory()
    fetcher.allow_private = await allow_private_for(
        db, user_id, ctx.settings.outbound_allow_private
    )
    return fetcher


async def schedule_notifications(ctx: WorkerContext, db: AsyncSession) -> int:
    if ctx.settings.demo_mode:
        return 0
    queued = 0
    now = queue.utcnow()
    rows = await db.scalars(
        select(NotificationSettings).where(
            or_(
                NotificationSettings.digest_enabled,
                NotificationSettings.matches_enabled,
                and_(NotificationSettings.interviews_enabled, _has_channel()),
            )
        )
    )
    for row in rows:
        local = service.local_now(row, now)
        day = due_day(local, row.digest_hour, DIGEST_WINDOW_HOURS)
        if row.digest_enabled and day is not None and row.last_digest_on != day:
            # Mark first: at most one digest a day, even if sending keeps failing.
            row.last_digest_on = day
            await queue.enqueue(
                db,
                "notify_digest",
                {"date": day.isoformat()},
                user_id=row.user_id,
                dedupe_key=f"digest:{row.user_id}",
            )
            queued += 1
        if row.matches_enabled and await db.scalar(
            select(
                exists().where(
                    service.unsent_match(row, now),
                    JobScore.user_id == JobPosting.user_id,
                    JobScore.posting_id == JobPosting.id,
                )
            )
        ):
            await queue.enqueue(
                db, "notify_matches", {}, user_id=row.user_id, dedupe_key=f"matches:{row.user_id}"
            )
            queued += 1
        if row.interviews_enabled and (
            row.email_enabled or row.ntfy_enabled or row.webhook_enabled
        ):
            queued += await _schedule_interviews(db, row, now)
    return queued


def _has_channel() -> ColumnElement[bool]:
    return or_(
        NotificationSettings.email_enabled,
        NotificationSettings.ntfy_enabled,
        NotificationSettings.webhook_enabled,
    )


async def _schedule_interviews(db: AsyncSession, row: NotificationSettings, now: datetime) -> int:
    lead = timedelta(minutes=row.interview_lead_minutes)
    queued = 0
    for item in await upcoming(db, row, now, lead):
        # One alert per item and time, whatever became of it.
        if await db.scalar(
            select(
                exists().where(
                    QueuedJob.user_id == row.user_id,
                    QueuedJob.kind == "notify_interview",
                    QueuedJob.dedupe_key == item.key,
                )
            )
        ):
            continue
        await queue.enqueue(
            db, "notify_interview", {"key": item.key}, user_id=row.user_id, dedupe_key=item.key
        )
        queued += 1
    return queued


SCHEDULE_HOOKS.append(schedule_notifications)


@handler("notify_digest")
async def notify_digest(ctx: WorkerContext, job: QueuedJob) -> None:
    if job.user_id is None:
        raise PermanentError("digest without a user")
    async with ctx.sessionmaker() as db:
        row = await db.get(NotificationSettings, job.user_id)
        if row is None or not row.digest_enabled:
            return
        today = date.fromisoformat(str(job.payload.get("date")))
        now = queue.utcnow()
        msg = await service.build_digest(
            db, row, today, ctx.settings, now, since=service.digest_since(row, now)
        )
        if msg is None:
            row.last_digest_at = now - DIGEST_OVERLAP
            await db.commit()
            return
        fetcher = await _fetcher(ctx, db, job.user_id)
        results = await service.deliver(db, row, ctx.cipher, ctx.settings, fetcher, msg)
        if not results or any(err is None for err in results.values()):
            # Delivered somewhere: next time, start from here. If every channel failed, the
            # retry (and tomorrow's digest) still covers the same stretch.
            row.last_digest_at = now - DIGEST_OVERLAP
        await db.commit()
    if results and all(err is not None for err in results.values()):
        raise RuntimeError("every channel failed: " + "; ".join(str(e) for e in results.values()))


@handler("notify_interview")
async def notify_interview(ctx: WorkerContext, job: QueuedJob) -> None:
    if job.user_id is None:
        raise PermanentError("interview alert without a user")
    async with ctx.sessionmaker() as db:
        row = await db.get(NotificationSettings, job.user_id)
        if row is None or not row.interviews_enabled:
            return
        now = queue.utcnow()
        # Looked up again: it may have moved, been done, or already started.
        items = await upcoming(db, row, now, timedelta(minutes=row.interview_lead_minutes))
        item = next((i for i in items if i.key == job.payload.get("key")), None)
        if item is None:
            return
        fetcher = await _fetcher(ctx, db, job.user_id)
        msg = build_upcoming(item, ctx.settings, now)
        results = await service.deliver(db, row, ctx.cipher, ctx.settings, fetcher, msg)
        await db.commit()
    if results and all(err is not None for err in results.values()):
        raise RuntimeError("every channel failed: " + "; ".join(str(e) for e in results.values()))


@handler("notify_matches")
async def notify_matches(ctx: WorkerContext, job: QueuedJob) -> None:
    if job.user_id is None:
        raise PermanentError("match alert without a user")
    async with ctx.sessionmaker() as db:
        row = await db.get(NotificationSettings, job.user_id)
        if row is None or not row.matches_enabled:
            return
        now = queue.utcnow()
        msg, considered = await service.build_matches(db, row, ctx.settings, now)
        if considered:
            await db.execute(
                update(JobPosting)
                .where(
                    JobPosting.user_id == job.user_id,
                    JobPosting.id.in_([p.id for p in considered]),
                )
                .values(notified_at=now)
            )
        results: dict[str, str | None] = {}
        if msg is not None:
            fetcher = await _fetcher(ctx, db, job.user_id)
            results = await service.deliver(db, row, ctx.cipher, ctx.settings, fetcher, msg)
        await db.commit()
    # Postings stay marked even if delivery failed: an alert is only useful while it's new.
    if results and all(err is not None for err in results.values()):
        raise PermanentError("every channel failed")
