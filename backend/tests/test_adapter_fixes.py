# SPDX-License-Identifier: Apache-2.0
"""Job sources with odd or broken data: one bad job never costs the others. All made up."""

from __future__ import annotations

import copy
import imaplib
from typing import Any

import httpx
import pytest

from careerline.discovery import adapters, email_alerts, workday
from careerline.discovery.adapters import SourceError, run_adapter
from tests.fake_web import USAJOBS, FakeWeb
from tests.test_workday import SITE_URL, opened, site

GH = "boards-api.greenhouse.io/v1/boards/northwind/jobs"


def _job(n: int, **kw: Any) -> dict[str, Any]:
    return {
        "id": n,
        "title": f"Analyst {n}",
        "location": {"name": "Tacoma, WA"},
        "absolute_url": f"https://boards.greenhouse.io/northwind/jobs/{n}",
        "content": "Work.",
        **kw,
    }


async def test_one_bad_job_doesnt_cost_the_rest() -> None:
    jobs = [
        _job(1),
        "not an object",
        _job(2, title=None),
        _job(3, updated_at=1e20, content="Pay $" + "9" * 5000 + " \u0000 per year"),
        _job(4, location="somewhere"),
        _job(5),
    ]
    out = await run_adapter(
        FakeWeb({GH: (200, {"jobs": jobs}, {})}).fetcher(), "greenhouse", {"board": "northwind"}, {}
    )
    ids = [p.external_id for p in out]
    assert ids[0].endswith("1") and ids[-1].endswith("5") and len(ids) >= 3
    assert out.skipped and out.note
    assert not out.complete  # something was left out, so nothing may be closed because of it


async def test_big_boards_are_read_past_500() -> None:
    web = FakeWeb({GH: (200, {"jobs": [_job(n) for n in range(700)]}, {})})
    out = await run_adapter(web.fetcher(), "greenhouse", {"board": "northwind"}, {})
    assert len(out) == 700 and out.complete


@pytest.mark.parametrize(
    ("status", "retry"), [(503, True), (429, True), (403, False), (404, False)]
)
async def test_which_errors_are_worth_another_try(status: int, retry: bool) -> None:
    with pytest.raises(SourceError) as err:
        await run_adapter(
            FakeWeb({GH: (status, "", {})}).fetcher(), "greenhouse", {"board": "northwind"}, {}
        )
    assert err.value.retryable is retry


async def test_lever_monthly_pay_is_not_yearly() -> None:
    job = {
        "id": "l1",
        "text": "Analyst",
        "categories": {"location": "Tacoma, WA"},
        "hostedUrl": "https://jobs.lever.co/northwind/l1",
        "descriptionPlain": "Work.",
        "salaryRange": {
            "min": 5000,
            "max": 6000,
            "currency": "USD",
            "interval": "per-month-salary",
        },
    }
    web = FakeWeb({"api.lever.co/v0/postings/northwind": (200, [job], {})})
    [p] = await run_adapter(web.fetcher(), "lever", {"board": "northwind"}, {})
    assert (p.pay_min_cents, p.pay_max_cents, p.pay_period) == (60_000_00, 72_000_00, "year")


@pytest.mark.parametrize(
    ("said", "level"),
    [("Not Required", None), ("Other", None), ("Secret", "secret"), ("Top Secret", "top_secret")],
)
async def test_usajobs_clearance_field(said: str, level: str | None) -> None:
    data: dict[str, Any] = copy.deepcopy(USAJOBS)
    item = data["SearchResult"]["SearchResultItems"][0]["MatchedObjectDescriptor"]
    item["UserArea"]["Details"]["SecurityClearance"] = said
    web = FakeWeb({"data.usajobs.gov/api/search": (200, data, {})})
    [p] = await run_adapter(
        web.fetcher(),
        "usajobs",
        {"keyword": "it"},
        {"email": "jordan@example.com", "api_key": "k-123456789"},
    )
    assert p.clearance == level


async def test_smartrecruiters_reads_every_page(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(adapters, "SMARTRECRUITERS_DETAILS", 2)
    web = FakeWeb({})

    def handler(r: httpx.Request) -> httpx.Response:
        web.requests.append(r)
        if r.url.path.endswith("/postings"):
            at = int(r.url.params.get("offset", 0))
            rows = [
                {
                    "id": str(n),
                    "name": f"Analyst {n}",
                    "location": {"city": "Tacoma", "region": "WA"},
                }
                for n in range(at, min(at + 100, 230))
            ]
            return httpx.Response(200, json={"totalFound": 230, "content": rows})
        return httpx.Response(200, json={"jobAd": {"sections": {}}})

    web.handler = handler  # type: ignore[method-assign]
    out = await run_adapter(web.fetcher(), "smartrecruiters", {"board": "northwind"}, {})
    assert len(out) == 230 and len({p.external_id for p in out}) == 230


class _DroppedImap:
    """Signs in, then loses the connection."""

    def __init__(self, host: str, port: int, address: str) -> None:
        pass

    def login(self, user: str, password: str) -> None:
        pass

    def select(self, folder: str, readonly: bool = False) -> tuple[str, list[bytes]]:
        raise imaplib.IMAP4.abort("connection lost")

    def logout(self) -> None:
        raise OSError("gone")

    shutdown = logout


async def test_dropped_mailbox_is_a_plain_retryable_error(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(email_alerts, "_PinnedImap", _DroppedImap)
    web = FakeWeb(addresses={"imap.mail.example": ["93.184.216.34"]})
    with pytest.raises(SourceError) as err:
        await run_adapter(
            web.fetcher(),
            "email_alerts",
            {"host": "imap.mail.example"},
            {"username": "jordan@example.com", "password": "pw"},
        )
    assert err.value.retryable


async def test_workday_retries_pages_that_had_no_details(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(workday, "PAUSE_SECONDS", 0)
    web = site()
    known = workday.KNOWN_IDS.set(frozenset({"R1003"}))
    again = workday.RETRY_IDS.set(frozenset({"R1001"}))
    try:
        out = await run_adapter(
            web.fetcher(), "workday", {"url": SITE_URL, "keywords": "analyst"}, {}
        )
    finally:
        workday.KNOWN_IDS.reset(known)
        workday.RETRY_IDS.reset(again)
    assert {p.external_id for p in out} == {"R1001", "R1003"}
    assert len(opened(web)) == 1  # only the one to try again
