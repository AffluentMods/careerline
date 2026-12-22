# SPDX-License-Identifier: Apache-2.0
"""Building and delivering notifications: the daily digest and new-match alerts."""

from __future__ import annotations

import json
import logging
import uuid
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy import ColumnElement, and_, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from careerline.ai.models import JobScore
from careerline.config import Settings
from careerline.discovery.employers import SECTOR_LABEL, classify, employer_list
from careerline.discovery.models import JobFilters, JobPosting, JobSource, PostingSighting
from careerline.discovery.service import MODE_LABEL, evaluate
from careerline.net import SafeFetcher
from careerline.notify import senders
from careerline.notify.models import NotificationLog, NotificationSettings, setting_context
from careerline.notify.senders import Item, Message, Section, SendError, SmtpConfig
from careerline.security.crypto import FieldCipher
from careerline.tracker.service import agenda_items

log = logging.getLogger("careerline.notify")

MAX_MATCHES = 10
MATCH_WINDOW = timedelta(days=7)
# The digest covers what happened since the last one went out (or the last day), at most
# the last three days.
DIGEST_SINCE = timedelta(hours=24)
DIGEST_MAX_SINCE = timedelta(days=3)
DIGEST_CLOSING_DAYS = 7
DIGEST_LIMIT = 10


def zone(name: str) -> ZoneInfo:
    try:
        return ZoneInfo(name)
    except (ZoneInfoNotFoundError, ValueError):
        return ZoneInfo("UTC")


def local_now(row: NotificationSettings, now: datetime | None = None) -> datetime:
    return (now or datetime.now(UTC)).astimezone(zone(row.timezone))


async def get_row(db: AsyncSession, user_id: uuid.UUID) -> NotificationSettings:
    row = await db.get(NotificationSettings, user_id)
    if row is None:
        row = NotificationSettings(
            user_id=user_id,
            timezone="UTC",
            digest_enabled=False,
            digest_hour=6,
            matches_enabled=False,
            match_min_score=80,
            closing_enabled=True,
            interviews_enabled=True,
            interview_lead_minutes=60,
            changes_enabled=True,
            email_enabled=False,
            ntfy_enabled=False,
            webhook_enabled=False,
            webhook_kind="discord",
        )
        db.add(row)
    return row


@dataclass
class Channels:
    email_to: str = ""
    ntfy_url: str = ""
    ntfy_token: str = ""
    webhook_url: str = ""
    smtp: dict[str, Any] = field(default_factory=dict)


def secrets_of(cipher: FieldCipher, row: NotificationSettings) -> Channels:
    def dec(value: str | None, field_name: str) -> str:
        return cipher.decrypt(value, setting_context(row.user_id, field_name)) if value else ""

    smtp_json = dec(row.smtp_enc, "smtp")
    return Channels(
        email_to=dec(row.email_to_enc, "email_to"),
        ntfy_url=dec(row.ntfy_url_enc, "ntfy_url"),
        ntfy_token=dec(row.ntfy_token_enc, "ntfy_token"),
        webhook_url=dec(row.webhook_url_enc, "webhook_url"),
        smtp=json.loads(smtp_json) if smtp_json else {},
    )


def own_smtp(ch: Channels) -> SmtpConfig | None:
    """The user's own mail server, when they've set one up."""
    s = ch.smtp
    if not s.get("host"):
        return None
    return SmtpConfig(
        host=str(s["host"]),
        port=int(s.get("port") or 587),
        security=str(s.get("security") or "starttls"),
        username=str(s.get("username") or ""),
        password=str(s.get("password") or ""),
        sender=str(s.get("from_address") or s.get("username") or ""),
    )


def email_server(ch: Channels, settings: Settings) -> str:
    """Which mail server email goes through: "own", "server" (the instance's) or "none"."""
    if own_smtp(ch) is not None:
        return "own"
    return "server" if settings.smtp_enabled else "none"


def enabled_channels(row: NotificationSettings, ch: Channels, settings: Settings) -> list[str]:
    out = []
    if row.email_enabled and ch.email_to and email_server(ch, settings) != "none":
        out.append("email")
    if row.ntfy_enabled and ch.ntfy_url:
        out.append("ntfy")
    if row.webhook_enabled and ch.webhook_url:
        out.append("webhook")
    return out


