# SPDX-License-Identifier: Apache-2.0
"""Materials API: generate, review, fact-check, diff, export, attach."""

from __future__ import annotations

import copy
import json
import uuid
from datetime import UTC, datetime
from typing import Any, Literal

from fastapi import APIRouter, Depends, Query, Request, Response
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm.attributes import flag_modified

from careerline import audit
from careerline.ai.jobs import allow_private_for
from careerline.ai.prompting import untrusted
from careerline.ai.providers import AiError
from careerline.ai.service import AiClient, client_for, model_for, structured, to_api_error
from careerline.auth.sessions import DB, CipherDep, CurrentUser, SettingsDep, csrf_protect
from careerline.discovery.models import JobPosting
from careerline.errors import ApiError
from careerline.materials import ats, build, service
from careerline.materials.models import Document
from careerline.materials.service import Vault, get_document, load_vault
from careerline.tracker.files import content_disposition
from careerline.tracker.models import Application
from careerline.vault.schemas import Name, Strict

router = APIRouter(
    prefix="/api/v1/materials", tags=["materials"], dependencies=[Depends(csrf_protect)]
)


class GenerateIn(Strict):
    kind: Literal["resume", "cover_letter"]
    method: Literal["rules", "ai"] = "rules"
    posting_id: uuid.UUID | None = None
    application_id: uuid.UUID | None = None
    # AI drafts get a second, independent review pass that tightens the wording.
    review: bool = True

    @model_validator(mode="after")
    def _one_target(self) -> GenerateIn:
        if self.posting_id and self.application_id:
            raise ValueError("choose a posting or an application, not both")
        if self.kind == "cover_letter" and not (self.posting_id or self.application_id):
            raise ValueError("a cover letter needs a job to write to")
        return self


class ItemPatch(Strict):
    action: Literal["approve", "edit", "remove", "hide", "restore"]
    text: str = Field(default="", max_length=2000)


class ItemIn(Strict):
    section: Literal[
        "summary",
        "experience",
        "projects",
        "education",
        "certifications",
        "skills",
        "paragraphs",
    ]
    # The role or project a new bullet goes under: the ``fact_id`` of its heading.
    parent_id: str | None = Field(default=None, max_length=64)
    text: str = Field(default="", max_length=2000)
    fact_id: str | None = Field(default=None, max_length=64)


class MoveIn(Strict):
    direction: Literal["up", "down"]


class DocPatch(Strict):
    title: Name


class AttachIn(Strict):
    format: Literal["docx", "pdf"] = "pdf"
    application_id: uuid.UUID | None = None


class DocSummary(BaseModel):
    id: uuid.UUID
    kind: str
    title: str
    is_master: bool
    posting_id: uuid.UUID | None
    application_id: uuid.UUID | None
    target_title: str
    target_company: str
    method: str
    model: str
    flagged: int
    # The vault has changed since this was written, so building it again may give more.
    stale: bool
    # Shown lines and headings whose own facts changed. These block export.
    stale_count: int
    version_label: str
    latest: bool
    created_at: datetime
    updated_at: datetime
    exported_at: datetime | None


class DocOut(DocSummary):
    content: dict[str, Any]
    sources: dict[str, str]


def _summary(
    d: Document, vault: Vault, content: dict[str, Any], version: tuple[str, bool]
) -> dict[str, Any]:
    stale = build.stale_count(d.kind, content)
    return {
        "id": d.id,
        "kind": d.kind,
        "title": d.title,
        "is_master": d.is_master,
        "posting_id": d.posting_id,
        "application_id": d.application_id,
        "target_title": d.target_title,
        "target_company": d.target_company,
        "method": d.method,
        "model": d.model,
        "flagged": build.flagged_count(d.kind, content),
        "stale": stale > 0 or (bool(d.vault_hash) and d.vault_hash != vault.digest),
        "stale_count": stale,
        "version_label": version[0],
        "latest": version[1],
        "created_at": d.created_at,
        "updated_at": d.updated_at,
        "exported_at": d.exported_at,
    }


