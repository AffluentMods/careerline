# SPDX-License-Identifier: Apache-2.0
"""DOCX and PDF export with simple, ATS-friendly layouts.

Single column, standard fonts, real text (no images, tables, or text boxes), plain
section headings, and bullets. All text is escaped before it reaches reportlab, whose
Paragraph parses markup.

PDFs use the built-in Helvetica when it has every character, and the bundled DejaVu Sans
(see ``fonts/``) when a name or word needs more, like Polish, Vietnamese, Greek, or Cyrillic.
Scripts neither can draw correctly are refused rather than printed as empty boxes.
"""

from __future__ import annotations

import io
import re
import unicodedata
from collections.abc import Iterator
from dataclasses import dataclass, field
from datetime import date
from functools import cache
from pathlib import Path
from typing import Any
from xml.sax.saxutils import escape

import docx
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.shared import Inches, Pt
from reportlab.lib.enums import TA_CENTER
from reportlab.lib.pagesizes import LETTER
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import inch
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import ListFlowable, ListItem, Paragraph, SimpleDocTemplate, Spacer

from careerline.vault.textclean import clean_text

DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
PDF_MIME = "application/pdf"


@dataclass
class Header:
    name: str
    headline: str = ""
    contact: list[str] = field(default_factory=list)


class UnsupportedText(Exception):
    """The PDF fonts can't draw some characters. ``characters`` are the first few of them."""

    def __init__(self, characters: str) -> None:
        super().__init__(characters)
        self.characters = characters


def _printable(value: Any) -> Any:
    """The same structure with every string safe to print: no control characters (Word files
    refuse them), and accents joined to their letters."""
    if isinstance(value, str):
        return unicodedata.normalize("NFC", clean_text(value))
    if isinstance(value, list):
        return [_printable(v) for v in value]
    if isinstance(value, dict):
        return {k: _printable(v) for k, v in value.items()}
    return value


def _printable_header(h: Header) -> Header:
    return Header(_printable(h.name), _printable(h.headline), _printable(h.contact))


def filename(header: Header, kind: str, company: str, ext: str) -> str:
    label = "Resume" if kind == "resume" else "Cover Letter"
    parts = [_printable(header.name) or "Resume", _printable(company), label]
    raw = " - ".join(p for p in parts if p)
    return re.sub(r"[^\w .()-]+", "_", raw).strip(" ._")[:120] + f".{ext}"


# --- DOCX ------------------------------------------------------------------------------------


def _docx_base() -> Any:
    d = docx.Document()
    for section in d.sections:
        section.left_margin = section.right_margin = Inches(0.8)
        section.top_margin = section.bottom_margin = Inches(0.7)
    normal = d.styles["Normal"]
    normal.font.name = "Calibri"
    normal.font.size = Pt(11)
    return d


def _docx_header(d: Any, h: Header) -> None:
    p = d.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    run = p.add_run(h.name)
    run.bold = True
    run.font.size = Pt(18)
    if h.headline:
        sub = d.add_paragraph(h.headline)
        sub.alignment = WD_ALIGN_PARAGRAPH.CENTER
    if h.contact:
        c = d.add_paragraph(" | ".join(h.contact))
        c.alignment = WD_ALIGN_PARAGRAPH.CENTER


def _docx_heading(d: Any, text: str) -> None:
    p = d.add_paragraph()
    p.paragraph_format.space_before = Pt(10)
    p.paragraph_format.space_after = Pt(2)
    run = p.add_run(text.upper())
    run.bold = True


def resume_docx(content: dict[str, Any], h: Header) -> bytes:
    content, h = _printable(content), _printable_header(h)
    d = _docx_base()
    _docx_header(d, h)
    if content.get("summary"):
        _docx_heading(d, "Summary")
        d.add_paragraph(content["summary"]["text"])
    if content.get("experience"):
        _docx_heading(d, "Experience")
        for e in content["experience"]:
            p = d.add_paragraph()
            p.paragraph_format.space_before = Pt(6)
            p.add_run(e["title"]).bold = True
            if e.get("employer"):
                p.add_run(f", {e['employer']}")
            meta = " | ".join(x for x in (e.get("location", ""), e.get("dates", "")) if x)
            if meta:
                d.add_paragraph(meta)
            for b in e["bullets"]:
                d.add_paragraph(b["text"], style="List Bullet")
    if content.get("projects"):
        _docx_heading(d, "Projects")
        for pr in content["projects"]:
            p = d.add_paragraph()
            p.add_run(pr["name"]).bold = True
            extra = " | ".join(
                x for x in (pr.get("role", ""), pr.get("dates", ""), pr.get("url", "")) if x
            )
            if extra:
                p.add_run(f" | {extra}")
            for b in pr["bullets"]:
                d.add_paragraph(b["text"], style="List Bullet")
    for key, label in (("education", "Education"), ("certifications", "Certifications")):
        if content.get(key):
            _docx_heading(d, label)
            for e in content[key]:
                d.add_paragraph(e["text"])
    if content.get("skills"):
        _docx_heading(d, "Skills")
        for g in content["skills"]:
            p = d.add_paragraph()
            p.add_run(f"{g['category']}: ").bold = True
            p.add_run(", ".join(g["names"]))
    buf = io.BytesIO()
    d.save(buf)
    return buf.getvalue()


