# SPDX-License-Identifier: Apache-2.0
"""Is a posting still open? Re-checks saved, tracked, and strong new postings, and reminds
you before a closing date.

* Saved and tracked postings are checked every 24 hours; new postings that score at or
  above your match threshold every 72 hours. A saved or tracked posting that closed is
  checked once a day for another week, in case it opens again; after that, never.
* A posting's page is fetched only where the site's robots.txt allows it. Where it doesn't
  (LinkedIn, Indeed, GovernmentJobs...), the posting is marked "unverified" and never
  fetched; the app shows when it was last seen by a source or alert email instead.
* A posting is closed when its page is gone (404/410), redirects to a general careers page,
  or says so ("no longer accepting applications"...). The phrases and URL shapes live in
  closed_markers.json.
* Closing a posting never deletes anything. A posting in the tracker gets a note on its
  application so you can decide what to do.
"""

from __future__ import annotations

import asyncio
import json
import logging
import re
import time
import uuid
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from functools import cache
from pathlib import Path
from typing import Any
from urllib.parse import unquote, urlsplit

from sqlalchemy import and_, exists, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from careerline.ai.models import JobScore
from careerline.discovery.models import JobPosting, QueuedJob
from careerline.discovery.normalize import html_to_text
from careerline.discovery.page_import import blocked_domain, redirect_guard
from careerline.discovery.service import BOARD_REMOVED, REOPEN_EVERY, mark_closed, reopen
from careerline.net import FetchError, FetchResult, SafeFetcher, robots_allows
from careerline.notify import service as notify
from careerline.notify.jobs import _fetcher as notify_fetcher
from careerline.notify.jobs import due_day as notify_due_day
from careerline.notify.models import NotificationSettings
from careerline.notify.senders import Message
from careerline.worker import queue
from careerline.worker.runner import SCHEDULE_HOOKS, PermanentError, WorkerContext, handler

log = logging.getLogger("careerline.freshness")

SAVED_EVERY = timedelta(hours=24)
NEW_EVERY = timedelta(hours=72)
# How long a closed posting is still looked at.
RECHECK_CLOSED = timedelta(days=7)
DEFAULT_THRESHOLD = 80
CHECKS_PER_RUN = 40
RUN_SECONDS = 600
PAUSE_SECONDS = 1.0  # between page fetches, to be gentle with job sites
MAX_PAGE_BYTES = 3_000_000
# Closing reminders go out at the digest hour, or within this many hours after.
REMINDER_WINDOW_HOURS = 3
REMIND_DAYS = (3, 1)

UNVERIFIED_REASON = "This site's robots.txt doesn't allow automated checks."


@cache
def markers() -> dict[str, list[str]]:
    data: dict[str, Any] = json.loads(
        (Path(__file__).with_name("closed_markers.json")).read_text(encoding="utf-8")
    )
    return {
        "phrases": [str(p).lower() for p in data["phrases"]],
        "redirect_query_markers": [str(p).lower() for p in data["redirect_query_markers"]],
        "generic_paths": [str(p).lower().rstrip("/") or "/" for p in data["generic_paths"]],
    }


@dataclass(frozen=True)
class Verdict:
    state: str  # open | closed | unverified | unknown (couldn't tell: leave as it was)
    reason: str = ""


_LOGIN = re.compile(r"/(?:log-?in|sign-?in|sso|auth|oauth2?|saml|account)(?:[/._-]|$)")


def _path(url: str) -> str:
    return unquote(urlsplit(url).path).lower().rstrip("/") or "/"


def _job_token(url: str) -> str:
    """The part of a job link that identifies the job: the longest run of 4+ digits, or
    failing that the last path segment."""
    parts = urlsplit(url)
    digits = max(re.findall(r"\d{4,}", parts.path + "?" + parts.query), key=len, default="")
    if digits:
        return digits
    last = _path(url).rsplit("/", 1)[-1]
    return last if len(last) >= 6 else ""


def judge(url: str, result: FetchResult) -> Verdict:
    """Decide from a fetched job page (after redirects) whether the job is closed."""
    m = markers()
    if result.status in (404, 410):
        return Verdict("closed", f"The job page is gone (HTTP {result.status}).")
    if result.status != 200:
        return Verdict("unknown", f"The job page answered HTTP {result.status}.")
    final = result.url
    if final != url:
        query = urlsplit(final).query.lower()
        if any(marker in query for marker in m["redirect_query_markers"]):
            return Verdict("closed", "The job link now redirects to an error page.")
        if _LOGIN.search(_path(final)):
            return Verdict("unknown", "The job link asks for a sign-in.")
        token = _job_token(url)
        if _path(final) in m["generic_paths"] or (token and token.lower() not in final.lower()):
            return Verdict("closed", "The job link now redirects to a general careers page.")
    if "html" in result.content_type or "text" in result.content_type or not result.content_type:
        text = re.sub(r"\s+", " ", html_to_text(result.text())).lower()
        text = text.replace("\N{RIGHT SINGLE QUOTATION MARK}", "'")
        for phrase in m["phrases"]:
            if phrase in text:
                return Verdict("closed", f'The page says "{phrase}".')
    return Verdict("open")


