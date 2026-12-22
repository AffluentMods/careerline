# SPDX-License-Identifier: Apache-2.0
"""Storing postings: telling jobs apart, noticing changes, reopening and closing, and the
filters and lists built on them. All data is made up."""

from __future__ import annotations

import uuid
from datetime import date, timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import select, update

from careerline import db as dbmod
from careerline.ai.models import JobScore
from careerline.discovery.models import JobFilters, JobPosting, JobSource, PostingSighting
from careerline.discovery.normalize import NormalizedPosting, Postings
from careerline.discovery.service import evaluate, sighting_key, store_postings
from careerline.models import User
from careerline.worker import queue

D = "/api/v1/discovery"
SOON = date.today() + timedelta(days=20)


def job(ext: str, title: str = "Analyst", **kw: Any) -> NormalizedPosting:
    values: dict[str, Any] = {
        "company": "Northwind Tools",
        "location": "Tacoma, WA",
        "description": "Prepare reports.",
        "url": f"https://jobs.example.com/{len(ext)}-{ext[-20:]}",
    }
    return NormalizedPosting(external_id=ext, title=title, **{**values, **kw}).finish()


async def _user() -> uuid.UUID:
    async with dbmod.get_sessionmaker()() as s:
        uid = await s.scalar(select(User.id).order_by(User.created_at))
    assert uid is not None
    return uid


async def _source(kind: str = "greenhouse", name: str = "Board") -> uuid.UUID:
    uid = await _user()
    async with dbmod.get_sessionmaker()() as s:
        src = JobSource(id=uuid.uuid4(), user_id=uid, kind=kind, name=name, config={"board": "x"})
        s.add(src)
        await s.commit()
        return src.id


async def store(source: uuid.UUID | None, *jobs: NormalizedPosting, complete: bool = False) -> Any:
    """One fetch, the way the worker does it."""
    started = queue.utcnow()
    async with dbmod.get_sessionmaker()() as s:
        src = await s.get(JobSource, source) if source else None
        batch = Postings(jobs)
        batch.complete = complete
        out = await store_postings(s, await _user(), src, batch, source_label="Pasted")
        if src is not None:
            src.last_run_at, src.last_status = started, "ok"
        await s.commit()
        return out


async def rows() -> list[JobPosting]:
    async with dbmod.get_sessionmaker()() as s:
        return list(await s.scalars(select(JobPosting).order_by(JobPosting.first_seen_at)))


async def change(**values: Any) -> None:
    async with dbmod.get_sessionmaker()() as s:
        await s.execute(update(JobPosting).values(**values))
        await s.commit()


async def test_similar_jobs_stay_apart(user_client: httpx.AsyncClient) -> None:
    src = await _source()
    await store(
        src,
        job("1", location="San Francisco, CA"),
        job("2", location="San Jose, CA"),
        job("3", location="Portland, OR"),
        job("4", location="Portland, ME"),
        # Two openings with the same title in the same city.
        job("5", "Clerk", description="Front desk, floor one."),
        job("6", "Clerk", description="Back office, floor two, with a longer text."),
    )
    stored = await rows()
    assert len(stored) == 6
    assert {p.description for p in stored if p.title == "Clerk"} == {
        "Front desk, floor one.",
        "Back office, floor two, with a longer text.",
    }
    # The same fetch again finds the same six.
    again = await store(
        src, *(job(str(n), "Clerk", description="Front desk, floor one.") for n in (6, 5))
    )
    assert again.new_ids == [] and len(await rows()) == 6


async def test_long_ids_that_start_the_same(user_client: httpx.AsyncClient) -> None:
    a, b = "https://e.example/" + "a" * 320 + "1", "https://e.example/" + "a" * 320 + "2"
    assert len(sighting_key(a)) <= 300 and sighting_key(a) != sighting_key(b)
    src = await _source("rss")
    await store(src, job(a, "One"), job(b, "Two"))
    out = await store(src, job(a, "One"), job(b, "Two"))
    assert out.new_ids == [] and {p.title for p in await rows()} == {"One", "Two"}


