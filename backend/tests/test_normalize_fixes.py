# SPDX-License-Identifier: Apache-2.0
"""Reading pay, dates, places, clearance and shifts from postings; telling jobs apart; and
where US cities are. All data is made up."""

from __future__ import annotations

import time
from datetime import UTC, date, datetime

import pytest

from careerline.discovery import email_alerts
from careerline.discovery.normalize import (
    NormalizedPosting,
    detect_clearance,
    detect_shifts,
    detect_work_mode,
    fingerprint,
    parse_datetime,
    parse_pay,
    place_of,
    variant,
    words,
)
from careerline.discovery.places import locate, nearest_miles
from careerline.robots import parse as parse_robots


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("Pay: $4,000 - $6,000 per month", (48_000_00, 72_000_00, "year")),
        ("$1,500 to $2,000 weekly", (78_000_00, 104_000_00, "year")),
        ("$250 - $280 per day", (65_000_00, 72_800_00, "year")),
        ("$100 - $150k", (100_000_00, 150_000_00, "year")),
        ("$50-65/hr", (50_00, 65_00, "hour")),
        ("$110-130k", (110_000_00, 130_000_00, "year")),
        ("We raised $1 - $2 billion. Pay: $150,000 - $180,000", (150_000_00, 180_000_00, "year")),
        ("$1,000 - $5,000 sign-on bonus. Salary $120,000 per year", (120_000_00,) * 2 + ("year",)),
        ("Free coffee. No pay listed.", None),
    ],
)
def test_pay_units(text: str, expected: tuple[int, int, str] | None) -> None:
    assert parse_pay(text) == expected


def test_hostile_numbers_never_raise() -> None:
    assert parse_pay("$" + "9" * 5000) is None
    for value in (1e20, -1e20, float("inf"), float("nan"), "9999999999999999", "nope", None, []):
        assert parse_datetime(value) is None
    start = time.perf_counter()
    parse_pay("$1" + " " * 50_000 + "-")
    parse_pay("$1,000 - " * 5_000)
    assert time.perf_counter() - start < 5


def test_text_postgres_cant_store_is_removed() -> None:
    p = NormalizedPosting(
        external_id="x\x00",
        title="Ana\x00lyst",
        description="a\x00b\ud800c",
        url="https://e.example/",
    ).finish()
    assert p.title == "Analyst" and p.description == "abc"
    assert "\x00" not in p.external_id


@pytest.mark.parametrize(
    ("text", "level"),
    [
        ("No security clearance required.", None),
        ("Security clearance: Not Required", None),
        ("A Secret clearance is not required", None),
        ("Active Secret clearance required", "secret"),
        ("Top Secret/SCI clearance required", "top_secret"),
        ("Public Trust background check", "public_trust"),
    ],
)
def test_clearance_negation(text: str, level: str | None) -> None:
    assert detect_clearance(text) in ((None, "none") if level is None else (level,))


def test_work_mode_and_shift_negation() -> None:
    assert detect_work_mode("This is not a remote position.") != "remote"
    assert detect_work_mode("Non-remote role") != "remote"
    assert detect_work_mode("Run our hybrid cloud, on-site in Tacoma") == "onsite"
    assert detect_work_mode("This is a remote position") == "remote"
    assert detect_shifts("No on-call. No night shift.") == []
    assert "night" in detect_shifts("Night shift, 11pm to 7am")


@pytest.mark.parametrize(
    ("a", "b"),
    [
        (("Acme", "Analyst", "San Francisco, CA"), ("Acme", "Analyst", "San Jose, CA")),
        (("Acme", "Analyst", "New York, NY"), ("Acme", "Analyst", "New Orleans, LA")),
        (("Acme", "C++ Developer", ""), ("Acme", "C# Developer", "")),
        (
            ("Acme", "\u8edf\u4ef6\u5de5\u7a0b\u5e2b", ""),
            ("Acme", "\u8cc7\u6599\u5206\u6790\u5e2b", ""),
        ),
    ],
)
def test_different_jobs_have_different_fingerprints(
    a: tuple[str, str, str], b: tuple[str, str, str]
) -> None:
    assert fingerprint(*a) != fingerprint(*b)


def test_same_job_written_differently_has_one_fingerprint() -> None:
    base = fingerprint("Northwind Tools", "Security Engineer", "Tacoma, WA")
    assert base == fingerprint("Northwind Tools, Inc.", "Security  engineer", "Tacoma, Washington")
    assert base == fingerprint("northwind tools", "Security Engineer", "Tacoma")
    assert variant(base, "a") != base != variant(base, "b")
    assert words("C++, C# and C") == "c++ c# and c"
    assert place_of("Portland, OR")[1] == "or" and place_of("Portland, Maine")[1] == "me"


@pytest.mark.parametrize("month", range(1, 13))
def test_every_month_name_in_alert_mail(month: int) -> None:
    day = date(2026, month, 15)
    for pattern in ("%B 15, 2026", "%b 15, 2026"):
        assert email_alerts.parse_date(day.strftime(pattern)) == day
    assert email_alerts.parse_date("Sept 3, 2026") == date(2026, 9, 3)


def test_imap_folder_names() -> None:
    assert email_alerts.folder_name("Jobs") == '"Jobs"'
    assert email_alerts.folder_name("R&D") == '"R&-D"'
    assert email_alerts.folder_name("Arbeitspl\u00e4tze") == '"Arbeitspl&AOQ-tze"'
    assert email_alerts.folder_name('a"b\\c') == '"a\\"b\\\\c"'


def test_places() -> None:
    seattle = (47.61, -122.33)
    near = nearest_miles(*seattle, "Tacoma, WA")
    assert near is not None and 20 < near < 35
    far = nearest_miles(*seattle, "Boise, ID; Tacoma, WA")
    assert far is not None and abs(far - near) < 1  # the closest of several
    assert locate("St. Louis, MO") == locate("Saint Louis, Missouri") != ()
    assert locate("Springfield") == ()  # which one?
    assert locate("Remote") == () and locate("") == () and locate("Toronto, ON") == ()


def test_robots_stars_are_fast() -> None:
    rules = parse_robots("User-agent: *\nDisallow: /" + "*a" * 40 + "*b\n")
    start = time.perf_counter()
    assert rules.allows("CareerLineBot", "https://example.com/" + "a" * 5_000)
    assert time.perf_counter() - start < 1


def test_iso_dates_still_parse() -> None:
    assert parse_datetime("2026-11-02T09:00:00Z") == datetime(2026, 11, 2, 9, tzinfo=UTC)
    assert parse_datetime(1793800000000) is not None  # milliseconds
