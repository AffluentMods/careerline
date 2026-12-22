# SPDX-License-Identifier: Apache-2.0
"""The job queue and worker: ownership, running again, time limits, crashes, source errors,
and scoring in the background. All data is made up."""

from __future__ import annotations

import asyncio
import json
import uuid
from collections.abc import Iterator
from datetime import timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import select, update

from careerline import db as dbmod
from careerline.ai import jobs as ai_jobs
from careerline.ai.models import AiRun, JobScore
from careerline.config import Settings
from careerline.discovery.models import JobPosting, JobSource, PostingSighting, QueuedJob
from careerline.models import AuditLog
from careerline.notify.models import NotificationLog
from careerline.worker import (
    handlers,  # noqa: F401  (registers the jobs)
    queue,
    runner,
)
from careerline.worker.runner import WorkerContext, drain, run_forever, run_one, schedule_due
from tests.fake_web import GREENHOUSE, FakeWeb
from tests.test_ai_api import FakeProvider, _enable, _vault, fake_ai, fake_text  # noqa: F401
from tests.test_discovery_api import NORTHWIND_GH, D, _source, worker

GH = "boards-api.greenhouse.io/v1/boards/northwind/jobs"


@pytest.fixture(autouse=True)
def keep_handlers() -> Iterator[None]:
    before, limits = dict(runner.HANDLERS), dict(runner.TIMEOUTS)
    yield
    runner.HANDLERS.clear()
    runner.HANDLERS.update(before)
    runner.TIMEOUTS.clear()
    runner.TIMEOUTS.update(limits)


async def _add(kind: str, **kw: Any) -> None:
    async with dbmod.get_sessionmaker()() as s:
        await queue.enqueue(s, kind, {}, **kw)
        await s.commit()


async def _jobs(kind: str) -> list[QueuedJob]:
    async with dbmod.get_sessionmaker()() as s:
        return list(
            await s.scalars(
                select(QueuedJob).where(QueuedJob.kind == kind).order_by(QueuedJob.created_at)
            )
        )


async def _due_now() -> None:
    async with dbmod.get_sessionmaker()() as s:
        await s.execute(update(QueuedJob).values(run_after=queue.utcnow()))
        await s.commit()


# --- queue ---------------------------------------------------------------------------------


async def test_a_request_during_a_run_leads_to_another_run(
    user_client: httpx.AsyncClient, settings: Settings
) -> None:
    runs = 0

    @runner.handler("again")
    async def again(ctx: WorkerContext, job: QueuedJob) -> None:
        nonlocal runs
        runs += 1
        if runs == 1:
            async with ctx.sessionmaker() as s:
                assert not await queue.enqueue(s, "again", {}, dedupe_key="k", rerun=True)
                # A later request doesn't push the first one back.
                later = queue.utcnow() + timedelta(hours=1)
                await queue.enqueue(s, "again", {}, dedupe_key="k", run_after=later, rerun=True)
                await s.commit()

    await _add("again", dedupe_key="k")
    assert await drain(worker(FakeWeb(), settings)) == 2
    assert runs == 2 and [j.status for j in await _jobs("again")] == ["done", "done"]


async def test_a_job_taken_over_isnt_finished_by_its_old_worker(
    user_client: httpx.AsyncClient,
) -> None:
    await _add("noop")
    async with dbmod.get_sessionmaker()() as s:
        old = await queue.claim(s, "w1")
        assert old is not None
        s.expunge(old)
        await s.execute(update(QueuedJob).values(locked_at=queue.utcnow() - timedelta(hours=1)))
        await s.commit()
        assert await queue.requeue_stale(s) == 1
        new = await queue.claim(s, "w2")
        assert new is not None and new.attempts == 2
        assert await queue.heartbeat(s, new) and not await queue.heartbeat(s, old)
        await queue.finish(s, old)
        await queue.fail(s, old, "late")
    [row] = await _jobs("noop")
    assert row.status == "running" and row.locked_by == "w2"


async def test_a_job_that_kills_the_worker_is_given_up(
    user_client: httpx.AsyncClient, settings: Settings
) -> None:
    src = await _source(user_client, NORTHWIND_GH)
    async with dbmod.get_sessionmaker()() as s:
        for _ in range(queue.FETCH_ATTEMPTS):
            assert await queue.claim(s, "w1") is not None
            await s.execute(update(QueuedJob).values(locked_at=queue.utcnow() - timedelta(hours=1)))
            await s.commit()
            await queue.requeue_stale(s)
        assert await queue.claim(s, "w1") is None
        source = await s.get(JobSource, uuid.UUID(src["id"]))
        assert source is not None and source.last_status == "error"
        assert "stopped" in source.last_error
    [row] = await _jobs("fetch_source")
    assert row.status == "failed"