async def test_changes_are_noticed_and_listed(user_client: httpx.AsyncClient) -> None:
    c = user_client
    src = await _source()
    await store(src, job("1", closes_on=SOON))
    pid = str((await rows())[0].id)
    out = await store(
        src,
        job(
            "1",
            closes_on=SOON + timedelta(days=7),
            pay_min_cents=60_000_00,
            pay_max_cents=70_000_00,
            pay_period="year",
        ),
    )
    assert [str(i) for i in out.changed_ids] == [pid]
    p = (await c.get(f"{D}/postings/{pid}")).json()
    assert p["closes_on"] == (SOON + timedelta(days=7)).isoformat()
    by_field = {x["field"]: x for x in p["changes"]}
    assert by_field["pay"]["old"] == "" and by_field["pay"]["new"] == "$60,000-$70,000/yr"
    assert by_field["closes_on"]["old"] == SOON.isoformat()
    # Nothing new: nothing noted.
    same = job(
        "1",
        closes_on=SOON + timedelta(days=7),
        pay_min_cents=60_000_00,
        pay_max_cents=70_000_00,
        pay_period="year",
    )
    assert (await store(src, same)).changed_ids == []
    # A new title is taken over too, and the list never grows past five.
    for n in range(6):
        await store(src, job("1", f"Analyst {'I' * (n + 2)}"))
    [p_row] = await rows()
    assert p_row.title == "Analyst IIIIIII" and len(p_row.changes) == 5
    assert p_row.changes[0]["new"] == "Analyst IIIIIII"


async def test_board_removal_closes_and_relisting_reopens(user_client: httpx.AsyncClient) -> None:
    c = user_client
    src = await _source()
    await store(src, job("1", "One"), job("2", "Two"), complete=True)
    # An incomplete read says nothing about what's gone.
    assert (await store(src, job("1", "One"))).closed_ids == []
    out = await store(src, job("1", "One"), complete=True)
    assert len(out.closed_ids) == 1
    [two] = (await c.get(f"{D}/postings", params={"view": "closed"})).json()["items"]
    assert two["title"] == "Two" and "board" in two["closed_reason"]

    await store(src, job("1", "One"), job("2", "Two"), complete=True)
    data = (await c.get(f"{D}/postings", params={"view": "matches"})).json()
    back = next(p for p in data["items"] if p["title"] == "Two")
    assert back["reopened_at"] and back["closed_at"] is None
    assert back["changes"][0]["field"] == "reopened" and data["counts"]["closed"] == 0


async def test_a_board_that_empties_at_once_waits_for_a_second_look(
    user_client: httpx.AsyncClient,
) -> None:
    src = await _source()
    everyone = [job(str(n), f"Role {n}") for n in range(8)]
    await store(src, *everyone, complete=True)
    assert (await store(src, everyone[0], complete=True)).closed_ids == []
    assert len((await store(src, everyone[0], complete=True)).closed_ids) == 7


async def test_failed_run_doesnt_count_as_a_look(user_client: httpx.AsyncClient) -> None:
    src = await _source()
    everyone = [job(str(n), f"Role {n}") for n in range(8)]
    await store(src, *everyone, complete=True)
    async with dbmod.get_sessionmaker()() as s:
        await s.execute(update(JobSource).values(last_status="error", last_run_at=queue.utcnow()))
        await s.commit()
    assert (await store(src, everyone[0], complete=True)).closed_ids == []


async def test_importing_twice_from_one_address(user_client: httpx.AsyncClient) -> None:
    c = user_client
    body = {"url": "https://acme.example/careers", "company": "Acme"}
    a = await c.post(f"{D}/import", json={**body, "title": "Welder", "text": "Weld things."})
    b = await c.post(
        f"{D}/import", json={**body, "title": "Painter", "text": "Paint things, many of them."}
    )
    again = await c.post(f"{D}/import", json={**body, "title": "Welder", "text": "Weld things."})
    assert (a.status_code, b.status_code, again.status_code) == (201, 201, 201)
    assert a.json()["id"] == again.json()["id"] != b.json()["id"]
    assert a.json()["description"] == "Weld things."
    long = f"https://acme.example/{'x' * 400}"
    for _ in range(2):
        r = await c.post(f"{D}/import", json={"url": long, "title": "Clerk", "text": "File."})
        assert r.status_code == 201


