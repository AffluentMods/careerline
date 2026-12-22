# SPDX-License-Identifier: Apache-2.0
"""What the fact check lets through and what it stops. All people and jobs are fictional."""

from __future__ import annotations

import json
from typing import Any

import pytest

from careerline.ai.facts import Fact, FactSet, fact_text
from careerline.materials import build
from careerline.materials.factcheck import FLAGGED, LINKED, About, check


def _fact(i: str, kind: str, data: dict[str, Any], parent: str | None = None) -> Fact:
    return Fact(id=i, kind=kind, text=fact_text(kind, data), parent_id=parent, data=data)


FACTS = [
    _fact("r1", "role", {"title": "Security Analyst", "employer": "Contoso", "start": "2020-01"}),
    _fact(
        "a1",
        "achievement",
        {
            "text": "Cut phishing clicks with simulations",
            "metric": {"value": "40%", "context": "over 6 months"},
        },
        "r1",
    ),
    _fact("a2", "achievement", {"text": "Automated Splunk alert triage with Python"}, "r1"),
    _fact("a3", "achievement", {"text": "Led a team of 5 to run the help desk"}, "r1"),
    _fact("d1", "responsibility", {"text": "Answered help desk calls from 300 members"}, "r1"),
    _fact("r2", "role", {"title": "Cashier", "employer": "Corner Shop"}),
    _fact("c2", "achievement", {"text": "Handled $5,000 a day in cash"}, "r2"),
    _fact("s1", "skill", {"name": "Python"}),
    _fact(
        "e1",
        "education",
        {
            "institution": "Example State University",
            "credential": "B.S.",
            "field": "Biology",
            "status": "in_progress",
        },
    ),
]
KNOWN = {f.id: f for f in FACTS}
JOB = About("Security Engineer", "Litware", "We run Splunk and Kubernetes. 20 percent travel.")


@pytest.mark.parametrize(
    "text",
    [
        "I hold a CISSP and a master's degree in security.",
        "At Google, I spearheaded the migration to Kubernetes.",
        "As a CISSP-holding engineer, I bring deep Kubernetes expertise.",
        "I have led many security programs.",
        "My ten years in finance taught me patience.",
        "I was a director at Fabrikam.",
        "I've supervised people and handled payroll.",
        "I am a Security Engineer with a focus on people.",
        "Spearheaded the move to the cloud.",
        "I can build Kubernetes clusters.",
        "My team tripled its output.",
    ],
)
@pytest.mark.parametrize("about", [None, JOB])
def test_uncited_claims_are_flagged(text: str, about: About | None) -> None:
    assert check(text, [], KNOWN, allow_uncited=True, about=about) == (
        FLAGGED,
        "Not linked to any verified fact.",
    )


@pytest.mark.parametrize(
    "text",
    [
        "I'm writing to apply for the Security Engineer position at Litware.",
        "I'm excited about Litware's mission.",
        "Your Splunk and Kubernetes platform is why I want to join.",
        "I would love to discuss how I could contribute. I can start in two weeks.",
        "Thank you for considering my application. I'd welcome the chance to talk about "
        "how I can help Litware.",
    ],
)
def test_uncited_courtesies_pass(text: str) -> None:
    assert check(text, [], KNOWN, allow_uncited=True, about=JOB) == (LINKED, "")


@pytest.mark.parametrize(
    ("text", "ids"),
    [
        ("Raised $5M", ["a3"]),  # 5 members is not 5 million dollars
        ("Led a team of 50", ["a3"]),
        ("Handled $5M a day in cash", ["c2"]),
        ("Answered calls for 300 days", ["d1"]),
        ("Architected Kubernetes platform and led twenty engineers, doubling revenue", ["s1"]),
        ("Ran the whole security department", ["d1"]),
        ("Automated Splunk triage, halving response time", ["a2"]),
        ("Senior analyst who automated triage", ["a2"]),
        ("Automated alert triage in kubernetes", ["a2"]),
        ("Led the automation of alert triage with Python", ["a2"]),
        ("Certified in Python", ["s1"]),
        ("Holds a B.S. in Biology", ["e1"]),  # still in progress
        ("Kept the plants watered", ["a2"]),
    ],
)
def test_cited_claims_beyond_the_facts_are_flagged(text: str, ids: list[str]) -> None:
    status, reason = check(text, ids, KNOWN)
    assert status == FLAGGED and reason


@pytest.mark.parametrize(
    ("text", "ids"),
    [
        ("Led a team of 5", ["a3"]),
        ("Led five engineers on the help desk", ["a3"]),
        ("Answered calls for over 300 members", ["d1"]),
        ("Handled $5K a day in cash", ["c2"]),
        ("Cut phishing clicks by 40 percent over 6 months", ["a1"]),
        ("Analyst who automates triage in Python and Splunk since 2020", ["a2"]),
        ("Pursuing a B.S. in Biology", ["e1"]),
    ],
)
def test_honest_rewording_passes(text: str, ids: list[str]) -> None:
    assert check(text, ids, KNOWN) == (LINKED, "")


