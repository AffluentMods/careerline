# SPDX-License-Identifier: Apache-2.0
"""tracker: sent copies; ai: prices the user enters; assistant: full proposal details

Revision ID: 0016
Revises: 0015
Create Date: 2026-12-22 12:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0016"
down_revision: str | None = "0015"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "attachments",
        sa.Column("sent_copy", sa.Boolean(), server_default=sa.false(), nullable=False),
    )
    op.add_column("ai_settings", sa.Column("price_input_per_mtok", sa.Float(), nullable=True))
    op.add_column("ai_settings", sa.Column("price_output_per_mtok", sa.Float(), nullable=True))
    op.add_column(
        "pending_actions",
        sa.Column(
            "details",
            postgresql.JSONB(),
            server_default=sa.text("'[]'::jsonb"),
            nullable=False,
        ),
    )


def downgrade() -> None:
    op.drop_column("pending_actions", "details")
    op.drop_column("ai_settings", "price_output_per_mtok")
    op.drop_column("ai_settings", "price_input_per_mtok")
    op.drop_column("attachments", "sent_copy")