async def send_one(
    channel: str,
    row: NotificationSettings,
    ch: Channels,
    msg: Message,
    settings: Settings,
    fetcher: SafeFetcher,
) -> None:
    if channel == "email":
        if not ch.email_to:
            raise SendError("Add an email address first.")
        own = own_smtp(ch)
        if own is not None:
            # A user's own server is checked like any outbound address (no private
            # networks unless allowed) and the connection is pinned to the checked address.
            config = await senders.pin_smtp(own, fetcher.resolver, fetcher.allow_private)
        elif settings.smtp_enabled:
            config = SmtpConfig.from_settings(settings)
        else:
            raise SendError("Set up a mail server first.")
        await senders.send_email(config, ch.email_to, msg)
    elif channel == "ntfy":
        if not ch.ntfy_url:
            raise SendError("Add an ntfy topic address first.")
        await senders.send_ntfy(fetcher, ch.ntfy_url, ch.ntfy_token, msg)
    elif channel == "webhook":
        if not ch.webhook_url:
            raise SendError("Add a webhook address first.")
        await senders.send_webhook(fetcher, row.webhook_kind, ch.webhook_url, msg)
    else:  # pragma: no cover - validated by the API
        raise SendError("Unknown channel.")


async def deliver(
    db: AsyncSession,
    row: NotificationSettings,
    cipher: FieldCipher,
    settings: Settings,
    fetcher: SafeFetcher,
    msg: Message,
    channels: list[str] | None = None,
) -> dict[str, str | None]:
    """Send on each channel and log the outcome. Returns {channel: error or None}.
    The caller commits. Errors are our own wording and never include secrets."""
    ch = secrets_of(cipher, row)
    results: dict[str, str | None] = {}
    for channel in channels if channels is not None else enabled_channels(row, ch, settings):
        try:
            await send_one(channel, row, ch, msg, settings, fetcher)
            results[channel] = None
        except SendError as exc:
            results[channel] = str(exc)
        except Exception:
            # One channel's trouble must not keep the others from sending.
            log.exception("sending %s on %s failed", msg.kind, channel)
            results[channel] = "Something went wrong. The server's log says what."
        db.add(
            NotificationLog(
                user_id=row.user_id,
                kind=msg.kind,
                channel=channel,
                ok=results[channel] is None,
                title=senders.clean(msg.title, 200),
                detail=(results[channel] or "")[:300],
            )
        )
    return results


def _link(settings: Settings, path: str) -> str:
    return f"{settings.public_url.rstrip('/')}{path}" if settings.public_url else ""


link_to = _link


def _day(d: date) -> str:
    return d.strftime("%a %b ") + str(d.day)


def day_text(day: date, today: date) -> str:
    return _when(day, today)


def _when(due: date, today: date) -> str:
    if due < today:
        days = (today - due).days
        return f"Overdue {days} day{'s' if days != 1 else ''}"
    if due == today:
        return "Today"
    if due == today + timedelta(days=1):
        return "Tomorrow"
    return _day(due)


def _plural(n: int, word: str, plural: str = "") -> str:
    return f"{n} {word if n == 1 else plural or word + 's'}"


def pay_text(p: JobPosting) -> str:
    if p.pay_min_cents is None and p.pay_max_cents is None:
        return ""
    unit = "/hr" if p.pay_period == "hour" else "/yr"
    lo = (p.pay_min_cents if p.pay_min_cents is not None else p.pay_max_cents or 0) / 100
    hi = (p.pay_max_cents if p.pay_max_cents is not None else p.pay_min_cents or 0) / 100

    sign = "$" if p.currency == "USD" else f"{p.currency} "

    def fmt(v: float) -> str:
        text = f"{v / 1000:.0f}k" if unit == "/yr" else f"{v:,.2f}".replace(".00", "")
        return sign + text

    return f"{fmt(lo)}{'' if hi == lo else '-' + fmt(hi)}{unit}"


def _job(p: JobPosting) -> str:
    return f"{p.title}{' at ' + p.company if p.company else ''}"


async def _first_sources(
    db: AsyncSession, user_id: uuid.UUID, posting_ids: list[uuid.UUID]
) -> dict[uuid.UUID, str]:
    if not posting_ids:
        return {}
    rows = await db.execute(
        select(PostingSighting.posting_id, PostingSighting.source_label)
        .where(PostingSighting.user_id == user_id, PostingSighting.posting_id.in_(posting_ids))
        .order_by(PostingSighting.seen_at)
    )
    out: dict[uuid.UUID, str] = {}
    for posting_id, label in rows.all():
        out.setdefault(posting_id, label)
    return out


