# SPDX-License-Identifier: Apache-2.0
"""Editing documents, keeping them in step with the vault, versions, and sent copies."""

from __future__ import annotations

import io
import json
from datetime import date
from typing import Any

import docx
import httpx
import pytest
from pypdf import PdfReader

from careerline.ai.providers import FakeProvider, fake_text
from careerline.materials import export
from tests.test_materials import M, V, _posting, _vault, fake_ai  # noqa: F401  (fixture)

T = "/api/v1/tracker"


def _pdf_text(data: bytes) -> str:
    return "\n".join(p.extract_text() for p in PdfReader(io.BytesIO(data)).pages)


async def _master(c: httpx.AsyncClient) -> Any:
    r = await c.post(f"{M}/documents", json={"kind": "resume"})
    assert r.status_code == 201, r.text
    return r.json()


async def _patch(c: httpx.AsyncClient, doc: Any, item: str, **body: Any) -> httpx.Response:
    return await c.patch(f"{M}/documents/{doc['id']}/items/{item}", json=body)


async def _entry(c: httpx.AsyncClient, kind: str, data: dict[str, Any], parent: Any = None) -> str:
    r = await c.post(f"{V}/entries", json={"kind": kind, "data": data, "parent_id": parent})
    assert r.status_code == 201, r.text
    return str(r.json()["id"])


async def test_changed_facts_block_export_until_reviewed(user_client: httpx.AsyncClient) -> None:
    c = user_client
    ids = await _vault(c)
    doc = await _master(c)
    url = f"{M}/documents/{doc['id']}"
    assert doc["stale_count"] == 0 and (await c.get(f"{url}/export")).status_code == 200

    r = await c.patch(f"{V}/entries/{ids['ach']}", json={"data": {"text": "Cut clicks by 20%"}})
    assert r.status_code == 200, r.text
    r = await c.patch(
        f"{V}/entries/{ids['role']}",
        json={"data": {"title": "Security Analyst", "employer": "Contoso", "start": "2021-03"}},
    )
    assert r.status_code == 200, r.text
    now = (await c.get(url)).json()
    role = now["content"]["experience"][0]
    assert role["stale"] and role["bullets"][0]["stale"] and now["stale_count"] == 2
    assert now["stale"] is True and "changed" in role["bullets"][0]["reason"]
    r = await c.get(f"{url}/export")
    assert r.status_code == 409 and r.json()["error"]["code"] == "unverified_content"
    assert "2 out-of-date lines" in r.json()["error"]["message"]
    listed = (await c.get(f"{M}/documents")).json()
    assert listed[0]["stale_count"] == 2

    # Approving a heading brings it up to date; approving a line keeps your wording.
    r = await _patch(c, doc, role["id"], action="approve")
    assert r.json()["content"]["experience"][0]["employer"] == "Contoso"
    r = await _patch(c, doc, role["bullets"][0]["id"], action="approve")
    assert r.json()["stale_count"] == 0
    assert "Cut phishing clicks by 40%" in _pdf_text((await c.get(f"{url}/export")).content)

    # A fact that is gone can't be approved back, only hidden or removed.
    await c.patch(f"{V}/entries/{ids['skill']}", json={"verified": False})
    now = (await c.get(url)).json()
    group = now["content"]["skills"][0]
    assert group["stale"] and now["stale_count"] == 1
    r = await _patch(c, doc, group["id"], action="approve")
    assert r.status_code == 409 and r.json()["error"]["code"] == "fact_missing"
    assert (await _patch(c, doc, group["id"], action="hide")).json()["stale_count"] == 0
    text = _pdf_text((await c.get(f"{url}/export")).content)
    assert "SKILLS" not in text


