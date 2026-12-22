# SPDX-License-Identifier: Apache-2.0
"""Storing postings (with de-duplication) and evaluating the user's hard filters."""

from __future__ import annotations

import asyncio
import hashlib
import json
import uuid
from collections.abc import Iterator, Sequence
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from typing import Any

from sqlalchemy import and_, case, delete, exists, func, not_, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from careerline.discovery.models import JobFilters, JobPosting, JobSource, PostingSighting
from careerline.discovery.normalize import (
    US_STATES,
    NormalizedPosting,
    clearance_rank,
    company_key,
    fingerprint,
    hourly_cents,
    place_of,
    split_places,
    variant,
    words,
)
from careerline.discovery.places import miles_between, nearest_miles
from careerline.tracker.models import Application, ApplicationEvent

RETENTION = timedelta(days=60)

CLEARANCE_LABEL = {"public_trust": "Public Trust", "secret": "Secret", "top_secret": "Top Secret"}
SHIFT_LABEL = {
    "day": "day shift",
    "early": "early shift",
    "evening": "evening shift",
    "night": "night shift",
    "weekend": "weekend work",
    "rotating": "rotating shifts",
    "on_call": "on-call",
}
MODE_LABEL = {"remote": "Remote", "hybrid": "Hybrid", "onsite": "On-site"}


def utcnow() -> datetime:
    return datetime.now(UTC)


# --- storing ------------------------------------------------------------------------------

# Sources that say what an employer has open right now: its own job board or career site.
BOARD_KINDS = frozenset(
    {"greenhouse", "lever", "ashby", "workable", "smartrecruiters", "recruitee", "personio"}
)
EMPLOYER_KINDS = BOARD_KINDS | {"usajobs", "workday"}
# Alert emails that carry the employer's own job number.
_EMPLOYER_ALERTS = ("governmentjobs:", "workday:", "usajobs:", "microsoft:")

IMPORTED_LABEL = "Imported link"
BOARD_REMOVED = "No longer listed on the company's board."
MAX_CHANGES = 5
# A page and a board can disagree for a while. Don't open the same job again and again.
REOPEN_EVERY = timedelta(days=14)
# Another of the employer's sources saw the job this recently: it isn't gone.
STILL_SEEN = timedelta(hours=48)


@dataclass
class StoreResult:
    found: int = 0
    new_ids: list[uuid.UUID] = field(default_factory=list)
    # Existing postings whose text, pay or dates changed (their scores are out of date).
    changed_ids: list[uuid.UUID] = field(default_factory=list)
    closed_ids: list[uuid.UUID] = field(default_factory=list)
    # The posting each input ended up in, in the same order.
    ids: list[uuid.UUID] = field(default_factory=list)


def sighting_key(external_id: str) -> str:
    """The source's ID as stored. A very long one is shortened with a hash, so two that start
    the same stay different."""
    if len(external_id) <= 300:
        return external_id
    digest = hashlib.sha256(external_id.encode("utf-8", "replace")).hexdigest()
    return f"{external_id[:200]}:{digest}"


def pay_label(lo: int | None, hi: int | None, period: str | None, currency: str = "USD") -> str:
    """ "$85,000-$105,000/yr", or "" without pay."""
    if (lo is None and hi is None) or not period:
        return ""
    low, high = lo if lo is not None else hi or 0, hi if hi is not None else lo or 0
    text = _money(low) if low == high else f"{_money(low)}-{_money(high)}"
    if currency != "USD":
        text = f"{text.replace('$', '')} {currency}"
    return f"{text}/{'hr' if period == 'hour' else 'yr'}"


def add_change(p: JobPosting, field_name: str, old: str, new: str, now: datetime) -> None:
    entry = {"field": field_name, "old": old[:200], "new": new[:200], "at": now.isoformat()}
    p.changes = [entry, *(p.changes or [])][:MAX_CHANGES]
    p.changed_at = now


def reopen(p: JobPosting, now: datetime) -> None:
    closed_on = p.closed_at.date().isoformat() if p.closed_at else ""
    p.freshness, p.closed_at, p.closed_reason = "open", None, ""
    p.reopened_at = now
    p.closing_reminded = None
    add_change(p, "reopened", closed_on, now.date().isoformat(), now)