async def test_edited_text_replaces_scores_from_before(user_client: httpx.AsyncClient) -> None:
    src = await _source()
    await store(src, job("1"))
    [p] = await rows()
    async with dbmod.get_sessionmaker()() as s:
        for_user = {"user_id": p.user_id, "posting_id": p.id, "score": 50, "vault_hash": "h"}
        s.add(JobScore(**for_user, method="rules"))
        await s.commit()
    await store(src, job("1", description="Prepare reports and budgets."))
    async with dbmod.get_sessionmaker()() as s:
        score = await s.scalar(select(JobScore))
        assert score is not None and score.vault_hash == ""


# --- filters -------------------------------------------------------------------------------


def _filters(**kw: Any) -> JobFilters:
    values: dict[str, Any] = {
        "locations": [], "home_lat": None, "home_lon": None, "radius_miles": None,
        "remote_ok": True, "hybrid_ok": True, "onsite_ok": True, "min_hourly_cents": None,
        "target_hourly_cents": None, "hide_unpaid_postings": False, "shifts_wanted": [],
        "shifts_excluded": [], "exclude_keywords": [], "require_keywords": [],
        "clearance_held": "none", "preferred_companies": [], "blocked_companies": [],
    }  # fmt: skip
    return JobFilters(**{**values, **kw})


@pytest.mark.parametrize(
    ("posting", "filters", "passes"),
    [
        ({"company": "Metabolic Health Inc"}, {"blocked_companies": ["Meta"]}, True),
        ({"company": "Meta Platforms, Inc."}, {"blocked_companies": ["Meta"]}, False),
        ({"company": "Auberge Resorts"}, {"blocked_companies": ["Uber"]}, True),
        ({"description": "A Series C company."}, {"exclude_keywords": ["C++"]}, True),
        ({"description": "Write C++ all day."}, {"exclude_keywords": ["C++"]}, False),
        ({"location": "Miami, FL"}, {"locations": ["Seattle"]}, False),
        (
            {"location": "Miami, FL"},
            {"locations": ["Seattle"], "home_lat": 47.6, "home_lon": -122.3},
            False,
        ),
        ({"location": "Seattle, WA"}, {"locations": ["Washington"]}, True),
        ({"location": "Washington, DC"}, {"locations": ["WA"]}, False),
        (
            {"location": "Tacoma, WA"},
            {"home_lat": 47.6, "home_lon": -122.3, "radius_miles": 10},
            False,
        ),
        (
            {"location": "Tacoma, WA"},
            {"home_lat": 47.6, "home_lon": -122.3, "radius_miles": 40},
            True,
        ),
        # Euros aren't dollars: not compared.
        (
            {
                "pay_min_cents": 10_00,
                "pay_max_cents": 12_00,
                "pay_period": "hour",
                "currency": "EUR",
            },
            {"min_hourly_cents": 20_00},
            True,
        ),
        ({"description": "No security clearance required."}, {}, True),
        ({"description": "Secret clearance required."}, {}, False),
        ({}, {"hide_unpaid_postings": True}, False),
    ],
)
def test_filters(posting: dict[str, Any], filters: dict[str, Any], passes: bool) -> None:
    values = {"lat": None, "lon": None, **posting}
    result = evaluate(job("1", **values), _filters(**filters))
    assert result.passed is passes, result.reasons


def test_distance_comes_from_the_city_name() -> None:
    result = evaluate(job("1"), _filters(home_lat=47.61, home_lon=-122.33))
    assert result.distance_miles is not None and 20 < result.distance_miles < 35


# --- lists ---------------------------------------------------------------------------------