def letter_docx(content: dict[str, Any], h: Header, today: date) -> bytes:
    content, h = _printable(content), _printable_header(h)
    d = _docx_base()
    _docx_header(d, h)
    d.add_paragraph(f"{today:%B} {today.day}, {today.year}")
    d.add_paragraph(
        f"Dear {content['company']} team," if content.get("company") else "Dear Hiring Team,"
    )
    for para in content.get("paragraphs", []):
        d.add_paragraph(para["text"])
    d.add_paragraph("Sincerely,")
    d.add_paragraph(h.name)
    buf = io.BytesIO()
    d.save(buf)
    return buf.getvalue()


# --- PDF -------------------------------------------------------------------------------------

_FONTS = Path(__file__).parent / "fonts"


@dataclass(frozen=True)
class _Look:
    """Paragraph styles in one font family."""

    font: str
    base: ParagraphStyle
    name: ParagraphStyle
    center: ParagraphStyle
    head: ParagraphStyle
    role: ParagraphStyle
    meta: ParagraphStyle
    para: ParagraphStyle


@cache
def _look(unicode: bool) -> _Look:
    regular, bold = (
        ("DejaVuSans", "DejaVuSans-Bold") if unicode else ("Helvetica", "Helvetica-Bold")
    )
    if unicode:
        _dejavu()
    # DejaVu is wider than Helvetica, so it's set a little smaller to fill the same space.
    size, leading = (9.5, 13.5) if unicode else (10.5, 14)
    base = ParagraphStyle("base", fontName=regular, fontSize=size, leading=leading)
    return _Look(
        font=regular,
        base=base,
        name=ParagraphStyle(
            "name", parent=base, fontName=bold, fontSize=18, leading=22, alignment=TA_CENTER
        ),
        center=ParagraphStyle("center", parent=base, alignment=TA_CENTER),
        head=ParagraphStyle(
            "head", parent=base, fontName=bold, fontSize=size + 0.5, spaceBefore=10, spaceAfter=3
        ),
        role=ParagraphStyle("role", parent=base, spaceBefore=6),
        meta=ParagraphStyle("meta", parent=base, textColor="#444444"),
        para=ParagraphStyle("para", parent=base, spaceAfter=8),
    )


@cache
def _dejavu() -> frozenset[int]:
    """Load the bundled font (once) and return the characters it can draw."""
    regular = TTFont("DejaVuSans", str(_FONTS / "DejaVuSans.ttf"))
    bold = TTFont("DejaVuSans-Bold", str(_FONTS / "DejaVuSans-Bold.ttf"))
    pdfmetrics.registerFont(regular)
    pdfmetrics.registerFont(bold)
    pdfmetrics.registerFontFamily("DejaVuSans", normal="DejaVuSans", bold="DejaVuSans-Bold")
    return frozenset(regular.face.charToGlyph) & frozenset(bold.face.charToGlyph)


def _strings(value: Any) -> Iterator[str]:
    if isinstance(value, str):
        yield value
    elif isinstance(value, list):
        for v in value:
            yield from _strings(v)
    elif isinstance(value, dict):
        for key, v in value.items():
            if key not in ("review", "reason"):  # notes about the document, never printed
                yield from _strings(v)


def _look_for(content: dict[str, Any], h: Header) -> _Look:
    """The look that can draw every character of this document."""
    chars = {c for s in (*_strings(content), h.name, h.headline, *h.contact) for c in s}
    chars = {c for c in chars if not c.isspace() and c != BULLET}

    def helvetica(c: str) -> bool:
        try:
            c.encode("cp1252")
        except UnicodeEncodeError:
            return False
        return True

    if all(helvetica(c) for c in chars):
        return _look(False)
    # Right-to-left scripts need reordering and joining that the PDF writer doesn't do.
    bad = sorted(
        c for c in chars if ord(c) not in _dejavu() or unicodedata.bidirectional(c) in ("R", "AL")
    )
    if bad:
        raise UnsupportedText("".join(bad[:5]))
    return _look(True)


