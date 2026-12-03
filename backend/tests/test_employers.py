# SPDX-License-Identifier: Apache-2.0
"""Employer sectors, posting labels (equivalent experience, eligible list, contract, years),
and the score adjustments they bring. Phrasing is taken from real postings."""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any

import httpx
import pytest
from sqlalchemy import select

from careerline import db as dbmod
from careerline.ai.models import JobScore
from careerline.discovery.employers import (
    DEFAULT_WEIGHTS,
    apply,
    assess,
    classify,
    employment_kind,
    years_required,
)

D = "/api/v1/discovery"


def posting(**kw: Any) -> Any:
    base = {"title": "Analyst", "company": "", "employment_type": "", "description": ""}
    return SimpleNamespace(**{**base, **kw})


# --- sector --------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("company", "sector", "source"),
    [
        ("City of Tacoma", "public", "built_in"),
        ("Tacoma Public Utilities", "public", "built_in"),
        ("Pierce County", "public", "built_in"),
        ("King County Metro Transit", "public", "built_in"),
        ("Washington State Department of Transportation", "public", "built_in"),
        ("Bonneville Power Administration", "public", "built_in"),
        ("Puyallup School District No. 3", "public", "name"),
        ("Tacoma Community College", "public", "name"),
        ("U.S. Army Corps of Engineers", "public", "name"),
        ("Pierce County Housing Authority", "public", "built_in"),
        ("The Boeing Company", "regulated", "built_in"),
        ("MultiCare Health System", "regulated", "built_in"),
        ("Harborview Medical Center", "regulated", "name"),
        ("Washington State Employees Credit Union", "regulated", "built_in"),
        ("Sound Credit Union", "regulated", "name"),
        ("Microsoft Corporation", "big_tech", "built_in"),
        ("Amazon.com Services LLC", "big_tech", "built_in"),
        ("Nordstrom, Inc.", "private", "built_in"),
        ("Robert Half", "staffing_agency", "built_in"),
        ("Insight Global", "staffing_agency", "built_in"),
        ("Pacific Staffing Partners", "staffing_agency", "name"),
        ("Northwind Tools", "private", "default"),
        ("", "private", "default"),
    ],
)
def test_sector_from_name(company: str, sector: str, source: str) -> None:
    guess = classify(company)
    assert (guess.sector, guess.source) == (sector, source)


@pytest.mark.parametrize(
    "text",
    [
        "Our client, a leading Seattle utility, is seeking a Data Analyst.",
        "We are recruiting on behalf of our client in Tacoma.",
        "Insight Global is looking for a Help Desk Analyst for one of our clients.",
        "Rate: $55/hr W2 only. No C2C.",
    ],
)
def test_agency_from_description(text: str) -> None:
    assert classify("Northwind Tools", text).sector == "staffing_agency"


def test_agency_text_does_not_override_a_known_employer() -> None:
    text = "We are not working with staffing agencies. Our client services team..."
    assert classify("City of Tacoma", text).sector == "public"


def test_your_list_comes_first_and_longest_name_wins() -> None:
    mine = [{"name": "Northwind", "sector": "regulated"}, {"name": "Boeing", "sector": "private"}]
    assert classify("Northwind Tools", "", mine).source == "yours"
    assert classify("Northwind Tools", "", mine).sector == "regulated"
    assert classify("Boeing", "", mine).sector == "private"  # you overrode the built-in
    # "Washington State Employees Credit Union" beats "Washington State".
    assert classify("Washington State Employees Credit Union").sector == "regulated"


# --- labels ----------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "text",
    [
        "Bachelor's degree in accounting or equivalent experience.",
        "Any equivalent combination of experience and/or education from which comparable "
        "knowledge, skills and abilities have been achieved.",
        "Two years of college, or an equivalent combination of education and experience "
        "sufficient to successfully perform the essential duties of the job.",
        "Additional qualifying experience may be substituted for the required education on a "
        "year-for-year basis.",
        "In lieu of a degree, four years of relevant experience.",
        "Bachelor's degree or equivalent work experience required.",
    ],
)
def test_equivalent_experience(text: str) -> None:
    assert assess(posting(description=text)).equivalent is True


@pytest.mark.parametrize(
    "text",
    [
        "Bachelor's degree or equivalent from an accredited institution.",
        "Requires a valid driver's license or equivalent.",
        "Bachelor's degree required.",
    ],
)
def test_not_equivalent_experience(text: str) -> None:
    assert assess(posting(description=text)).equivalent is False


@pytest.mark.parametrize(
    "text",
    [
        "This recruitment will establish an eligible list that may be used to fill future "
        "vacancies.",
        "Candidates who pass will be placed on the eligibility list for six months.",
        "The top candidates will be placed on an employment list.",
        "This announcement will be used to establish a list of qualified candidates.",
    ],
)
def test_eligible_list(text: str) -> None:
    assert assess(posting(description=text)).eligible_list is True