def mark_closed(
    db: AsyncSession, p: JobPosting, reason: str, now: datetime, checked: str = ""
) -> None:
    """Close a posting. Nothing is deleted; a tracked job's application gets a note."""
    p.freshness, p.closed_at, p.closed_reason = "closed", now, reason[:200]
    if p.application_id is not None:
        about = f"Checked {checked}. " if checked else ""
        db.add(
            ApplicationEvent(
                user_id=p.user_id,
                application_id=p.application_id,
                kind="other",
                occurred_at=now,
                title="The job posting looks closed",
                body=f"{reason}\n\n{about}If it's still open, ignore this note.",
                data={"posting_closed": True, "posting_id": str(p.id)},
            )
        )


def _digest(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8", "replace")).hexdigest()[:16]


def _values(np: NormalizedPosting) -> dict[str, Any]:
    """What one source says about a job, kept to notice when it says something else."""
    has_pay = np.pay_period is not None
    return {
        "title": np.title,
        "location": np.location,
        "pay": [np.pay_min_cents, np.pay_max_cents, np.pay_period, np.currency]
        if has_pay
        else None,
        "closes_on": np.closes_on.isoformat() if np.closes_on else None,
        "text": _digest(np.description),
    }


def _pay_of(p: JobPosting) -> list[Any] | None:
    if p.pay_period is None or (p.pay_min_cents is None and p.pay_max_cents is None):
        return None
    return [p.pay_min_cents, p.pay_max_cents, p.pay_period, p.currency]


def _set_pay(p: JobPosting, pay: list[Any]) -> None:
    p.pay_min_cents, p.pay_max_cents, p.pay_period, p.currency = pay


def _take_text(p: JobPosting, np: NormalizedPosting) -> None:
    """Use this source's description, and what was read from it."""
    p.description = np.description
    p.clearance, p.shifts = np.clearance, np.shifts
    p.work_mode = np.work_mode or p.work_mode


def _fill_gaps(p: JobPosting, np: NormalizedPosting, now: datetime) -> bool:
    """Add what this source knows and the posting doesn't. Never overwrites, except a closing
    date that has passed."""
    changed = False
    if _pay_of(p) is None and np.pay_period:
        _set_pay(p, [np.pay_min_cents, np.pay_max_cents, np.pay_period, np.currency])
        changed = True
    if len(np.description) > len(p.description):
        p.description = np.description
        p.clearance = p.clearance or np.clearance
        p.shifts = p.shifts or np.shifts
        changed = True
    if np.closes_on is not None and (p.closes_on is None or p.closes_on < now.date()):
        if p.closes_on is not None and np.closes_on > p.closes_on:
            add_change(p, "closes_on", p.closes_on.isoformat(), np.closes_on.isoformat(), now)
        if p.closes_on is None or np.closes_on > p.closes_on:
            p.closes_on, p.closing_reminded = np.closes_on, None
            changed = True
    if p.work_mode is None and np.work_mode is not None:
        p.work_mode = np.work_mode
        changed = True
    if p.lat is None and np.lat is not None:
        p.lat, p.lon = np.lat, np.lon
        changed = True
    p.location = p.location or np.location
    p.url = p.url or np.url
    p.employment_type = p.employment_type or np.employment_type
    p.posted_at = p.posted_at or np.posted_at
    return changed


def _apply_changes(
    p: JobPosting, np: NormalizedPosting, before: dict[str, Any], now: datetime, *, titles: bool
) -> bool:
    """Take over what the source itself changed since last time, and note it."""
    after = _values(np)
    changed = False
    retitled = titles and words(np.title) != words(str(before.get("title") or ""))
    if retitled and words(p.title) != words(np.title):
        add_change(p, "title", p.title, np.title, now)
        p.title = np.title
        changed = True
    if np.location and np.location != before.get("location"):
        p.location, p.lat, p.lon = np.location, np.lat, np.lon
        changed = True
    pay, had = after["pay"], before.get("pay")
    if pay is not None and pay != had and pay != _pay_of(p) and (had or _pay_of(p) is None):
        add_change(p, "pay", pay_label(*(_pay_of(p) or [None, None, None])), pay_label(*pay), now)
        _set_pay(p, pay)
        changed = True
    moved = np.closes_on is not None and after["closes_on"] != before.get("closes_on")
    if moved and p.closes_on != np.closes_on:
        old = p.closes_on.isoformat() if p.closes_on else ""
        add_change(p, "closes_on", old, str(after["closes_on"]), now)
        p.closes_on, p.closing_reminded = np.closes_on, None
        changed = True
    if after["text"] != before.get("text") and _digest(p.description) == before.get("text"):
        _take_text(p, np)
        changed = True
    return changed


class _Batch:
    """One source's results, and the stored postings they could belong to."""

    def __init__(self, user_id: uuid.UUID, source: JobSource | None, label: str) -> None:
        self.user_id = user_id
        self.source_id = source.id if source else None
        self.kind = source.kind if source else ""
        self.label = label
        self.by_fp: dict[str, JobPosting] = {}
        self.by_id: dict[uuid.UUID, JobPosting] = {}
        self.sightings: dict[str, PostingSighting] = {}
        # This source's IDs for each posting that are in the batch.
        self.claims: dict[uuid.UUID, set[str]] = {}
        self.sighting_count: dict[uuid.UUID, int] = {}
        # This source's latest sighting of each posting, whatever its ID was then.
        self.latest: dict[uuid.UUID, PostingSighting] = {}

    def own_ids(self, key: str) -> bool:
        """Whether two different IDs from this source mean two different openings. Aggregators
        and mail from job boards list one job under several IDs."""
        return self.kind in EMPLOYER_KINDS or (
            self.kind == "email_alerts" and key.startswith(_EMPLOYER_ALERTS)
        )

    @property
    def authoritative(self) -> bool:
        return self.kind in EMPLOYER_KINDS or self.label == IMPORTED_LABEL

    def _from_source(self) -> Any:
        return and_(
            PostingSighting.user_id == self.user_id,
            PostingSighting.source_id.is_(None)
            if self.source_id is None
            else PostingSighting.source_id == self.source_id,
        )

    async def load(self, db: AsyncSession, postings: Sequence[NormalizedPosting]) -> None:
        keys = {sighting_key(np.external_id) for np in postings}
        keys |= {np.external_id[:300] for np in postings}  # as long IDs used to be stored
        for part in _chunks(sorted(keys)):
            for s in await db.scalars(
                select(PostingSighting).where(
                    self._from_source(), PostingSighting.external_id.in_(part)
                )
            ):
                self.sightings[s.external_id] = s
        fps: set[str] = set()
        for np in postings:
            base = fingerprint(np.company, np.title, np.location)
            region = place_of(np.location)[1]
            fps |= {base, variant(base, f"region:{region}")}
            fps.add(variant(base, f"ext:{sighting_key(np.external_id)}"))
        ids = sorted({s.posting_id for s in self.sightings.values()}, key=str)
        wanted = [JobPosting.fingerprint.in_(part) for part in _chunks(sorted(fps))]
        wanted += [JobPosting.id.in_(part) for part in _chunks(ids)]
        for condition in wanted:
            for p in await db.scalars(
                select(JobPosting).where(JobPosting.user_id == self.user_id, condition)
            ):
                self.add(p)
        for posting_part in _chunks(sorted(self.by_id, key=str)):
            rows = await db.execute(
                select(PostingSighting.posting_id, func.count())
                .where(
                    PostingSighting.user_id == self.user_id,
                    PostingSighting.posting_id.in_(posting_part),
                )
                .group_by(PostingSighting.posting_id)
            )
            self.sighting_count.update({pid: n for pid, n in rows.all()})
            for s in await db.scalars(
                select(PostingSighting)
                .where(self._from_source(), PostingSighting.posting_id.in_(posting_part))
                .order_by(PostingSighting.seen_at)
            ):
                self.latest[s.posting_id] = s

    def add(self, p: JobPosting) -> None:
        self.by_fp[p.fingerprint] = p
        self.by_id[p.id] = p

    def seen(self, np: NormalizedPosting) -> PostingSighting | None:
        key = sighting_key(np.external_id)
        found = self.sightings.get(key)
        if found is None and len(np.external_id) > 300:
            found = self.sightings.pop(np.external_id[:300], None)
            if found is not None:
                found.external_id = key
                self.sightings[key] = found
        return found

    def taken(self, p: JobPosting, key: str) -> bool:
        """Another opening in this very batch already has this posting."""
        return self.own_ids(key) and bool(self.claims.get(p.id, set()) - {key})

    def match(self, np: NormalizedPosting, key: str) -> tuple[JobPosting | None, str]:
        """The stored posting this one is, or None and the fingerprint for a new one."""
        base = fingerprint(np.company, np.title, np.location)
        region = place_of(np.location)[1]
        fp = base
        p = self.by_fp.get(fp)
        if p is not None and region:
            other = place_of(p.location)[1]
            if other and other != region:  # Portland, OR and Portland, ME
                fp = variant(base, f"region:{region}")
                p = self.by_fp.get(fp)
        if p is not None and self.taken(p, key):
            fp = variant(base, f"ext:{key}")
            p = self.by_fp.get(fp)
        return p, fp


def _chunks[T](items: Sequence[T], size: int = 5000) -> Iterator[Sequence[T]]:
    for n in range(0, len(items), size):
        yield items[n : n + size]


def _new_posting(user_id: uuid.UUID, np: NormalizedPosting, fp: str, now: datetime) -> JobPosting:
    return JobPosting(
        id=uuid.uuid4(),
        user_id=user_id,
        fingerprint=fp,
        title=np.title,
        company=np.company,
        location=np.location,
        work_mode=np.work_mode,
        pay_min_cents=np.pay_min_cents,
        pay_max_cents=np.pay_max_cents,
        pay_period=np.pay_period,
        currency=np.currency,
        shifts=np.shifts,
        clearance=np.clearance,
        employment_type=np.employment_type,
        description=np.description,
        url=np.url,
        posted_at=np.posted_at,
        closes_on=np.closes_on,
        lat=np.lat,
        lon=np.lon,
        status="new",
        changes=[],
        first_seen_at=now,
        last_seen_at=now,
    )


async def _lock_user(db: AsyncSession, user_id: uuid.UUID) -> None:
    """One store at a time per user (an import while a source is being saved), so both can't
    add the same job. Released at commit."""
    key = int.from_bytes(user_id.bytes[:8], "big", signed=True)
    await db.execute(select(func.pg_advisory_xact_lock(key)))


async def store_postings(
    db: AsyncSession,
    user_id: uuid.UUID,
    source: JobSource | None,
    postings: Sequence[NormalizedPosting],
    source_label: str = "",
) -> StoreResult:
    """Insert new postings, merge duplicates by fingerprint, record sightings, and note what
    changed. For a complete company board, close what's no longer on it. Caller commits."""
    from careerline.ai.models import JobScore  # here to avoid an import cycle

    result = StoreResult(found=len(postings))
    now = utcnow()
    await _lock_user(db, user_id)
    batch = _Batch(user_id, source, source.name if source else source_label)
    await batch.load(db, postings)

    # Two openings merged earlier (one took over the other's posting while it was away) are
    # told apart once both are listed: the one whose link the posting has keeps it.
    order = sorted(
        range(len(postings)),
        key=lambda i: (
            (s := batch.seen(postings[i])) is None,
            s is not None
            and (owner := batch.by_id.get(s.posting_id)) is not None
            and owner.url != postings[i].url,
        ),
    )
    changed: set[uuid.UUID] = set()
    ids: dict[int, uuid.UUID] = {}
    for i in order:
        np = postings[i]
        key = sighting_key(np.external_id)
        seen = batch.seen(np)
        p = batch.by_id.get(seen.posting_id) if seen else None
        if p is not None and batch.taken(p, key):
            p = None
        fp = ""
        if p is None:
            p, fp = batch.match(np, key)
        if p is None:
            p = _new_posting(user_id, np, fp, now)
            db.add(p)
            batch.add(p)
            result.new_ids.append(p.id)
        else:
            p.last_seen_at = now
            # A job posted again under a new ID is compared with the one it replaces.
            last = seen if seen is not None and seen.posting_id == p.id else batch.latest.get(p.id)
            before = last.seen_values if last is not None else None
            touched = False
            # A listing without its text (a job that isn't opened again) says nothing new.
            if np.description:
                if before is not None:
                    touched = _apply_changes(p, np, before, now, titles=source is not None)
                elif last is not None and batch.sighting_count.get(p.id) == 1:
                    # Stored before changes were kept: bring it up to date without a fuss.
                    touched = _refresh(p, np)
            touched = _fill_gaps(p, np, now) or touched
            if touched:
                p.filter_rev = None
                changed.add(p.id)
                _follow_title(batch, p)
            if p.freshness == "closed" and _listed_again(batch, p, np, now):
                reopen(p, now)
        batch.claims.setdefault(p.id, set()).add(key)
        if seen is None:
            seen = PostingSighting(
                user_id=user_id,
                posting_id=p.id,
                source_id=batch.source_id,
                source_label=batch.label[:100],
                external_id=key,
                url=np.url,
            )
            db.add(seen)
            batch.sightings[key] = seen
        seen.posting_id = p.id
        seen.seen_at = now
        seen.url = np.url or seen.url
        if np.description:
            seen.seen_values = _values(np)
        ids[i] = p.id
    result.ids = [ids[i] for i in range(len(postings))]
    await db.flush()
    if source is not None and getattr(postings, "complete", False) and postings:
        result.closed_ids = await _close_missing(db, source, batch, now)
    result.changed_ids = sorted(changed - set(result.new_ids), key=str)
    for part in _chunks(result.changed_ids):
        # Keyword scores are worked out again; AI scores wait for the user.
        await db.execute(
            update(JobScore)
            .where(
                JobScore.user_id == user_id,
                JobScore.posting_id.in_(part),
                JobScore.method == "rules",
            )
            .values(vault_hash="")
        )
    return result


def _refresh(p: JobPosting, np: NormalizedPosting) -> bool:
    """Bring a posting with one source in line with that source."""
    old = (_pay_of(p), p.clearance, list(p.shifts), p.work_mode, p.closes_on, p.description)
    if np.pay_period:
        _set_pay(p, [np.pay_min_cents, np.pay_max_cents, np.pay_period, np.currency])
    if len(np.description) >= len(p.description):
        _take_text(p, np)
    p.closes_on = np.closes_on or p.closes_on
    return old != (
        _pay_of(p),
        p.clearance,
        list(p.shifts),
        p.work_mode,
        p.closes_on,
        p.description,
    )


def _follow_title(batch: _Batch, p: JobPosting) -> None:
    """Give a posting with a new title or city the fingerprint that goes with it, if free, so
    other sources still find it."""
    base = fingerprint(p.company, p.title, p.location)
    if base == p.fingerprint or base in batch.by_fp:
        return
    region = place_of(p.location)[1]
    if p.fingerprint == variant(base, f"region:{region}"):
        return
    if batch.by_fp.get(p.fingerprint) is p:
        del batch.by_fp[p.fingerprint]
    p.fingerprint = base
    batch.by_fp[base] = p


def _listed_again(batch: _Batch, p: JobPosting, np: NormalizedPosting, now: datetime) -> bool:
    newer = np.posted_at is not None and p.closed_at is not None and np.posted_at > p.closed_at
    if newer:
        return True
    recent = p.reopened_at is not None and now - p.reopened_at < REOPEN_EVERY
    return batch.authoritative and not recent


async def _close_missing(
    db: AsyncSession, source: JobSource, batch: _Batch, now: datetime
) -> list[uuid.UUID]:
    """Close the postings a company took off its board."""
    if source.kind not in BOARD_KINDS:
        return []
    here = PostingSighting.source_id == source.id
    missing = [here, PostingSighting.seen_at < now, PostingSighting.user_id == source.user_id]
    if source.config_changed_at is not None:
        # Jobs from another board, set before the source was changed.
        missing.append(PostingSighting.seen_at >= source.config_changed_at)
    other = aliased(PostingSighting)
    other_source = aliased(JobSource)
    still_listed = exists().where(
        other.user_id == JobPosting.user_id,
        other.posting_id == JobPosting.id,
        other.source_id == other_source.id,
        or_(
            and_(other.source_id == source.id, other.seen_at >= now),
            and_(
                other.source_id != source.id,
                other_source.kind.in_(EMPLOYER_KINDS),
                other.seen_at >= now - STILL_SEEN,
            ),
        ),
    )
    gone = list(
        await db.scalars(
            select(JobPosting).where(
                JobPosting.user_id == source.user_id,
                JobPosting.freshness.is_distinct_from("closed"),
                JobPosting.id.in_(select(PostingSighting.posting_id).where(*missing)),
                not_(still_listed),
            )
        )
    )
    if len(gone) > 5 and len(gone) > len(batch.claims):
        # Most of the board vanished at once. That's more often a hiccup than a hiring
        # freeze, so wait until the next fetch says the same.
        # When the previous fetch started. One that failed says nothing about the board.
        cutoff = source.last_run_at if source.last_status == "ok" else None
        seen_last_time = (
            set(
                await db.scalars(
                    select(PostingSighting.posting_id).where(
                        *missing, PostingSighting.seen_at >= cutoff
                    )
                )
            )
            if cutoff is not None
            else {p.id for p in gone}
        )
        gone = [p for p in gone if p.id not in seen_last_time]
    for p in gone:
        mark_closed(db, p, BOARD_REMOVED, now)
    await db.flush()
    return [p.id for p in gone]


async def track(db: AsyncSession, p: JobPosting) -> Application:
    """Create a tracker application (stage Saved) from a posting. Caller commits."""
    if p.application_id is not None:
        existing = await db.scalar(
            select(Application).where(
                Application.user_id == p.user_id, Application.id == p.application_id
            )
        )
        if existing is not None:
            return existing
    first = await db.scalar(
        select(PostingSighting.source_label)
        .where(PostingSighting.user_id == p.user_id, PostingSighting.posting_id == p.id)
        .order_by(PostingSighting.seen_at)
        .limit(1)
    )
    has_pay = p.pay_period is not None and (
        p.pay_min_cents is not None or p.pay_max_cents is not None
    )
    app = Application(
        id=uuid.uuid4(),
        user_id=p.user_id,
        title=p.title,
        company=p.company,
        location=p.location,
        work_mode=p.work_mode,
        job_url=p.url if p.url.startswith("https://") else "",
        source=(first or "Discovery")[:100],
        pay_min_cents=p.pay_min_cents if has_pay else None,
        pay_max_cents=p.pay_max_cents if has_pay else None,
        pay_period=p.pay_period if has_pay else None,
        currency=p.currency,
        description=p.description,
        deadline=p.closes_on,
        stage="saved",
    )
    db.add(app)
    await db.flush()
    db.add(
        ApplicationEvent(
            user_id=p.user_id,
            application_id=app.id,
            kind="stage_change",
            occurred_at=utcnow(),
            title="Added as Saved",
            data={"from": None, "to": "saved", "posting_id": str(p.id)},
        )
    )
    p.application_id = app.id
    p.status = "tracked"
    return app


async def prune_old_postings(db: AsyncSession) -> int:
    """Drop untouched postings nobody has seen for a while. Saved and tracked ones stay."""
    result = await db.execute(
        delete(JobPosting).where(
            JobPosting.last_seen_at < utcnow() - RETENTION,
            JobPosting.status.in_(("new", "dismissed")),
            JobPosting.application_id.is_(None),
        )
    )
    return int(result.rowcount or 0)  # type: ignore[attr-defined]


# --- filters -------------------------------------------------------------------------------


@dataclass
class FilterResult:
    passed: bool
    reasons: list[str]
    preferred: bool
    pay_vs_target: str | None  # above / within / below / None (unknown)
    distance_miles: float | None


def _mentions(haystack: str, phrase: str) -> bool:
    needle = words(phrase)
    return bool(needle) and f" {needle} " in f" {haystack} "


def _company_in(company: str, names: Sequence[str]) -> bool:
    """Whether a company is one of ``names``. Whole words, so "Meta" isn't "Metabolic", and
    "Amazon" is "Amazon Web Services"."""
    own = f" {company_key(company)} "
    return bool(own.strip()) and any(
        key and f" {key} " in own for key in (company_key(n) for n in names)
    )


def _in_location(location: str, wanted: str) -> bool:
    """Whether a job's location is ``wanted``: a city ("Seattle", "Seattle, WA"), a state
    ("WA", "Washington"), or a country."""
    mentioned = _mentions(words(location), wanted)
    places = [place_of(p) for p in split_places(location)]
    phrase = words(wanted)
    state = US_STATES.get(phrase, phrase)
    # "Washington" is the state, not Washington, DC. "New York" is as likely the city.
    if state in US_STATES.values() and phrase != "new york":
        known = [region for _, region in places if region]
        return state in known if known else mentioned
    if mentioned:
        return True
    if phrase in ("us", "usa", "united states"):
        return any(region in US_STATES.values() for _, region in places)
    city, region = place_of(wanted)
    return any(city == c and (not region or not r or region == r) for c, r in places if c)


haversine_miles = miles_between


def _money(cents: int) -> str:
    return f"${cents / 100:,.2f}".replace(".00", "")


def distance_from_home(p: JobPosting | Any, f: JobFilters) -> float | None:
    """Miles from home, by the posting's own coordinates or its city's."""
    if f.home_lat is None or f.home_lon is None:
        return None
    if p.lat is not None and p.lon is not None:
        return miles_between(f.home_lat, f.home_lon, p.lat, p.lon)
    return nearest_miles(f.home_lat, f.home_lon, p.location)


def evaluate(p: JobPosting | Any, f: JobFilters | None) -> FilterResult:
    """Apply hard filters. Unknown values (no pay posted, no location) never fail a filter
    unless the user asked for that explicitly (hide_unpaid_postings)."""
    reasons: list[str] = []
    if f is None:
        return FilterResult(True, [], False, None, None)
    has_pay = p.pay_min_cents is not None or p.pay_max_cents is not None
    top = bottom = None
    if has_pay and p.currency == "USD":  # the amounts you set are in dollars
        amounts = [
            hourly_cents(c, p.pay_period)
            for c in (p.pay_min_cents, p.pay_max_cents)
            if c is not None
        ]
        bottom, top = amounts[0], amounts[-1]
    text = words(f"{p.title} {p.description}") if f.exclude_keywords or f.require_keywords else ""

    if _company_in(p.company, f.blocked_companies):
        reasons.append("The company is on your blocked list.")
    for word in f.exclude_keywords:
        if _mentions(text, word):
            reasons.append(f'Mentions "{word}".')
            break
    if f.require_keywords and not any(_mentions(text, w) for w in f.require_keywords):
        reasons.append("Doesn't mention any of: " + ", ".join(f.require_keywords) + ".")

    mode_ok = {"remote": f.remote_ok, "hybrid": f.hybrid_ok, "onsite": f.onsite_ok}
    if p.work_mode and not mode_ok.get(p.work_mode, True):
        reasons.append(f"{MODE_LABEL[p.work_mode]} roles are turned off.")

    distance = None
    if p.work_mode != "remote":
        distance = distance_from_home(p, f)
        if f.radius_miles and distance is not None:
            if distance > f.radius_miles:
                reasons.append(
                    f"About {round(distance)} miles away (your limit is {f.radius_miles})."
                )
        elif (
            f.locations
            and p.location
            and not any(_in_location(p.location, loc) for loc in f.locations)
        ):
            reasons.append("Not in one of your locations.")

    if f.min_hourly_cents and top is not None and top < f.min_hourly_cents:
        reasons.append(
            f"Pays up to {_money(top)}/hr, below your {_money(f.min_hourly_cents)}/hr minimum."
        )
    elif not has_pay and f.hide_unpaid_postings:
        reasons.append("No pay range is posted.")

    excluded = [s for s in p.shifts if s in f.shifts_excluded]
    if excluded:
        reasons.append(f"Mentions {SHIFT_LABEL.get(excluded[0], excluded[0])}.")
    elif f.shifts_wanted and p.shifts and not set(p.shifts) & set(f.shifts_wanted):
        reasons.append("The schedule doesn't match the shifts you want.")

    if clearance_rank(p.clearance) > clearance_rank(f.clearance_held):
        reasons.append(f"Requires {CLEARANCE_LABEL.get(p.clearance or '', 'a')} clearance.")

    pay_vs_target = None
    if f.target_hourly_cents and top is not None and bottom is not None:
        if top < f.target_hourly_cents:
            pay_vs_target = "below"
        elif bottom >= f.target_hourly_cents:
            pay_vs_target = "above"
        else:
            pay_vs_target = "within"

    return FilterResult(
        passed=not reasons,
        reasons=reasons,
        preferred=_company_in(p.company, f.preferred_companies),
        pay_vs_target=pay_vs_target,
        distance_miles=round(distance, 1) if distance is not None else None,
    )


# --- stored filter results -------------------------------------------------------------------

# Raise this when evaluate() decides something differently, so stored results are redone.
FILTER_VERSION = 1
FILTER_CHUNK = 300
_FILTER_FIELDS = (
    "locations",
    "home_lat",
    "home_lon",
    "radius_miles",
    "remote_ok",
    "hybrid_ok",
    "onsite_ok",
    "min_hourly_cents",
    "hide_unpaid_postings",
    "shifts_wanted",
    "shifts_excluded",
    "exclude_keywords",
    "require_keywords",
    "clearance_held",
    "preferred_companies",
    "blocked_companies",
)


def filter_rev(f: JobFilters | None) -> str:
    """Identifies a set of filters. Stored with each posting's result."""
    values = {name: getattr(f, name) for name in _FILTER_FIELDS} if f is not None else None
    text = json.dumps([FILTER_VERSION, values], sort_keys=True)
    return hashlib.sha256(text.encode()).hexdigest()[:16]


async def refresh_filters(db: AsyncSession, user_id: uuid.UUID) -> str:
    """Bring every posting's stored filter result up to date with the user's filters, and
    return the current filter_rev. Commits. Quick when nothing changed."""
    filters = await db.get(JobFilters, user_id)
    rev = filter_rev(filters)
    while True:
        stale = (
            await db.execute(
                select(
                    JobPosting.id,
                    JobPosting.title,
                    JobPosting.company,
                    JobPosting.location,
                    JobPosting.description,
                    JobPosting.work_mode,
                    JobPosting.pay_min_cents,
                    JobPosting.pay_max_cents,
                    JobPosting.pay_period,
                    JobPosting.currency,
                    JobPosting.shifts,
                    JobPosting.clearance,
                    JobPosting.lat,
                    JobPosting.lon,
                )
                .where(JobPosting.user_id == user_id, JobPosting.filter_rev.is_distinct_from(rev))
                .order_by(JobPosting.id)
                .limit(FILTER_CHUNK)
                # Whatever is being changed elsewhere right now is left for the next time.
                .with_for_update(skip_locked=True)
            )
        ).all()
        if not stale:
            return rev
        # Reading hundreds of descriptions takes a while: keep other requests moving.
        done = await asyncio.to_thread(lambda rows: [evaluate(p, filters) for p in rows], stale)
        passed = [p.id for p, r in zip(stale, done, strict=True) if r.passed]
        preferred = [p.id for p, r in zip(stale, done, strict=True) if r.preferred]
        await db.execute(
            update(JobPosting)
            .where(JobPosting.user_id == user_id, JobPosting.id.in_([p.id for p in stale]))
            .values(
                filter_rev=rev,
                filter_passed=JobPosting.id.in_(passed),
                filter_preferred=JobPosting.id.in_(preferred),
                updated_at=JobPosting.updated_at,
            )
            .execution_options(synchronize_session=False)
        )
        await db.commit()


def is_expired(p: JobPosting, today: date) -> bool:
    return p.closes_on is not None and p.closes_on < today


def view_expression(today: date) -> Any:
    """Which list a posting is in, for SQL. Needs refresh_filters to have run."""
    return case(
        (JobPosting.status == "dismissed", "dismissed"),
        (JobPosting.freshness == "closed", "closed"),
        (JobPosting.status.in_(("saved", "tracked")), "saved"),
        (JobPosting.closes_on < today, "closed"),
        (JobPosting.filter_passed.is_(False), "filtered"),
        else_="matches",
    )
