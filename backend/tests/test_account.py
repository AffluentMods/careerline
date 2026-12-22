# SPDX-License-Identifier: Apache-2.0
"""Account recovery, email change, deletion, activity, and the sign-in hardening."""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path

import httpx
import pyotp
import pytest
from sqlalchemy import func, select, text, update

from careerline import db as dbmod
from careerline.auth.__main__ import RecoveryError, reset_password
from careerline.config import Settings
from careerline.models import AuthSession, User
from careerline.notify.models import NotificationSettings

PASSWORD = "correct horse battery staple"
NEW_PASSWORD = "another quiet mountain lake"
A = "/api/v1/auth"


async def _expire_reauth() -> None:
    async with dbmod.get_sessionmaker()() as s:
        await s.execute(
            update(AuthSession).values(reauth_at=datetime.now(UTC) - timedelta(hours=1))
        )
        await s.commit()


async def _count(table: str) -> int:
    async with dbmod.get_sessionmaker()() as s:
        return int(await s.scalar(text(f"SELECT count(*) FROM {table}")) or 0)  # noqa: S608


# --- hardening ---------------------------------------------------------------------


async def test_parallel_wrong_logins_stay_within_the_limit(user_client: httpx.AsyncClient) -> None:
    await user_client.post(f"{A}/logout")
    body = {"email": "jordan@example.com", "password": "wrong password!!"}
    results = await asyncio.gather(*(user_client.post(f"{A}/login", json=body) for _ in range(25)))
    codes = [r.status_code for r in results]
    assert codes.count(401) == 10
    assert codes.count(429) == 15
    limited = next(r for r in results if r.status_code == 429)
    assert 0 < int(limited.headers["retry-after"]) <= 15 * 60


async def test_a_recovery_code_sent_twice_at_once_works_once(
    app_factory: Callable[[Settings], httpx.AsyncClient],
    user_client: httpx.AsyncClient,
    settings: Settings,
) -> None:
    secret = (await user_client.post(f"{A}/mfa/setup", json={"password": PASSWORD})).json()[
        "secret"
    ]
    r = await user_client.post(f"{A}/mfa/enable", json={"code": pyotp.TOTP(secret).now()})
    code = r.json()["recovery_codes"][0]
    clients = []
    for _ in range(4):
        c = app_factory(settings)
        await c.get(f"{A}/status")
        r = await c.post(f"{A}/login", json={"email": "jordan@example.com", "password": PASSWORD})
        assert r.json()["status"] == "mfa_required"
        clients.append(c)
    done = await asyncio.gather(*(c.post(f"{A}/mfa/verify", json={"code": code}) for c in clients))
    assert sorted(r.status_code for r in done) == [200, 401, 401, 401]


async def test_odd_characters_are_refused_not_a_crash(
    user_client: httpx.AsyncClient, settings: Settings
) -> None:
    r = await user_client.post(
        f"{A}/logout", headers={"x-csrf-token": "n\u00f6pe".encode("latin-1")}
    )
    assert r.status_code == 403
    secret = (await user_client.post(f"{A}/mfa/setup", json={"password": PASSWORD})).json()[
        "secret"
    ]
    assert secret
    r = await user_client.post(
        f"{A}/mfa/enable", json={"code": "\u0661\u0662\u0663\u0664\u0665\u0666"}
    )
    assert r.status_code == 401
    assert r.json()["error"]["code"] == "invalid_code"


