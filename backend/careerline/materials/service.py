# SPDX-License-Identifier: Apache-2.0
"""Loading documents, comparing them with the vault, and turning them into files.

Everything that leaves the app (export, attach, "what I sent") goes through
:func:`render`, which compares every line with the facts as they are right now."""

from __future__ import annotations

import uuid
from collections import defaultdict
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any, Literal

from fastapi import Request
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from careerline import audit
from careerline.ai.facts import Fact, FactSet, load_facts
from careerline.config import Settings
from careerline.discovery.models import JobPosting
from careerline.errors import ApiError
from careerline.localtime import user_today
from careerline.materials import build, export
from careerline.materials.models import Document
from careerline.models import VaultEntry, VaultProfile
from careerline.security import contexts
from careerline.security.crypto import FieldCipher
from careerline.tracker.files import store_attachment
from careerline.tracker.models import Application, Attachment

Format = Literal["docx", "pdf"]


@dataclass
class Vault:
    """The user's facts and profile summary, loaded once per request."""

    factset: FactSet
    profile_summary: str

    def __post_init__(self) -> None:
        self.known: dict[str, Fact] = build.known_facts(self.factset, self.profile_summary)
        self.digest = self.factset.digest(self.profile_summary)


async def load_vault(db: AsyncSession, uid: uuid.UUID) -> Vault:
    profile = await db.get(VaultProfile, uid)
    return Vault(await load_facts(db, uid), profile.summary if profile else "")


async def get_document(
    db: AsyncSession, uid: uuid.UUID, doc_id: uuid.UUID, *, lock: bool = False
) -> Document:
    """One of the user's documents. ``lock`` keeps two edits from overwriting each other."""
    stmt = select(Document).where(Document.user_id == uid, Document.id == doc_id)
    if lock:
        stmt = stmt.with_for_update().execution_options(populate_existing=True)
    doc = await db.scalar(stmt)
    if doc is None:
        raise ApiError(404, "not_found", "Not found.")
    return doc


async def target_of(db: AsyncSession, uid: uuid.UUID, doc: Document) -> build.Target | None:
    """The job a document was written for, if it still exists."""
    if doc.posting_id:
        p = await db.scalar(
            select(JobPosting).where(JobPosting.user_id == uid, JobPosting.id == doc.posting_id)
        )
        if p is not None:
            return build.Target(p.title, p.company, p.description)
    if doc.application_id:
        a = await db.scalar(
            select(Application).where(
                Application.user_id == uid, Application.id == doc.application_id
            )
        )
        if a is not None:
            return build.Target(a.title, a.company, a.description)
    return None


async def about_of(db: AsyncSession, uid: uuid.UUID, doc: Document) -> build.About:
    target = await target_of(db, uid, doc)
    return target.about() if target else build.About(doc.target_title, doc.target_company)


def viewed(doc: Document, vault: Vault, about: build.About | None = None) -> dict[str, Any]:
    """The document's content compared with the vault as it is now (see ``build.view``)."""
    return build.view(
        doc.kind,
        doc.content,
        vault.known,
        about or build.About(doc.target_title, doc.target_company),
    )


# --- versions ----------------------------------------------------------------------------------


async def versions(db: AsyncSession, uid: uuid.UUID) -> dict[uuid.UUID, tuple[str, bool]]:
    """("2 of 4", is it the newest) for each document, among those for the same job and kind."""
    rows = (
        await db.execute(
            select(
                Document.id,
                Document.kind,
                Document.posting_id,
                Document.application_id,
                Document.is_master,
            )
            .where(Document.user_id == uid)
            .order_by(Document.created_at, Document.id)
        )
    ).all()
    # A job may be a posting in one document and its application in a later one.
    tracked: dict[uuid.UUID, uuid.UUID] = {
        r.posting_id: r.application_id for r in rows if r.posting_id and r.application_id
    }
    postings = {r.posting_id for r in rows if r.posting_id}
    if postings:
        for posting_id, app_id in await db.execute(
            select(JobPosting.id, JobPosting.application_id).where(
                JobPosting.user_id == uid,
                JobPosting.id.in_(postings),
                JobPosting.application_id.is_not(None),
            )
        ):
            if app_id is not None:
                tracked[posting_id] = app_id
    groups: dict[tuple[str, str], list[uuid.UUID]] = defaultdict(list)
    for r in rows:
        job = r.application_id or tracked.get(r.posting_id) or r.posting_id
        key = "master" if r.is_master else str(job or r.id)
        groups[(r.kind, key)].append(r.id)
    return {
        doc_id: (f"{n} of {len(ids)}" if len(ids) > 1 else "", n == len(ids))
        for ids in groups.values()
        for n, doc_id in enumerate(ids, start=1)
    }