def test_your_own_wording_is_never_flagged() -> None:
    odd = [
        {"text": "Ran the ENTIRE dept. solo; grew revenue 3x (!!)"},
        {
            "text": "Certified Kubernetes whiz, doubled output",
            "metric": {"value": "2", "unit": "x"},
        },
        {"text": "Cut costs", "metric": {"value": "40%", "context": "over 6 months, 2 sites"}},
    ]
    facts = [
        _fact("r", "role", {"title": "Clerk"}),
        *(_fact(f"o{i}", "achievement", d, "r") for i, d in enumerate(odd)),
    ]
    summary = "CISSP and MBA. Led 200 engineers at Fabrikam since 1999."
    content = build.build_resume_rules(FactSet(facts=facts, stories=[]), summary, None)
    assert [b["status"] for b in content["experience"][0]["bullets"]] == [LINKED] * 3
    assert content["summary"]["status"] == LINKED
    target = build.Target("Clerk", "Litware", "Kubernetes costs revenue")
    letter = build.build_letter_rules(FactSet(facts=facts, stories=[]), target)
    assert {p["status"] for p in letter["paragraphs"]} == {LINKED}


def test_a_bullet_may_only_cite_its_own_role() -> None:
    out = build.TailorOut.model_validate(
        {
            "summary": {"text": "", "fact_ids": []},
            "roles": [
                {
                    "role_id": "r1",
                    "bullets": [
                        {"text": "Handled $5,000 a day in cash", "fact_ids": ["c2"]},
                        {"text": "Automated Splunk alert triage", "fact_ids": ["a2", "r1"]},
                    ],
                }
            ],
            "skill_ids": [],
            "project_ids": [],
        }
    )
    content = build.build_resume_from_ai(FactSet(facts=FACTS, stories=[]), "", out)
    first, second = content["experience"][0]["bullets"]
    assert first["status"] == FLAGGED and "somewhere else" in first["reason"]
    assert second["status"] == LINKED


def test_a_letter_paragraph_is_checked_sentence_by_sentence() -> None:
    good = "At Contoso, I automated alert triage with Python. Litware's Kubernetes work excites me."
    assert check(good, ["a2"], KNOWN, allow_uncited=True, about=JOB) == (LINKED, "")
    padded = "I automated alert triage with Python. I also handled payroll."
    assert check(padded, ["a2"], KNOWN, allow_uncited=True, about=JOB)[0] == FLAGGED


@pytest.mark.parametrize(
    ("kind", "before", "after"),
    [
        ("role", {"title": "A", "location": "Here"}, {"title": "A", "location": "There"}),
        ("education", {"institution": "U", "end": "2019"}, {"institution": "U", "end": "2020"}),
        ("certification", {"name": "C", "earned_on": "2019"}, {"name": "C", "earned_on": "2020"}),
        ("project", {"name": "P", "your_role": "Lead"}, {"name": "P", "your_role": "Member"}),
        (
            "achievement",
            {"text": "T", "metric": {"value": "4", "context": "a week"}},
            {"text": "T", "metric": {"value": "4", "context": "a year"}},
        ),
    ],
)
def test_digest_sees_every_field(kind: str, before: dict[str, Any], after: dict[str, Any]) -> None:
    def digest(data: dict[str, Any], parent: str | None = None) -> str:
        return FactSet(facts=[_fact("x", kind, data, parent)], stories=[]).digest()

    assert digest(before) != digest(after)
    assert digest(before) != digest(before, "p")
    empty = FactSet(facts=[], stories=[])
    assert empty.digest("One summary") != empty.digest("Another")


def test_old_documents_open_and_are_checked_again() -> None:
    """Saved before lines remembered their facts: no facts_sig, hidden, or ids."""
    old = {
        "summary": {"id": "s", "text": "Clerk", "fact_ids": [], "status": "approved", "reason": ""},
        "experience": [
            {
                "fact_id": "r1",
                "title": "Security Analyst",
                "employer": "Contoso",
                "location": "",
                "dates": "Jan 2020 - Present",
                "bullets": [
                    {
                        "id": "b1",
                        "text": "Automated Splunk alert triage",
                        "fact_ids": ["a2"],
                        "status": "linked",
                        "reason": "",
                    },
                    {
                        "id": "b2",
                        "text": "Led twenty engineers",
                        "fact_ids": ["a2"],
                        "status": "linked",
                        "reason": "",
                    },
                ],
            },
            {
                "fact_id": "gone",
                "title": "Baker",
                "employer": "",
                "location": "",
                "dates": "",
                "bullets": [],
            },
        ],
        "projects": [],
        "education": [],
        "certifications": [],
        "skills": [{"category": "Skills", "names": ["Python"], "fact_ids": ["s1"]}],
    }
    saved = json.dumps(old)
    seen = build.view("resume", old, KNOWN)
    assert json.dumps(old) == saved  # looking never changes the document
    b1, b2 = seen["experience"][0]["bullets"]
    assert (b1["status"], b1["stale"], b1["hidden"]) == (LINKED, False, False)
    assert b2["status"] == FLAGGED and seen["summary"]["status"] == "approved"
    assert [e["stale"] for e in seen["experience"]] == [False, True]
    assert build.stale_count("resume", seen) == 1 and build.flagged_count("resume", seen) == 1
    assert not seen["skills"][0]["stale"] and seen["skills"][0]["id"].startswith("skills-")
    letter = {"company": "", "role": "", "paragraphs": []}
    assert build.view("cover_letter", letter, KNOWN) == letter