def match_detail(p: JobPosting, distance: float | None, source: str, sector: str = "") -> str:
    """Sector, location, pay, distance and source, for one match."""
    where = p.location or (MODE_LABEL.get(p.work_mode or "", "") if p.work_mode else "")
    if p.work_mode == "remote" and p.location and "remote" not in p.location.lower():
        where = f"{p.location} (remote)"
    parts = [
        SECTOR_LABEL.get(sector, "") if sector and sector != "private" else "",
        where,
        pay_text(p),
        f"{round(distance)} mi away" if distance is not None and p.work_mode != "remote" else "",
        f"via {source}" if source else "",
    ]
    return " · ".join(x for x in parts if x)


def _posting_link(settings: Settings, p: JobPosting) -> str:
    return _link(settings, f"/jobs/postings/{p.id}")


def digest_since(row: NotificationSettings, now: datetime) -> datetime:
    if row.last_digest_at is None:
        return now - DIGEST_SINCE
    return max(row.last_digest_at, now - DIGEST_MAX_SINCE)


def open_match(row: NotificationSettings, today: date) -> ColumnElement[bool]:
    """New postings worth telling the user about: a high enough score, still open, and not
    past their closing date. Join JobScore."""
    return and_(
        JobPosting.user_id == row.user_id,
        JobPosting.status == "new",
        JobPosting.freshness.is_distinct_from("closed"),
        or_(JobPosting.closes_on.is_(None), JobPosting.closes_on >= today),
        JobScore.score >= row.match_min_score,
    )


async def digest_matches(
    db: AsyncSession,
    row: NotificationSettings,
    settings: Settings,
    since: datetime,
    today: date,
) -> Section | None:
    """New postings since yesterday that pass the filters and reach the match threshold."""
    rows = await db.execute(
        select(JobPosting, JobScore.score)
        .join(
            JobScore,
            (JobScore.user_id == JobPosting.user_id) & (JobScore.posting_id == JobPosting.id),
        )
        .where(open_match(row, today), JobPosting.first_seen_at >= since)
        .order_by(JobScore.score.desc(), JobPosting.first_seen_at.desc())
        .limit(200)
    )
    filters = await db.get(JobFilters, row.user_id)
    employers, _ = employer_list(filters)
    picked: list[tuple[JobPosting, int, float | None]] = []
    for p, score in rows.all():
        result = evaluate(p, filters)
        if result.passed:
            picked.append((p, int(score), result.distance_miles))
    if not picked:
        return None
    shown = picked[:DIGEST_LIMIT]
    sources = await _first_sources(db, row.user_id, [p.id for p, _, _ in shown])
    return Section(
        heading=f"New matches ({len(picked)})",
        items=[
            Item(
                text=f"{score} · {_job(p)}",
                detail=match_detail(
                    p,
                    distance,
                    sources.get(p.id, ""),
                    classify(p.company, p.description, employers).sector,
                ),
                link=_posting_link(settings, p),
            )
            for p, score, distance in shown
        ],
        more=len(picked) - len(shown),
    )


async def digest_closing(
    db: AsyncSession, user_id: uuid.UUID, today: date, settings: Settings
) -> Section | None:
    """Saved and tracked jobs that close within the week."""
    postings = list(
        await db.scalars(
            select(JobPosting)
            .where(
                JobPosting.user_id == user_id,
                JobPosting.status.in_(("saved", "tracked")),
                JobPosting.closes_on.is_not(None),
                JobPosting.closes_on >= today,
                JobPosting.closes_on <= today + timedelta(days=DIGEST_CLOSING_DAYS),
                JobPosting.freshness.is_distinct_from("closed"),
            )
            .order_by(JobPosting.closes_on, JobPosting.title)
        )
    )
    if not postings:
        return None

    def when(d: date) -> str:
        left = (d - today).days
        if left == 0:
            return "Closes today"
        if left == 1:
            return "Closes tomorrow"
        return f"Closes {_day(d)} (in {left} days)"

    shown = postings[:DIGEST_LIMIT]
    return Section(
        heading=f"Closing within {DIGEST_CLOSING_DAYS} days ({len(postings)})",
        items=[
            Item(text=_job(p), detail=when(p.closes_on), link=_posting_link(settings, p))
            for p in shown
            if p.closes_on is not None
        ],
        more=len(postings) - len(shown),
    )


def _cares_about(row: NotificationSettings) -> ColumnElement[bool]:
    """Jobs the user saved or tracks, and good matches. Outer join JobScore."""
    return or_(
        JobPosting.status.in_(("saved", "tracked")),
        and_(JobPosting.status == "new", JobScore.score >= row.match_min_score),
    )


_SCORE_JOIN = and_(JobScore.user_id == JobPosting.user_id, JobScore.posting_id == JobPosting.id)


