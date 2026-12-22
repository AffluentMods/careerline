# SPDX-License-Identifier: Apache-2.0
"""Background scoring: new postings get scored, stale keyword scores get refreshed."""

from __future__ import annotations

import logging
import time
import uuid
from datetime import date, timedelta

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from careerline.ai.facts import load_facts
from careerline.ai.models import AiRun
from careerline.ai.providers import AiError
from careerline.ai.scoring import ai_unavailable, postings_to_score, score_posting
from careerline.ai.service import AiClient, client_for, get_settings, is_configured
from careerline.discovery.employers import refresh_adjustments
from careerline.discovery.models import JobFilters, JobPosting, QueuedJob
from careerline.discovery.service import evaluate, is_expired
from careerline.localtime import user_today
from careerline.models import User
from careerline.worker import queue
from careerline.worker.runner import WorkerContext, handler

log = logging.getLogger("careerline.ai")

AI_SCORES_PER_RUN = 50
# Scores the AI does by itself in a day, for postings seen in the last week. The rest keep
# their keyword score; the user can still ask for an AI score on any of them.
AI_SCORES_PER_DAY = 200
AI_MAX_AGE = timedelta(days=7)
# Long enough for the AI rate limit (60 calls in 10 minutes) to clear.
AI_PAUSE = timedelta(minutes=11)
RUN_SECONDS = 1800
RESCORE_DELAY = timedelta(seconds=20)


async def queue_rescore(
    db: AsyncSession, user_id: uuid.UUID, *, delay: timedelta = RESCORE_DELAY
) -> None:
    """Debounced: vault edits in quick succession lead to one scoring run. An edit during a
    run leads to another one after it. Caller commits."""
    await queue.enqueue(
        db,
        "score_postings",
        {},
        user_id=user_id,
        dedupe_key=f"score:{user_id}",
        run_after=queue.utcnow() + delay,
        rerun=True,
    )


async def allow_private_for(db: AsyncSession, user_id: uuid.UUID, instance_allows: bool) -> bool:
    """Private AI endpoints (a LAN Ollama) are allowed for the instance owner, or when the
    instance allows private outbound targets for everyone."""
    if instance_allows:
        return True
    user = await db.get(User, user_id)
    return bool(user and user.is_owner)


async def _auto_client(
    ctx: WorkerContext, db: AsyncSession, user_id: uuid.UUID
) -> tuple[AiClient | None, int]:
    """The AI for scoring new postings by itself, and how many it may still do today."""
    settings = await get_settings(db, user_id)
    if settings is None or not is_configured(settings) or not settings.auto_score:
        return None, 0
    done = await db.scalar(
        select(func.count())
        .select_from(AiRun)
        .where(
            AiRun.user_id == user_id,
            AiRun.feature == "score",
            AiRun.created_at > queue.utcnow() - timedelta(days=1),
        )
    )
    left = AI_SCORES_PER_DAY - int(done or 0)
    if left <= 0:
        return None, 0
    private = await allow_private_for(db, user_id, ctx.settings.outbound_allow_private)
    try:
        return await client_for(db, user_id, ctx.cipher, allow_private=private), left
    except AiError as exc:
        log.info("AI scoring unavailable for %s: %s", user_id, exc.code)
        return None, 0


def _worth_ai(p: JobPosting, filters: JobFilters | None, today: date) -> bool:
    """AI only for recent, open postings that pass the hard filters."""
    return (
        p.first_seen_at > queue.utcnow() - AI_MAX_AGE
        and not is_expired(p, today)
        and evaluate(p, filters).passed
    )


@handler("score_postings", timeout=RUN_SECONDS + 600)
async def score_postings(ctx: WorkerContext, job: QueuedJob) -> None:
    user_id = job.user_id
    if user_id is None:
        return
    async with ctx.sessionmaker() as db:
        factset = await load_facts(db, user_id)
        ai, ai_left = await _auto_client(ctx, db, user_id) if factset.facts else (None, 0)
        ai_on = ai is not None
        todo, more = await postings_to_score(db, user_id, factset.digest(), with_ai=ai_on)
        today = await user_today(db, user_id)
    ai_left = min(ai_left, AI_SCORES_PER_RUN)
    ai_used = scored = 0
    waiting = False  # postings the AI should still look at, once it can
    stop_at = time.monotonic() + RUN_SECONDS
    for posting_id, needed, wants_ai in todo:
        if time.monotonic() > stop_at:
            more = True
            break
        if not needed and (ai is None or ai_used >= ai_left):
            waiting = True
            continue
        # A session each: a posting that can't be scored must not take the others with it.
        try:
            async with ctx.sessionmaker() as db:
                posting = await db.scalar(
                    select(JobPosting).where(
                        JobPosting.user_id == user_id, JobPosting.id == posting_id
                    )
                )
                if posting is None:
                    continue
                filters = await db.get(JobFilters, user_id)
                want = ai_on and wants_ai and _worth_ai(posting, filters, today)
                later = want
                if want and ai is not None and ai_used < ai_left:
                    ai_used += 1
                    try:
                        await score_posting(db, user_id, posting, ai=ai, factset=factset)
                        await db.commit()
                        scored += 1
                        continue
                    except AiError as exc:
                        if ai_unavailable(exc):
                            ai = None
                            if exc.code != "rate_limited":
                                ai_left = 0
                        else:
                            later = False  # it answered, just not usefully: don't pay again
                waiting = waiting or later
                if needed or not later:
                    await score_posting(
                        db, user_id, posting, ai=None, factset=factset, ai_pending=later
                    )
                    await db.commit()
                    scored += 1
        except Exception:
            log.exception("couldn't score posting %s", posting_id)
    async with ctx.sessionmaker() as db:
        # Scores stored before adjustments existed get them now.
        await refresh_adjustments(db, user_id, only_missing=True)
        if more and scored:
            await queue_rescore(db, user_id, delay=timedelta(0))
        elif waiting and ai_left:
            await queue_rescore(db, user_id, delay=AI_PAUSE)
        await db.commit()
    log.info("scored %d postings for %s (%d with AI)", scored, user_id, ai_used)
