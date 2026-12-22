# SPDX-License-Identifier: Apache-2.0
"""Notification settings, test sends, and the delivery log."""

from __future__ import annotations

import ipaddress
import json
import uuid
from datetime import UTC, datetime, timedelta
from typing import Annotated, Any, Literal
from zoneinfo import available_timezones

from fastapi import APIRouter, Depends, Request
from pydantic import AfterValidator, BaseModel, Field, StringConstraints
from sqlalchemy import select

from careerline import audit
from careerline.ai.jobs import allow_private_for
from careerline.auth.schemas import normalise_email
from careerline.auth.sessions import DB, CipherDep, CurrentUser, SettingsDep, csrf_protect
from careerline.errors import ApiError
from careerline.net import is_public_address
from careerline.notify import senders, service
from careerline.notify.models import NotificationLog, NotificationSettings, setting_context
from careerline.security.crypto import FieldCipher
from careerline.security.ratelimit import check_and_hit
from careerline.vault.schemas import Strict

router = APIRouter(
    prefix="/api/v1/notifications", tags=["notifications"], dependencies=[Depends(csrf_protect)]
)

Channel = Literal["email", "ntfy", "webhook"]


def _tz(value: str) -> str:
    if value not in available_timezones():
        raise ValueError("unknown time zone")
    return value


Url = Annotated[str, StringConstraints(strip_whitespace=True, max_length=500)]


def _email_or_blank(value: str) -> str:
    return normalise_email(value) if value.strip() else ""


Email = Annotated[str, StringConstraints(max_length=320), AfterValidator(_email_or_blank)]


class SmtpIn(Strict):
    """The user's own mail server. An empty host removes it."""

    host: Annotated[str, StringConstraints(strip_whitespace=True, max_length=253)] = ""
    port: int = Field(default=587, ge=1, le=65535)
    security: Literal["starttls", "tls", "none"] = "starttls"
    username: Annotated[str, StringConstraints(strip_whitespace=True, max_length=320)] = ""
    # None keeps the stored password; "" removes it.
    password: Annotated[str, StringConstraints(max_length=200)] | None = None
    from_address: Email = ""


class SmtpOut(BaseModel):
    host: str
    port: int
    security: str
    username: str
    from_address: str
    has_password: bool


class NotifyIn(Strict):
    timezone: Annotated[str, StringConstraints(max_length=64), AfterValidator(_tz)] = "UTC"
    digest_enabled: bool = False
    digest_hour: int = Field(default=6, ge=0, le=23)
    matches_enabled: bool = False
    match_min_score: int = Field(default=80, ge=0, le=100)
    closing_enabled: bool = True
    # Alert this long before an interview, or a reminder that has a time.
    interviews_enabled: bool = True
    interview_lead_minutes: int = Field(default=60, ge=15, le=1440)
    # List reopened jobs, added pay and moved closing dates in the digest.
    changes_enabled: bool = True
    email_enabled: bool = False
    # For every secret-ish field: None keeps what's stored, "" removes it.
    email_to: Email | None = None
    ntfy_enabled: bool = False
    ntfy_url: Url | None = None
    # Tokens go in a header: printable ASCII only.
    ntfy_token: (
        Annotated[
            str,
            StringConstraints(strip_whitespace=True, max_length=200, pattern=r"^[!-~]*$"),
        ]
        | None
    ) = None
    webhook_enabled: bool = False
    webhook_kind: Literal["discord", "slack", "generic"] = "discord"
    webhook_url: Url | None = None
    # None keeps the stored mail server.
    smtp: SmtpIn | None = None


class NotifyOut(BaseModel):
    timezone: str
    digest_enabled: bool
    digest_hour: int
    matches_enabled: bool
    match_min_score: int
    closing_enabled: bool
    interviews_enabled: bool
    interview_lead_minutes: int
    changes_enabled: bool
    email_enabled: bool
    email_to: str
    email_available: bool
    # Which server email goes through: "own" (smtp below), "server" (the instance's), "none".
    email_server: Literal["own", "server", "none"]
    server_smtp: bool
    smtp: SmtpOut | None
    ntfy_enabled: bool
    ntfy_url: str
    has_ntfy_token: bool
    webhook_enabled: bool
    webhook_kind: str
    webhook_hint: str
    private_targets_allowed: bool
    demo: bool


class TestIn(Strict):
    channel: Channel


class TestOut(BaseModel):
    ok: bool
    error: str | None


class LogOut(BaseModel):
    id: uuid.UUID
    kind: str
    channel: str
    ok: bool
    title: str
    detail: str
    created_at: datetime


