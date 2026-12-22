# SPDX-License-Identifier: Apache-2.0
"""Insights API: analytics over the user's own tracker data."""

from __future__ import annotations

from datetime import date, timedelta
from typing import Any

from fastapi import APIRouter, Depends, Query

from careerline.auth.sessions import DB, CurrentUser, csrf_protect
from careerline.insights import service
from careerline.localtime import user_today

router = APIRouter(
    prefix="/api/v1/insights", tags=["insights"], dependencies=[Depends(csrf_protect)]
)


@router.get("")
async def insights(
    auth: CurrentUser,
    db: DB,
    days: int | None = Query(default=None, ge=1, le=3650),
    today: date | None = None,
) -> dict[str, Any]:
    """``days`` limits to applications applied (or added) in that many days; omit for all."""
    now = today or await user_today(db, auth.user.id)
    since = now - timedelta(days=days) if days else None
    facts = await service.load(db, auth.user.id, since)
    return {"days": days, "today": now.isoformat(), **service.summarize(facts, now)}