def test_no_eligible_list() -> None:
    assert assess(posting(description="Make a list of vendors.")).eligible_list is False


@pytest.mark.parametrize(
    ("employment_type", "text", "kind"),
    [
        ("", "This is a 6-month contract with possible extension.", "contract"),
        ("", "12 month contract. W2 contract, no C2C.", "contract"),
        ("Contract", "", "contract"),
        ("Contractor", "", "contract"),
        ("", "Contract-to-hire opportunity with a growing team.", "contract_to_hire"),
        ("Contract to Hire", "", "contract_to_hire"),
        ("", "Temp-to-perm role in our Tacoma office.", "contract_to_hire"),
        ("", "This is a limited duration position not to exceed 12 months.", "temporary"),
        ("", "Project position, funded through June 2027.", "temporary"),
        ("Temporary", "", "temporary"),
        ("", "This is a permanent, full-time position with benefits.", "permanent"),
        ("Full time", "Regular full-time position, union represented.", "permanent"),
        ("Permanent", "", "permanent"),
        ("", "Direct hire. Benefits start day one.", "permanent"),
        ("", "Oversees contract administration and vendor contract negotiations.", None),
        ("Full-time", "Join our team.", None),
        ("", "Requisition 1099: Budget Analyst.", None),
        ("", "Paid on 1099, remote.", "contract"),
    ],
)
def test_employment_kind(employment_type: str, text: str, kind: str | None) -> None:
    assert employment_kind(employment_type, text) == kind


@pytest.mark.parametrize(
    ("text", "years"),
    [
        ("Minimum Qualifications:\n- Five (5) years of professional accounting experience.", 5),
        ("Requirements:\n* 3-5 years of experience with SQL", 3),
        ("Must have 7+ years experience in Java.", 7),
        ("Requires a minimum of two (2) years of experience in customer service.", 2),
        ("At least 4 years of progressively responsible experience in budgeting.", 4),
        ("We need 5 yrs of hands-on experience.", 5),
        ("10 years preferred. 3 years of experience required.", 3),
        (
            "Required:\n- 2 years of experience\nPreferred Qualifications:\n- 8 years of experience",
            2,
        ),
        ("Applicants must be 18 years of age.", None),
        ("Two years of college coursework.", None),
        ("Founded 25 years ago.", None),
        ("Our company has 30 years of experience. Requires 3 years of experience.", 3),
        ("We have over 25 years of experience serving clients.", None),
        ("2 years of experience, or 6 years of experience in lieu of a degree.", 6),
        ("One-year of experience required.", 1),
        ("Candidates with 5 years of experience in budgeting.", 5),
        ("We require applicants who have 7 years of experience.", 7),
        ("Candidates joining our team must have 5 years of experience.", 5),
        ("Our team needs someone who has 6 years of experience in SQL.", 6),
        ("The company has 40 years of experience in the region.", None),
    ],
)
def test_years_required(text: str, years: int | None) -> None:
    assert years_required(text) == years


# --- adjustments -----------------------------------------------------------------------------


def test_adjustments_public_job_with_labels() -> None:
    a = assess(
        posting(
            company="City of Tacoma",
            description=(
                "This recruitment will establish an eligible list.\n"
                "Qualifications:\nBachelor's degree or equivalent work experience.\n"
                "Six years of experience in budgeting."
            ),
        )
    )
    assert [label.text for label in a.labels] == [
        "Public employer",
        "Stretch: 6+ years",
        "Or equivalent experience",
        "Eligible list",
    ]
    adj = a.adjustments({})
    assert adj == [
        {"key": "public", "points": 10, "label": "public employer"},
        {"key": "stretch", "points": -3, "label": "stretch: asks for 6+ years"},
        {"key": "equivalent", "points": 3, "label": "accepts equivalent experience"},
    ]
    assert apply(70, adj) == 80
    assert apply(95, adj) == 100 and apply(2, [{"points": -10}]) == 0


def test_agency_contract_counted_once() -> None:
    a = assess(posting(company="Insight Global", employment_type="Contract"))
    assert [label.text for label in a.labels] == ["Contract via agency"]
    assert a.adjustments({}) == [
        {"key": "staffing_agency", "points": -10, "label": "agency contract"}
    ]
    # A direct contract (not an agency) gets the contract weight instead.
    direct = assess(posting(company="Northwind Tools", employment_type="Contract"))
    assert direct.adjustments({}) == [{"key": "contract", "points": -5, "label": "contract"}]


def test_custom_weights() -> None:
    a = assess(posting(company="Pierce County"))
    assert a.adjustments({"public": 20}) == [
        {"key": "public", "points": 20, "label": "public employer"}
    ]
    assert a.adjustments({"public": 0}) == []
    assert set(DEFAULT_WEIGHTS) >= {"public", "regulated", "staffing_agency"}
    assert DEFAULT_WEIGHTS["public"] > DEFAULT_WEIGHTS["regulated"] > DEFAULT_WEIGHTS["private"]
    assert (
        min(
            DEFAULT_WEIGHTS[s]
            for s in ("public", "regulated", "big_tech", "private", "staffing_agency")
        )
        == DEFAULT_WEIGHTS["staffing_agency"]
    )