def _is_ip(host: str) -> bool:
    try:
        ipaddress.ip_address(host)
    except ValueError:
        return False
    return True


def _smtp_json(body: SmtpIn, stored: dict[str, Any], private_ok: bool) -> str:
    """Validate the user's mail server and return what to store ("" removes it). Host names
    are checked again (resolved) at every send."""
    if not body.host:
        return ""
    host = senders.check_smtp_host(body.host)
    if not private_ok:
        if body.port not in senders.SMTP_PUBLIC_PORTS:
            raise ValueError("Use a standard mail port: 587 (STARTTLS), 465 (TLS) or 25.")
        if _is_ip(host) and not is_public_address(host):
            raise ValueError("That mail server is on a private network, which is blocked.")
    if body.username and body.security == "none":
        raise ValueError("Signing in needs STARTTLS or TLS, so the password isn't sent in clear.")
    if body.password is None:
        # A saved password only ever goes to the server it was saved for.
        same_server = stored.get("host") == host and stored.get("username") == body.username
        password = str(stored.get("password") or "") if same_server else ""
    else:
        password = senders.normalise_app_password(body.password.strip())
    if body.username and not password:
        raise ValueError("Enter the password (for Gmail, an app password).")
    sender = body.from_address or (body.username if "@" in body.username else "")
    if not sender:
        raise ValueError("Enter the address to send from.")
    return json.dumps(
        {
            "host": host,
            "port": body.port,
            "security": body.security,
            "username": body.username,
            "password": password,
            "from_address": normalise_email(sender),
        }
    )


async def _out(
    db: DB, request: Request, row: NotificationSettings, cipher: FieldCipher
) -> NotifyOut:
    settings = request.app.state.settings
    ch = service.secrets_of(cipher, row)
    return NotifyOut(
        timezone=row.timezone,
        digest_enabled=row.digest_enabled,
        digest_hour=row.digest_hour,
        matches_enabled=row.matches_enabled,
        match_min_score=row.match_min_score,
        closing_enabled=row.closing_enabled,
        interviews_enabled=row.interviews_enabled,
        interview_lead_minutes=row.interview_lead_minutes,
        changes_enabled=row.changes_enabled,
        email_enabled=row.email_enabled,
        email_to=ch.email_to,
        email_available=service.email_server(ch, settings) != "none",
        email_server=service.email_server(ch, settings),
        server_smtp=settings.smtp_enabled,
        smtp=SmtpOut(
            host=str(ch.smtp.get("host", "")),
            port=int(ch.smtp.get("port") or 587),
            security=str(ch.smtp.get("security") or "starttls"),
            username=str(ch.smtp.get("username") or ""),
            from_address=str(ch.smtp.get("from_address") or ""),
            has_password=bool(ch.smtp.get("password")),
        )
        if ch.smtp.get("host")
        else None,
        ntfy_enabled=row.ntfy_enabled,
        ntfy_url=ch.ntfy_url,
        has_ntfy_token=bool(ch.ntfy_token),
        webhook_enabled=row.webhook_enabled,
        webhook_kind=row.webhook_kind,
        webhook_hint=senders.mask_url(ch.webhook_url) if ch.webhook_url else "",
        private_targets_allowed=await allow_private_for(
            db, row.user_id, settings.outbound_allow_private
        ),
        demo=settings.demo_mode,
    )


@router.get("/settings")
async def get_settings(request: Request, auth: CurrentUser, db: DB, cipher: CipherDep) -> NotifyOut:
    row = await db.get(NotificationSettings, auth.user.id)
    if row is None:
        row = await service.get_row(db, auth.user.id)
        await db.rollback()  # defaults only; nothing is stored until the user saves
    return await _out(db, request, row, cipher)