def _short_day(value: str) -> str:
    try:
        return _day(date.fromisoformat(value))
    except ValueError:
        return value


def change_text(change: dict[str, Any]) -> str:
    """One line for the digest, or "" for changes that aren't worth a line."""
    old, new = str(change.get("old") or ""), str(change.get("new") or "")
    match change.get("field"):
        case "reopened":
            return "Open again"
        case "pay" if new and not old:
            return f"Pay added: {new}"
        case "closes_on" if new and old:
            return f"Closing date moved from {_short_day(old)} to {_short_day(new)}"
        case "closes_on" if new:
            return f"Closing date added: {_short_day(new)}"
    return ""


async def digest_changes(
    db: AsyncSession, row: NotificationSettings, settings: Settings, since: datetime
) -> Section | None:
    """Jobs that reopened, added pay or moved their closing date since the last digest."""
    filters = await db.get(JobFilters, row.user_id)
    items: list[Item] = []
    for p in await db.scalars(
        select(JobPosting)
        .outerjoin(JobScore, _SCORE_JOIN)
        .where(
            JobPosting.user_id == row.user_id,
            JobPosting.changed_at >= since,
            JobPosting.freshness.is_distinct_from("closed"),
            _cares_about(row),
        )
        .order_by(JobPosting.changed_at.desc())
        .limit(200)
    ):
        said: dict[str, str] = {}
        for change in p.changes or []:  # newest first
            try:
                at = datetime.fromisoformat(str(change.get("at")))
            except ValueError:
                continue
            text = change_text(change)
            if at >= since and text:
                said.setdefault(str(change.get("field")), text)
        if said and (p.status != "new" or evaluate(p, filters).passed):
            items.append(
                Item(text=_job(p), detail=". ".join(said.values()), link=_posting_link(settings, p))
            )
    if not items:
        return None
    return Section(
        heading=f"Changed ({len(items)})",
        items=items[:DIGEST_LIMIT],
        more=max(0, len(items) - DIGEST_LIMIT),
    )


async def digest_closed(
    db: AsyncSession, row: NotificationSettings, since: datetime, settings: Settings
) -> Section | None:
    """Jobs found closed since yesterday: saved and tracked ones, and good matches."""
    postings = list(
        await db.scalars(
            select(JobPosting)
            .outerjoin(JobScore, _SCORE_JOIN)
            .where(
                JobPosting.user_id == row.user_id,
                _cares_about(row),
                JobPosting.freshness == "closed",
                JobPosting.closed_at >= since,
            )
            .order_by(JobPosting.closed_at.desc())
        )
    )
    if not postings:
        return None
    shown = postings[:DIGEST_LIMIT]
    return Section(
        heading=f"No longer open ({len(postings)})",
        items=[
            Item(
                text=_job(p),
                detail=p.closed_reason + (" In your tracker." if p.status == "tracked" else ""),
                link=_posting_link(settings, p),
            )
            for p in shown
        ],
        more=len(postings) - len(shown),
    )


async def digest_source_errors(
    db: AsyncSession, user_id: uuid.UUID, settings: Settings
) -> Section | None:
    sources = list(
        await db.scalars(
            select(JobSource)
            .where(
                JobSource.user_id == user_id,
                JobSource.enabled.is_(True),
                JobSource.last_status == "error",
            )
            .order_by(JobSource.name)
        )
    )
    if not sources:
        return None
    link = _link(settings, "/jobs/sources")
    return Section(
        heading=f"Sources with errors ({len(sources)})",
        items=[Item(text=s.name, detail=s.last_error, link=link) for s in sources[:DIGEST_LIMIT]],
        more=max(0, len(sources) - DIGEST_LIMIT),
    )


async def digest_agenda(db: AsyncSession, user_id: uuid.UUID, today: date) -> Section | None:
    """What's overdue, due today, and due tomorrow in the tracker."""
    items = await agenda_items(db, user_id, until=today + timedelta(days=1))
    if not items:
        return None
    items.sort(key=lambda i: (i.due_on, i.due_time is None, i.due_time))
    entries = []
    for i in items[:20]:
        where = f" ({i.company})" if i.company and i.company not in i.title else ""
        entries.append(Item(text=f"{_when(i.due_on, today)}: {i.title}{where}"))
    return Section(heading=f"To do ({len(items)})", items=entries, more=max(0, len(items) - 20))