# --- API -------------------------------------------------------------------------------------


async def _import(c: httpx.AsyncClient, company: str, text: str) -> str:
    r = await c.post(
        f"{D}/import",
        json={"title": "Budget Analyst", "company": company, "text": text},
    )
    assert r.status_code in (200, 201), r.text
    return str(r.json()["id"])


async def test_scoring_settings_api(user_client: httpx.AsyncClient) -> None:
    c = user_client
    await c.put(
        f"{D}/filters",
        json={"preferred_companies": ["City of Tacoma", "MultiCare", "Northwind Tools"]},
    )
    r = await c.get(f"{D}/scoring")
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["seeded"] is True and out["weights"] == DEFAULT_WEIGHTS
    assert out["employers"] == [
        {"name": "City of Tacoma", "sector": "public"},
        {"name": "MultiCare", "sector": "regulated"},
        {"name": "Northwind Tools", "sector": "private"},
    ]
    assert out["builtin_count"] > 100

    pid = await _import(c, "Northwind Tools", "Requirements:\n- Budgeting\n- Excel")
    from careerline.ai.scoring import score_posting

    async with dbmod.get_sessionmaker()() as s:
        from careerline.discovery.models import JobPosting

        p = await s.get(JobPosting, pid)
        assert p is not None
        await score_posting(s, p.user_id, p, ai=None)
        await s.commit()
        row = await s.scalar(select(JobScore))
        assert row is not None and row.adjustments == [] and row.base_score == row.score
        base = row.score

    r = await c.put(
        f"{D}/scoring",
        json={
            "weights": {"regulated": 12},
            "employers": [
                {"name": "Northwind Tools", "sector": "regulated"},
                {"name": "northwind  tools", "sector": "public"},  # duplicate: first one kept
            ],
        },
    )
    assert r.status_code == 200, r.text
    assert r.json()["seeded"] is False
    assert r.json()["employers"] == [{"name": "Northwind Tools", "sector": "regulated"}]
    assert r.json()["weights"]["regulated"] == 12

    detail = (await c.get(f"{D}/postings/{pid}")).json()
    assert detail["sector"] == "regulated"
    assert detail["labels"][0]["text"] == "Regulated employer"
    assert detail["labels"][0]["why"] == "from your employer list"
    assert detail["score"]["base"] == base
    assert detail["score"]["score"] == min(100, base + 12)
    assert detail["score"]["adjustments"] == [
        {"key": "regulated", "points": 12, "label": "regulated employer"}
    ]
    assert detail["score_detail"]["adjustments"] == detail["score"]["adjustments"]
    assert detail["score_detail"]["base_score"] == base

    listed = (await c.get(f"{D}/postings", params={"view": "all"})).json()["items"]
    assert listed[0]["sector"] == "regulated"

    r = await c.post(f"{D}/scoring/classify", json={"name": "Northwind Tools Inc"})
    assert r.json() == {"sector": "regulated", "source": "yours", "why": "from your employer list"}

    for bad in (
        {"weights": {"public": 99}},
        {"weights": {"bonus": 5}},
        {"employers": [{"name": "X", "sector": "nonprofit"}]},
        {"employers": [{"name": "", "sector": "public"}]},
    ):
        assert (await c.put(f"{D}/scoring", json=bad)).status_code == 422, bad


async def test_scoring_settings_are_per_user(
    two_users: tuple[httpx.AsyncClient, httpx.AsyncClient],
) -> None:
    a, b = two_users
    await a.put(f"{D}/scoring", json={"employers": [{"name": "Northwind", "sector": "public"}]})
    assert (await b.get(f"{D}/scoring")).json()["employers"] == []
    r = await b.post(f"{D}/scoring/classify", json={"name": "Northwind"})
    assert r.json()["sector"] == "private"


@pytest.mark.parametrize(
    "text",
    [
        "We deliver great solutions for our clients.",
        "Our client is our priority, every day.",
        "Our clients rely on us.",
    ],
)
def test_ordinary_client_talk_is_not_an_agency(text: str) -> None:
    assert classify("Acme Consulting", text).sector == "private"


@pytest.mark.parametrize(
    "text",
    [
        "experience year 5" + " " * 20_000 + "x",
        "experience 5 years" + " 5" * 5_000 + " x",
        "experience " + "5 or " * 4_000 + "years",
    ],
)
def test_years_detector_stays_fast_on_hostile_text(text: str) -> None:
    import time

    start = time.perf_counter()
    years_required(text)
    assert time.perf_counter() - start < 0.5