async def test_hidden_lines_never_export_and_come_back(user_client: httpx.AsyncClient) -> None:
    c = user_client
    await _vault(c)
    doc = await _master(c)
    url = f"{M}/documents/{doc['id']}"
    bullet = doc["content"]["experience"][0]["bullets"][0]
    hidden = (await _patch(c, doc, bullet["id"], action="hide")).json()
    assert hidden["content"]["experience"][0]["bullets"][0]["hidden"] is True
    await _patch(c, doc, doc["content"]["summary"]["id"], action="hide")
    for fmt in ("pdf", "docx"):
        data = (await c.get(f"{url}/export", params={"format": fmt})).content
        text = (
            _pdf_text(data)
            if fmt == "pdf"
            else "\n".join(p.text for p in docx.Document(io.BytesIO(data)).paragraphs)
        )
        assert "phishing" not in text and "generalist" not in text
        assert "Security Analyst" in text
    assert "phishing" not in (await c.get(f"{url}/ats-check")).json()["text"]
    back = (await _patch(c, doc, bullet["id"], action="restore")).json()
    assert back["content"]["experience"][0]["bullets"][0]["hidden"] is False
    assert "phishing" in _pdf_text((await c.get(f"{url}/export")).content)


async def test_adding_and_moving_lines(user_client: httpx.AsyncClient) -> None:
    c = user_client
    ids = await _vault(c)
    doc = await _master(c)
    url = f"{M}/documents/{doc['id']}"
    new = await _entry(c, "achievement", {"text": "Wrote the runbook"}, ids["role"])
    other_role = await _entry(c, "role", {"title": "Cashier", "employer": "Corner Shop"})
    other = await _entry(c, "achievement", {"text": "Balanced the till"}, other_role)
    cert = await _entry(c, "certification", {"name": "Security+", "earned_on": "2020"})
    skill = await _entry(c, "skill", {"name": "Go"})

    async def add(**body: Any) -> httpx.Response:
        return await c.post(f"{url}/items", json=body)

    under = {"section": "experience", "parent_id": ids["role"]}
    r = await add(**under, fact_id=new)
    assert r.status_code == 201, r.text
    assert r.json()["content"]["experience"][0]["bullets"][-1]["status"] == "linked"
    r = await add(**under, text="Organized\x00 the  team picnic")
    mine = r.json()["content"]["experience"][0]["bullets"][-1]
    assert (mine["text"], mine["status"]) == ("Organized the team picnic", "approved")
    r = await add(**under, fact_id=other)
    assert r.status_code == 422 and r.json()["error"]["code"] == "wrong_parent"
    assert (await add(section="experience", fact_id=other_role)).status_code == 201
    r = await add(section="experience", fact_id=other_role)
    assert r.status_code == 409 and r.json()["error"]["code"] == "already_there"
    assert (await add(section="certifications", fact_id=cert)).status_code == 201
    r = await add(section="skills", fact_id=skill)
    assert r.json()["content"]["skills"][0]["names"] == ["Python", "Go"]
    assert (await add(section="summary", text="Hi")).status_code == 409
    assert (await add(section="paragraphs", text="Hi")).status_code == 422
    assert (await add(section="experience", text="Loose bullet")).status_code == 422
    assert (await add(section="skills", fact_id="nope")).status_code == 422

    async def move(item: str, direction: str) -> Any:
        r = await c.post(f"{url}/items/{item}/move", json={"direction": direction})
        assert r.status_code == 200, r.text
        return r.json()["content"]["experience"]

    roles = await move(mine["id"], "up")
    assert [b["text"] for b in roles[0]["bullets"]] == [
        "Cut phishing clicks by 40%",
        "Organized the team picnic",
        "Wrote the runbook",
    ]
    roles = await move(other_role, "up")
    assert [e["title"] for e in roles] == ["Cashier", "Security Analyst"]
    assert await move(other_role, "up") == roles  # already first
    r = await c.post(
        f"{url}/items/{doc['content']['summary']['id']}/move", json={"direction": "down"}
    )
    assert r.status_code == 422
    assert (await c.get(f"{url}/export")).status_code == 200


async def test_editing_is_private(
    two_users: tuple[httpx.AsyncClient, httpx.AsyncClient],
) -> None:
    a, b = two_users
    ids = await _vault(a)
    doc = await _master(a)
    url = f"{M}/documents/{doc['id']}/items"
    assert (await b.post(url, json={"section": "summary", "text": "x"})).status_code == 404
    assert (await b.post(f"{url}/{ids['role']}/move", json={"direction": "up"})).status_code == 404
    app = (await b.post(f"{T}/applications", json={"title": "Analyst"})).json()
    r = await b.post(
        f"{T}/applications/{app['id']}/stage",
        json={"stage": "applied", "document_ids": [doc["id"]]},
    )
    assert r.status_code == 404
    detail = (await b.get(f"{T}/applications/{app['id']}")).json()
    assert detail["application"]["stage"] == "saved"