async def test_paging_search_and_totals(user_client: httpx.AsyncClient) -> None:
    c = user_client
    src = await _source()
    await store(src, *(job(str(n), f"Role {n:03d}", company=f"Firm {n % 2}") for n in range(25)))
    seen: list[str] = []
    for offset in (0, 10, 20):
        page = (await c.get(f"{D}/postings", params={"limit": 10, "offset": offset})).json()
        assert page["total"] == 25 and page["counts"]["matches"] == 25
        seen += [p["id"] for p in page["items"]]
    assert len(seen) == len(set(seen)) == 25
    hit = (await c.get(f"{D}/postings", params={"q": "firm 1", "limit": 5})).json()
    assert hit["total"] == 12 and len(hit["items"]) == 5 and hit["counts"]["all"] == 25
    # % and _ are ordinary characters in a search.
    assert (await c.get(f"{D}/postings", params={"q": "%"})).json()["total"] == 0
    for bad in ({"limit": 501}, {"limit": 0}, {"offset": -1}):
        assert (await c.get(f"{D}/postings", params=bad)).status_code == 422


async def test_expired_jobs_leave_matches(user_client: httpx.AsyncClient) -> None:
    c = user_client
    src = await _source()
    await store(src, job("1", "Old"), job("2", "Kept"), job("3", "Open", closes_on=SOON))
    async with dbmod.get_sessionmaker()() as s:
        past = date.today() - timedelta(days=3)
        await s.execute(update(JobPosting).where(JobPosting.title != "Open").values(closes_on=past))
        await s.execute(update(JobPosting).where(JobPosting.title == "Kept").values(status="saved"))
        await s.commit()

    async def titles(view: str) -> set[tuple[str, bool]]:
        data = (await c.get(f"{D}/postings", params={"view": view})).json()
        assert data["counts"][view] == data["total"] == len(data["items"])
        return {(p["title"], p["expired"]) for p in data["items"]}

    assert await titles("matches") == {("Open", False)}
    assert await titles("closed") == {("Old", True)}
    assert await titles("saved") == {("Kept", True)}


async def test_lists_follow_the_filters(user_client: httpx.AsyncClient) -> None:
    c = user_client
    src = await _source()
    await store(src, job("1", "Welder"), job("2", "Painter"))
    assert (await c.get(f"{D}/postings")).json()["total"] == 2
    await c.put(f"{D}/filters", json={"exclude_keywords": ["welder"]})
    data = (await c.get(f"{D}/postings")).json()
    assert [p["title"] for p in data["items"]] == ["Painter"] and data["counts"]["filtered"] == 1


async def test_bulk_status(
    two_users: tuple[httpx.AsyncClient, httpx.AsyncClient],
) -> None:
    a, b = two_users
    src = await _source()
    await store(src, *(job(str(n), f"Role {n}") for n in range(3)))
    ids = [p["id"] for p in (await a.get(f"{D}/postings")).json()["items"]]
    await a.post(f"{D}/postings/{ids[0]}/track")
    # Another user's ids, and tracked ones, are left alone.
    r = await b.post(f"{D}/postings/bulk", json={"ids": ids, "status": "dismissed"})
    assert r.json() == {"updated": 0}
    r = await a.post(f"{D}/postings/bulk", json={"ids": ids, "status": "dismissed"})
    assert r.status_code == 200 and r.json() == {"updated": 2}
    counts = (await a.get(f"{D}/postings")).json()["counts"]
    assert counts["dismissed"] == 2 and counts["saved"] == 1
    for bad in (
        {"ids": [], "status": "new"},
        {"ids": ids, "status": "tracked"},
        {"ids": [str(uuid.uuid4())] * 201, "status": "new"},
        {"ids": ids, "status": "new", "extra": 1},
    ):
        assert (await a.post(f"{D}/postings/bulk", json=bad)).status_code == 422


async def test_sightings_keep_both_sources(user_client: httpx.AsyncClient) -> None:
    one, two = await _source(name="One"), await _source("lever", "Two")
    await store(one, job("a"))
    await store(two, job("b"))
    # Gone from one board, still on the other: not closed.
    assert (await store(one, job("c", "Other"), complete=True)).closed_ids == []
    async with dbmod.get_sessionmaker()() as s:
        labels = set(await s.scalars(select(PostingSighting.source_label)))
    assert labels == {"One", "Two"}