async def check_url(fetcher: SafeFetcher, url: str) -> Verdict:
    """Check one job link, honoring robots.txt for the link (and for where it redirects)."""
    if not url.startswith(("https://", "http://")):
        return Verdict("unknown", "No link to check.")
    if blocked_domain(url) or not await robots_allows(fetcher, url):
        return Verdict("unverified", UNVERIFIED_REASON)
    try:
        result = await fetcher.get(
            url,
            max_bytes=MAX_PAGE_BYTES,
            headers={"Accept": "text/html,*/*;q=0.5"},
            before_redirect=redirect_guard(fetcher),
        )
    except FetchError as exc:
        if exc.code in ("robots_disallowed", "site_not_allowed"):
            # Redirected to a page that doesn't allow checks: it isn't opened.
            return Verdict("unverified", UNVERIFIED_REASON)
        if exc.code == "too_large":
            return Verdict("open")
        return Verdict("unknown", exc.message)
    return judge(url, result)


# --- which postings, and when --------------------------------------------------------------


def _due(user_id: uuid.UUID, now: datetime, threshold: int) -> Any:
    """Postings of ``user_id`` due for a check."""
    scored = exists().where(
        JobScore.user_id == JobPosting.user_id,
        JobScore.posting_id == JobPosting.id,
        JobScore.score >= threshold,
    )
    return and_(
        JobPosting.user_id == user_id,
        JobPosting.url != "",
        or_(
            JobPosting.freshness.is_distinct_from("closed"),
            and_(
                JobPosting.status.in_(("saved", "tracked")),
                JobPosting.closed_at > now - RECHECK_CLOSED,
                # The company's own board says it's gone; the page can lag behind.
                JobPosting.closed_reason != BOARD_REMOVED,
            ),
        ),
        or_(
            and_(
                JobPosting.status.in_(("saved", "tracked")),
                or_(JobPosting.checked_at.is_(None), JobPosting.checked_at <= now - SAVED_EVERY),
            ),
            and_(
                JobPosting.status == "new",
                or_(JobPosting.checked_at.is_(None), JobPosting.checked_at <= now - NEW_EVERY),
                scored,
            ),
        ),
    )


async def _threshold(db: AsyncSession, user_id: uuid.UUID) -> int:
    row = await db.get(NotificationSettings, user_id)
    return row.match_min_score if row is not None else DEFAULT_THRESHOLD


async def schedule_freshness(ctx: WorkerContext, db: AsyncSession) -> int:
    if ctx.settings.demo_mode:
        return 0
    now = queue.utcnow()
    queued = 0
    user_ids = (
        await db.scalars(select(JobPosting.user_id).where(JobPosting.url != "").distinct())
    ).all()
    for user_id in user_ids:
        threshold = await _threshold(db, user_id)
        due = await db.scalar(select(exists().where(_due(user_id, now, threshold))))
        if due and await queue.enqueue(
            db,
            "check_freshness",
            {},
            user_id=user_id,
            dedupe_key=f"freshness:{user_id}",
            max_attempts=1,
        ):
            queued += 1
    queued += await _schedule_closing(db, now)
    return queued


SCHEDULE_HOOKS.append(schedule_freshness)


@handler("check_freshness", timeout=RUN_SECONDS + 240)
async def check_freshness(ctx: WorkerContext, job: QueuedJob) -> None:
    if job.user_id is None:
        raise PermanentError("freshness check without a user")
    user_id = job.user_id
    now = queue.utcnow()
    async with ctx.sessionmaker() as db:
        threshold = await _threshold(db, user_id)
        rows = (
            await db.execute(
                select(JobPosting.id, JobPosting.url)
                .where(_due(user_id, now, threshold))
                .order_by(JobPosting.checked_at.asc().nulls_first())
                .limit(CHECKS_PER_RUN)
            )
        ).all()
    fetcher = ctx.fetcher_factory()
    fetcher.allow_private = False  # job pages are on the public web
    stop_at = time.monotonic() + RUN_SECONDS
    checked = closed = 0
    for n, (posting_id, url) in enumerate(rows):
        if time.monotonic() > stop_at:
            break  # slow sites today: the rest is first in line next time
        if n and PAUSE_SECONDS:
            await asyncio.sleep(PAUSE_SECONDS)
        try:
            verdict = await check_url(fetcher, url)
        except Exception:
            # One strange page must not keep every other job from being checked.
            log.exception("couldn't check posting %s", posting_id)
            verdict = Verdict("unknown")
        # Saved one at a time, so a restart part way loses nothing.
        async with ctx.sessionmaker() as db:
            p = await db.scalar(
                select(JobPosting)
                .where(JobPosting.id == posting_id, JobPosting.user_id == user_id)
                .with_for_update()
            )
            if p is None:
                continue
            closed += _record(db, p, verdict, now)
            await db.commit()
        checked += 1
    log.info("freshness for %s: %d checked, %d closed", user_id, checked, closed)


