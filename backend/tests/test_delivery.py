# SPDX-License-Identifier: Apache-2.0
"""Delivery: your own mail server, HTML email with a plain-text part, a self-hosted ntfy,
and the morning digest (matches, closing soon, closed, source errors)."""

from __future__ import annotations

import json
import re
import smtplib
import uuid
from collections.abc import Callable, Iterator
from datetime import UTC, date, datetime, timedelta
from email.message import EmailMessage
from typing import Any

import httpx
import pytest
from sqlalchemy import select

from careerline import db as dbmod
from careerline.ai.models import JobScore
from careerline.config import Settings
from careerline.discovery.models import JobFilters, JobPosting, JobSource, PostingSighting
from careerline.notify import senders, service
from careerline.notify.models import NotificationLog, NotificationSettings
from careerline.notify.senders import Item, Message, Section, SmtpConfig
from careerline.worker import (
    handlers,  # noqa: F401  (registers the jobs)
    queue,
)
from careerline.worker.runner import drain, schedule_due
from tests.fake_web import PUBLIC_IP, FakeWeb
from tests.test_discovery_api import worker

N = "/api/v1/notifications"
PUBLIC_URL = "https://careerline.example.com"
HOMELAB_NTFY = "http://192.168.1.20:8080/careerline-affluent"
GMAIL = {
    "host": "smtp.gmail.com",
    "port": 587,
    "security": "starttls",
    "username": "affluent@example.com",
    "password": "abcd efgh ijkl mnop",
}


@pytest.fixture
def mail() -> Iterator[list[tuple[SmtpConfig, EmailMessage]]]:
    sent: list[tuple[SmtpConfig, EmailMessage]] = []
    senders.set_email_transport(lambda config, msg: sent.append((config, msg)))
    yield sent
    senders.set_email_transport(None)


@pytest.fixture
def web() -> FakeWeb:
    return FakeWeb(
        {
            "192.168.1.20:8080/": (200, {"id": "x"}, {}),
            "ntfy.example.com/": (200, {"id": "x"}, {}),
        },
        addresses={"mail.internal.example": ["10.0.0.9"]},
    )


def _use(c: httpx.AsyncClient, web: FakeWeb) -> None:
    c._transport.app.state.fetcher_factory = web.factory()  # type: ignore[attr-defined]


async def _me(c: httpx.AsyncClient) -> uuid.UUID:
    return uuid.UUID((await c.get("/api/v1/auth/me")).json()["id"])


def _ntfy_bodies(web: FakeWeb, host: str) -> list[dict[str, Any]]:
    return [json.loads(r.content) for r in web.requests if r.headers["host"] == host]


# --- message rendering -----------------------------------------------------------------------


def test_html_email_escapes_and_links_only_to_careerline() -> None:
    msg = Message(
        kind="digest",
        title="CareerLine: 1 new match",
        sections=[
            Section(
                heading="New matches (1)",
                items=[
                    Item(
                        text='91 · <img src=x onerror=alert(1)> Analyst at "Evil" & Co',
                        detail='<a href="https://evil.example">claim</a>',
                        link=f"{PUBLIC_URL}/jobs/postings/1",
                    )
                ],
                more=2,
            )
        ],
        link=f"{PUBLIC_URL}/jobs/matches",
    )
    page = msg.html()
    assert "<img" not in page and '<a href="https://evil' not in page
    assert "&lt;img src=x onerror=alert(1)&gt;" in page and "&amp; Co" in page
    assert set(re.findall(r'href="([^"]+)"', page)) == {
        f"{PUBLIC_URL}/jobs/postings/1",
        f"{PUBLIC_URL}/jobs/matches",
    }
    assert "<script" not in page and "<style" not in page  # inline styles only (Gmail)
    plain = msg.plain()
    assert "New matches (1)" in plain and "- and 2 more" in plain
    assert f"{PUBLIC_URL}/jobs/postings/1" in plain


