# SPDX-License-Identifier: Apache-2.0
"""Scheduled backups run in the worker."""

from __future__ import annotations

import logging
from datetime import timedelta

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from careerline.ai.jobs import allow_private_for
from careerline.data import backup
from careerline.discovery.models import QueuedJob
from careerline.models import User
from careerline.notify import service
from careerline.notify.models import NotificationSettings
from careerline.notify.senders import Message
from careerline.worker import queue
from careerline.worker.runner import SCHEDULE_HOOKS, PermanentError, WorkerContext, handler

log = logging.getLogger(__name__)


async def schedule_backup(ctx: WorkerContext, db: AsyncSession) -> int:
    settings = ctx.settings
    if settings.backup_dir is None:
        return 0
    interval = timedelta(hours=settings.backup_interval_hours)
    now = queue.utcnow()
    latest = backup.list_backups(settings.backup_dir)
    if latest and now - latest[0].created_at < interval:
        return 0
    # Don't retry a failing backup every 30 seconds: once per interval is enough.
    recent = await db.scalar(
        select(QueuedJob.id).where(
            QueuedJob.kind == "backup",
            QueuedJob.dedupe_key == "backup",
            QueuedJob.created_at > now - interval,
        )
    )
    if recent is not None:
        return 0
    await queue.enqueue(db, "backup", {}, dedupe_key="backup", max_attempts=2)
    return 1


SCHEDULE_HOOKS.append(schedule_backup)


@handler("backup")
async def run_backup(ctx: WorkerContext, job: QueuedJob) -> None:
    try:
        made = await backup.create_backup(ctx.sessionmaker, ctx.settings)
    except backup.BackupError as exc:
        await _tell_owner(ctx, str(exc))
        raise PermanentError(str(exc)) from None
    except Exception as exc:
        if job.attempts >= job.max_attempts:
            reason = (exc.strerror if isinstance(exc, OSError) else "") or type(exc).__name__
            await _tell_owner(ctx, f"The backup couldn't be written: {reason}.")
        raise
    log.info("backup written: %s (%d bytes)", made.name, made.size)
    directory = ctx.settings.backup_dir
    if directory is not None and (problem := backup.copy_error(directory)):
        await _tell_owner(ctx, problem)


async def _tell_owner(ctx: WorkerContext, problem: str) -> None:
    """Send the owner a message on every channel they turned on. Never raises: the backup's
    own outcome matters more."""
    try:
        async with ctx.sessionmaker() as db:
            rows = await db.scalars(
                select(NotificationSettings)
                .join(User, User.id == NotificationSettings.user_id)
                .where(User.is_owner, User.is_active)
            )
            for row in rows.all():
                fetcher = ctx.fetcher_factory()
                fetcher.allow_private = await allow_private_for(
                    db, row.user_id, ctx.settings.outbound_allow_private
                )
                msg = Message(
                    kind="backup",
                    title="CareerLine backup problem",
                    lines=[problem, "Your last good backup is listed in Settings, Data."],
                    link=service.link_to(ctx.settings, "/settings/data"),
                )
                await service.deliver(db, row, ctx.cipher, ctx.settings, fetcher, msg)
            await db.commit()
    except Exception:
        log.exception("could not send the backup warning")