async def test_a_review_never_undoes_your_edits(
    user_client: httpx.AsyncClient,
    fake_ai: FakeProvider,  # noqa: F811
) -> None:
    c = user_client
    ids = await _vault(c)
    second = await _entry(c, "achievement", {"text": "Ran phishing training"}, ids["role"])
    posting = await _posting(c)
    await c.put("/api/v1/ai/settings", json={"provider": "anthropic", "api_key": "sk-ant-x"})
    doc = (
        await c.post(f"{M}/documents", json={"kind": "resume", "posting_id": posting["id"]})
    ).json()
    url = f"{M}/documents/{doc['id']}"
    bullets = {b["fact_ids"][0]: b for b in doc["content"]["experience"][0]["bullets"]}
    first = bullets[ids["ach"]]
    # Your wording is backed by the facts, so it's "linked", but it is still yours.
    r = await _patch(c, doc, first["id"], action="edit", text="Cut phishing clicks 40%")
    assert r.json()["flagged"] == 0
    reply = {
        "summary": "Fine.",
        "revisions": [
            {
                "item_id": bullets[i]["id"],
                "text": text,
                "fact_ids": [i],
                "why": "Shorter.",
            }
            for i, text in (
                (ids["ach"], "Phishing clicks down 40%"),
                (second, "Ran phishing drills"),
            )
        ],
        "missing": [],
    }
    fake_ai.script = [fake_text(json.dumps(reply))]
    got = (await c.post(f"{url}/review")).json()
    texts = [b["text"] for b in got["content"]["experience"][0]["bullets"]]
    assert sorted(texts) == ["Cut phishing clicks 40%", "Ran phishing drills"]
    assert len(got["content"]["review"]["changes"]) == 1


def test_review_skips_lines_that_changed_meanwhile() -> None:
    from careerline.materials import build
    from tests.test_materials import FACTS

    content = build.build_resume_rules(FACTS, "", None)
    bullet = content["experience"][0]["bullets"][0]
    rev = build.ReviewOut.model_validate(
        {
            "summary": "",
            "revisions": [
                {"item_id": bullet["id"], "text": "Cut clicks 40%", "fact_ids": ["a1"], "why": ""}
            ],
            "missing": [],
        }
    )
    seen = {bullet["id"]: "What the reviewer read"}
    known = FACTS.by_id
    record = build.apply_review("resume", content, known, rev, "m", seen=seen)
    assert record["changes"] == [] and bullet["text"] != "Cut clicks 40%"
    record = build.apply_review(
        "resume", content, known, rev, "m", seen={bullet["id"]: bullet["text"]}
    )
    assert len(record["changes"]) == 1


async def test_versions_of_the_same_job(user_client: httpx.AsyncClient) -> None:
    c = user_client
    await _vault(c)
    posting = await _posting(c)
    body = {"kind": "resume", "posting_id": posting["id"]}
    one = (await c.post(f"{M}/documents", json=body)).json()
    assert (one["version_label"], one["latest"]) == ("", True)
    app_id = (await c.post(f"/api/v1/discovery/postings/{posting['id']}/track")).json()[
        "application_id"
    ]
    # Written for the application this time: still the same job.
    r = await c.post(f"{M}/documents", json={"kind": "resume", "application_id": app_id})
    assert (r.json()["version_label"], r.json()["latest"]) == ("2 of 2", True)
    letter = (await c.post(f"{M}/documents", json={**body, "kind": "cover_letter"})).json()
    assert letter["version_label"] == ""
    rows = (await c.get(f"{M}/documents", params={"application_id": app_id})).json()
    labels = {d["id"]: (d["version_label"], d["latest"]) for d in rows}
    assert labels[one["id"]] == ("1 of 2", False) and len(rows) == 3
    r = await c.patch(f"{M}/documents/{one['id']}", json={"title": "  Draft A "})
    assert r.json()["title"] == "Draft A"
    assert (await c.patch(f"{M}/documents/{one['id']}", json={"title": "  "})).status_code == 422


