# SPDX-License-Identifier: Apache-2.0
"""Building resumes and cover letters from verified facts, and editing them.

Structure (titles, employers, dates, schools, certifications) always comes straight from
the vault. Only bullet and paragraph wording may come from a model, and every one of
those goes through :mod:`careerline.materials.factcheck`. Anything that fails is
``flagged`` and blocks export until the user approves or edits it.

Each line also remembers what its facts said when it was checked (``facts_sig``). When a
fact changes or goes away, the line is ``stale`` and blocks export too, until the user
approves it again, edits it, hides it, or removes it.
"""

from __future__ import annotations

import copy
import difflib
import hashlib
import math
import re
import secrets
from dataclasses import dataclass
from typing import Any

from pydantic import BaseModel, Field

from careerline.ai.facts import Fact, FactSet, date_range, format_partial
from careerline.ai.scoring import tokens
from careerline.materials.factcheck import APPROVED, FLAGGED, LINKED, About, check, fact_line
from careerline.vault.textclean import clean_text

__all__ = ["APPROVED", "FLAGGED", "LINKED", "About", "check"]

PROFILE_FACT = "profile"


@dataclass
class Target:
    title: str
    company: str
    description: str

    def tokens(self) -> set[str]:
        return tokens(f"{self.title} {self.description}")

    def about(self) -> About:
        return About(self.title, self.company, self.description)


def new_id() -> str:
    return secrets.token_hex(4)


def tidy(text: str) -> str:
    """One line of text: no control characters, single spaces."""
    return re.sub(r"\s+", " ", clean_text(text)).strip()


def facts_sig(fact_ids: list[str], known: dict[str, Fact]) -> str:
    """What the cited facts say right now. A missing fact changes it too."""
    parts = [f"{i}:{known[i].signature() if i in known else 'gone'}" for i in sorted(fact_ids)]
    return hashlib.sha256("|".join(parts).encode()).hexdigest()[:16]


def item(
    text: str,
    fact_ids: list[str],
    known: dict[str, Fact],
    *,
    allow_uncited: bool = False,
    scope: set[str] | None = None,
    about: About | None = None,
) -> dict[str, Any]:
    text = tidy(text)
    fact_ids = list(dict.fromkeys(fact_ids))
    status, reason = check(
        text, fact_ids, known, allow_uncited=allow_uncited, scope=scope, about=about
    )
    return {
        "id": new_id(),
        "text": text,
        "fact_ids": fact_ids,
        "status": status,
        "reason": reason,
        "facts_sig": facts_sig(fact_ids, known),
    }


def scope_of(parent_id: str, known: dict[str, Fact]) -> set[str]:
    """The facts a bullet under this role or project may cite: it and everything below it."""
    out = {parent_id}
    for _ in range(4):
        more = {f.id for f in known.values() if f.parent_id in out} - out
        if not more:
            break
        out |= more
    return out


def known_facts(factset: FactSet, profile_summary: str) -> dict[str, Fact]:
    known = dict(factset.by_id)
    if profile_summary.strip():
        known[PROFILE_FACT] = Fact(
            id=PROFILE_FACT, kind="profile", text=profile_summary.strip(), parent_id=None
        )
    return known


# --- resumes ---------------------------------------------------------------------------------


def _relevance(fact: Fact, wanted: set[str]) -> float:
    have = tokens(fact.text)
    return len(have & wanted) / math.sqrt(len(have) + 1) if have else 0.0


def _children(facts: list[Fact], parent_id: str) -> list[Fact]:
    return [
        f for f in facts if f.parent_id == parent_id and f.kind in ("achievement", "responsibility")
    ]


def role_entry(f: Fact) -> dict[str, Any]:
    return {
        "fact_id": f.id,
        "title": f.data.get("title", ""),
        "employer": f.data.get("employer", ""),
        "location": f.data.get("location", ""),
        "dates": date_range(f.data),
        "bullets": [],
    }


def project_entry(f: Fact) -> dict[str, Any]:
    return {
        "fact_id": f.id,
        "name": f.data.get("name", ""),
        "role": f.data.get("your_role", ""),
        "dates": date_range(f.data, current="Ongoing"),
        "url": f.data.get("url", ""),
        "bullets": [],
    }


