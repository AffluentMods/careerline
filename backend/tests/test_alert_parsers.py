# SPDX-License-Identifier: Apache-2.0
"""Alert-email parsers for GovernmentJobs (NEOGOV), Workday, Microsoft Careers and USAJOBS.

The sample emails in fixtures/alert_emails are shaped like each site's alerts, with every
personal detail replaced by the placeholder "affluent". Employers and job numbers are
illustrative.
"""

from __future__ import annotations

from collections.abc import Iterator
from datetime import date
from pathlib import Path
from typing import Any, ClassVar

import httpx
import pytest
from sqlalchemy import select

from careerline import db as dbmod
from careerline.config import Settings
from careerline.discovery import email_alerts
from careerline.discovery.adapters import run_adapter
from careerline.discovery.models import JobSource
from careerline.discovery.normalize import NormalizedPosting
from careerline.discovery.service import store_postings
from careerline.models import User
from careerline.worker.runner import drain
from tests.fake_web import FakeWeb
from tests.test_discovery_api import worker

FIXTURES = Path(__file__).parent / "fixtures" / "alert_emails"
ALL = list(email_alerts.SITES)


def sample(name: str) -> bytes:
    return (FIXTURES / name).read_bytes()


def summary(jobs: list[NormalizedPosting]) -> list[tuple[Any, ...]]:
    return [
        (
            j.external_id,
            j.title,
            j.company,
            j.location,
            j.pay_min_cents,
            j.pay_max_cents,
            j.pay_period,
            j.closes_on,
        )
        for j in jobs
    ]


EXPECTED: dict[str, list[tuple[Any, ...]]] = {
    "governmentjobs_alert.eml": [
        (
            "governmentjobs:4712345",
            "Utility Technician I",
            "City of Tacoma",
            "Tacoma, WA",
            3215,
            4027,
            "hour",
            date(2026, 12, 15),
        ),
        (
            "governmentjobs:4719876",
            "Office Assistant 2",
            "Pierce County",
            "Tacoma, WA",
            2290,
            2925,
            "hour",
            None,  # "Closing: Continuous"
        ),
    ],
    "governmentjobs_interest_card.eml": [
        (
            "governmentjobs:4723456",
            "Environmental Specialist 3",
            "Department of Ecology",
            "Thurston County - Lacey, WA",
            5_433_00 * 12,  # monthly pay, as a yearly figure
            7_307_00 * 12,
            "year",
            date(2026, 12, 8),
        ),
        (
            "governmentjobs:4723999",
            "IT Customer Support - Journey",
            "Department of Labor and Industries",
            "Thurston County - Tumwater, WA",
            64_032_00,
            86_064_00,
            "year",
            None,
        ),
    ],
    "workday_boeing.eml": [
        (
            "workday:boeing:00123456",
            "Manufacturing Engineer 3",
            "Boeing",  # from the sender's name
            "Auburn, WA",  # "USA - " dropped so it matches other sources
            None,
            None,
            None,
            None,
        ),
        (
            "workday:boeing:JR2026-0412",
            "Quality Inspector",
            "Boeing",
            "Everett, WA",
            None,
            None,
            None,
            None,
        ),
    ],
    "workday_multicare_plain.eml": [
        (
            "workday:multicare:R123456",
            "Patient Access Representative",
            "MultiCare Health System",
            "Tacoma, WA",
            None,
            None,
            None,
            None,
        ),
        (
            "workday:multicare:R123789",
            "Pharmacy Technician - Tacoma General",
            "MultiCare Health System",
            "Tacoma, WA",
            None,
            None,
            None,
            None,
        ),
    ],
    "microsoft_alert.eml": [
        (
            "microsoft:1789012",
            "Security Engineer II",
            "Microsoft",
            "Redmond, Washington, United States",
            None,
            None,
            None,
            None,
        ),
        (
            "microsoft:1789555",
            "Support Engineer",
            "Microsoft",
            "Multiple Locations, United States",
            None,
            None,
            None,
            None,
        ),
    ],
    "microsoft_pid.eml": [
        (
            "microsoft:1790124",
            "Program Manager",
            "Microsoft",
            "Redmond, Washington, United States",
            None,
            None,
            None,
            None,
        ),
        (
            "microsoft:1790200",
            "Datacenter Technician",
            "Microsoft",
            "Quincy, Washington, United States",
            None,
            None,
            None,
            None,
        ),
    ],
    "usajobs_saved_search.eml": [
        (
            "usajobs:812345600",
            "IT Specialist (INFOSEC)",
            "Bonneville Power Administration",
            "Vancouver, Washington",
            86_962_00,
            113_047_00,
            "year",
            date(2026, 12, 8),  # "Open 11/24/2026 to 12/08/2026"
        ),
        (
            "usajobs:812399900",
            "Information Technology Specialist (CUSTSPT)",
            "Department of Veterans Affairs",
            "Tacoma, Washington",
            57_118_00,
            74_250_00,
            "year",
            date(2026, 12, 14),
        ),
    ],
    "usajobs_plain.eml": [
        (
            "usajobs:813000100",
            "Engineering Technician (Electrical)",
            "Bonneville Power Administration",
            "Covington, Washington",
            72_553_00,
            94_317_00,
            "year",
            date(2026, 12, 11),
        ),
    ],
}


