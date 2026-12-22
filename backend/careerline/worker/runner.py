# SPDX-License-Identifier: Apache-2.0
"""The worker: schedules due work, and claims and runs jobs."""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import os
import socket
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import datetime, timedelta

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from careerline.config import Settings
from careerline.discovery import workday
from careerline.discovery.adapters import SourceError, run_adapter
from careerline.discovery.models import JobPosting, JobSource, PostingSighting, QueuedJob
from careerline.discovery.service import prune_old_postings, refresh_filters, store_postings
from careerline.net import SafeFetcher
from careerline.security import contexts
from careerline.security.crypto import FieldCipher
from careerline.worker import queue

log = logging.getLogger("careerline.worker")

SCHEDULE_EVERY = timedelta(seconds=30)
IDLE_SLEEP = 2.0
HEARTBEAT_EVERY = 60.0
STOP_GRACE = 7.0  # Docker allows 10 seconds
NOTIFY = "notify_"

FETCH_TIMEOUT = 780.0  # a slow Workday site takes minutes
# When a source's site was down through every retry.
RETRY_SOURCE_AFTER = timedelta(hours=1)
# A Workday job page without its details is opened again between these ages.
RETRY_DETAILS_AFTER = timedelta(hours=6)
RETRY_DETAILS_UNTIL = timedelta(days=4)
KEEP_NOTIFICATION_LOG = timedelta(days=180)
KEEP_AI_RUNS = timedelta(days=400)  # over a year of cost history
KEEP_AUDIT_LOG = timedelta(days=730)


@dataclass
class WorkerContext:
    sessionmaker: async_sessionmaker[AsyncSession]
    settings: Settings
    cipher: FieldCipher
    fetcher_factory: Callable[[], SafeFetcher]
    worker_id: str = field(default_factory=lambda: f"{socket.gethostname()}:{os.getpid()}")


Handler = Callable[[WorkerContext, QueuedJob], Awaitable[None]]
HANDLERS: dict[str, Handler] = {}

# How long a job may run before it's stopped, so one that hangs can't hold up the rest.
DEFAULT_TIMEOUT = 600.0
TIMEOUTS: dict[str, float] = {"backup": 3 * 3600.0}


def handler(kind: str, *, timeout: float | None = None) -> Callable[[Handler], Handler]:
    def register(fn: Handler) -> Handler:
        HANDLERS[kind] = fn
        if timeout is not None:
            TIMEOUTS[kind] = timeout
        return fn

    return register


class PermanentError(Exception):
    """Fail the job without retrying (the user has to fix something first)."""


# --- scheduling ----------------------------------------------------------------------------


async def schedule_due(ctx: WorkerContext) -> int:
    """Queue fetches for due sources and the daily jobs. Returns how many were queued."""
    queued = 0
    now = queue.utcnow()
    async with ctx.sessionmaker() as db:
        due = await db.scalars(
            select(JobSource)
            .where(JobSource.enabled.is_(True), JobSource.next_run_at <= now)
            .limit(200)
        )
        for source in due:
            source.next_run_at = now + timedelta(hours=source.interval_hours)
            if await queue.enqueue(
                db,
                "fetch_source",
                {"source_id": str(source.id)},
                user_id=source.user_id,
                dedupe_key=f"fetch:{source.id}",
                max_attempts=queue.FETCH_ATTEMPTS,
            ):
                queued += 1
        recent_maintenance = await db.scalar(
            select(QueuedJob.id).where(
                QueuedJob.kind == "maintenance", QueuedJob.created_at > now - timedelta(hours=24)
            )
        )
        if recent_maintenance is None:
            await queue.enqueue(db, "maintenance", {}, dedupe_key="maintenance")
            queued += 1
        await db.commit()
    for hook in SCHEDULE_HOOKS:
        # Each on its own: a problem in one feature must not stop the others' reminders.
        try:
            async with ctx.sessionmaker() as db:
                queued += await hook(ctx, db)
                await db.commit()
        except Exception:
            log.exception("schedule hook %s failed", getattr(hook, "__name__", hook))
    return queued


ScheduleHook = Callable[[WorkerContext, AsyncSession], Awaitable[int]]
SCHEDULE_HOOKS: list[ScheduleHook] = []


# --- handlers ------------------------------------------------------------------------------


def _secret(ctx: WorkerContext, source: JobSource) -> dict[str, object]:
    if not source.secret_enc:
        return {}
    try:
        data: dict[str, object] = json.loads(
            ctx.cipher.decrypt(source.secret_enc, contexts.source_secret(source.user_id, source.id))
        )
    except Exception:
        raise SourceError(
            "The saved sign-in can't be read. Enter it again in the source."
        ) from None
    return data