def _record(db: AsyncSession, p: JobPosting, verdict: Verdict, now: datetime) -> bool:
    """Store one check's outcome. True when it closed the posting."""
    p.checked_at = now
    if verdict.state == "closed" and p.freshness != "closed":
        mark_closed(db, p, verdict.reason, now, checked=p.url)
        return True
    if p.freshness == "closed":
        recent = p.reopened_at is not None and now - p.reopened_at < REOPEN_EVERY
        if verdict.state == "open" and not recent:
            reopen(p, now)
    elif verdict.state in ("open", "unverified"):
        p.freshness = verdict.state
    return False


# --- closing-date reminders ----------------------------------------------------------------


def reminder_bucket(closes_on: date, today: date) -> int | None:
    """Which reminder is due: 3 (three days or less left), 1 (a day or less), or None."""
    left = (closes_on - today).days
    if left < 0:
        return None
    return next((d for d in sorted(REMIND_DAYS) if left <= d), None)


def _reminder_candidates(user_id: uuid.UUID, today: date) -> Any:
    return and_(
        JobPosting.user_id == user_id,
        JobPosting.status.in_(("saved", "tracked")),
        JobPosting.closes_on.is_not(None),
        JobPosting.closes_on >= today,
        JobPosting.closes_on <= today + timedelta(days=max(REMIND_DAYS)),
        or_(JobPosting.freshness.is_(None), JobPosting.freshness != "closed"),
    )


async def _schedule_closing(db: AsyncSession, now: datetime) -> int:
    queued = 0
    rows = await db.scalars(
        select(NotificationSettings).where(NotificationSettings.closing_enabled.is_(True))
    )
    for row in rows:
        local = notify.local_now(row, now)
        day = notify_due_day(local, row.digest_hour, REMINDER_WINDOW_HOURS)
        if day is None or row.last_closing_on == day:
            continue
        row.last_closing_on = day
        if await db.scalar(select(exists().where(_reminder_candidates(row.user_id, day)))):
            await queue.enqueue(
                db,
                "notify_closing",
                {"date": day.isoformat()},
                user_id=row.user_id,
                dedupe_key=f"closing:{row.user_id}",
            )
            queued += 1
    return queued


def _closes(closes_on: date, today: date) -> str:
    left = (closes_on - today).days
    when = closes_on.strftime("%a %b ") + str(closes_on.day)
    if left == 0:
        return f"Closes today ({when})"
    if left == 1:
        return f"Closes tomorrow ({when})"
    return f"Closes in {left} days ({when})"


async def build_closing(
    db: AsyncSession, user_id: uuid.UUID, today: date, link: str
) -> tuple[Message | None, list[tuple[JobPosting, int]]]:
    """Saved and tracked jobs reaching a reminder point, and the message about them."""
    due: list[tuple[JobPosting, int]] = []
    for p in await db.scalars(
        select(JobPosting)
        .where(_reminder_candidates(user_id, today))
        .order_by(JobPosting.closes_on)
    ):
        assert p.closes_on is not None  # noqa: S101
        bucket = reminder_bucket(p.closes_on, today)
        if bucket is not None and (p.closing_reminded is None or p.closing_reminded > bucket):
            due.append((p, bucket))
    if not due:
        return None, []
    lines = []
    for p, _ in due[:20]:
        assert p.closes_on is not None  # noqa: S101
        at = f" at {p.company}" if p.company else ""
        lines.append(f"{_closes(p.closes_on, today)}: {p.title}{at}")
    title = (
        f"CareerLine: {len(due)} saved job{'s' if len(due) != 1 else ''} "
        f"close{'s' if len(due) == 1 else ''} soon"
    )
    return Message(kind="closing", title=title, lines=lines, link=link), due


@handler("notify_closing")
async def notify_closing(ctx: WorkerContext, job: QueuedJob) -> None:
    if job.user_id is None:
        raise PermanentError("closing reminder without a user")
    async with ctx.sessionmaker() as db:
        row = await db.get(NotificationSettings, job.user_id)
        if row is None or not row.closing_enabled:
            return
        if row.digest_enabled:
            # The morning digest lists every saved job closing within the week, every day,
            # so nothing is lost if one digest fails. Don't send the same thing twice.
            return
        today = date.fromisoformat(str(job.payload.get("date")))
        link = notify.link_to(ctx.settings, "/jobs/saved")
        msg, due = await build_closing(db, job.user_id, today, link)
        if msg is None:
            return
        # Marked before sending: a reminder is only useful on its day.
        for p, bucket in due:
            p.closing_reminded = bucket
        fetcher = await notify_fetcher(ctx, db, job.user_id)
        results = await notify.deliver(db, row, ctx.cipher, ctx.settings, fetcher, msg)
        await db.commit()
    if results and all(err is not None for err in results.values()):
        raise PermanentError("every channel failed")