def resume_skeleton(
    factset: FactSet, known: dict[str, Fact], profile_summary: str
) -> dict[str, Any]:
    """Everything except experience/project bullets, straight from the vault."""
    facts = factset.facts
    summary = item(profile_summary, [PROFILE_FACT], known) if PROFILE_FACT in known else None
    experience = [role_entry(f) for f in facts if f.kind == "role"]
    projects = [project_entry(f) for f in facts if f.kind == "project"]
    education = [
        {"fact_id": f.id, "text": _education_line(f)} for f in facts if f.kind == "education"
    ]
    certifications = [
        {"fact_id": f.id, "text": _cert_line(f)}
        for f in facts
        if f.kind == "certification" and f.data.get("status") != "expired"
    ]
    return {
        "summary": summary,
        "experience": experience,
        "projects": projects,
        "education": education,
        "certifications": certifications,
        "skills": [],
    }


def _education_line(f: Fact) -> str:
    d = f.data
    credential, field_ = d.get("credential", ""), d.get("field", "")
    what = f"{credential} in {field_}" if credential and field_ else credential or field_
    line = ", ".join(p for p in (what, d.get("institution", "")) if p)
    end = format_partial(d.get("end"))
    if d.get("status") == "in_progress":
        return f"{line} (expected {end})" if end else f"{line} (in progress)"
    return f"{line} ({end})" if end else line


def _cert_line(f: Fact) -> str:
    d = f.data
    issuer = f", {d['issuer']}" if d.get("issuer") else ""
    if d.get("status") == "in_progress":
        target = d.get("target_date")
        return (
            f"{d.get('name', '')}{issuer} (in progress{f', expected {target}' if target else ''})"
        )
    if d.get("status") == "expired":
        return f"{d.get('name', '')}{issuer} (expired)"
    year = f" ({str(d['earned_on'])[:4]})" if d.get("earned_on") else ""
    return f"{d.get('name', '')}{issuer}{year}"


def _skill_groups(skills: list[Fact]) -> list[dict[str, Any]]:
    groups: dict[str, dict[str, Any]] = {}
    for f in skills:
        cat = f.data.get("category") or "Skills"
        g = groups.setdefault(cat, {"category": cat, "names": [], "fact_ids": []})
        g["names"].append(f.data.get("name", ""))
        g["fact_ids"].append(f.id)
    return list(groups.values())


def build_resume_rules(
    factset: FactSet, profile_summary: str, target: Target | None, max_bullets: int = 5
) -> dict[str, Any]:
    """Master resume (no target): every verified bullet. Tailored: the most relevant ones."""
    known = known_facts(factset, profile_summary)
    content = resume_skeleton(factset, known, profile_summary)
    wanted = target.tokens() if target else set()
    for section in ("experience", "projects"):
        for entry in content[section]:
            kids = _children(factset.facts, entry["fact_id"])
            if target:
                ranked = sorted(
                    kids, key=lambda f: (-_relevance(f, wanted), f.kind != "achievement")
                )
                relevant = [f for f in ranked if _relevance(f, wanted) > 0]
                kids = (relevant or ranked)[: max(2, min(max_bullets, len(relevant) or 2))]
            entry["bullets"] = [item(fact_line(f), [f.id], known) for f in kids]
    skills = [f for f in factset.facts if f.kind == "skill"]
    if target:
        description = target.description.lower()
        skills.sort(
            key=lambda f: (
                f.data.get("name", "").lower() not in description,
                f.data.get("name", ""),
            )
        )
        content["projects"] = sorted(
            content["projects"], key=lambda p: -_relevance(known[p["fact_id"]], wanted)
        )[:3]
    content["skills"] = _skill_groups(skills)
    return content


class BulletOut(BaseModel):
    text: str = Field(max_length=600)
    fact_ids: list[str]


class RoleOut(BaseModel):
    role_id: str
    bullets: list[BulletOut]


class TailorOut(BaseModel):
    summary: BulletOut
    roles: list[RoleOut]
    skill_ids: list[str]
    project_ids: list[str]