def _t(text: str) -> str:
    # "•" typed into text has the same extraction problem as the list bullet (see _bullets).
    return escape((text or "").replace(BULLET, DASH))


BULLET, DASH = "\N{BULLET}", "\N{EN DASH}"


def _pdf(flow: list[Any], title: str) -> bytes:
    buf = io.BytesIO()
    doc = SimpleDocTemplate(
        buf,
        pagesize=LETTER,
        leftMargin=0.8 * inch,
        rightMargin=0.8 * inch,
        topMargin=0.7 * inch,
        bottomMargin=0.7 * inch,
        title=title,
        author="",
        subject="",
        creator="CareerLine",
    )
    doc.build(flow)
    return buf.getvalue()


def _pdf_header(h: Header, look: _Look) -> list[Any]:
    flow: list[Any] = [Paragraph(_t(h.name), look.name)]
    if h.headline:
        flow.append(Paragraph(_t(h.headline), look.center))
    if h.contact:
        flow.append(Paragraph(_t(" | ".join(h.contact)), look.center))
    return flow


def _bullets(items: list[dict[str, Any]], look: _Look) -> ListFlowable:
    # An en dash, not "•": with the built-in PDF fonts the bullet character is encoded as
    # code 127, which text extractors (and so applicant tracking systems) read as a
    # control character. The dash comes through as text.
    return ListFlowable(
        [ListItem(Paragraph(_t(b["text"]), look.base), leftIndent=12) for b in items],
        bulletType="bullet",
        start=DASH,
        bulletFontName=look.font,
        leftIndent=12,
    )


def resume_pdf(content: dict[str, Any], h: Header) -> bytes:
    content, h = _printable(content), _printable_header(h)
    look = _look_for(content, h)
    flow = _pdf_header(h, look)
    if content.get("summary"):
        flow += [
            Paragraph("SUMMARY", look.head),
            Paragraph(_t(content["summary"]["text"]), look.base),
        ]
    if content.get("experience"):
        flow.append(Paragraph("EXPERIENCE", look.head))
        for e in content["experience"]:
            employer = f", {_t(e['employer'])}" if e.get("employer") else ""
            flow.append(Paragraph(f"<b>{_t(e['title'])}</b>{employer}", look.role))
            meta = " | ".join(x for x in (e.get("location", ""), e.get("dates", "")) if x)
            if meta:
                flow.append(Paragraph(_t(meta), look.meta))
            if e["bullets"]:
                flow.append(_bullets(e["bullets"], look))
    if content.get("projects"):
        flow.append(Paragraph("PROJECTS", look.head))
        for pr in content["projects"]:
            extra = " | ".join(
                x for x in (pr.get("role", ""), pr.get("dates", ""), pr.get("url", "")) if x
            )
            flow.append(
                Paragraph(
                    f"<b>{_t(pr['name'])}</b>" + (f" | {_t(extra)}" if extra else ""), look.role
                )
            )
            if pr["bullets"]:
                flow.append(_bullets(pr["bullets"], look))
    for key, label in (("education", "EDUCATION"), ("certifications", "CERTIFICATIONS")):
        if content.get(key):
            flow.append(Paragraph(label, look.head))
            flow += [Paragraph(_t(e["text"]), look.base) for e in content[key]]
    if content.get("skills"):
        flow.append(Paragraph("SKILLS", look.head))
        flow += [
            Paragraph(f"<b>{_t(g['category'])}:</b> {_t(', '.join(g['names']))}", look.base)
            for g in content["skills"]
        ]
    return _pdf(flow, f"{h.name} - Resume")


def letter_pdf(content: dict[str, Any], h: Header, today: date) -> bytes:
    content, h = _printable(content), _printable_header(h)
    look = _look_for(content, h)
    flow = _pdf_header(h, look)
    flow.append(Spacer(1, 16))
    flow.append(Paragraph(_t(f"{today:%B} {today.day}, {today.year}"), look.para))
    greeting = f"Dear {content['company']} team," if content.get("company") else "Dear Hiring Team,"
    flow.append(Paragraph(_t(greeting), look.para))
    flow += [Paragraph(_t(p["text"]), look.para) for p in content.get("paragraphs", [])]
    flow += [Paragraph("Sincerely,", look.base), Paragraph(_t(h.name), look.base)]
    return _pdf(flow, f"{h.name} - Cover Letter")