def test_chat_payloads_show_sections() -> None:
    msg = Message(
        kind="digest",
        title="Digest",
        sections=[
            Section(heading="Closing within 7 days (1)", items=[Item("Clerk", "Closes today")])
        ],
    )
    _, body = senders.ntfy_payload("https://ntfy.example.com/t", msg)
    assert body["message"] == "Closing within 7 days (1):\n• Clerk (Closes today)"
    assert "__Closing within 7 days \\(1\\)__" in senders.discord_payload(msg)["content"]
    assert senders.generic_payload(msg)["sections"][0]["items"][0]["detail"] == "Closes today"


def test_ntfy_auth_header() -> None:
    assert senders.ntfy_auth("tk_abc123") == "Bearer tk_abc123"
    assert senders.ntfy_auth("affluent:pa:ss") == "Basic YWZmbHVlbnQ6cGE6c3M="


def test_email_has_plain_text_fallback() -> None:
    config = SmtpConfig("smtp.example.com", 587, "starttls", "", "", "careerline@example.com")
    email = senders.build_email(
        config,
        "affluent@example.com",
        service.test_message(Settings.model_construct(public_url="")),
    )
    assert email.get_content_type() == "multipart/alternative"
    parts = [p.get_content_type() for p in email.iter_parts()]
    assert parts == ["text/plain", "text/html"]  # clients show the last one they can
    assert email["From"] == "CareerLine <careerline@example.com>"
    assert email["Auto-Submitted"] == "auto-generated"


# --- your own mail server ----------------------------------------------------------------------


async def test_own_mail_server_is_stored_encrypted_and_used(
    user_client: httpx.AsyncClient, web: FakeWeb, mail: list[tuple[SmtpConfig, EmailMessage]]
) -> None:
    c = user_client
    _use(c, web)
    r = await c.get(f"{N}/settings")
    assert r.json()["email_server"] == "none" and r.json()["email_available"] is False
    r = await c.put(
        f"{N}/settings",
        json={"email_enabled": True, "email_to": "affluent@example.com", "smtp": GMAIL},
    )
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["email_server"] == "own" and out["email_available"] is True
    assert out["smtp"] == {
        "host": "smtp.gmail.com",
        "port": 587,
        "security": "starttls",
        "username": "affluent@example.com",
        "from_address": "affluent@example.com",
        "has_password": True,
    }
    assert "abcd" not in r.text
    async with dbmod.get_sessionmaker()() as s:
        row = await s.scalar(select(NotificationSettings))
        assert row is not None and row.smtp_enc
        stored = " ".join(str(v) for v in vars(row).values())
        assert "abcd" not in stored and "smtp.gmail.com" not in stored

    r = await c.post(f"{N}/test", json={"channel": "email"})
    assert r.json() == {"ok": True, "error": None}
    config, email = mail[0]
    assert (config.host, config.port, config.security) == ("smtp.gmail.com", 587, "starttls")
    assert config.password == "abcdefghijklmnop"  # Google's display spaces removed
    assert config.address == PUBLIC_IP  # resolved once, checked, and pinned
    assert email["To"] == "affluent@example.com"
    assert "abcdefghijklmnop" not in repr(config)

    # Leaving the password out keeps it; an empty host removes the server.
    r = await c.put(
        f"{N}/settings",
        json={
            "email_enabled": True,
            "smtp": {**GMAIL, "password": None, "from_address": "jobs@example.com"},
        },
    )
    assert r.json()["smtp"]["has_password"] is True
    assert r.json()["smtp"]["from_address"] == "jobs@example.com"
    # A saved password never follows a change of server: it has to be typed again.
    r = await c.put(
        f"{N}/settings",
        json={"smtp": {**GMAIL, "host": "smtp.example.net", "password": None}},
    )
    assert r.status_code == 422 and "password" in r.text
    r = await c.put(f"{N}/settings", json={"email_enabled": True, "smtp": {"host": ""}})
    assert r.json()["smtp"] is None and r.json()["email_server"] == "none"


