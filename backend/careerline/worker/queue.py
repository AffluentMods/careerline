# SPDX-License-Identifier: Apache-2.0
"""Job queue on Postgres: enqueue, claim with SKIP LOCKED, retry with backoff.

A running job's ``locked_at`` is kept fresh by the worker (see runner). One that isn't belongs
to a worker that died: it goes back to the queue, or fails when it has used up its attempts.
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import and_, case, func, null, or_, select, text, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from careerline.discovery.models import JobSource, QueuedJob

STALE_AFTER = timedelta(minutes=15)
STOPPED = "The worker stopped before this was finished."
# Reading a source again after a hiccup: a minute later, then four.
FETCH_ATTEMPTS = 3


def utcnow() -> datetime:
    return datetime.now(UTC)


async def enqueue(
    db: AsyncSession,
    kind: str,
    payload: dict[str, Any] | None = None,
    *,
    user_id: uuid.UUID | None = None,
    dedupe_key: str | None = None,
    run_after: datetime | None = None,
    max_attempts: int = 3,
    rerun: bool = False,
) -> bool:
    """Add a job (or move an identical queued one earlier). Returns False only when an
    identical job is already running; with ``rerun`` it then runs once more when it's done, for
    work that has to include what changed meanwhile. Caller commits."""
    stmt = insert(QueuedJob).values(
        kind=kind,
        payload=payload or {},
        user_id=user_id,
        dedupe_key=dedupe_key,
        run_after=run_after or utcnow(),
        max_attempts=max_attempts,
    )
    if dedupe_key:
        # Same job already queued: keep one, but let the earlier start time win (a fetch
        # shouldn't wait behind a debounced rescore). A running job is left alone.
        queued = QueuedJob.status == "queued"
        stmt = stmt.on_conflict_do_update(
            index_elements=["dedupe_key"],
            index_where=text("status IN ('queued', 'running') AND dedupe_key IS NOT NULL"),
            set_={
                "run_after": case(
                    (queued, func.least(QueuedJob.run_after, stmt.excluded.run_after)),
                    else_=QueuedJob.run_after,
                ),
                "rerun_after": case(
                    (queued, null()),
                    else_=func.least(QueuedJob.rerun_after, stmt.excluded.run_after),
                ),
            },
            where=or_(queued, text("true") if rerun else text("false")),
        )
    result = await db.execute(stmt.returning(QueuedJob.status))
    return result.scalar_one_or_none() == "queued"


async def claim(
    db: AsyncSession,
    worker_id: str,
    *,
    only: str | None = None,
    without: str | None = None,
) -> QueuedJob | None:
    """Take the next ready job and mark it running. Commits. ``only`` and ``without`` pick
    jobs by the start of their kind ("notify_")."""
    wanted = [QueuedJob.status == "queued", QueuedJob.run_after <= utcnow()]
    if only:
        wanted.append(QueuedJob.kind.startswith(only, autoescape=True))
    if without:
        wanted.append(~QueuedJob.kind.startswith(without, autoescape=True))
    ready = (
        select(QueuedJob.id)
        .where(*wanted)
        .order_by(QueuedJob.run_after, QueuedJob.id)
        .limit(1)
        .with_for_update(skip_locked=True)
        .scalar_subquery()
    )
    result = await db.execute(
        update(QueuedJob)
        .where(QueuedJob.id == ready)
        .values(
            status="running",
            locked_by=worker_id[:100],
            locked_at=utcnow(),
            attempts=QueuedJob.attempts + 1,
        )
        .returning(QueuedJob)
    )
    job = result.scalar_one_or_none()
    await db.commit()
    return job


def _mine(job: QueuedJob) -> Any:
    """Still this run of the job: it wasn't given to another worker in the meantime."""
    return and_(
        QueuedJob.id == job.id,
        QueuedJob.status == "running",
        QueuedJob.locked_by == job.locked_by,
        QueuedJob.attempts == job.attempts,
    )