@pytest.mark.parametrize("name", sorted(EXPECTED))
def test_parses_sample_alert(name: str) -> None:
    jobs = email_alerts.parse_alert(sample(name), ALL)
    assert summary(jobs) == EXPECTED[name]
    for job in jobs:
        # Tracking parameters are gone; the link is the posting itself.
        assert "utm_" not in job.url and "source=" not in job.url
        assert job.url.startswith("https://")
        assert "affluent" not in job.description


def test_clean_links_and_job_type() -> None:
    gov = email_alerts.parse_alert(sample("governmentjobs_interest_card.eml"), ALL)
    assert gov[0].url == "https://www.governmentjobs.com/careers/washington/jobs/4723456"
    assert gov[0].employment_type == "Full Time - Permanent"
    wd = email_alerts.parse_alert(sample("workday_boeing.eml"), ALL)
    assert wd[1].url == (
        "https://boeing.wd1.myworkdayjobs.com/EXTERNAL_CAREERS/job/USA---Everett-WA/"
        "Quality-Inspector_JR2026-0412"
    )
    ms = email_alerts.parse_alert(sample("microsoft_pid.eml"), ALL)
    assert ms[0].url == "https://jobs.careers.microsoft.com/global/en/job/1790124"
    usa = email_alerts.parse_alert(sample("usajobs_saved_search.eml"), ALL)
    assert usa[1].url == "https://www.usajobs.gov/job/812399900"


def test_only_chosen_sites_and_real_senders() -> None:
    raw = sample("governmentjobs_alert.eml")
    assert email_alerts.parse_alert(raw, ["linkedin"]) == []
    assert len(email_alerts.parse_alert(raw, ["governmentjobs"])) == 2
    for fake in (
        b'From: "GovernmentJobs" <noreply@governmentjobs.com.evil.example>',
        b"From: noreply@governmentjobs-alerts.example",
        b'From: "noreply@usajobs.gov" <x@evil.example>',
    ):
        forged = raw.replace(b'From: "GovernmentJobs.com" <noreply@governmentjobs.com>', fake)
        assert email_alerts.parse_alert(forged, ALL) == []
    # Microsoft: only mail about jobs, not every message from microsoft.com.
    ms = sample("microsoft_alert.eml").replace(
        b"Subject: New jobs for your job alert: Security", b"Subject: Your account security"
    )
    assert email_alerts.parse_alert(ms, ALL) == []


def _mail(sender: str, html: str) -> bytes:
    return (
        f"From: {sender}\r\nTo: affluent@example.com\r\nSubject: Job alert\r\n"
        "MIME-Version: 1.0\r\nContent-Type: text/html; charset=utf-8\r\n\r\n" + html
    ).encode()


GOV = "GovernmentJobs <noreply@governmentjobs.com>"


def test_hostile_and_broken_emails_are_skipped() -> None:
    # A link inside <script> or <style> is never read, and nothing is executed.
    scripted = _mail(
        GOV,
        "<script>location='https://www.governmentjobs.com/careers/x/jobs/1234567/a'</script>"
        "<style>a{background:url(https://www.governmentjobs.com/jobs/7654321)}</style>"
        '<a href="javascript:alert(1)">Clerk</a><p>Nothing here</p>',
    )
    assert email_alerts.parse_alert(scripted, ALL) == []
    with pytest.raises(email_alerts._Unrecognized):
        email_alerts._parse(scripted, ALL)
    # Broken markup: unclosed tags, stray brackets, bad entities. The job still comes out.
    broken = _mail(
        GOV,
        '<table><tr><td><a href="https://www.governmentjobs.com/jobs/4700001-clerk">Clerk 1'
        "<td>City of Tacoma<tr><td>Tacoma, WA <<>> &bogus; &#xZZ; <b><i></table></div></a>",
    )
    jobs = email_alerts.parse_alert(broken, ALL)
    assert [(j.title, j.company) for j in jobs] == [("Clerk 1", "City of Tacoma")]
    # Oversized: skipped without being parsed.
    huge = _mail(GOV, "<p>" + "x" * (email_alerts.MAX_MESSAGE_BYTES + 10) + "</p>")
    assert email_alerts.parse_alert(huge, ALL) == []
    # Deeply nested and very long: bounded, no crash.
    deep = _mail(GOV, "<div>" * 50_000 + "<a href='x'>y</a>" * 20_000)
    assert email_alerts.parse_alert(deep, ALL) == []
    # Garbage bytes and an empty message.
    assert email_alerts.parse_alert(b"\x00\xff\xfe garbage", ALL) == []
    assert email_alerts.parse_alert(b"", ALL) == []