@pytest.mark.parametrize(
    ("smtp", "message"),
    [
        ({**GMAIL, "port": 2526}, "standard mail port"),
        ({**GMAIL, "host": "10.0.0.5"}, "private network"),
        ({**GMAIL, "security": "none"}, "STARTTLS or TLS"),
        ({**GMAIL, "password": ""}, "password"),
        ({**GMAIL, "host": "https://smtp.gmail.com"}, "mail server's name"),
        ({"host": "smtp.example.com", "port": 25, "security": "starttls"}, "send from"),
    ],
)
async def test_mail_server_checks(
    two_users: tuple[httpx.AsyncClient, httpx.AsyncClient], smtp: dict[str, Any], message: str
) -> None:
    _, other = two_users  # not the owner: no private addresses or odd ports
    r = await other.put(f"{N}/settings", json={"smtp": smtp})
    assert r.status_code == 422, r.text
    assert message in r.text


async def test_mail_server_on_private_network_blocked_at_send(
    two_users: tuple[httpx.AsyncClient, httpx.AsyncClient],
    web: FakeWeb,
    mail: list[tuple[SmtpConfig, EmailMessage]],
) -> None:
    _, other = two_users
    _use(other, web)
    r = await other.put(
        f"{N}/settings",
        json={
            "email_enabled": True,
            "email_to": "affluent@example.com",
            "smtp": {**GMAIL, "host": "mail.internal.example"},
        },
    )
    assert r.status_code == 200, r.text
    r = await other.post(f"{N}/test", json={"channel": "email"})
    assert r.json()["ok"] is False and "private network" in r.json()["error"]
    assert mail == []


async def test_owner_may_use_homelab_mail_server(
    user_client: httpx.AsyncClient, web: FakeWeb, mail: list[tuple[SmtpConfig, EmailMessage]]
) -> None:
    _use(user_client, web)
    r = await user_client.put(
        f"{N}/settings",
        json={
            "email_enabled": True,
            "email_to": "affluent@example.com",
            "smtp": {
                "host": "mail.internal.example",
                "port": 1025,
                "security": "none",
                "from_address": "careerline@example.com",
            },
        },
    )
    assert r.status_code == 200, r.text
    r = await user_client.post(f"{N}/test", json={"channel": "email"})
    assert r.json() == {"ok": True, "error": None}
    assert mail[0][0].address == "10.0.0.9" and mail[0][0].port == 1025


@pytest.mark.parametrize(
    ("error", "expected"),
    [
        (
            smtplib.SMTPAuthenticationError(535, b"5.7.8 bad login affluent@example.com"),
            "app password",
        ),
        (
            smtplib.SMTPRecipientsRefused({"x@example.com": (550, b"no")}),
            "address you're sending to",
        ),
        (ConnectionRefusedError(), "Couldn't connect"),
        (TimeoutError(), "didn't answer in time"),
    ],
)
async def test_mail_errors_are_explained_without_secrets(
    user_client: httpx.AsyncClient, web: FakeWeb, error: Exception, expected: str
) -> None:
    def fail(_config: SmtpConfig, _msg: EmailMessage) -> None:
        raise error

    senders.set_email_transport(fail)
    try:
        _use(user_client, web)
        await user_client.put(
            f"{N}/settings",
            json={"email_enabled": True, "email_to": "affluent@example.com", "smtp": GMAIL},
        )
        r = await user_client.post(f"{N}/test", json={"channel": "email"})
    finally:
        senders.set_email_transport(None)
    assert r.json()["ok"] is False and expected in r.json()["error"]
    log = (await user_client.get(f"{N}/log")).json()
    text = json.dumps(log) + r.text
    assert "affluent@example.com" not in text and "abcd" not in text and "bad login" not in text