async def build_digest(
    db: AsyncSession,
    row: NotificationSettings,
    today: date,
    settings: Settings,
    now: datetime | None = None,
    since: datetime | None = None,
) -> Message | None:
    """The morning digest: to-dos, new matches, jobs that changed, close soon or closed, and
    sources with errors. None when there's nothing to say."""
    now = now or datetime.now(UTC)
    since = since or now - DIGEST_SINCE
    user_id = row.user_id
    agenda = await digest_agenda(db, user_id, today)
    matches = await digest_matches(db, row, settings, since, today)
    changes = await digest_changes(db, row, settings, since) if row.changes_enabled else None
    closing = await digest_closing(db, user_id, today, settings)
    closed = await digest_closed(db, row, since, settings)
    errors = await digest_source_errors(db, user_id, settings)
    sections = [s for s in (agenda, matches, changes, closing, closed, errors) if s is not None]
    if not sections:
        return None
    parts = []
    if agenda is not None:
        n = len(agenda.items) + agenda.more
        overdue = sum(i.text.startswith("Overdue") for i in agenda.items)
        parts.append(_plural(n, "thing") + " to do" + (f" ({overdue} overdue)" if overdue else ""))
    if matches is not None:
        parts.append(_plural(len(matches.items) + matches.more, "new match", "new matches"))
    if changes is not None:
        parts.append(f"{len(changes.items) + changes.more} changed")
    if closing is not None:
        parts.append(f"{len(closing.items) + closing.more} closing soon")
    if closed is not None:
        parts.append(f"{len(closed.items) + closed.more} closed")
    if errors is not None:
        parts.append(_plural(len(errors.items) + errors.more, "source error"))
    link = _link(settings, "/tracker/agenda" if sections == [agenda] else "/jobs/matches")
    return Message(
        kind="digest", title="CareerLine: " + ", ".join(parts), link=link, sections=sections
    )


def unsent_match(row: NotificationSettings, now: datetime) -> ColumnElement[bool]:
    return and_(
        open_match(row, local_now(row, now).date()),
        JobPosting.notified_at.is_(None),
        JobPosting.first_seen_at >= now - MATCH_WINDOW,
    )


async def match_candidates(
    db: AsyncSession, row: NotificationSettings, now: datetime
) -> list[tuple[JobPosting, int]]:
    rows = await db.execute(
        select(JobPosting, JobScore.score)
        .join(
            JobScore,
            (JobScore.user_id == JobPosting.user_id) & (JobScore.posting_id == JobPosting.id),
        )
        .where(unsent_match(row, now))
        .order_by(JobScore.score.desc(), JobPosting.first_seen_at.desc())
        .limit(200)
    )
    return [(p, int(s)) for p, s in rows.all()]


async def build_matches(
    db: AsyncSession, row: NotificationSettings, settings: Settings, now: datetime
) -> tuple[Message | None, list[JobPosting]]:
    """New postings that pass the filters and score at or above the threshold.

    Returns the message (None when nothing qualifies) and every posting considered, so the
    caller can mark them all and never look at them again."""
    candidates = await match_candidates(db, row, now)
    if not candidates:
        return None, []
    filters = await db.get(JobFilters, row.user_id)
    employers, _ = employer_list(filters)
    picked = []
    for p, s in candidates:
        result = evaluate(p, filters)
        if result.passed:
            picked.append((p, s, result.distance_miles))
    total = len(picked)
    picked = picked[:MAX_MATCHES]
    considered = [p for p, _ in candidates]
    if not picked:
        return None, considered
    sources = await _first_sources(db, row.user_id, [p.id for p, _, _ in picked])
    section = Section(
        heading="New matches",
        items=[
            Item(
                text=f"{s} · {_job(p)}",
                detail=match_detail(
                    p,
                    distance,
                    sources.get(p.id, ""),
                    classify(p.company, p.description, employers).sector,
                ),
                link=_posting_link(settings, p),
            )
            for p, s, distance in picked
        ],
        more=total - len(picked),
    )
    title = f"CareerLine: {_plural(total, 'new job match', 'new job matches')}"
    msg = Message(
        kind="matches", title=title, sections=[section], link=_link(settings, "/jobs/matches")
    )
    return msg, considered


def test_message(settings: Settings) -> Message:
    return Message(
        kind="test",
        title="CareerLine test notification",
        lines=["Notifications are working. Your digest and job matches will look like this."],
        sections=[
            Section(
                heading="New matches (example)",
                items=[
                    Item(
                        text="92 · Example Analyst at Example City",
                        detail="Tacoma, WA · $85k-$105k/yr · 4 mi away · via Example",
                    )
                ],
            )
        ],
        link=_link(settings, "/settings/notifications"),
    )