@router.put("/settings")
async def put_settings(
    body: NotifyIn,
    request: Request,
    auth: CurrentUser,
    db: DB,
    cipher: CipherDep,
    settings: SettingsDep,
) -> NotifyOut:
    uid = auth.user.id
    if settings.demo_mode and (body.email_enabled or body.ntfy_enabled or body.webhook_enabled):
        raise ApiError(403, "demo_mode", "Notifications can't be sent in demo mode.")
    row = await service.get_row(db, uid)
    private_ok = await allow_private_for(db, uid, settings.outbound_allow_private)

    def put(field: str, value: str | None) -> None:
        if value is None:
            return
        enc = cipher.encrypt(value, setting_context(uid, field)) if value else None
        setattr(row, f"{field}_enc", enc)

    try:
        ntfy_url = senders.check_ntfy_url(body.ntfy_url) if body.ntfy_url else body.ntfy_url
        webhook_url = (
            senders.check_webhook_url(body.webhook_kind, body.webhook_url)
            if body.webhook_url
            else body.webhook_url
        )
        if (
            body.webhook_url is None
            and row.webhook_url_enc
            and body.webhook_kind != row.webhook_kind
        ):
            # The stored address must still suit the (new) kind.
            stored = service.secrets_of(cipher, row).webhook_url
            senders.check_webhook_url(body.webhook_kind, stored)
        smtp_json = (
            _smtp_json(body.smtp, service.secrets_of(cipher, row).smtp, private_ok)
            if body.smtp is not None
            else None
        )
    except ValueError as exc:
        raise ApiError(422, "invalid_address", str(exc)) from None

    put("email_to", body.email_to)
    put("ntfy_url", ntfy_url)
    put("ntfy_token", body.ntfy_token)
    put("webhook_url", webhook_url)
    put("smtp", smtp_json)
    turned_on = body.digest_enabled and not row.digest_enabled
    row.timezone = body.timezone
    row.digest_enabled = body.digest_enabled
    row.digest_hour = body.digest_hour
    row.matches_enabled = body.matches_enabled
    row.match_min_score = body.match_min_score
    row.closing_enabled = body.closing_enabled
    row.interviews_enabled = body.interviews_enabled
    row.interview_lead_minutes = body.interview_lead_minutes
    row.changes_enabled = body.changes_enabled
    row.email_enabled = body.email_enabled
    row.ntfy_enabled = body.ntfy_enabled
    row.webhook_enabled = body.webhook_enabled
    row.webhook_kind = body.webhook_kind
    if turned_on:
        # Start tomorrow if today's digest hour has already passed.
        local = service.local_now(row)
        row.last_digest_on = local.date() if local.hour > body.digest_hour else None
    audit.record(db, request, "notifications.updated", uid)
    await db.commit()
    return await _out(db, request, row, cipher)


@router.post("/test")
async def send_test(
    body: TestIn,
    request: Request,
    auth: CurrentUser,
    db: DB,
    cipher: CipherDep,
    settings: SettingsDep,
) -> TestOut:
    uid = auth.user.id
    if settings.demo_mode:
        raise ApiError(403, "demo_mode", "Notifications can't be sent in demo mode.")
    await check_and_hit(db, f"notify-test:{uid}", 10, timedelta(hours=1))
    row = await db.get(NotificationSettings, uid)
    if row is None:
        raise ApiError(409, "not_configured", "Save your notification settings first.")
    fetcher = request.app.state.fetcher_factory()
    fetcher.allow_private = await allow_private_for(db, uid, settings.outbound_allow_private)
    results = await service.deliver(
        db, row, cipher, settings, fetcher, service.test_message(settings), [body.channel]
    )
    await db.commit()
    return TestOut(ok=results[body.channel] is None, error=results[body.channel])


@router.post("/digest-now")
async def send_digest_now(
    body: TestIn,
    request: Request,
    auth: CurrentUser,
    db: DB,
    cipher: CipherDep,
    settings: SettingsDep,
) -> TestOut:
    """Send today's digest right away on one channel, to see what it looks like. Doesn't
    change when the scheduled digest goes out."""
    uid = auth.user.id
    if settings.demo_mode:
        raise ApiError(403, "demo_mode", "Notifications can't be sent in demo mode.")
    await check_and_hit(db, f"notify-test:{uid}", 10, timedelta(hours=1))
    row = await db.get(NotificationSettings, uid)
    if row is None:
        raise ApiError(409, "not_configured", "Save your notification settings first.")
    now = datetime.now(UTC)
    msg = await service.build_digest(db, row, service.local_now(row, now).date(), settings, now)
    if msg is None:
        await db.commit()
        return TestOut(ok=False, error="There's nothing to put in a digest right now.")
    fetcher = request.app.state.fetcher_factory()
    fetcher.allow_private = await allow_private_for(db, uid, settings.outbound_allow_private)
    results = await service.deliver(db, row, cipher, settings, fetcher, msg, [body.channel])
    await db.commit()
    return TestOut(ok=results[body.channel] is None, error=results[body.channel])


@router.get("/log")
async def delivery_log(auth: CurrentUser, db: DB) -> list[LogOut]:
    rows = await db.scalars(
        select(NotificationLog)
        .where(NotificationLog.user_id == auth.user.id)
        .order_by(NotificationLog.created_at.desc())
        .limit(50)
    )
    return [LogOut.model_validate(r, from_attributes=True) for r in rows]