async def _target(
    db: AsyncSession, uid: uuid.UUID, body: GenerateIn
) -> tuple[build.Target | None, JobPosting | None, Application | None]:
    if body.posting_id:
        p = await db.scalar(
            select(JobPosting).where(JobPosting.user_id == uid, JobPosting.id == body.posting_id)
        )
        if p is None:
            raise ApiError(404, "not_found", "That job wasn't found.")
        return build.Target(p.title, p.company, p.description), p, None
    if body.application_id:
        a = await db.scalar(
            select(Application).where(
                Application.user_id == uid, Application.id == body.application_id
            )
        )
        if a is None:
            raise ApiError(404, "not_found", "That application wasn't found.")
        return build.Target(a.title, a.company, a.description), None, a
    return None, None, None


def _target_block(t: build.Target) -> str:
    return untrusted("job_posting", f"Title: {t.title}\nCompany: {t.company}\n\n{t.description}")


async def _review(
    ai: AiClient,
    vault: Vault,
    target: build.Target,
    kind: str,
    content: dict[str, Any],
    subject: dict[str, Any],
) -> build.ReviewOut | None:
    """Ask the reviewer about a draft. Nothing is changed; None when there's nothing to read."""
    draft = build.draft_for_review(kind, content)
    if not draft:
        return None
    return await structured(
        ai,
        feature="review",
        prompt_name="review_draft",
        values={
            "kind": "resume" if kind == "resume" else "cover letter",
            "facts": vault.factset.prompt_json(),
            "draft": json.dumps(draft, ensure_ascii=False),
            "posting": _target_block(target),
        },
        schema_model=build.ReviewOut,
        max_tokens=6000,
        effort="medium",
        subject=subject,
    )


async def _out(
    db: AsyncSession, uid: uuid.UUID, doc: Document, vault: Vault | None = None
) -> DocOut:
    vault = vault or await load_vault(db, uid)
    content = service.viewed(doc, vault, await service.about_of(db, uid, doc))
    sources = {f.id: f.text for f in vault.factset.facts}
    if vault.profile_summary:
        sources[build.PROFILE_FACT] = "Your profile summary"
    # Facts cited but no longer usable (unverified or deleted since) still get a label.
    for i in build.all_items(doc.kind, content):
        for fid in i.get("fact_ids", []):
            sources.setdefault(fid, "A fact that is no longer verified")
    version = (await service.versions(db, uid)).get(doc.id, ("1 of 1", True))
    return DocOut(**_summary(doc, vault, content, version), content=content, sources=sources)


def _edit_error(exc: build.EditError) -> ApiError:
    return ApiError(exc.status, exc.code, exc.message)


async def _save(db: AsyncSession, doc: Document, content: dict[str, Any]) -> None:
    doc.content = content
    flag_modified(doc, "content")  # nested JSON edits aren't detected otherwise
    await db.commit()
    await db.refresh(doc)


@router.get("/documents")
async def list_documents(
    auth: CurrentUser,
    db: DB,
    posting_id: uuid.UUID | None = None,
    application_id: uuid.UUID | None = None,
) -> list[DocSummary]:
    uid = auth.user.id
    stmt = select(Document).where(Document.user_id == uid).order_by(Document.created_at.desc())
    if posting_id:
        stmt = stmt.where(Document.posting_id == posting_id)
    if application_id:
        # Documents written before the job was tracked only know its posting.
        stmt = stmt.where(
            or_(
                Document.application_id == application_id,
                Document.posting_id.in_(
                    select(JobPosting.id).where(
                        JobPosting.user_id == uid, JobPosting.application_id == application_id
                    )
                ),
            )
        )
    vault = await load_vault(db, uid)
    labels = await service.versions(db, uid)
    return [
        DocSummary(
            **_summary(d, vault, service.viewed(d, vault), labels.get(d.id, ("1 of 1", True)))
        )
        for d in await db.scalars(stmt.limit(500))
    ]


