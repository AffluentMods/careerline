# SPDX-License-Identifier: Apache-2.0
"""discovery: freshness checks for postings, and closing-date reminders

Revision ID: 0012
Revises: 0011
Create Date: 2026-12-02 12:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0012"
down_revision: str | None = "0011"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("job_postings", sa.Column("freshness", sa.String(length=10), nullable=True))
    op.add_column("job_postings", sa.Column("checked_at", sa.DateTime(timezone=True)))
    op.add_column("job_postings", sa.Column("closed_at", sa.DateTime(timezone=True)))
    op.add_column(
        "job_postings",
        sa.Column("closed_reason", sa.String(length=200), server_default="", nullable=False),
    )
    op.add_column("job_postings", sa.Column("closing_reminded", sa.SmallInteger()))
    op.create_check_constraint(
        op.f("ck_job_postings_freshness"),
        "job_postings",
        "freshness IS NULL OR freshness IN ('open', 'closed', 'unverified')",
    )
    op.add_column(
        "notification_settings",
        sa.Column("closing_enabled", sa.Boolean(), server_default=sa.true(), nullable=False),
    )
    op.add_column("notification_settings", sa.Column("last_closing_on", sa.Date()))


def downgrade() -> None:
    op.drop_column("notification_settings", "last_closing_on")
    op.drop_column("notification_settings", "closing_enabled")
    op.drop_constraint(op.f("ck_job_postings_freshness"), "job_postings", type_="check")
    for column in ("closing_reminded", "closed_reason", "closed_at", "checked_at", "freshness"):
        op.drop_column("job_postings", column)