def build_resume_from_ai(factset: FactSet, profile_summary: str, out: TailorOut) -> dict[str, Any]:
    known = known_facts(factset, profile_summary)
    content = resume_skeleton(factset, known, profile_summary)
    if out.summary.text.strip():
        content["summary"] = item(out.summary.text, out.summary.fact_ids, known)
    by_role = {r.role_id: r for r in out.roles}
    for entry in content["experience"]:
        role = by_role.get(entry["fact_id"])
        if role:
            scope = scope_of(entry["fact_id"], known)
            entry["bullets"] = [
                item(b.text, b.fact_ids, known, scope=scope)
                for b in role.bullets[:8]
                if b.text.strip()
            ]
    projects = [p for p in content["projects"] if p["fact_id"] in set(out.project_ids)]
    for p in projects:
        p["bullets"] = [
            item(fact_line(f), [f.id], known) for f in _children(factset.facts, p["fact_id"])[:3]
        ]
    content["projects"] = projects
    skill_facts = {f.id: f for f in factset.facts if f.kind == "skill"}
    chosen = [skill_facts[i] for i in dict.fromkeys(out.skill_ids) if i in skill_facts][:20]
    content["skills"] = _skill_groups(chosen or list(skill_facts.values()))
    return content


# --- cover letters ---------------------------------------------------------------------------


def build_letter_rules(factset: FactSet, target: Target) -> dict[str, Any]:
    known = dict(factset.by_id)
    about = target.about()
    wanted = target.tokens()
    role_name = target.title or "this role"
    company = target.company or "your team"
    roles = [f for f in factset.facts if f.kind == "role"]
    wins = sorted(
        (f for f in factset.facts if f.kind == "achievement"), key=lambda f: -_relevance(f, wanted)
    )[:3]
    skills = [
        f
        for f in factset.facts
        if f.kind == "skill" and f.data.get("name", "").lower() in target.description.lower()
    ][:6]
    paragraphs = [
        item(
            f"I'm writing to apply for the {role_name} position at {company}.",
            [],
            known,
            allow_uncited=True,
            about=about,
        )
    ]
    if roles:
        r = roles[0]
        where = f" at {r.data['employer']}" if r.data.get("employer") else ""
        paragraphs.append(
            item(
                f"In my work as {r.data.get('title', '')}{where}, "
                "I focus on the kind of problems this role describes.",
                [r.id],
                known,
                allow_uncited=True,
                about=about,
            )
        )
    if wins:
        text = "A few results I'm proud of: " + " ".join(
            fact_line(w).rstrip(".") + "." for w in wins
        )
        paragraphs.append(item(text, [w.id for w in wins], known, allow_uncited=True, about=about))
    if skills:
        names = ", ".join(s.data.get("name", "") for s in skills)
        paragraphs.append(
            item(
                f"I work with {names}, which this role calls for.",
                [s.id for s in skills],
                known,
                allow_uncited=True,
                about=about,
            )
        )
    paragraphs.append(
        item(
            "Thank you for considering my application. "
            f"I'd welcome the chance to talk about how I can help {company}.",
            [],
            known,
            allow_uncited=True,
            about=about,
        )
    )
    return {"company": target.company, "role": target.title, "paragraphs": paragraphs}


class ParagraphOut(BaseModel):
    text: str = Field(max_length=2000)
    fact_ids: list[str]


class LetterOut(BaseModel):
    paragraphs: list[ParagraphOut]


def build_letter_from_ai(factset: FactSet, target: Target, out: LetterOut) -> dict[str, Any]:
    known = dict(factset.by_id)
    paragraphs = [
        item(p.text, p.fact_ids, known, allow_uncited=True, about=target.about())
        for p in out.paragraphs[:6]
        if p.text.strip()
    ]
    return {"company": target.company, "role": target.title, "paragraphs": paragraphs}


# --- second-opinion review -------------------------------------------------------------------


class RevisionOut(BaseModel):
    item_id: str
    text: str = Field(max_length=2000)
    fact_ids: list[str]
    why: str = Field(max_length=300)


class MissingOut(BaseModel):
    requirement: str = Field(max_length=200)
    supported: bool