async def _run_again(db: AsyncSession, job: QueuedJob, rerun_after: datetime | None) -> None:
    if rerun_after is not None:
        await enqueue(
            db,
            job.kind,
            job.payload,
            user_id=job.user_id,
            dedupe_key=job.dedupe_key,
            run_after=max(rerun_after, utcnow()),
            max_attempts=job.max_attempts,
        )


async def finish(db: AsyncSession, job: QueuedJob) -> None:
    """Mark a job done, and queue it again if that was asked for while it ran. Commits."""
    result = await db.execute(
        update(QueuedJob)
        .where(_mine(job))
        .values(status="done", finished_at=utcnow(), last_error="")
        .returning(QueuedJob.rerun_after)
        .execution_options(synchronize_session=False)
    )
    row = result.one_or_none()
    if row is not None:
        await _run_again(db, job, row.rerun_after)
    await db.commit()


async def fail(db: AsyncSession, job: QueuedJob, error: str, *, retry: bool = True) -> None:
    """Retry with exponential backoff (1, 4, 16 minutes...) until max_attempts. Commits."""
    again = retry and job.attempts < job.max_attempts
    if again:
        delay = timedelta(minutes=4 ** (job.attempts - 1))
        values: dict[str, Any] = {
            "status": "queued",
            "run_after": utcnow() + delay,
            "rerun_after": None,
        }
    else:
        values = {"status": "failed", "finished_at": utcnow()}
    result = await db.execute(
        update(QueuedJob)
        .where(_mine(job))
        .values(last_error=error.replace("\x00", "")[:500], **values)
        .returning(QueuedJob.rerun_after)
        .execution_options(synchronize_session=False)
    )
    row = result.one_or_none()
    if row is not None and not again:
        await _run_again(db, job, row.rerun_after)
    await db.commit()


async def release(db: AsyncSession, job: QueuedJob) -> None:
    """Give a job back unfinished (the worker is shutting down). It doesn't use up an attempt.
    Commits."""
    await db.execute(
        update(QueuedJob)
        .where(_mine(job))
        .values(status="queued", run_after=utcnow(), attempts=QueuedJob.attempts - 1)
        .execution_options(synchronize_session=False)
    )
    await db.commit()


async def heartbeat(db: AsyncSession, job: QueuedJob) -> bool:
    """Show that a job is still being worked on. False when it's no longer ours. Commits."""
    result = await db.execute(
        update(QueuedJob)
        .where(_mine(job))
        .values(locked_at=utcnow())
        .execution_options(synchronize_session=False)
    )
    await db.commit()
    return bool(result.rowcount)  # type: ignore[attr-defined]


async def requeue_stale(db: AsyncSession) -> int:
    """Jobs stuck in 'running' (a worker crashed) go back to the queue, unless that was their
    last attempt: a job that brings the worker down must not do so forever. Returns how many
    were queued again. Commits."""
    stale = and_(QueuedJob.status == "running", QueuedJob.locked_at < utcnow() - STALE_AFTER)
    spent = await db.execute(
        update(QueuedJob)
        .where(stale, QueuedJob.attempts >= QueuedJob.max_attempts)
        .values(status="failed", finished_at=utcnow(), last_error=STOPPED)
        .returning(QueuedJob.kind, QueuedJob.payload)
        .execution_options(synchronize_session=False)
    )
    sources = [
        uuid.UUID(str(payload["source_id"]))
        for kind, payload in spent.all()
        if kind == "fetch_source" and payload.get("source_id")
    ]
    if sources:
        await db.execute(
            update(JobSource)
            .where(JobSource.id.in_(sources))
            .values(last_status="error", last_error=STOPPED, last_run_at=utcnow())
            .execution_options(synchronize_session=False)
        )
    result = await db.execute(
        update(QueuedJob)
        .where(stale)
        .values(status="queued", run_after=utcnow(), rerun_after=None)
        .execution_options(synchronize_session=False)
    )
    await db.commit()
    return int(result.rowcount or 0)  # type: ignore[attr-defined]


async def is_active(db: AsyncSession, dedupe_key: str) -> bool:
    found = await db.scalar(
        select(QueuedJob.id).where(
            QueuedJob.dedupe_key == dedupe_key, QueuedJob.status.in_(("queued", "running"))
        )
    )
    return found is not None