async def _known_ids(
    db: AsyncSession, source: JobSource, now: datetime
) -> tuple[frozenset[str], frozenset[str]]:
    """(jobs whose details are already read, jobs to try once more), for the sources that open
    a page per job."""
    if source.kind not in ("workday", "smartrecruiters"):
        return frozenset(), frozenset()
    rows = await db.execute(
        select(PostingSighting.external_id, JobPosting.description != "", JobPosting.first_seen_at)
        .join(
            JobPosting,
            (JobPosting.user_id == PostingSighting.user_id)
            & (JobPosting.id == PostingSighting.posting_id),
        )
        .where(PostingSighting.user_id == source.user_id, PostingSighting.source_id == source.id)
    )
    known: set[str] = set()
    again: set[str] = set()
    for external_id, has_text, first_seen in rows.all():
        if has_text:
            known.add(external_id)
        elif source.kind == "workday":
            # Workday pages sometimes lack their details for a few hours. Be patient, not pushy.
            due = RETRY_DETAILS_AFTER <= now - first_seen <= RETRY_DETAILS_UNTIL
            (again if due else known).add(external_id)
    return frozenset(known), frozenset(again)


@handler("fetch_source", timeout=FETCH_TIMEOUT + 60)
async def fetch_source(ctx: WorkerContext, job: QueuedJob) -> None:
    source_id = uuid.UUID(str(job.payload["source_id"]))
    started = queue.utcnow()
    try:
        async with asyncio.timeout(FETCH_TIMEOUT):
            await _fetch(ctx, job, source_id, started)
        return
    except SourceError as exc:
        error, again = str(exc), exc.retryable
    except TimeoutError:
        error, again = "Reading this source took too long and was stopped.", True
    except Exception:
        log.exception("source %s failed", source_id)
        error, again = "Something went wrong reading this source. The server's log says what.", True
    again = again and job.attempts < job.max_attempts
    async with ctx.sessionmaker() as db:
        source = await db.scalar(
            select(JobSource).where(JobSource.id == source_id, JobSource.user_id == job.user_id)
        )
        if source is not None:
            source.last_run_at = started
            source.last_status, source.last_error = "error", error[:300]
            if not again and source.enabled and job.attempts >= job.max_attempts:
                # Out of retries for a passing problem: look again soon, not in half a day.
                soon = queue.utcnow() + RETRY_SOURCE_AFTER
                source.next_run_at = min(source.next_run_at or soon, soon)
            await db.commit()
    if again:
        raise RuntimeError(error)
    raise PermanentError(error)


async def _fetch(
    ctx: WorkerContext, job: QueuedJob, source_id: uuid.UUID, started: datetime
) -> None:
    async with ctx.sessionmaker() as db:
        source = await db.scalar(
            select(JobSource).where(JobSource.id == source_id, JobSource.user_id == job.user_id)
        )
        if source is None or not source.enabled:
            return
        kind, config, secret = source.kind, dict(source.config), _secret(ctx, source)
        known, again = await _known_ids(db, source, started)
    tokens = workday.KNOWN_IDS.set(known), workday.RETRY_IDS.set(again)
    try:
        postings = await run_adapter(ctx.fetcher_factory(), kind, config, secret)
    finally:
        workday.KNOWN_IDS.reset(tokens[0])
        workday.RETRY_IDS.reset(tokens[1])
    async with ctx.sessionmaker() as db:
        source = await db.scalar(
            select(JobSource).where(JobSource.id == source_id, JobSource.user_id == job.user_id)
        )
        if source is None:
            return
        if source.config != config:
            # The user changed the search while it ran: these results answer the old one.
            await queue.enqueue(
                db,
                "fetch_source",
                job.payload,
                user_id=source.user_id,
                dedupe_key=job.dedupe_key,
                max_attempts=job.max_attempts,
                rerun=True,
            )
            await db.commit()
            return
        stored = await store_postings(db, source.user_id, source, postings)
        source.last_run_at = started
        # A successful run can still carry a note, like alert emails that were skipped.
        source.last_status, source.last_error = "ok", postings.note[:300]
        source.last_found, source.last_new = stored.found, len(stored.new_ids)
        if stored.new_ids or stored.changed_ids:
            await queue.enqueue(
                db,
                "score_postings",
                {},
                user_id=source.user_id,
                dedupe_key=f"score:{source.user_id}",
                rerun=True,
            )
        await db.commit()
        # Now, so the next page load doesn't have to.
        await refresh_filters(db, source.user_id)
        log.info(
            "source %s: %d found, %d new, %d changed, %d closed",
            source.id,
            stored.found,
            len(stored.new_ids),
            len(stored.changed_ids),
            len(stored.closed_ids),
        )


@handler("maintenance")
async def maintenance(ctx: WorkerContext, job: QueuedJob) -> None:
    from sqlalchemy import delete

    from careerline.ai.models import AiRun
    from careerline.models import AuditLog, RateLimitHit
    from careerline.notify.models import NotificationLog

    async with ctx.sessionmaker() as db:
        pruned = await prune_old_postings(db)
        await db.execute(
            delete(QueuedJob).where(
                QueuedJob.status.in_(("done", "failed")),
                QueuedJob.finished_at < queue.utcnow() - timedelta(days=14),
            )
        )
        await db.execute(
            delete(RateLimitHit).where(RateLimitHit.created_at < queue.utcnow() - timedelta(days=2))
        )
        await db.execute(
            delete(NotificationLog).where(
                NotificationLog.created_at < queue.utcnow() - KEEP_NOTIFICATION_LOG
            )
        )
        await db.execute(delete(AiRun).where(AiRun.created_at < queue.utcnow() - KEEP_AI_RUNS))
        await db.execute(
            delete(AuditLog).where(AuditLog.created_at < queue.utcnow() - KEEP_AUDIT_LOG)
        )
        await db.commit()
    log.info("maintenance: pruned %d old postings", pruned)