async def test_server_mail_still_works(
    app_factory: Callable[[Settings], httpx.AsyncClient],
    make_settings: Callable[..., Settings],
    mail: list[tuple[SmtpConfig, EmailMessage]],
) -> None:
    s = make_settings(smtp_host="smtp.example.com", smtp_from="careerline@example.com")
    c = app_factory(s)
    await c.get("/api/v1/auth/status")
    await c.post(
        "/api/v1/auth/register",
        json={
            "email": "affluent@example.com",
            "password": "correct horse battery staple",
            "display_name": "affluent",
        },
    )
    r = await c.put(
        f"{N}/settings", json={"email_enabled": True, "email_to": "affluent@example.com"}
    )
    assert r.json()["email_server"] == "server" and r.json()["server_smtp"] is True
    assert (await c.post(f"{N}/test", json={"channel": "email"})).json()["ok"] is True
    assert mail[0][0].host == "smtp.example.com" and mail[0][0].address == ""


# --- self-hosted ntfy --------------------------------------------------------------------------


async def test_homelab_ntfy_for_the_owner(user_client: httpx.AsyncClient, web: FakeWeb) -> None:
    _use(user_client, web)
    r = await user_client.put(
        f"{N}/settings",
        json={"ntfy_enabled": True, "ntfy_url": HOMELAB_NTFY, "ntfy_token": "tk_homelab"},
    )
    assert r.status_code == 200, r.text
    assert r.json()["private_targets_allowed"] is True
    r = await user_client.post(f"{N}/test", json={"channel": "ntfy"})
    assert r.json() == {"ok": True, "error": None}
    req = next(x for x in web.requests if x.headers["host"] == "192.168.1.20:8080")
    assert str(req.url) == "http://192.168.1.20:8080/"
    assert req.headers["authorization"] == "Bearer tk_homelab"
    assert json.loads(req.content)["topic"] == "careerline-affluent"


async def test_homelab_ntfy_blocked_for_others(
    two_users: tuple[httpx.AsyncClient, httpx.AsyncClient], web: FakeWeb
) -> None:
    _, other = two_users
    _use(other, web)
    await other.put(
        f"{N}/settings",
        json={"ntfy_enabled": True, "ntfy_url": "http://192.168.1.20/careerline-affluent"},
    )
    r = await other.post(f"{N}/test", json={"channel": "ntfy"})
    assert r.json()["ok"] is False and "private network" in r.json()["error"]
    assert not any(x.headers["host"].startswith("192.168.") for x in web.requests)


# --- the morning digest ------------------------------------------------------------------------


async def _digest_data(user_id: uuid.UUID, now: datetime) -> dict[str, uuid.UUID]:
    today = now.date()
    ids: dict[str, uuid.UUID] = {}
    async with dbmod.get_sessionmaker()() as s:
        s.add(JobFilters(user_id=user_id, home_lat=47.2529, home_lon=-122.4443))
        source = JobSource(
            id=uuid.uuid4(),
            user_id=user_id,
            kind="rss",
            name="Pierce County feed",
            config={},
            last_status="error",
            last_error="The feed answered with status 500.",
        )
        s.add(source)

        def posting(key: str, **kw: Any) -> JobPosting:
            p = JobPosting(
                id=uuid.uuid4(),
                user_id=user_id,
                fingerprint=key,
                company="City of Tacoma",
                location="Tacoma, WA",
                last_seen_at=now,
                **{"status": "new", "title": key, "first_seen_at": now - timedelta(hours=2), **kw},
            )
            s.add(p)
            ids[key] = p.id
            return p

        strong = posting(
            "strong",
            title="Budget <Analyst> & Planner",
            pay_min_cents=8_500_000,
            pay_max_cents=10_500_000,
            pay_period="year",
            lat=47.2,
            lon=-122.45,
        )
        weak = posting("weak", title="Weak Match")
        old = posting("old", title="Old Match", first_seen_at=now - timedelta(days=3))
        posting(
            "closing", title="Utility Clerk", status="saved", closes_on=today + timedelta(days=3)
        )
        posting(
            "far_closing", title="Later Clerk", status="saved", closes_on=today + timedelta(days=9)
        )
        posting(
            "closed",
            title="Records Specialist",
            status="tracked",
            freshness="closed",
            closed_at=now - timedelta(hours=3),
            closed_reason="The job page is gone (HTTP 404).",
        )
        await s.flush()
        s.add(
            PostingSighting(
                user_id=user_id,
                posting_id=strong.id,
                source_id=None,
                source_label="GovernmentJobs alerts",
                external_id="g1",
            )
        )
        for p, score in ((strong, 91), (weak, 40), (old, 95)):
            s.add(
                JobScore(
                    user_id=user_id, posting_id=p.id, score=score, method="rules", vault_hash="x"
                )
            )
        await s.commit()
    return ids