# --- worker --------------------------------------------------------------------------------


async def test_a_stuck_job_is_stopped(user_client: httpx.AsyncClient, settings: Settings) -> None:
    stopped = False

    @runner.handler("stuck", timeout=0.05)
    async def stuck(ctx: WorkerContext, job: QueuedJob) -> None:
        nonlocal stopped
        try:
            await asyncio.sleep(30)
        finally:
            stopped = True

    await _add("stuck")
    assert await run_one(worker(FakeWeb(), settings))
    [row] = await _jobs("stuck")
    assert stopped and row.status == "queued" and "too long" in row.last_error


async def test_a_long_job_shows_its_alive(
    user_client: httpx.AsyncClient, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(runner, "HEARTBEAT_EVERY", 0.02)
    locks: list[Any] = []

    @runner.handler("slow")
    async def slow(ctx: WorkerContext, job: QueuedJob) -> None:
        for _ in range(2):
            locks.append((await _jobs("slow"))[0].locked_at)
            await asyncio.sleep(0.3)

    await _add("slow")
    await run_one(worker(FakeWeb(), settings))
    assert locks[1] > locks[0]
    assert (await _jobs("slow"))[0].status == "done"


async def test_a_lost_job_is_dropped(
    user_client: httpx.AsyncClient, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(runner, "HEARTBEAT_EVERY", 0.02)

    @runner.handler("lost")
    async def lost(ctx: WorkerContext, job: QueuedJob) -> None:
        async with ctx.sessionmaker() as s:
            await s.execute(update(QueuedJob).values(locked_by="someone else"))
            await s.commit()
        await asyncio.sleep(30)

    await _add("lost")
    async with asyncio.timeout(10):
        assert await run_one(worker(FakeWeb(), settings))
    [row] = await _jobs("lost")
    assert row.status == "running" and row.locked_by == "someone else"


async def test_alerts_dont_wait_for_long_jobs_and_shutdown_gives_jobs_back(
    user_client: httpx.AsyncClient, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(runner, "STOP_GRACE", 0.1)
    monkeypatch.setattr(runner, "IDLE_SLEEP", 0.05)
    stop, busy = asyncio.Event(), asyncio.Event()

    @runner.handler("long")
    async def long(ctx: WorkerContext, job: QueuedJob) -> None:
        busy.set()
        await asyncio.sleep(30)

    @runner.handler("notify_now")
    async def notify_now(ctx: WorkerContext, job: QueuedJob) -> None:
        await busy.wait()
        stop.set()

    await _add("long")
    await _add("notify_now")
    async with asyncio.timeout(15):
        await run_forever(worker(FakeWeb(), settings), stop)
    [row] = await _jobs("long")
    assert (await _jobs("notify_now"))[0].status == "done"
    assert row.status == "queued" and row.attempts == 0


async def test_one_broken_schedule_hook_doesnt_stop_the_rest(
    user_client: httpx.AsyncClient, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def broken(ctx: WorkerContext, db: Any) -> int:
        raise RuntimeError("no")

    async def fine(ctx: WorkerContext, db: Any) -> int:
        await queue.enqueue(db, "fine", {})
        return 1

    monkeypatch.setattr(runner, "SCHEDULE_HOOKS", [broken, fine])
    await schedule_due(worker(FakeWeb(), settings))
    assert len(await _jobs("fine")) == 1


async def test_maintenance_clears_old_logs(
    user_client: httpx.AsyncClient, settings: Settings
) -> None:
    await _source(user_client, NORTHWIND_GH)
    async with dbmod.get_sessionmaker()() as s:
        uid = await s.scalar(select(JobSource.user_id))
        for days in (1, 400):
            s.add(
                NotificationLog(
                    user_id=uid, kind="test", channel="ntfy", ok=True, title=str(days),
                    created_at=queue.utcnow() - timedelta(days=days),
                )
            )  # fmt: skip
        for days in (1, 700, 800):
            s.add(
                AuditLog(
                    user_id=uid,
                    event=f"age-{days}",
                    created_at=queue.utcnow() - timedelta(days=days),
                )
            )
        await queue.enqueue(s, "maintenance", {})
        await s.commit()
    await drain(worker(FakeWeb(), settings))
    async with dbmod.get_sessionmaker()() as s:
        assert list(await s.scalars(select(NotificationLog.title))) == ["1"]
        kept = await s.scalars(select(AuditLog.event).where(AuditLog.event.like("age-%")))
        assert set(kept) == {"age-1", "age-700"}


# --- sources -------------------------------------------------------------------------------


async def _state(c: httpx.AsyncClient) -> Any:
    return (await c.get(f"{D}/sources")).json()[0]


async def test_a_passing_problem_is_tried_again(
    user_client: httpx.AsyncClient, settings: Settings
) -> None:
    c = user_client
    web = FakeWeb({GH: (503, "", {})})
    await _source(c, NORTHWIND_GH)
    ctx = worker(web, settings)
    for n in range(1, queue.FETCH_ATTEMPTS + 1):
        await run_one(ctx)
        source = await _state(c)
        assert source["last_status"] == "error" and source["last_error"]
        assert len(web.requests) == n
        await _due_now()
    [row] = await _jobs("fetch_source")
    assert row.status == "failed"
    async with dbmod.get_sessionmaker()() as s:
        due = await s.scalar(select(JobSource.next_run_at))
        assert due is not None and due < queue.utcnow() + timedelta(hours=2)
    # Back up again: the error goes away.
    web.routes[GH] = (200, GREENHOUSE, {})
    await c.post(f"{D}/sources/{source['id']}/run")
    await drain(ctx)
    source = await _state(c)
    assert source["last_status"] == "ok" and source["last_error"] == ""


async def test_an_unexpected_error_shows_on_the_source(
    user_client: httpx.AsyncClient, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def broken(*args: Any) -> Any:
        raise KeyError("sk-secret-detail")

    monkeypatch.setattr(runner, "run_adapter", broken)
    await _source(user_client, NORTHWIND_GH)
    await run_one(worker(FakeWeb(), settings))
    source = await _state(user_client)
    assert source["last_status"] == "error" and "went wrong" in source["last_error"]
    assert "secret" not in source["last_error"]


async def test_a_refusal_isnt_tried_again(
    user_client: httpx.AsyncClient, settings: Settings
) -> None:
    await _source(user_client, NORTHWIND_GH)
    await run_one(worker(FakeWeb({GH: (403, "", {})}), settings))
    [row] = await _jobs("fetch_source")
    assert row.status == "failed" and row.attempts == 1
    assert (await _state(user_client))["last_status"] == "error"


async def test_results_for_an_old_search_are_dropped(
    user_client: httpx.AsyncClient, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    real, calls = runner.run_adapter, 0

    async def edited_meanwhile(*args: Any) -> Any:
        nonlocal calls
        calls += 1
        if calls == 1:
            async with dbmod.get_sessionmaker()() as s:
                config = {**NORTHWIND_GH["config"], "company": "Contoso"}  # type: ignore[dict-item]
                await s.execute(update(JobSource).values(config=config))
                await s.commit()
        return await real(*args)

    monkeypatch.setattr(runner, "run_adapter", edited_meanwhile)
    await _source(user_client, NORTHWIND_GH)
    await drain(worker(FakeWeb(), settings))
    async with dbmod.get_sessionmaker()() as s:
        assert set(await s.scalars(select(JobPosting.company))) == {"Contoso"}
    assert calls == 2


# --- background scoring ----------------------------------------------------------------------


async def _many(n: int, age: timedelta = timedelta(0)) -> uuid.UUID:
    async with dbmod.get_sessionmaker()() as s:
        source = await s.scalar(select(JobSource))
        assert source is not None
        uid = source.user_id
        for i in range(n):
            p = JobPosting(
                id=uuid.uuid4(), user_id=uid, fingerprint=f"fp{i}", title=f"Role {i}",
                company="Contoso", description="Requirements:\n- Python\n- Splunk\n- Bash",
                status="new", first_seen_at=queue.utcnow() - age, last_seen_at=queue.utcnow(),
            )  # fmt: skip
            s.add(p)
        await s.commit()
    return uid


async def _scores(*where: Any) -> list[JobScore]:
    async with dbmod.get_sessionmaker()() as s:
        return list(await s.scalars(select(JobScore).where(*where)))


async def test_more_than_one_run_of_postings_all_get_scored(
    user_client: httpx.AsyncClient, settings: Settings
) -> None:
    await _source(user_client, NORTHWIND_GH)
    await _many(430)
    await drain(worker(FakeWeb(), settings))
    assert len(await _scores()) == 432


async def test_one_unscorable_posting_doesnt_stop_the_rest(
    user_client: httpx.AsyncClient, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    real = ai_jobs.score_posting

    async def picky(db: Any, uid: Any, posting: JobPosting, **kw: Any) -> Any:
        if posting.title == "Role 1":
            raise RuntimeError("no")
        return await real(db, uid, posting, **kw)

    monkeypatch.setattr(ai_jobs, "score_posting", picky)
    await _source(user_client, NORTHWIND_GH)
    await _many(3)
    await drain(worker(FakeWeb(), settings))
    assert len(await _scores()) == 4
    assert [j.status for j in await _jobs("score_postings")] == ["done"]


async def test_ai_catches_up_on_what_was_over_the_limit(
    user_client: httpx.AsyncClient,
    settings: Settings,
    fake_ai: FakeProvider,  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(ai_jobs, "AI_SCORES_PER_RUN", 2)
    monkeypatch.setattr(ai_jobs, "AI_SCORES_PER_DAY", 5)
    c = user_client
    await _vault(c)
    await _enable(c)
    await _source(c, {**NORTHWIND_GH, "config": {"board": "nothing"}})
    async with dbmod.get_sessionmaker()() as s:
        await s.execute(update(QueuedJob).values(status="done"))
        await s.commit()
    uid = await _many(7)
    reply = json.dumps(
        {"score": 60, "summary": "Fine.", "matched": [], "gaps": [], "red_flags": []}
    )
    fake_ai.script = [fake_text(reply) for _ in range(20)]
    await _add("score_postings", user_id=uid, dedupe_key=f"score:{uid}")
    ctx = worker(FakeWeb(), settings)
    done = []
    for _ in range(5):
        await _due_now()
        await run_one(ctx)
        done.append(len(await _scores(JobScore.method == "ai")))
    # Everything has a score at once; the AI ones follow, up to the day's limit.
    assert len(await _scores()) == 7 and done == [2, 4, 5, 5, 5]
    async with dbmod.get_sessionmaker()() as s:
        assert len(list(await s.scalars(select(AiRun)))) == 5


async def test_ai_leaves_old_postings_alone(
    user_client: httpx.AsyncClient,
    settings: Settings,
    fake_ai: FakeProvider,  # noqa: F811
) -> None:
    c = user_client
    await _vault(c)
    await _enable(c)
    await _source(c, {**NORTHWIND_GH, "config": {"board": "nothing"}})
    uid = await _many(2, age=timedelta(days=30))
    await _add("score_postings", user_id=uid, dedupe_key=f"score:{uid}")
    await _due_now()
    await drain(worker(FakeWeb(), settings))
    assert {s.method for s in await _scores()} == {"rules"} and fake_ai.calls == []


async def test_workday_pages_without_details_are_known_for_a_while(
    user_client: httpx.AsyncClient,
) -> None:
    await _source(user_client, NORTHWIND_GH)
    now = queue.utcnow()
    ages = {"new": timedelta(hours=1), "due": timedelta(days=1), "old": timedelta(days=9)}
    async with dbmod.get_sessionmaker()() as s:
        source = await s.scalar(select(JobSource))
        assert source is not None
        for key, age in ages.items():
            for text in ("", "Full text."):
                p = JobPosting(
                    id=uuid.uuid4(), user_id=source.user_id, fingerprint=key + text, title=key,
                    description=text, status="new", first_seen_at=now - age, last_seen_at=now,
                )  # fmt: skip
                s.add(p)
                await s.flush()
                s.add(
                    PostingSighting(
                        user_id=source.user_id, posting_id=p.id, source_id=source.id,
                        source_label="x", external_id=f"{key}{'+' if text else ''}", url="",
                        seen_at=now,
                    )
                )  # fmt: skip
        await s.flush()
        source.kind = "workday"
        known, again = await runner._known_ids(s, source, now)
        assert again == {"due"} and known == {"new", "old", "new+", "due+", "old+"}
        source.kind = "smartrecruiters"
        known, again = await runner._known_ids(s, source, now)
        assert again == set() and known == {"new+", "due+", "old+"}