async def test_sent_copies_are_frozen(user_client: httpx.AsyncClient) -> None:
    c = user_client
    ids = await _vault(c)
    doc = await _master(c)
    app = (await c.post(f"{T}/applications", json={"title": "Analyst"})).json()
    stage = f"{T}/applications/{app['id']}/stage"
    await c.patch(f"{V}/entries/{ids['ach']}", json={"data": {"text": "Cut clicks"}})
    body = {"stage": "applied", "today": "2026-11-04", "document_ids": [doc["id"], doc["id"]]}
    r = await c.post(stage, json=body)
    assert r.status_code == 409 and r.json()["error"]["code"] == "unverified_content"
    detail = (await c.get(f"{T}/applications/{app['id']}")).json()
    assert detail["application"]["stage"] == "saved" and detail["attachments"] == []

    bullet = doc["content"]["experience"][0]["bullets"][0]
    await _patch(c, doc, bullet["id"], action="approve")
    r = await c.post(stage, json=body)
    assert r.status_code == 200 and r.json()["applied_on"] == "2026-11-04"
    await _patch(c, doc, bullet["id"], action="remove")
    (file,) = (await c.get(f"{T}/applications/{app['id']}")).json()["attachments"]
    assert file["sent_copy"] is True and file["mime"] == "application/pdf"
    sent = (await c.get(f"{T}/attachments/{file['id']}/download")).content
    assert "Cut phishing clicks by 40%" in _pdf_text(sent)
    assert (await c.get(f"{M}/documents/{doc['id']}")).json()["exported_at"]
    r = await c.post(stage, json={"stage": "screening", "document_ids": [doc["id"]] * 6})
    assert r.status_code == 422


def _resume(text: str) -> dict[str, Any]:
    return {"summary": {"text": text}, "experience": [], "projects": [], "skills": []}


def test_names_from_everywhere_print() -> None:
    header = export.Header("\u0141ukasz Nguy\u1ec5n", contact=["Krak\u00f3w"])
    content = _resume("\u0395\u03bb\u03bb\u03ac\u03b4\u03b1 and e\u0301")
    text = _pdf_text(export.resume_pdf(content, header))
    assert "\u0141ukasz Nguy\u1ec5n" in text and "\u0395\u03bb\u03bb\u03ac\u03b4\u03b1" in text
    assert b"DejaVuSans" in export.resume_pdf(content, header)
    plain = export.resume_pdf(_resume("Caf\u00e9"), export.Header("Jordan Rivera"))
    assert b"DejaVuSans" not in plain and "Caf\u00e9" in _pdf_text(plain)
    letter = {"company": "\u5c71\u7530", "paragraphs": []}
    with pytest.raises(export.UnsupportedText):
        export.letter_pdf(letter, header, date(2026, 11, 4))
    assert export.letter_docx(letter, header, date(2026, 11, 4))[:2] == b"PK"


def test_control_characters_never_break_a_file() -> None:
    content = _resume("Tab\x0bbed\x01 text\ud800\x00")
    header = export.Header("Jordan\x07 Rivera")
    data = export.resume_docx(content, header)
    assert "Tab bed text" in [p.text for p in docx.Document(io.BytesIO(data)).paragraphs]
    assert "Tab bed text" in _pdf_text(export.resume_pdf(content, header))


async def test_unsupported_letters_give_a_plain_error(user_client: httpx.AsyncClient) -> None:
    c = user_client
    await _vault(c)
    await c.put(f"{V}/profile", json={"full_name": "\u5c71\u7530 \u592a\u90ce"})
    doc = await _master(c)
    r = await c.get(f"{M}/documents/{doc['id']}/export")
    assert r.status_code == 422 and r.json()["error"]["code"] == "unsupported_characters"
    assert "Word" in r.json()["error"]["message"]
    r = await c.get(f"{M}/documents/{doc['id']}/export", params={"format": "docx"})
    assert r.status_code == 200