@router.post("/documents", status_code=201)
async def generate(
    body: GenerateIn,
    request: Request,
    auth: CurrentUser,
    db: DB,
    cipher: CipherDep,
    settings: SettingsDep,
) -> DocOut:
    uid = auth.user.id
    vault = await load_vault(db, uid)
    factset, profile_summary = vault.factset, vault.profile_summary
    if not factset.facts:
        raise ApiError(409, "empty_vault", "Add and verify some facts in your Career Vault first.")
    target, posting, application = await _target(db, uid, body)
    model = ""
    try:
        if body.method == "ai":
            if target is None:
                raise ApiError(
                    422,
                    "target_required",
                    "AI tailoring needs a job. The master resume is built from your vault.",
                )
            ai = await client_for(
                db,
                uid,
                cipher,
                allow_private=await allow_private_for(db, uid, settings.outbound_allow_private),
            )
            feature = "resume" if body.kind == "resume" else "cover_letter"
            model = model_for(ai.settings, feature)
            subject = {
                "posting_id": str(posting.id) if posting else None,
                "application_id": str(application.id) if application else None,
            }
            if body.kind == "resume":
                out = await structured(
                    ai,
                    feature=feature,
                    prompt_name="resume_tailor",
                    values={"facts": factset.prompt_json(), "posting": _target_block(target)},
                    schema_model=build.TailorOut,
                    max_tokens=8000,
                    effort="medium",
                    subject=subject,
                )
                content = build.build_resume_from_ai(factset, profile_summary, out)
            else:
                letter = await structured(
                    ai,
                    feature=feature,
                    prompt_name="cover_letter",
                    values={"facts": factset.prompt_json(), "posting": _target_block(target)},
                    schema_model=build.LetterOut,
                    max_tokens=4000,
                    effort="medium",
                    subject=subject,
                )
                content = build.build_letter_from_ai(factset, target, letter)
            if body.review:
                try:
                    review = await _review(ai, vault, target, body.kind, content, subject)
                except AiError as exc:
                    # The draft is still usable without a review; say why there isn't one.
                    content["review"] = {"error": exc.message}
                else:
                    if review is not None:
                        content["review"] = build.apply_review(
                            body.kind,
                            content,
                            vault.known,
                            review,
                            model_for(ai.settings, "review"),
                            about=target.about(),
                        )
        elif body.kind == "resume":
            content = build.build_resume_rules(factset, profile_summary, target)
        else:
            assert target is not None  # noqa: S101  (validated above)
            content = build.build_letter_rules(factset, target)
    except AiError as exc:
        raise to_api_error(exc) from None

    label = "Resume" if body.kind == "resume" else "Cover letter"
    title = (
        f"{label} for {target.title}" + (f" at {target.company}" if target.company else "")
        if target
        else "Master resume"
    )
    doc = Document(
        user_id=uid,
        kind=body.kind,
        title=title[:200],
        is_master=target is None,
        posting_id=posting.id if posting else None,
        application_id=application.id
        if application
        else (posting.application_id if posting else None),
        target_title=target.title if target else "",
        target_company=target.company if target else "",
        method=body.method,
        model=model,
        content=content,
        vault_hash=vault.digest,
    )
    db.add(doc)
    await db.flush()
    audit.record(
        db,
        request,
        "document.generated",
        uid,
        document_id=str(doc.id),
        kind=body.kind,
        method=body.method,
        flagged=build.flagged_count(body.kind, content),
    )
    await db.commit()
    await db.refresh(doc)
    return await _out(db, uid, doc, vault)


@router.get("/documents/{doc_id}")
async def read_document(doc_id: uuid.UUID, auth: CurrentUser, db: DB) -> DocOut:
    return await _out(db, auth.user.id, await get_document(db, auth.user.id, doc_id))


@router.patch("/documents/{doc_id}")
async def rename_document(doc_id: uuid.UUID, body: DocPatch, auth: CurrentUser, db: DB) -> DocOut:
    doc = await get_document(db, auth.user.id, doc_id, lock=True)
    doc.title = body.title
    await db.commit()
    await db.refresh(doc)
    return await _out(db, auth.user.id, doc)