async def test_digest_covers_matches_closing_closed_and_errors(
    user_client: httpx.AsyncClient,
    make_settings: Callable[..., Settings],
    mail: list[tuple[SmtpConfig, EmailMessage]],
) -> None:
    uid = await _me(user_client)
    now = datetime.now(UTC)
    ids = await _digest_data(uid, now)
    settings = make_settings(public_url=PUBLIC_URL)
    async with dbmod.get_sessionmaker()() as s:
        row = await service.get_row(s, uid)
        row.match_min_score = 80
        msg = await service.build_digest(s, row, now.date(), settings, now)
    assert msg is not None
    assert msg.title == "CareerLine: 1 new match, 1 closing soon, 1 closed, 1 source error"
    by_heading = {sec.heading: sec for sec in msg.sections}
    assert set(by_heading) == {
        "New matches (1)",
        "Closing within 7 days (1)",
        "No longer open (1)",
        "Sources with errors (1)",
    }
    match = by_heading["New matches (1)"].items[0]
    assert match.text == "91 · Budget <Analyst> & Planner at City of Tacoma"
    assert (
        match.detail
        == "Public employer · Tacoma, WA · $85k-$105k/yr · 4 mi away · via GovernmentJobs alerts"
    )
    assert match.link == f"{PUBLIC_URL}/jobs/postings/{ids['strong']}"
    closing = by_heading["Closing within 7 days (1)"].items[0]
    assert closing.text == "Utility Clerk at City of Tacoma"
    assert closing.detail.startswith("Closes ") and closing.detail.endswith("(in 3 days)")
    closed = by_heading["No longer open (1)"].items[0]
    assert closed.detail == "The job page is gone (HTTP 404). In your tracker."
    err = by_heading["Sources with errors (1)"].items[0]
    assert (err.text, err.detail) == ("Pierce County feed", "The feed answered with status 500.")

    # As an email: plain text and HTML, untrusted text escaped in the HTML.
    email = senders.build_email(
        SmtpConfig("smtp.example.com", 587, "starttls", "", "", "careerline@example.com"),
        "affluent@example.com",
        msg,
    )
    html_part = email.get_body(preferencelist=("html",))
    plain_part = email.get_body(preferencelist=("plain",))
    assert html_part is not None and plain_part is not None
    html = html_part.get_content()
    assert "Budget &lt;Analyst&gt; &amp; Planner" in html and "<Analyst>" not in html
    assert "Budget <Analyst> & Planner" in plain_part.get_content()


