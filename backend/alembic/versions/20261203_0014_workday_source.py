# SPDX-License-Identifier: Apache-2.0
"""discovery: Workday career-site source

Revision ID: 0014
Revises: 0013
Create Date: 2026-12-03 12:00:00.000000
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0014"
down_revision: str | None = "0013"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

OLD = (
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
)
NEW = (*OLD, "workday")


def _kinds(values: tuple[str, ...]) -> None:
    op.drop_constraint(op.f("ck_job_sources_kind"), "job_sources", type_="check")
    allowed = ", ".join(f"'{v}'" for v in values)
    op.create_check_constraint(op.f("ck_job_sources_kind"), "job_sources", f"kind IN ({allowed})")


def upgrade() -> None:
    _kinds(NEW)


def downgrade() -> None:
    op.execute("DELETE FROM job_sources WHERE kind = 'workday'")
    _kinds(OLD)