@router.patch("/documents/{doc_id}/items/{item_id}")
async def patch_item(
    doc_id: uuid.UUID, item_id: str, body: ItemPatch, auth: CurrentUser, db: DB
) -> DocOut:
    """Approve, rewrite (your own words count as approved), hide, restore, or remove a line.

    Headings and skill groups can be hidden, restored, and removed too; approving one brings
    it up to date with the vault."""
    uid = auth.user.id
    doc = await get_document(db, uid, doc_id, lock=True)
    vault = await load_vault(db, uid)
    content = copy.deepcopy(doc.content)
    try:
        what, rows, index, target, parent = build.locate(doc.kind, content, item_id)
        if body.action == "remove":
            if rows is None:
                content["summary"] = None
            else:
                rows.pop(index)
        elif body.action in ("hide", "restore"):
            target["hidden"] = body.action == "hide"
        elif body.action == "approve":
            build.approve(what, target, vault.known)
        else:
            if what != "line":
                raise build.EditError(
                    422, "not_editable", "Change this in your Career Vault, then approve it here."
                )
            text = build.tidy(body.text)
            if not text:
                raise build.EditError(
                    422, "text_required", "Write the new text, or remove the item."
                )
            about = await service.about_of(db, uid, doc)
            build.set_text(doc.kind, target, text, vault.known, parent, about)
    except build.EditError as exc:
        raise _edit_error(exc) from None
    await _save(db, doc, content)
    return await _out(db, uid, doc, vault)


@router.post("/documents/{doc_id}/items", status_code=201)
async def add_item(doc_id: uuid.UUID, body: ItemIn, auth: CurrentUser, db: DB) -> DocOut:
    """Add a line in your own words, or straight from a verified fact."""
    uid = auth.user.id
    doc = await get_document(db, uid, doc_id, lock=True)
    vault = await load_vault(db, uid)
    content = copy.deepcopy(doc.content)
    try:
        build.add_line(
            doc.kind,
            content,
            vault.known,
            section=body.section,
            parent_id=body.parent_id,
            text=build.tidy(body.text),
            fact_id=body.fact_id,
            about=await service.about_of(db, uid, doc),
        )
    except build.EditError as exc:
        raise _edit_error(exc) from None
    await _save(db, doc, content)
    return await _out(db, uid, doc, vault)


@router.post("/documents/{doc_id}/items/{item_id}/move")
async def move_item(
    doc_id: uuid.UUID, item_id: str, body: MoveIn, auth: CurrentUser, db: DB
) -> DocOut:
    """Move a line, heading, or skill group one place within its own list."""
    uid = auth.user.id
    doc = await get_document(db, uid, doc_id, lock=True)
    content = copy.deepcopy(doc.content)
    try:
        build.move_line(doc.kind, content, item_id, body.direction)
    except build.EditError as exc:
        raise _edit_error(exc) from None
    await _save(db, doc, content)
    return await _out(db, uid, doc)


@router.delete("/documents/{doc_id}", status_code=204)
async def delete_document(doc_id: uuid.UUID, auth: CurrentUser, db: DB) -> Response:
    doc = await get_document(db, auth.user.id, doc_id)
    await db.delete(doc)
    await db.commit()
    return Response(status_code=204)


@router.post("/documents/{doc_id}/review")
async def review_document(
    doc_id: uuid.UUID,
    request: Request,
    auth: CurrentUser,
    db: DB,
    cipher: CipherDep,
    settings: SettingsDep,
) -> DocOut:
    """Get a second opinion on any document written for a job, and apply what checks out."""
    uid = auth.user.id
    doc = await get_document(db, uid, doc_id)
    target = await service.target_of(db, uid, doc)
    if target is None:
        raise ApiError(
            422, "target_required", "A review needs the job the document was written for."
        )
    draft = copy.deepcopy(doc.content)
    try:
        ai = await client_for(
            db,
            uid,
            cipher,
            allow_private=await allow_private_for(db, uid, settings.outbound_allow_private),
        )
        review = await _review(
            ai, await load_vault(db, uid), target, doc.kind, draft, {"document_id": str(doc.id)}
        )
    except AiError as exc:
        raise to_api_error(exc) from None
    if review is None:
        raise ApiError(422, "nothing_to_review", "There is no text to review.")
    reviewer = model_for(ai.settings, "review")
    # The model took a while. Read the document and the facts again, and hold the document,
    # so nothing the user changed in the meantime is lost.
    db.expire_all()
    doc = await get_document(db, uid, doc_id, lock=True)
    vault = await load_vault(db, uid)
    content = copy.deepcopy(doc.content)
    content["review"] = build.apply_review(
        doc.kind,
        content,
        vault.known,
        review,
        reviewer,
        seen={i["id"]: i["text"] for i in build.all_items(doc.kind, draft)},
        about=target.about(),
    )
    doc.content = content
    flag_modified(doc, "content")
    audit.record(
        db,
        request,
        "document.reviewed",
        uid,
        document_id=str(doc.id),
        changes=len(content["review"]["changes"]),
    )
    await db.commit()
    await db.refresh(doc)
    return await _out(db, uid, doc, vault)