# --- files -------------------------------------------------------------------------------------


async def header_for(
    db: AsyncSession, uid: uuid.UUID, cipher: FieldCipher, display_name: str
) -> export.Header:
    profile = await db.get(VaultProfile, uid)
    contact: list[str] = []
    name, headline = display_name, ""
    if profile:
        name = profile.full_name or display_name
        headline = profile.headline
        for field_name in ("email", "phone"):
            enc = getattr(profile, f"{field_name}_enc")
            if enc:
                contact.append(cipher.decrypt(enc, contexts.profile(uid, field_name)))
        if profile.location_text:
            contact.append(profile.location_text)
    links = await db.scalars(
        select(VaultEntry).where(
            VaultEntry.user_id == uid, VaultEntry.kind == "link", VaultEntry.verified.is_(True)
        )
    )
    contact += [str(link.data.get("url", "")).removeprefix("https://") for link in links][:3]
    return export.Header(name=name, headline=headline, contact=[c for c in contact if c])


def _require_clean(doc: Document, content: dict[str, Any]) -> None:
    flagged = build.flagged_count(doc.kind, content)
    stale = build.stale_count(doc.kind, content)
    if not flagged and not stale:
        return
    parts = []
    if flagged:
        parts.append(f"{flagged} flagged line{'s' if flagged != 1 else ''}")
    if stale:
        parts.append(f"{stale} out-of-date line{'s' if stale != 1 else ''}")
    raise ApiError(
        409,
        "unverified_content",
        f"\u201c{doc.title}\u201d has {' and '.join(parts)}. "
        "Check them in the document, then try again.",
    )


async def render(
    db: AsyncSession,
    uid: uuid.UUID,
    cipher: FieldCipher,
    display_name: str,
    doc: Document,
    fmt: Format,
    *,
    require_clean: bool = True,
) -> tuple[bytes, str, str]:
    """The finished file: (bytes, type, name). Hidden lines are left out."""
    vault = await load_vault(db, uid)
    content = viewed(doc, vault, await about_of(db, uid, doc))
    if require_clean:
        _require_clean(doc, content)
    content = build.visible(doc.kind, content)
    header = await header_for(db, uid, cipher, display_name)
    resume = doc.kind == "resume"
    today = await user_today(db, uid)
    try:
        if fmt == "docx":
            mime = export.DOCX_MIME
            data = (
                export.resume_docx(content, header)
                if resume
                else export.letter_docx(content, header, today)
            )
        else:
            mime = export.PDF_MIME
            data = (
                export.resume_pdf(content, header)
                if resume
                else export.letter_pdf(content, header, today)
            )
    except export.UnsupportedText as exc:
        raise ApiError(
            422,
            "unsupported_characters",
            f"The PDF can't show these characters: {' '.join(exc.characters)}. "
            "Download the Word file instead, or change the text.",
        ) from None
    return data, mime, export.filename(header, doc.kind, doc.target_company, fmt)


async def attach(
    db: AsyncSession,
    request: Request,
    cipher: FieldCipher,
    settings: Settings,
    uid: uuid.UUID,
    display_name: str,
    doc: Document,
    app: Application,
    fmt: Format,
    *,
    sent_copy: bool = False,
) -> tuple[Attachment, str]:
    """Save the finished file on an application. Caller commits."""
    data, mime, name = await render(db, uid, cipher, display_name, doc, fmt)
    attachment = await store_attachment(
        db,
        request,
        cipher,
        settings,
        uid,
        app,
        filename=name,
        mime=mime,
        data=data,
        sent_copy=sent_copy,
    )
    if doc.is_master or doc.application_id is None:
        doc.application_id = app.id
    doc.exported_at = datetime.now(UTC)
    audit.record(
        db,
        request,
        "document.exported",
        uid,
        document_id=str(doc.id),
        format=fmt,
        attached=True,
    )
    return attachment, name