async def test_scheduled_digest_at_six_replaces_closing_reminders(
    user_client: httpx.AsyncClient,
    settings: Settings,
    web: FakeWeb,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    c = user_client
    _use(c, web)
    uid = await _me(c)
    # December: Pacific time is UTC-8, so 06:10 local on Dec 2 is 14:10 UTC.
    clock = {"now": datetime(2026, 12, 2, 13, 0, tzinfo=UTC)}
    monkeypatch.setattr(queue, "utcnow", lambda: clock["now"])
    await _digest_data(uid, datetime(2026, 12, 2, 14, 0, tzinfo=UTC))
    async with dbmod.get_sessionmaker()() as s:
        p = await s.scalar(select(JobPosting).where(JobPosting.fingerprint == "closing"))
        assert p is not None
        p.closes_on = date(2026, 12, 3)
        await s.commit()
    r = await c.put(
        f"{N}/settings",
        json={
            "timezone": "America/Los_Angeles",
            "digest_enabled": True,
            "digest_hour": 6,
            "closing_enabled": True,
            "ntfy_enabled": True,
            "ntfy_url": "https://ntfy.example.com/careerline-affluent",
        },
    )
    assert r.status_code == 200, r.text
    async with dbmod.get_sessionmaker()() as s:
        row = await s.get(NotificationSettings, uid)
        assert row is not None
        row.last_digest_on = None  # turned on "today" by the real clock; start now instead
        await s.commit()
    ctx = worker(web, settings)
    clock["now"] = datetime(2026, 12, 2, 14, 10, tzinfo=UTC)
    await schedule_due(ctx)
    await drain(ctx)
    sent = _ntfy_bodies(web, "ntfy.example.com")
    assert len(sent) == 1  # the digest; the separate closing reminder is folded into it
    assert sent[0]["title"].startswith("CareerLine: 1 new match, 1 closing soon")
    assert (
        "Closing within 7 days (1):\n• Utility Clerk at City of Tacoma (Closes tomorrow)"
        in (sent[0]["message"])
    )
    async with dbmod.get_sessionmaker()() as s:
        p = await s.scalar(select(JobPosting).where(JobPosting.fingerprint == "closing"))
        # Not marked: while the digest is on, it lists these every day instead.
        assert p is not None and p.closing_reminded is None
        kinds = list(await s.scalars(select(NotificationLog.kind)))
        assert kinds == ["digest"]


async def test_send_digest_now(user_client: httpx.AsyncClient, web: FakeWeb) -> None:
    c = user_client
    _use(c, web)
    await c.put(
        f"{N}/settings",
        json={"ntfy_enabled": True, "ntfy_url": "https://ntfy.example.com/careerline-affluent"},
    )
    r = await c.post(f"{N}/digest-now", json={"channel": "ntfy"})
    assert r.json() == {"ok": False, "error": "There's nothing to put in a digest right now."}
    await c.post(
        "/api/v1/tracker/reminders",
        json={"title": "Call the hiring manager", "due_on": datetime.now(UTC).date().isoformat()},
    )
    r = await c.put(
        f"{N}/settings",
        json={"timezone": "UTC", "ntfy_enabled": True},
    )
    r = await c.post(f"{N}/digest-now", json={"channel": "ntfy"})
    assert r.json() == {"ok": True, "error": None}
    body = _ntfy_bodies(web, "ntfy.example.com")[0]
    assert body["title"] == "CareerLine: 1 thing to do"
    assert "Today: Call the hiring manager" in body["message"]
    async with dbmod.get_sessionmaker()() as s:
        row = await s.get(NotificationSettings, await _me(c))
        assert row is not None and row.last_digest_on is None  # the schedule is untouched


# --- review fixes ----------------------------------------------------------------------------


def test_starttls_checks_the_certificate_against_the_real_name(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """smtplib only knows the host name when it's given to the constructor; the pinned class
    connects by address, so it must set the name itself or STARTTLS can't verify it."""
    import socket

    from careerline.notify.senders import _PinnedSMTP, _PinnedSMTPSSL

    targets: list[tuple[str, int]] = []

    def fake_connect(address: tuple[str, int], *_a: Any) -> Any:
        targets.append(address)
        return object()

    monkeypatch.setattr(socket, "create_connection", fake_connect)
    smtp = _PinnedSMTP("93.184.216.34", timeout=5)
    smtp._get_socket("smtp.gmail.com", 587, 5)
    assert smtp._host == "smtp.gmail.com"  # what starttls() passes as server_hostname
    assert targets == [("93.184.216.34", 587)]  # but the socket goes to the checked address

    wrapped: list[str] = []

    class Ctx:
        def wrap_socket(self, raw: Any, server_hostname: str) -> Any:
            wrapped.append(server_hostname)
            return raw

    ssl_smtp = _PinnedSMTPSSL("93.184.216.34", timeout=5, context=Ctx())
    ssl_smtp._get_socket("smtp.fastmail.com", 465, 5)
    assert wrapped == ["smtp.fastmail.com"] and targets[-1] == ("93.184.216.34", 465)


async def test_unusual_mail_errors_are_reported_not_raised(
    user_client: httpx.AsyncClient, web: FakeWeb
) -> None:
    def fail(_config: SmtpConfig, _msg: EmailMessage) -> None:
        raise UnicodeEncodeError("ascii", "pässword", 1, 2, "ordinal not in range")

    senders.set_email_transport(fail)
    try:
        _use(user_client, web)
        await user_client.put(
            f"{N}/settings",
            json={"email_enabled": True, "email_to": "affluent@example.com", "smtp": GMAIL},
        )
        r = await user_client.post(f"{N}/test", json={"channel": "email"})
    finally:
        senders.set_email_transport(None)
    assert r.status_code == 200
    assert r.json()["ok"] is False and "characters" in r.json()["error"]


async def test_digest_covers_everything_since_the_last_one(user_client: httpx.AsyncClient) -> None:
    uid = await _me(user_client)
    now = datetime(2026, 12, 3, 16, 30, tzinfo=UTC)  # a late digest (08:30 Pacific)
    async with dbmod.get_sessionmaker()() as s:
        row = await service.get_row(s, uid)
        row.match_min_score = 0
        # Yesterday's went out at 06:00 Pacific; a job closed at 07:00 that day.
        row.last_digest_at = datetime(2026, 12, 2, 14, 0, tzinfo=UTC)
        s.add(
            JobPosting(
                user_id=uid,
                fingerprint="closed-between",
                title="Records Clerk",
                company="King County",
                status="saved",
                freshness="closed",
                closed_at=datetime(2026, 12, 2, 15, 0, tzinfo=UTC),
                closed_reason="The job page is gone (HTTP 404).",
                first_seen_at=now - timedelta(days=5),
                last_seen_at=now,
            )
        )
        await s.commit()
        since = service.digest_since(row, now)
        assert since == row.last_digest_at  # not "24 hours ago", which would miss it
        msg = await service.build_digest(
            s, row, now.date(), Settings.model_construct(public_url=""), now, since=since
        )
        assert msg is not None and "1 closed" in msg.title
        # A long gap is capped at three days.
        row.last_digest_at = now - timedelta(days=30)
        assert service.digest_since(row, now) == now - service.DIGEST_MAX_SINCE


def test_late_night_digest_still_counts_for_its_own_day() -> None:
    from careerline.notify.jobs import due_day

    tz = service.zone("America/Los_Angeles")
    assert due_day(datetime(2026, 12, 3, 0, 30, tzinfo=tz), 23, 3) == date(2026, 12, 2)
    assert due_day(datetime(2026, 12, 2, 23, 5, tzinfo=tz), 23, 3) == date(2026, 12, 2)
    assert due_day(datetime(2026, 12, 3, 2, 0, tzinfo=tz), 23, 3) is None
    assert due_day(datetime(2026, 12, 2, 6, 10, tzinfo=tz), 6, 3) == date(2026, 12, 2)
    assert due_day(datetime(2026, 12, 2, 5, 59, tzinfo=tz), 6, 3) is None