@router.get("/documents/{doc_id}/diff")
async def diff(doc_id: uuid.UUID, auth: CurrentUser, db: DB) -> dict[str, Any]:
    """Compare a resume with the master resume built from the vault right now."""
    uid = auth.user.id
    doc = await get_document(db, uid, doc_id)
    if doc.kind != "resume":
        raise ApiError(422, "not_a_resume", "Only resumes can be compared with the master resume.")
    vault = await load_vault(db, uid)
    master = build.build_resume_rules(vault.factset, vault.profile_summary, None)
    ops = build.diff_lines(
        build.plain_lines("resume", master), build.plain_lines("resume", doc.content)
    )
    return {
        "ops": ops,
        "added": sum(o["op"] == "added" for o in ops),
        "removed": sum(o["op"] == "removed" for o in ops),
    }


@router.get("/documents/{doc_id}/export")
async def export_document(
    doc_id: uuid.UUID,
    request: Request,
    auth: CurrentUser,
    db: DB,
    cipher: CipherDep,
    format: Literal["docx", "pdf"] = Query(default="pdf"),
) -> Response:
    uid = auth.user.id
    doc = await get_document(db, uid, doc_id)
    data, mime, name = await service.render(db, uid, cipher, auth.user.display_name, doc, format)
    doc.exported_at = datetime.now(UTC)
    audit.record(db, request, "document.exported", uid, document_id=str(doc.id), format=format)
    await db.commit()
    return Response(
        data, media_type=mime, headers={"Content-Disposition": content_disposition(name)}
    )


@router.get("/documents/{doc_id}/ats-check")
async def ats_check(
    doc_id: uuid.UUID,
    auth: CurrentUser,
    db: DB,
    cipher: CipherDep,
    format: Literal["docx", "pdf"] = Query(default="pdf"),
) -> dict[str, Any]:
    """Read the exported file the way screening software does, and check what it sees."""
    uid = auth.user.id
    doc = await get_document(db, uid, doc_id)
    data, _, _ = await service.render(
        db, uid, cipher, auth.user.display_name, doc, format, require_clean=False
    )
    header = await service.header_for(db, uid, cipher, auth.user.display_name)
    target = await service.target_of(db, uid, doc)
    vault = await load_vault(db, uid)
    factset = vault.factset
    result = ats.check(
        data=data,
        fmt=format,
        kind=doc.kind,
        name=header.name,
        contact=header.contact,
        target_title=target.title if target else "",
        target_description=target.description if target else "",
        skill_names=[f.data.get("name", "") for f in factset.facts if f.kind == "skill"],
        vault_text=" ".join(f.text for f in factset.facts),
    )
    result["flagged"] = build.flagged_count(doc.kind, service.viewed(doc, vault))
    return result


@router.post("/documents/{doc_id}/attach", status_code=201)
async def attach_document(
    doc_id: uuid.UUID,
    body: AttachIn,
    request: Request,
    auth: CurrentUser,
    db: DB,
    cipher: CipherDep,
    settings: SettingsDep,
) -> dict[str, Any]:
    """Save the exported file on the application in the tracker (what you sent)."""
    uid = auth.user.id
    doc = await get_document(db, uid, doc_id)
    app_id = body.application_id or doc.application_id
    if app_id is None:
        raise ApiError(
            422,
            "application_required",
            "Choose I'm applying on the job first, then attach the file to it.",
        )
    app = await db.scalar(
        select(Application).where(Application.user_id == uid, Application.id == app_id)
    )
    if app is None:
        raise ApiError(404, "not_found", "That application wasn't found.")
    _, name = saved = await service.attach(
        db, request, cipher, settings, uid, auth.user.display_name, doc, app, body.format
    )
    await db.commit()
    return {"attachment_id": str(saved[0].id), "application_id": str(app.id), "filename": name}
