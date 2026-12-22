# SPDX-License-Identifier: Apache-2.0
"""The user's own calendar day. The server's clock is UTC, which is already tomorrow on a
US evening, so anything that means "today" to a person goes through here."""

from __future__ import annotations

import uuid
from datetime import UTC, date, datetime
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from careerline.notify.models import NotificationSettings


async def user_zone(db: AsyncSession, user_id: uuid.UUID) -> ZoneInfo:
    """The time zone from the user's notification settings, or UTC when none is set."""
    name = await db.scalar(
        select(NotificationSettings.timezone).where(NotificationSettings.user_id == user_id)
    )
    try:
        return ZoneInfo(name or "UTC")
    except (KeyError, ValueError, OSError):
        return ZoneInfo("UTC")


async def user_today(db: AsyncSession, user_id: uuid.UUID, now: datetime | None = None) -> date:
    return (now or datetime.now(UTC)).astimezone(await user_zone(db, user_id)).date()