@pytest.fixture
def mailbox() -> Iterator[list[bytes]]:
    messages: list[bytes] = []
    email_alerts.set_reader(lambda *_: list(messages))
    yield messages
    email_alerts.set_reader(None)


async def test_unknown_layouts_are_counted_not_fatal(mailbox: list[bytes]) -> None:
    mailbox += [
        sample("usajobs_saved_search.eml"),
        _mail(GOV, "<p>Your application for Clerk was received.</p>"),  # no jobs in it
        b"",  # too large to download
    ]
    web = FakeWeb(addresses={"imap.mail.example": ["93.184.216.34"]})
    secret = {"username": "affluent@example.com", "password": "app-pass"}
    jobs = await run_adapter(web.fetcher(), "email_alerts", {"host": "imap.mail.example"}, secret)
    assert [j.external_id for j in jobs] == ["usajobs:812345600", "usajobs:812399900"]
    assert getattr(jobs, "note", "") == (
        "Skipped 2 alert emails that CareerLine couldn't read (an unknown layout, or too large)."
    )


class _FakeImap:
    searches: ClassVar[list[tuple[str, ...]]] = []

    def __init__(self, host: str, port: int, address: str) -> None:
        pass

    def login(self, user: str, password: str) -> None:
        pass

    def select(self, folder: str, readonly: bool) -> tuple[str, list[bytes]]:
        assert readonly
        return "OK", [b"1"]

    def search(self, charset: None, *terms: str) -> tuple[str, list[bytes]]:
        self.searches.append(terms)
        return "OK", [b"1 2" if "microsoft.com" in terms[3] else b""]

    def fetch(self, msg_id: str, what: str) -> tuple[str, list[Any]]:
        if what == "(RFC822.SIZE)":
            size = 50_000_000 if msg_id == "2" else 1000
            return "OK", [f"{msg_id} (RFC822.SIZE {size})".encode()]
        assert what == "(BODY.PEEK[])"
        return "OK", [(b"1 (BODY[] {5}", b"hello"), b")"]

    def logout(self) -> None:
        pass


def test_imap_search_and_size_limit(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(email_alerts, "_PinnedImap", _FakeImap)
    _FakeImap.searches = []
    cfg = email_alerts.EmailAlertsConfig(sites=["microsoft", "usajobs"])
    sec = email_alerts.EmailAlertsSecret(username="affluent@example.com", password="x")
    out = email_alerts._imap_read("imap.example", 993, "93.184.216.34", cfg, sec)
    # The oversized message is never downloaded, only counted.
    assert out == [b"", b"hello"]
    assert _FakeImap.searches[0][2:] == ("FROM", '"microsoft.com"', "SUBJECT", '"job"')
    assert _FakeImap.searches[1][2:] == ("FROM", '"usajobs.gov"')


async def test_alert_jobs_merge_with_other_sources(
    user_client: httpx.AsyncClient, settings: Settings, mailbox: list[bytes]
) -> None:
    c = user_client
    mailbox += [sample("usajobs_saved_search.eml"), b""]
    web = FakeWeb(addresses={"imap.mail.example": ["93.184.216.34"]})
    r = await c.post(
        "/api/v1/discovery/sources",
        json={
            "kind": "email_alerts",
            "name": "Alert emails",
            "config": {"host": "imap.mail.example", "sites": ["usajobs", "governmentjobs"]},
            "secret": {"username": "affluent@example.com", "password": "app-pass"},
        },
    )
    assert r.status_code == 201, r.text
    await drain(worker(web, settings))

    async with dbmod.get_sessionmaker()() as db:
        source = await db.scalar(select(JobSource))
        assert source is not None and source.last_status == "ok"
        assert source.last_found == 2
        assert "Skipped 1 alert email " in source.last_error
        # The same job from the USAJOBS API (another source) joins the alert's posting.
        user = await db.scalar(select(User))
        assert user is not None
        api_job = NormalizedPosting(
            external_id="812345600",
            title="IT Specialist (INFOSEC)",
            company="Bonneville Power Administration",
            location="Vancouver, WA",
            url="https://www.usajobs.gov/job/812345600",
        ).finish()
        stored = await store_postings(db, user.id, None, [api_job], source_label="USAJOBS")
        await db.commit()
        assert stored.new_ids == []

    r = await c.get("/api/v1/discovery/postings", params={"view": "all"})
    assert r.status_code == 200, r.text
    items = r.json()["items"] if isinstance(r.json(), dict) else r.json()
    infosec = [p for p in items if p["title"] == "IT Specialist (INFOSEC)"]
    assert len(infosec) == 1
    assert set(infosec[0]["sources"]) == {"Alert emails", "USAJOBS"}
    assert infosec[0]["closes_on"] == "2026-12-08"


def test_new_sites_offered_in_form() -> None:
    from careerline.discovery.adapters import ADAPTERS

    field = next(f for f in ADAPTERS["email_alerts"].config_fields if f["name"] == "sites")
    assert {"governmentjobs", "workday", "microsoft", "usajobs"} <= set(field["options"])