class ReviewOut(BaseModel):
    summary: str = Field(max_length=1500)
    revisions: list[RevisionOut]
    missing: list[MissingOut]


def _rows(kind: str, content: dict[str, Any]) -> list[tuple[str, str | None, dict[str, Any]]]:
    """Every wordable line as (label, the role or project it sits under, the line itself)."""
    if kind == "cover_letter":
        return [("paragraph", None, p) for p in content.get("paragraphs") or []]
    rows: list[tuple[str, str | None, dict[str, Any]]] = []
    if content.get("summary"):
        rows.append(("summary", None, content["summary"]))
    for section in ("experience", "projects"):
        for entry in content.get(section) or []:
            heading = " - ".join(
                x for x in (entry.get("title") or entry.get("name", ""), entry.get("employer")) if x
            )
            rows += [(heading, entry.get("fact_id"), b) for b in entry.get("bullets") or []]
    return rows


def visible(kind: str, content: dict[str, Any]) -> dict[str, Any]:
    """The document as it leaves the app: without anything the user has hidden."""
    out = dict(content)

    def shown(rows: Any) -> list[dict[str, Any]]:
        return [r for r in rows or [] if not r.get("hidden")]

    if kind == "cover_letter":
        out["paragraphs"] = shown(content.get("paragraphs"))
        return out
    if (content.get("summary") or {}).get("hidden"):
        out["summary"] = None
    for section in ("education", "certifications", "skills"):
        out[section] = shown(content.get(section))
    for section in ("experience", "projects"):
        out[section] = [
            {**e, "bullets": shown(e.get("bullets"))} for e in shown(content.get(section))
        ]
    return out


def draft_for_review(kind: str, content: dict[str, Any]) -> list[dict[str, Any]]:
    """The draft as the reviewer sees it: every rewritable item with its id and citations."""
    return [
        {
            "item_id": it["id"],
            "section": label,
            "text": it["text"],
            "fact_ids": it.get("fact_ids", []),
        }
        for label, _, it in _rows(kind, visible(kind, content))
    ]


def apply_review(
    kind: str,
    content: dict[str, Any],
    known: dict[str, Fact],
    out: ReviewOut,
    model: str,
    *,
    seen: dict[str, str] | None = None,
    about: About | None = None,
) -> dict[str, Any]:
    """Apply a reviewer's revisions that pass the fact check; record the rest as notes.

    Lines the user approved, wrote, or hid are never touched. ``seen`` is the wording the
    reviewer read, by item id: a line that has changed since keeps its newer wording.
    Returns the review record that is stored on the document."""
    rows = {it["id"]: (parent, it) for _, parent, it in _rows(kind, content)}
    changes: list[dict[str, Any]] = []
    rejected: list[dict[str, Any]] = []
    for rev in out.revisions[:40]:
        parent, target = rows.get(rev.item_id, (None, None))
        text = tidy(rev.text)
        if target is None or not text or text == target["text"]:
            continue
        if target.get("status") == APPROVED or target.get("edited") or target.get("hidden"):
            continue
        if seen is not None and seen.get(rev.item_id) != target["text"]:
            continue
        fact_ids = list(dict.fromkeys(rev.fact_ids))
        status, reason = check(
            text,
            fact_ids,
            known,
            allow_uncited=kind == "cover_letter",
            scope=scope_of(parent, known) if parent else None,
            about=about,
        )
        if status != LINKED:
            rejected.append(
                {"item_id": rev.item_id, "text": text, "why": rev.why, "reason": reason}
            )
            continue
        changes.append(
            {"item_id": rev.item_id, "before": target["text"], "after": text, "why": rev.why}
        )
        target["text"], target["fact_ids"] = text, fact_ids
        target["status"], target["reason"] = LINKED, ""
        target["facts_sig"] = facts_sig(fact_ids, known)
    return {
        "model": model,
        "summary": tidy(out.summary),
        "changes": changes,
        "discarded": rejected,
        "missing": [m.model_dump() for m in out.missing[:8]],
    }


# --- keeping up with the vault ----------------------------------------------------------------

