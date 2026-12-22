# SPDX-License-Identifier: Apache-2.0
"""Discovery tables: sources, postings, sightings, filters, and the job queue."""

from __future__ import annotations

import uuid
from datetime import date, datetime
from typing import Any

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    Float,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    SmallInteger,
    String,
    Text,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import ARRAY, JSONB
from sqlalchemy.orm import Mapped, mapped_column

from careerline.db import Base, Timestamps, UUIDPk

SOURCE_KINDS = (
    "greenhouse",
    "lever",
    "ashby",
    "workable",
    "smartrecruiters",
    "recruitee",
    "personio",
    "adzuna",
    "usajobs",
    "jsearch",
    "rss",
    "remotive",
    "remoteok",
    "himalayas",
    "jobicy",
    "arbeitnow",
    "hn_hiring",
    "email_alerts",
    "workday",
)
POSTING_STATUSES = ("new", "saved", "dismissed", "tracked")
# Result of the last freshness check. NULL = not checked yet.
FRESHNESS = ("open", "closed", "unverified")
JOB_STATUSES = ("queued", "running", "done", "failed")


def _one_of(column: str, values: tuple[str, ...]) -> CheckConstraint:
    return CheckConstraint(f"{column} IN ({', '.join(repr(v) for v in values)})", name=column)


class JobSource(UUIDPk, Timestamps, Base):
    __tablename__ = "job_sources"
    __table_args__ = (
        UniqueConstraint("user_id", "id", name="uq_job_sources_user_id_id"),
        _one_of("kind", SOURCE_KINDS),
        CheckConstraint("interval_hours BETWEEN 1 AND 168", name="interval_hours"),
        Index("ix_job_sources_due", "enabled", "next_run_at"),
    )

    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True, nullable=False
    )
    kind: Mapped[str] = mapped_column(String(16), nullable=False)
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    enabled: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    config: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict, nullable=False)
    # API keys and similar, JSON-encoded then encrypted with the field cipher.
    secret_enc: Mapped[str | None] = mapped_column(Text)
    interval_hours: Mapped[int] = mapped_column(Integer, default=12, nullable=False)
    last_run_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    next_run_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_status: Mapped[str] = mapped_column(String(10), default="never", nullable=False)
    last_error: Mapped[str] = mapped_column(String(300), default="", nullable=False)
    last_found: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    last_new: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    # When the user last changed the config: a job that a narrower search no longer returns
    # hasn't been taken down.
    config_changed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class JobPosting(UUIDPk, Timestamps, Base):
    __tablename__ = "job_postings"
    __table_args__ = (
        UniqueConstraint("user_id", "id", name="uq_job_postings_user_id_id"),
        UniqueConstraint("user_id", "fingerprint", name="uq_job_postings_user_fingerprint"),
        ForeignKeyConstraint(
            ["user_id", "application_id"],
            ["applications.user_id", "applications.id"],
            name="fk_job_postings_application",
        ),
        _one_of("status", POSTING_STATUSES),
        CheckConstraint(
            "freshness IS NULL OR freshness IN ('open', 'closed', 'unverified')",
            name="freshness",
        ),
        Index("ix_job_postings_user_status", "user_id", "status"),
        Index("ix_job_postings_user_seen", "user_id", "first_seen_at"),
    )

    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    fingerprint: Mapped[str] = mapped_column(String(40), nullable=False)
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    company: Mapped[str] = mapped_column(String(200), default="", nullable=False)
    location: Mapped[str] = mapped_column(String(200), default="", nullable=False)
    work_mode: Mapped[str | None] = mapped_column(String(10))
    pay_min_cents: Mapped[int | None] = mapped_column(BigInteger)
    pay_max_cents: Mapped[int | None] = mapped_column(BigInteger)
    pay_period: Mapped[str | None] = mapped_column(String(4))
    currency: Mapped[str] = mapped_column(String(3), default="USD", nullable=False)
    shifts: Mapped[list[str]] = mapped_column(ARRAY(String(16)), default=list, nullable=False)
    clearance: Mapped[str | None] = mapped_column(String(16))
    employment_type: Mapped[str] = mapped_column(String(50), default="", nullable=False)
    # Untrusted text from the source; plain text only.
    description: Mapped[str] = mapped_column(Text, default="", nullable=False)
    url: Mapped[str] = mapped_column(String(500), default="", nullable=False)
    posted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    closes_on: Mapped[date | None] = mapped_column(Date)
    lat: Mapped[float | None] = mapped_column(Float)
    lon: Mapped[float | None] = mapped_column(Float)
    status: Mapped[str] = mapped_column(String(10), default="new", nullable=False)
    application_id: Mapped[uuid.UUID | None] = mapped_column()
    first_seen_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    last_seen_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    # Set once a new-match alert has considered this posting (sent or filtered out).
    notified_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # Freshness checks: is the posting still open? See discovery/freshness.py.
    freshness: Mapped[str | None] = mapped_column(String(10))
    checked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    closed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    closed_reason: Mapped[str] = mapped_column(
        String(200), default="", server_default="", nullable=False
    )
    # Closing-date reminders already sent: 3 (three days before) then 1 (the day before).
    closing_reminded: Mapped[int | None] = mapped_column(SmallInteger)
    # A closed job that opened again, and what changed at the source since it was first seen
    # (newest first, at most 5): [{"field", "old", "new", "at"}].
    reopened_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    changed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    changes: Mapped[list[dict[str, str]]] = mapped_column(
        JSONB, default=list, server_default=text("'[]'::jsonb"), nullable=False
    )
    # The filter result for the filters identified by filter_rev (see service.filter_rev), so
    # lists can be counted and paged by the database. NULL = not worked out yet.
    filter_rev: Mapped[str | None] = mapped_column(String(16))
    filter_passed: Mapped[bool | None] = mapped_column(Boolean)
    filter_preferred: Mapped[bool | None] = mapped_column(Boolean)


