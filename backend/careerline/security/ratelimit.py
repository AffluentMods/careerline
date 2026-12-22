# SPDX-License-Identifier: Apache-2.0
"""Sliding-window rate limiting stored in Postgres (no Redis needed)."""

from __future__ import annotations

import hashlib
import math
import secrets
from datetime import UTC, datetime, timedelta

from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from careerline.errors import ApiError
from careerline.models import RateLimitHit


async def check_and_hit(db: AsyncSession, key: str, limit: int, window: timedelta) -> None:
    """Record a hit for ``key``; raise 429 if the window already holds ``limit`` hits.

    The caller must commit the session so the hit is saved even if the request
    later fails. Checks for the same key wait for each other until that commit, so a burst of
    parallel requests can't all pass on the same count: commit before slow work.
    """
    lock_id = int.from_bytes(hashlib.sha256(key.encode()).digest()[:8], "big", signed=True)
    await db.execute(select(func.pg_advisory_xact_lock(lock_id)))
    now = datetime.now(UTC)
    count, oldest = (
        await db.execute(
            select(func.count(), func.min(RateLimitHit.created_at)).where(
                RateLimitHit.key == key, RateLimitHit.created_at > now - window
            )
        )
    ).one()
    if count >= limit:
        wait = (oldest + window - now).total_seconds() if oldest else window.total_seconds()
        raise ApiError(
            429,
            "rate_limited",
            "Too many attempts. Please wait and try again.",
            retry_after=max(1, math.ceil(wait)),
        )
    db.add(RateLimitHit(key=key))
    # Prune old rows now and then rather than running a separate job.
    if secrets.randbelow(100) == 0:
        await db.execute(
            delete(RateLimitHit).where(RateLimitHit.created_at < now - timedelta(days=1))
        )