_HEADINGS = {"experience": role_entry, "projects": project_entry}
_LINES = {"education": _education_line, "certifications": _cert_line}
CHANGED = "The facts behind this line have changed since it was written."
GONE = "This cites a fact that is no longer verified in your vault."


def skill_group_id(category: str) -> str:
    return "skills-" + hashlib.sha256(category.encode()).hexdigest()[:8]


def _heading_now(section: str, entry: dict[str, Any], known: dict[str, Fact]) -> dict[str, Any]:
    """What the vault says today for an entry's own fields ({} when the fact is gone)."""
    fact = known.get(str(entry.get("fact_id")))
    if fact is None:
        return {}
    if section in _HEADINGS:
        fields = _HEADINGS[section](fact)
        del fields["bullets"]
        return fields
    return {"fact_id": fact.id, "text": _LINES[section](fact)}


def view(
    kind: str, content: dict[str, Any], known: dict[str, Fact], about: About | None = None
) -> dict[str, Any]:
    """A copy of the content for showing and exporting, compared with the vault as it is now.

    Every line gets ``stale`` and ``hidden``; headings and skill groups also get an ``id``.
    Lines saved before ``facts_sig`` existed are fact-checked again instead."""
    out = copy.deepcopy(content)
    for _, parent, it in _rows(kind, out):
        it["hidden"] = bool(it.get("hidden"))
        it["stale"] = False
        ids = it.get("fact_ids") or []
        if "facts_sig" in it:
            if ids and it["facts_sig"] != facts_sig(ids, known):
                it["stale"] = True
                it["reason"] = CHANGED if all(i in known for i in ids) else GONE
        elif it.get("status") == LINKED:
            it["status"], it["reason"] = check(
                it.get("text", ""),
                ids,
                known,
                allow_uncited=kind == "cover_letter",
                scope=scope_of(parent, known) if parent else None,
                about=about,
            )
    if kind == "cover_letter":
        return out
    for section in ("experience", "projects", "education", "certifications"):
        for entry in out.get(section) or []:
            now = _heading_now(section, entry, known)
            entry["id"] = entry.get("fact_id", "")
            entry["hidden"] = bool(entry.get("hidden"))
            entry["stale"] = not now or any(entry.get(k, "") != v for k, v in now.items())
    for group in out.get("skills") or []:
        names = [known[i].data.get("name", "") if i in known else None for i in group["fact_ids"]]
        group["id"] = skill_group_id(group["category"])
        group["hidden"] = bool(group.get("hidden"))
        group["stale"] = names != group["names"]
    return out


def _blocks(content: dict[str, Any], *sections: str) -> list[dict[str, Any]]:
    return [e for s in sections for e in content.get(s) or []]


def stale_count(kind: str, viewed: dict[str, Any]) -> int:
    """How many shown lines and headings no longer match the vault (takes a :func:`view`)."""
    shown = visible(kind, viewed)
    rows = [it for _, _, it in _rows(kind, shown)]
    if kind == "resume":
        rows += _blocks(shown, "experience", "projects", "education", "certifications", "skills")
    return sum(1 for r in rows if r.get("stale"))


# --- editing ---------------------------------------------------------------------------------

SECTIONS = ("summary", "experience", "projects", "education", "certifications", "skills")
MAX_LINES = 200


