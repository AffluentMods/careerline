# SPDX-License-Identifier: Apache-2.0
"""Upgrading a database with jobs in it: nothing is lost, whatever the new fingerprint says.
Runs in a database of its own. All data is made up."""

from __future__ import annotations

import asyncio
import uuid
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit, urlunsplit

import asyncpg
import pytest
from alembic import command
from alembic.config import Config

from careerline.discovery.normalize import fingerprint

BACKEND = Path(__file__).resolve().parents[1]
NAME = "careerline_test_0015"


def _on(url: str, database: str) -> str:
    parts = urlsplit(url.replace("postgresql+asyncpg://", "postgresql://"))
    return urlunsplit(parts._replace(path=f"/{database}"))


def _run(url: str, *statements: tuple[str, *tuple[Any, ...]]) -> list[list[asyncpg.Record]]:
    async def go() -> list[list[asyncpg.Record]]:
        conn = await asyncpg.connect(url)
        try:
            return [await conn.fetch(sql, *args) for sql, *args in statements]
        finally:
            await conn.close()

    return asyncio.run(go())


_BLANK: dict[str, Any] = {
    "bool": False,
    "int4": 0,
    "int8": 0,
    "jsonb": "[]",
    "_text": [],
    "_varchar": [],
}


def _insert(url: str, rows: list[tuple[str, dict[str, Any]]]) -> None:
    """Insert rows, with something harmless in every required column that isn't given."""

    async def go() -> None:
        conn = await asyncpg.connect(url)
        try:
            for table, values in rows:
                required = await conn.fetch(
                    "SELECT column_name, udt_name FROM information_schema.columns WHERE "
                    "table_name = $1 AND is_nullable = 'NO' AND column_default IS NULL",
                    table,
                )
                now = datetime.now(UTC)
                blank = {
                    r["column_name"]: now
                    if r["udt_name"] == "timestamptz"
                    else _BLANK.get(r["udt_name"], "")
                    for r in required
                }
                row = {**blank, **values}
                marks = ", ".join(f"${n + 1}" for n in range(len(row)))
                await conn.execute(
                    f"INSERT INTO {table} ({', '.join(row)}) VALUES ({marks})",  # noqa: S608
                    *row.values(),
                )
        finally:
            await conn.close()

    asyncio.run(go())


@pytest.fixture
def fresh(database_url: str) -> Iterator[str]:
    admin = _on(database_url, "postgres")
    _run(admin, (f"DROP DATABASE IF EXISTS {NAME} WITH (FORCE)",), (f"CREATE DATABASE {NAME}",))
    yield _on(database_url, NAME)
    _run(admin, (f"DROP DATABASE IF EXISTS {NAME} WITH (FORCE)",))


def test_upgrade_keeps_jobs_scores_and_sightings(fresh: str) -> None:
    cfg = Config(str(BACKEND / "alembic.ini"))
    cfg.attributes["database_url"] = fresh
    command.upgrade(cfg, "0014")

    user = uuid.uuid4()
    jobs = {
        "sf": ("Acme", "Analyst", "San Francisco, CA", "saved", None, "Work."),
        # Two that now read as the same job: both stay.
        "a": ("Acme Inc", "Clerk", "Tacoma, WA", "dismissed", None, "Work."),
        "b": ("Acme", "Clerk", "Tacoma, Washington", "new", None, "Work."),
        "or": ("Acme", "Welder", "Portland, OR", "new", None, "Work."),
        "me": ("Acme", "Welder", "Portland, ME", "new", None, "Work."),
        "none": ("Acme", "Painter", "", "new", "secret", "Security clearance: Not Required"),
        "real": ("Acme", "Guard", "", "new", "secret", "Security clearance: Secret"),
    }
    ids = {k: uuid.uuid4() for k in jobs}
    rows: list[tuple[str, dict[str, Any]]] = [
        ("users", {"id": user, "email": "jordan@example.com", "display_name": "Jordan"})
    ]
    start = datetime(2026, 12, 1, tzinfo=UTC)
    for n, (k, (company, title, place, status, clearance, text)) in enumerate(jobs.items()):
        mine = {"user_id": user, "posting_id": ids[k]}
        posting = {
            "id": ids[k], "user_id": user, "fingerprint": f"old{n}", "title": title,
            "company": company, "location": place, "clearance": clearance, "description": text,
            "status": status, "first_seen_at": start + timedelta(minutes=n),
        }  # fmt: skip
        method = "ai" if k == "sf" else "rules"
        rows += [
            ("job_postings", posting),
            ("posting_sightings", {"id": uuid.uuid4(), "external_id": k, **mine}),
            (
                "job_scores",
                {"id": uuid.uuid4(), "score": 50 + n, "method": method, "vault_hash": "h", **mine},
            ),
        ]
    _insert(fresh, rows)

    command.upgrade(cfg, "head")
    postings, sightings, scores, queued = _run(
        fresh,
        ("SELECT * FROM job_postings",),
        ("SELECT posting_id, external_id FROM posting_sightings",),
        ("SELECT posting_id, score, method, vault_hash FROM job_scores",),
        ("SELECT kind, user_id, status FROM jobs",),
    )
    now = {r["id"]: r for r in postings}
    assert {k: now[i]["status"] for k, i in ids.items()} == {k: v[3] for k, v in jobs.items()}
    assert {r["external_id"]: r["posting_id"] for r in sightings} == ids
    assert {r["posting_id"]: r["score"] for r in scores} == {
        i: 50 + n for n, i in enumerate(ids.values())
    }
    # Keyword scores are worked out again; AI scores stay as they are.
    assert {r["vault_hash"] for r in scores if r["method"] == "rules"} == {""}
    assert {r["vault_hash"] for r in scores if r["method"] == "ai"} == {"h"}
    assert [(r["kind"], r["user_id"], r["status"]) for r in queued] == [
        ("score_postings", user, "queued")
    ]
    prints = {k: now[i]["fingerprint"] for k, i in ids.items()}
    assert len(set(prints.values())) == len(jobs)
    # The migration's own copy of the fingerprint is the one the app uses.
    for k in ("sf", "a", "or", "none"):
        company, title, place, *_ = jobs[k]
        assert prints[k] == fingerprint(company, title, place), k
    assert now[ids["none"]]["clearance"] is None and now[ids["real"]]["clearance"] == "secret"

    command.downgrade(cfg, "0014")
    [[left]] = _run(fresh, ("SELECT count(*) AS n FROM job_postings",))
    assert left["n"] == len(jobs)
    command.upgrade(cfg, "head")