async def test_a_crash_keeps_the_security_headers(
    user_client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    def boom(*_: object, **__: object) -> None:
        raise RuntimeError("secret detail")

    monkeypatch.setattr("careerline.auth.routes.UserOut.model_validate", boom)
    r = await user_client.get(f"{A}/me")
    assert r.status_code == 500
    assert r.json()["error"]["code"] == "server_error"
    assert "secret detail" not in r.text
    assert r.headers["x-content-type-options"] == "nosniff"


async def test_static_files_are_compressed_and_cached(
    app_factory: Callable[[Settings], httpx.AsyncClient],
    make_settings: Callable[..., Settings],
    tmp_path: Path,
) -> None:
    (tmp_path / "assets").mkdir()
    (tmp_path / "index.html").write_text("<!doctype html>" + " " * 2000, encoding="utf-8")
    (tmp_path / "assets" / "main-abc123.js").write_text("let a = 1;\n" * 500, encoding="utf-8")
    c = app_factory(make_settings(static_dir=tmp_path))
    r = await c.get("/assets/main-abc123.js")
    assert r.headers["content-encoding"] == "gzip"
    assert "immutable" in r.headers["cache-control"]
    missing = await c.get("/assets/main-old.js")
    assert missing.status_code == 404
    assert "immutable" not in missing.headers.get("cache-control", "")
    assert (await c.get("/")).headers["cache-control"] == "no-cache"
    assert "content-encoding" not in (await c.get("/api/healthz")).headers


# --- recovery ------------------------------------------------------------------------


async def test_command_line_reset(user_client: httpx.AsyncClient) -> None:
    secret = (await user_client.post(f"{A}/mfa/setup", json={"password": PASSWORD})).json()[
        "secret"
    ]
    await user_client.post(f"{A}/mfa/enable", json={"code": pyotp.TOTP(secret).now()})
    async with dbmod.get_sessionmaker()() as s:
        with pytest.raises(RecoveryError):
            await reset_password(s, "nobody@example.com", NEW_PASSWORD)
        with pytest.raises(RecoveryError):
            await reset_password(s, "jordan@example.com", "short")
        user = await reset_password(s, "Jordan@Example.com", NEW_PASSWORD)
        assert user.mfa_enabled
    assert (await user_client.get(f"{A}/me")).status_code == 401
    login = {"email": "jordan@example.com", "password": NEW_PASSWORD}
    await user_client.get(f"{A}/status")
    assert (await user_client.post(f"{A}/login", json=login)).json()["status"] == "mfa_required"
    async with dbmod.get_sessionmaker()() as s:
        await reset_password(s, "jordan@example.com", NEW_PASSWORD, turn_off_two_step=True)
    await user_client.get(f"{A}/status")
    assert (await user_client.post(f"{A}/login", json=login)).json()["status"] == "ok"
    labels = [a["label"] for a in (await user_client.get(f"{A}/activity")).json()]
    assert labels.count("Password reset from the server's command line") == 2


# --- email, deletion, activity ----------------------------------------------------------


async def test_change_email(two_users: tuple[httpx.AsyncClient, httpx.AsyncClient]) -> None:
    a, _ = two_users
    r = await a.post(
        f"{A}/email", json={"email": "new@example.com", "password": "wrong password!!"}
    )
    assert r.status_code == 401
    r = await a.post(f"{A}/email", json={"email": "casey@example.com", "password": PASSWORD})
    assert r.json()["error"]["code"] == "email_taken"
    r = await a.post(f"{A}/email", json={"email": " New@Example.com ", "password": PASSWORD})
    assert r.status_code == 200
    assert r.json()["email"] == "new@example.com"
    await _expire_reauth()
    r = await a.post(f"{A}/email", json={"email": "x@example.com", "password": PASSWORD})
    assert r.json()["error"]["code"] == "reauth_required"


async def test_email_is_fixed_when_single_sign_on_matches_by_email(
    app_factory: Callable[[Settings], httpx.AsyncClient], make_settings: Callable[..., Settings]
) -> None:
    c = app_factory(
        make_settings(
            oidc_issuer="https://auth.example.com",
            oidc_client_id="careerline",
            public_url="https://careerline.example.com",
            oidc_link_by_email=True,
        )
    )
    await c.get(f"{A}/status")
    body = {"email": "jordan@example.com", "password": PASSWORD, "display_name": "Jordan"}
    assert (await c.post(f"{A}/register", json=body)).status_code == 201
    r = await c.post(f"{A}/email", json={"email": "victim@example.com", "password": PASSWORD})
    assert r.json()["error"]["code"] == "email_managed"


async def test_delete_account_removes_everything_of_one_person(
    two_users: tuple[httpx.AsyncClient, httpx.AsyncClient],
) -> None:
    owner, other = two_users
    app = {"title": "Analyst", "company": "Acme", "stage": "applied"}
    for c in (owner, other):
        created = await c.post("/api/v1/tracker/applications", json=app)
        assert created.status_code == 201, created.text
        reminder = {
            "title": "Call",
            "due_on": "2026-12-30",
            "application_id": created.json()["id"],
        }
        assert (await c.post("/api/v1/tracker/reminders", json=reminder)).status_code == 201

    async def delete(c: httpx.AsyncClient, email: str) -> httpx.Response:
        return await c.request("DELETE", f"{A}/account", json={"confirm_email": email})

    assert (await delete(owner, "jordan@example.com")).json()["error"]["code"] == "owner_has_users"
    assert (await delete(other, "jordan@example.com")).status_code == 422
    r = await delete(other, "Casey@example.com")
    assert r.status_code == 204, r.text
    assert (await other.get(f"{A}/me")).status_code == 401
    assert await _count("applications") == 1
    assert await _count("reminders") == 1
    assert (await owner.get(f"{A}/me")).status_code == 200
    await _expire_reauth()
    assert (await delete(owner, "jordan@example.com")).json()["error"]["code"] == "reauth_required"


async def test_two_step_without_a_password_explains_itself(user_client: httpx.AsyncClient) -> None:
    async with dbmod.get_sessionmaker()() as s:
        await s.execute(update(User).values(password_hash=None))
        await s.commit()
    r = await user_client.post(f"{A}/mfa/setup", json={"password": ""})
    assert r.status_code == 409
    assert r.json()["error"]["code"] == "no_password"


async def test_activity_shows_only_your_own(
    two_users: tuple[httpx.AsyncClient, httpx.AsyncClient],
) -> None:
    a, b = two_users
    await b.post(f"{A}/reauth", json={"password": "wrong password!!"})
    mine = (await a.get(f"{A}/activity")).json()
    assert [x["action"] for x in mine] == ["auth.register"]
    theirs = (await b.get(f"{A}/activity?limit=1")).json()
    assert [x["action"] for x in theirs] == ["auth.reauth_failed"]
    assert (await a.get(f"{A}/activity?limit=9999")).status_code == 422


async def test_deleting_the_last_account_opens_registration(user_client: httpx.AsyncClient) -> None:
    r = await user_client.request(
        "DELETE", f"{A}/account", json={"confirm_email": "jordan@example.com"}
    )
    assert r.status_code == 204
    async with dbmod.get_sessionmaker()() as s:
        assert await s.scalar(select(func.count()).select_from(User)) == 0
        assert await s.scalar(select(func.count()).select_from(NotificationSettings)) == 0
    assert (await user_client.get(f"{A}/status")).json()["registration_open"] is True