class PostingSighting(UUIDPk, Base):
    """Where a posting was seen. One posting can come from several sources."""

    __tablename__ = "posting_sightings"
    __table_args__ = (
        ForeignKeyConstraint(
            ["user_id", "posting_id"],
            ["job_postings.user_id", "job_postings.id"],
            ondelete="CASCADE",
            name="fk_posting_sightings_posting",
        ),
        ForeignKeyConstraint(
            ["user_id", "source_id"],
            ["job_sources.user_id", "job_sources.id"],
            ondelete="CASCADE",
            name="fk_posting_sightings_source",
        ),
        # NULL source_id = imported by hand; external_id is then the URL or a hash.
        UniqueConstraint(
            "user_id",
            "source_id",
            "external_id",
            name="uq_posting_sightings_external",
            postgresql_nulls_not_distinct=True,
        ),
        Index("ix_posting_sightings_posting", "posting_id"),
    )

    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    posting_id: Mapped[uuid.UUID] = mapped_column(nullable=False)
    source_id: Mapped[uuid.UUID | None] = mapped_column()
    source_label: Mapped[str] = mapped_column(String(100), default="", nullable=False)
    external_id: Mapped[str] = mapped_column(String(300), nullable=False)
    url: Mapped[str] = mapped_column(String(500), default="", nullable=False)
    # What this source said last time (title, pay, closing date), to notice real changes.
    seen_values: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    seen_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class JobFilters(Timestamps, Base):
    __tablename__ = "job_filters"

    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    locations: Mapped[list[str]] = mapped_column(ARRAY(String(100)), default=list, nullable=False)
    home_lat: Mapped[float | None] = mapped_column(Float)
    home_lon: Mapped[float | None] = mapped_column(Float)
    radius_miles: Mapped[int | None] = mapped_column(Integer)
    remote_ok: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    hybrid_ok: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    onsite_ok: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    min_hourly_cents: Mapped[int | None] = mapped_column(BigInteger)
    target_hourly_cents: Mapped[int | None] = mapped_column(BigInteger)
    hide_unpaid_postings: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    shifts_wanted: Mapped[list[str]] = mapped_column(
        ARRAY(String(16)), default=list, nullable=False
    )
    shifts_excluded: Mapped[list[str]] = mapped_column(
        ARRAY(String(16)), default=list, nullable=False
    )
    exclude_keywords: Mapped[list[str]] = mapped_column(
        ARRAY(String(100)), default=list, nullable=False
    )
    require_keywords: Mapped[list[str]] = mapped_column(
        ARRAY(String(100)), default=list, nullable=False
    )
    clearance_held: Mapped[str] = mapped_column(String(16), default="none", nullable=False)
    preferred_companies: Mapped[list[str]] = mapped_column(
        ARRAY(String(200)), default=list, nullable=False
    )
    blocked_companies: Mapped[list[str]] = mapped_column(
        ARRAY(String(200)), default=list, nullable=False
    )
    # Points added to the fit score per employer sector and posting label. Missing keys use
    # the defaults in discovery/employers.py.
    score_weights: Mapped[dict[str, int]] = mapped_column(
        JSONB, default=dict, server_default=text("'{}'::jsonb"), nullable=False
    )
    # The user's employer list: [{"name": ..., "sector": ...}]. NULL until first saved (the
    # list is then seeded from preferred_companies).
    employer_sectors: Mapped[list[dict[str, str]] | None] = mapped_column(JSONB)


class QueuedJob(Base):
    """A background job. Claimed with SELECT ... FOR UPDATE SKIP LOCKED."""

    __tablename__ = "jobs"
    __table_args__ = (
        _one_of("status", JOB_STATUSES),
        Index("ix_jobs_ready", "status", "run_after"),
        # Only one queued/running job per dedupe key (e.g. one fetch per source).
        Index(
            "uq_jobs_active_dedupe",
            "dedupe_key",
            unique=True,
            postgresql_where=text("status IN ('queued', 'running') AND dedupe_key IS NOT NULL"),
        ),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    user_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    kind: Mapped[str] = mapped_column(String(40), nullable=False)
    payload: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict, nullable=False)
    dedupe_key: Mapped[str | None] = mapped_column(String(200))
    status: Mapped[str] = mapped_column(String(10), default="queued", nullable=False)
    run_after: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    attempts: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    max_attempts: Mapped[int] = mapped_column(Integer, default=3, nullable=False)
    last_error: Mapped[str] = mapped_column(String(500), default="", nullable=False)
    locked_by: Mapped[str] = mapped_column(String(100), default="", nullable=False)
    locked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # Asked for again while it was running: queue it once more at this time when it's done.
    rerun_after: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
