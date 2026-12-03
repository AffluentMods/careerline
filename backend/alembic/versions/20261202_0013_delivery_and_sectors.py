# SPDX-License-Identifier: Apache-2.0
"""notify: a user's own mail server; scoring: employer sectors and score adjustments

Revision ID: 0013
Revises: 0012
Create Date: 2026-12-02 18:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0013"
down_revision: str | None = "0012"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("notification_settings", sa.Column("smtp_enc", sa.Text()))
    op.add_column("notification_settings", sa.Column("last_digest_at", sa.DateTime(timezone=True)))
    op.add_column("job_scores", sa.Column("base_score", sa.Integer()))
    op.add_column(
        "job_scores",
        sa.Column(
            "adjustments",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'[]'::jsonb"),
            nullable=False,
        ),
    )
    op.add_column(
        "job_filters",
        sa.Column(
            "score_weights",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'{}'::jsonb"),
            nullable=False,
        ),
    )
    op.add_column(
        "job_filters", sa.Column("employer_sectors", postgresql.JSONB(astext_type=sa.Text()))
    )


def downgrade() -> None:
    op.drop_column("job_filters", "employer_sectors")
    op.drop_column("job_filters", "score_weights")
    op.drop_column("job_scores", "adjustments")
    op.drop_column("job_scores", "base_score")
    op.drop_column("notification_settings", "last_digest_at")
    op.drop_column("notification_settings", "smtp_enc")