# --- loop ------------------------------------------------------------------------------------


class _Lost(Exception):
    """Another worker has the job now."""


async def _keep_alive(ctx: WorkerContext, job: QueuedJob) -> None:
    """Returns when the job is no longer ours."""
    while True:
        await asyncio.sleep(HEARTBEAT_EVERY)
        try:
            async with ctx.sessionmaker() as db:
                if not await queue.heartbeat(db, job):
                    return
        except Exception:
            log.exception("heartbeat for job %s failed", job.id)  # tried again in a minute


async def _work(ctx: WorkerContext, job: QueuedJob, fn: Handler) -> None:
    """Run a job's handler within its time limit, for as long as the job is ours."""

    async def call() -> None:
        await fn(ctx, job)

    work = asyncio.create_task(call())
    alive = asyncio.create_task(_keep_alive(ctx, job))
    try:
        async with asyncio.timeout(TIMEOUTS.get(job.kind, DEFAULT_TIMEOUT)):
            await asyncio.wait({work, alive}, return_when=asyncio.FIRST_COMPLETED)
        if not work.done():
            raise _Lost
        await work
    finally:
        for task in (work, alive):
            if not task.done():
                task.cancel()
        await asyncio.gather(work, alive, return_exceptions=True)


async def run_one(
    ctx: WorkerContext, *, only: str | None = None, without: str | None = None
) -> bool:
    """Claim and run one job. Returns False when the queue is empty."""
    async with ctx.sessionmaker() as db:
        job = await queue.claim(db, ctx.worker_id, only=only, without=without)
    if job is None:
        return False
    fn = HANDLERS.get(job.kind)
    error, retry = "", True
    if fn is None:
        error, retry = f"unknown job kind {job.kind!r}", False
    else:
        try:
            await _work(ctx, job, fn)
        except asyncio.CancelledError:
            async with ctx.sessionmaker() as db:
                await asyncio.shield(queue.release(db, job))
            raise
        except _Lost:
            log.warning("job %s (%s) was taken over by another worker", job.id, job.kind)
            return True
        except PermanentError as exc:
            error, retry = str(exc) or "failed", False
        except TimeoutError:
            log.error("job %s (%s) took too long and was stopped", job.id, job.kind)
            error = "It took too long and was stopped."
        except Exception as exc:
            log.exception("job %s (%s) failed", job.id, job.kind)
            error = f"{type(exc).__name__}: {exc}"
    async with ctx.sessionmaker() as db:
        if error:
            await queue.fail(db, job, error, retry=retry)
        else:
            await queue.finish(db, job)
    return True


async def drain(ctx: WorkerContext, limit: int = 1000) -> int:
    """Run jobs until the queue is empty (used by tests and the 'run now' path)."""
    count = 0
    while count < limit and await run_one(ctx):
        count += 1
    return count


async def _every(stop: asyncio.Event, seconds: float) -> None:
    with contextlib.suppress(TimeoutError):
        await asyncio.wait_for(stop.wait(), timeout=seconds)


async def _schedule_loop(ctx: WorkerContext, stop: asyncio.Event) -> None:
    while not stop.is_set():
        try:
            async with ctx.sessionmaker() as db:
                await queue.requeue_stale(db)
            await schedule_due(ctx)
        except Exception:
            log.exception("scheduling failed")
        await _every(stop, SCHEDULE_EVERY.total_seconds())


async def _job_loop(ctx: WorkerContext, stop: asyncio.Event, **pick: str) -> None:
    while not stop.is_set():
        try:
            worked = await run_one(ctx, **pick)
        except Exception:
            log.exception("worker loop error")
            worked = False
        if not worked:
            await _every(stop, IDLE_SLEEP)


async def run_forever(ctx: WorkerContext, stop: asyncio.Event) -> None:
    """Schedule and run jobs until ``stop``. Notifications have their own lane, so a long
    fetch or backup never makes an interview reminder late."""
    loops = [
        asyncio.create_task(_schedule_loop(ctx, stop)),
        asyncio.create_task(_job_loop(ctx, stop, only=NOTIFY)),
        asyncio.create_task(_job_loop(ctx, stop, without=NOTIFY)),
    ]
    try:
        await stop.wait()
        # Let short jobs finish; longer ones go back to the queue for the next start.
        await asyncio.wait(loops, timeout=STOP_GRACE)
    finally:
        for loop in loops:
            loop.cancel()
        await asyncio.gather(*loops, return_exceptions=True)