class EditError(Exception):
    def __init__(self, status: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status, self.code, self.message = status, code, message


def locate(
    kind: str, content: dict[str, Any], item_id: str
) -> tuple[str, list[dict[str, Any]] | None, int, dict[str, Any], str | None]:
    """Find a line, heading, or skill group by id: (what it is, its list, its place in it,
    itself, the role or project it sits under). The summary has no list."""

    def look(
        what: str, rows: list[dict[str, Any]], parent: str | None = None
    ) -> tuple[str, list[dict[str, Any]] | None, int, dict[str, Any], str | None] | None:
        for i, row in enumerate(rows):
            own = (
                row.get("id")
                if what == "line"
                else skill_group_id(row["category"])
                if what == "skills"
                else row.get("fact_id")
            )
            if own == item_id:
                return what, rows, i, row, parent
        return None

    if kind == "cover_letter":
        if found := look("line", content.get("paragraphs") or []):
            return found
        raise EditError(404, "not_found", "That item wasn't found.")
    summary = content.get("summary")
    if summary and summary["id"] == item_id:
        return "line", None, 0, summary, None
    for section in ("experience", "projects"):
        entries = content.get(section) or []
        if found := look(section, entries):
            return found
        for e in entries:
            if found := look("line", e["bullets"], e.get("fact_id")):
                return found
    for section in ("education", "certifications", "skills"):
        if found := look(section, content.get(section) or []):
            return found
    raise EditError(404, "not_found", "That item wasn't found.")


def set_text(
    kind: str,
    it: dict[str, Any],
    text: str,
    known: dict[str, Fact],
    parent: str | None,
    about: About | None,
) -> None:
    """The user's own wording. If the facts don't back it up, it stands as their statement."""
    ids = it.get("fact_ids", [])
    status, _ = check(
        text,
        ids,
        known,
        allow_uncited=kind == "cover_letter",
        scope=scope_of(parent, known) if parent else None,
        about=about,
    )
    it["text"] = text
    it["status"], it["reason"] = (LINKED, "") if status == LINKED else (APPROVED, "Written by you.")
    it["facts_sig"] = facts_sig(ids, known)
    it["edited"] = True


def approve(what: str, row: dict[str, Any], known: dict[str, Fact]) -> None:
    """Accept a line as it stands, or bring a heading up to date with the vault."""
    if what == "line":
        row["status"], row["reason"] = APPROVED, "Approved by you."
        row["facts_sig"] = facts_sig(row.get("fact_ids", []), known)
    elif what == "skills":
        kept = [i for i in row["fact_ids"] if i in known]
        if not kept:
            raise EditError(409, "fact_missing", _MISSING)
        row["fact_ids"] = kept
        row["names"] = [known[i].data.get("name", "") for i in kept]
    else:
        now = _heading_now(what, row, known)
        if not now:
            raise EditError(409, "fact_missing", _MISSING)
        row.update(now)


_MISSING = "This is no longer verified in your vault. Verify it there again, or remove it here."


def add_line(
    kind: str,
    content: dict[str, Any],
    known: dict[str, Fact],
    *,
    section: str,
    parent_id: str | None,
    text: str,
    fact_id: str | None,
    about: About | None,
) -> None:
    """Add a line, heading, or skill to a document, in place."""
    allowed = ("paragraphs",) if kind == "cover_letter" else SECTIONS
    if section not in allowed:
        raise EditError(422, "invalid_section", f"Use one of: {', '.join(allowed)}.")
    fact = known.get(fact_id) if fact_id else None
    if fact_id and fact is None:
        raise EditError(422, "fact_not_usable", "That isn't one of your verified facts.")
    if len(_rows(kind, content)) >= MAX_LINES:
        raise EditError(422, "too_many_lines", "This document has as many lines as it can hold.")
    if not text and fact is None:
        raise EditError(422, "text_required", "Write the new text, or choose a fact.")
    if parent_id and section not in ("experience", "projects"):
        raise EditError(422, "invalid_parent", "Only bullets go under a role or project.")

    def line(parent: str | None = None) -> dict[str, Any]:
        ids = [fact.id] if fact else []
        scope = scope_of(parent, known) if parent else None
        if fact and scope is not None and fact.id not in scope:
            raise EditError(422, "wrong_parent", "That fact belongs to a different role.")
        words = text or (fact_line(fact) if fact else "")
        it = item(words, ids, known, scope=scope)
        if text:
            set_text(kind, it, text, known, parent, about)
        return it

    def new_entry(kind_wanted: str, rows: list[dict[str, Any]]) -> Fact:
        if fact is None or fact.kind != kind_wanted:
            raise EditError(422, "fact_required", f"Choose a verified {kind_wanted} to add.")
        if any(r.get("fact_id") == fact.id for r in rows):
            raise EditError(409, "already_there", "That is already in this document.")
        return fact

    if section == "paragraphs":
        content.setdefault("paragraphs", []).append(line())
    elif section == "summary":
        if content.get("summary"):
            raise EditError(409, "already_there", "This resume already has a summary. Edit it.")
        content["summary"] = line()
    elif section in _HEADINGS and parent_id:
        entries = content.get(section) or []
        entry = next((e for e in entries if e.get("fact_id") == parent_id), None)
        if entry is None:
            raise EditError(404, "not_found", "That role or project isn't in this document.")
        entry["bullets"].append(line(parent_id))
    elif section in _HEADINGS:
        rows = content.setdefault(section, [])
        source = new_entry("role" if section == "experience" else "project", rows)
        entry = _HEADINGS[section](source)
        kids = _children(list(known.values()), source.id)[:5]
        entry["bullets"] = [item(fact_line(f), [f.id], known) for f in kids]
        rows.append(entry)
    elif section in _LINES:
        rows = content.setdefault(section, [])
        source = new_entry("education" if section == "education" else "certification", rows)
        rows.append({"fact_id": source.id, "text": _LINES[section](source)})
    else:
        groups = content.setdefault("skills", [])
        if fact is None or fact.kind != "skill":
            raise EditError(422, "fact_required", "Choose a verified skill to add.")
        if any(fact.id in g["fact_ids"] for g in groups):
            raise EditError(409, "already_there", "That is already in this document.")
        new = _skill_groups([fact])[0]
        group = next((g for g in groups if g["category"] == new["category"]), None)
        if group is None:
            groups.append(new)
        else:
            group["names"].append(new["names"][0])
            group["fact_ids"].append(fact.id)


def move_line(kind: str, content: dict[str, Any], item_id: str, direction: str) -> None:
    """Swap a line, heading, or skill group with its neighbor. At the end, nothing happens."""
    _, rows, i, _, _ = locate(kind, content, item_id)
    if rows is None:
        raise EditError(422, "cannot_move", "The summary always comes first.")
    j = i - 1 if direction == "up" else i + 1
    if 0 <= j < len(rows):
        rows[i], rows[j] = rows[j], rows[i]


# --- review helpers --------------------------------------------------------------------------


def all_items(kind: str, content: dict[str, Any]) -> list[dict[str, Any]]:
    return [it for _, _, it in _rows(kind, content)]


def flagged_count(kind: str, content: dict[str, Any]) -> int:
    return sum(1 for i in all_items(kind, visible(kind, content)) if i.get("status") == FLAGGED)


def plain_lines(kind: str, content: dict[str, Any]) -> list[str]:
    """A plain-text rendering, used for the diff against the master resume."""
    content = visible(kind, content)
    if kind == "cover_letter":
        return [p["text"] for p in content.get("paragraphs", [])]
    lines: list[str] = []
    if content.get("summary"):
        lines += ["SUMMARY", content["summary"]["text"]]
    if content.get("experience"):
        lines.append("EXPERIENCE")
        for e in content["experience"]:
            head = " - ".join(p for p in (e["title"], e["employer"]) if p)
            lines.append(f"{head} ({e['dates']})" if e.get("dates") else head)
            lines += [f"- {b['text']}" for b in e["bullets"]]
    if content.get("projects"):
        lines.append("PROJECTS")
        for p in content["projects"]:
            lines.append(p["name"])
            lines += [f"- {b['text']}" for b in p["bullets"]]
    for section, label in (("education", "EDUCATION"), ("certifications", "CERTIFICATIONS")):
        if content.get(section):
            lines.append(label)
            lines += [e["text"] for e in content[section]]
    if content.get("skills"):
        lines.append("SKILLS")
        lines += [f"{g['category']}: {', '.join(g['names'])}" for g in content["skills"]]
    return lines


def diff_lines(before: list[str], after: list[str]) -> list[dict[str, str]]:
    ops: list[dict[str, str]] = []
    matcher = difflib.SequenceMatcher(a=before, b=after, autojunk=False)
    for tag, i1, i2, j1, j2 in matcher.get_opcodes():
        if tag == "equal":
            ops += [{"op": "same", "text": t} for t in before[i1:i2]]
        else:
            ops += [{"op": "removed", "text": t} for t in before[i1:i2]]
            ops += [{"op": "added", "text": t} for t in after[j1:j2]]
    return ops
