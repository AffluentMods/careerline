# SPDX-License-Identifier: Apache-2.0
"""Employer sectors and posting labels, and the score adjustments they bring.

* Sector: public, regulated, big tech, private, or staffing agency. Taken from the user's
  own employer list first, then the built-in list and patterns in employers.json, then the
  posting text ("on behalf of our client" means an agency). Anything else is private.
* Labels found in the posting text: "or equivalent experience", an eligible list (common in
  government hiring), contract / contract-to-hire / temporary / permanent, and the years of
  experience asked for (5 or more is a stretch).
* Each sector and label has a weight in points (the user can change them). The weights are
  added to the fit score, and every change is listed in the score detail ("+10 public
  employer", "-10 contract via agency").

Everything here is plain pattern matching on untrusted text: nothing is executed or fetched.
"""

from __future__ import annotations

import json
import re
import uuid
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field
from functools import cache
from pathlib import Path
from typing import Any

from sqlalchemy import select, true
from sqlalchemy.ext.asyncio import AsyncSession

from careerline.discovery.models import JobFilters, JobPosting

SECTORS = ("public", "regulated", "big_tech", "private", "staffing_agency")
SECTOR_LABEL = {
    "public": "Public employer",
    "regulated": "Regulated employer",
    "big_tech": "Big tech",
    "private": "Private company",
    "staffing_agency": "Contract via agency",
}
# Points added to the fit score. The user can change every one of these.
DEFAULT_WEIGHTS: dict[str, int] = {
    "public": 10,
    "regulated": 6,
    "big_tech": 2,
    "private": 0,
    "staffing_agency": -10,
    "contract": -5,
    "stretch": -3,
    "equivalent": 3,
    "eligible_list": 0,
}
WEIGHT_KEYS = tuple(DEFAULT_WEIGHTS)
STRETCH_YEARS = 5
MAX_EMPLOYERS = 300


def _has(low: str, *words: str) -> bool:
    """Cheap check before a regular expression: does the lowercased text contain any of
    these? Most postings don't, and the patterns are much slower than a substring test."""
    return any(w in low for w in words)


def _norm(value: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", value.lower()).strip()


# --- sector -------------------------------------------------------------------------------


@cache
def _builtin() -> tuple[list[tuple[str, str]], list[tuple[str, re.Pattern[str]]]]:
    data: dict[str, Any] = json.loads(
        Path(__file__).with_name("employers.json").read_text(encoding="utf-8")
    )
    names = [
        (_norm(name), sector)
        for sector, entries in data["names"].items()
        for name in entries
        if sector in SECTORS and _norm(name)
    ]
    order = ("staffing_agency", "regulated_finance", "public", "regulated", "big_tech")
    patterns = [
        ("regulated" if group == "regulated_finance" else group, re.compile(p))
        for group in order
        for p in data["patterns"].get(group, [])
    ]
    return names, patterns


def builtin_count() -> int:
    return len(_builtin()[0])


def _best_name(company: str, entries: Iterable[tuple[str, str]]) -> str | None:
    """The sector of the longest entry that appears as whole words in ``company``."""
    hay = f" {company} "
    best: tuple[int, str] | None = None
    for name, sector in entries:
        if name and f" {name} " in hay and (best is None or len(name) > best[0]):
            best = (len(name), sector)
    return best[1] if best else None


_AGENCY_TEXT = re.compile(
    r"\b(?:on behalf of (?:our|a|one of our) clients?"
    r"|(?:our|my) client(?:, an? | is (?:an?|seeking|looking|hiring|in need)\b| based in"
    r"| located in| needs| seeks)"
    r"|for one of our clients\b"
    r"|corp[- ]to[- ]corp|c2c"
    r"|w-?2 (?:only|contract|candidates)"
    r"|(?:we are|is) a (?:staffing|recruiting) (?:agency|firm|company))",
    re.I,
)


@dataclass(frozen=True)
class SectorGuess:
    sector: str
    source: str  # yours | built_in | name | description | default

    @property
    def why(self) -> str:
        return {
            "yours": "from your employer list",
            "built_in": "from the built-in employer list",
            "name": "from the company name",
            "description": "the posting says it's for a client",
            "default": "no other sign, so private",
        }[self.source]


def classify(
    company: str, description: str = "", user_list: Sequence[dict[str, str]] | None = None
) -> SectorGuess:
    name = _norm(company)
    mine = [(_norm(e.get("name", "")), e.get("sector", "")) for e in user_list or []]
    hit = _best_name(name, [(n, s) for n, s in mine if s in SECTORS])
    if hit:
        return SectorGuess(hit, "yours")
    names, patterns = _builtin()
    hit = _best_name(name, names)
    if hit:
        return SectorGuess(hit, "built_in")
    if name:
        for sector, pattern in patterns:
            if pattern.search(name):
                return SectorGuess(sector, "name")
    sample = description[:20_000]
    if sample and (
        _has(sample.lower(), "client", "c2c", "corp", "w2", "w-2", "staffing", "recruiting")
        and _AGENCY_TEXT.search(sample)
    ):
        return SectorGuess("staffing_agency", "description")
    return SectorGuess("private", "default")


# --- labels from the posting text ----------------------------------------------------------

_EQUIVALENT = [
    re.compile(p, re.I)
    for p in (
        r"\bor (?:an? )?equivalent (?:combination of |amount of )?(?:[\w/-]+ ){0,3}?"
        r"(?:experience|training)\b",
        r"\bequivalent combination of (?:education|training|experience)",
        r"\bin lieu of (?:a |the )?(?:[\w'-]+ ){0,2}?(?:degree|diploma|education)",
        r"\b(?:experience|work experience) (?:may|can|will) (?:be )?(?:substituted?|considered) "
        r"(?:for|in lieu of|in place of)",
        r"\bmay (?:be )?substituted? for (?:the )?(?:required )?(?:education|degree)",
        r"\bequivalent (?:work |relevant |related )?experience (?:will be|is|may be) "
        r"(?:considered|accepted)",
    )
]
_ELIGIBLE = re.compile(
    r"\beligib(?:le|ility) (?:list|register|pool|roster)s?\b"
    r"|\b(?:hiring|employment|civil service) (?:list|register)s?\b"
    r"|\bplaced on (?:an? |the )?(?:[\w-]+ ){0,2}?(?:list|register|roster)\b"
    r"|\bestablish(?:es|ing)? (?:an? |the )?(?:[\w-]+ ){0,2}?(?:list|register|pool) of "
    r"(?:eligible|qualified) (?:candidates|applicants)",
    re.I,
)
_C2H = re.compile(
    r"\b(?:contract[- ]to[- ](?:hire|perm(?:anent)?)"
    r"|temp(?:orary)?[- ]to[- ](?:hire|perm(?:anent)?)"
    r"|c2h|right[- ]to[- ]hire)\b",
    re.I,
)
_CONTRACT = re.compile(
    r"\b(?:w-?2 contract|1099[- ](?:contract|position|role|only)|(?:on|via) (?:a )?1099"
    r"|w-?2 ?(?:or|/) ?1099|1099 ?(?:or|/) ?w-?2|corp[- ]to[- ]corp|c2c"
    r"|\d{1,2}\+?[- ](?:month|mo|week|wk)s?(?:[- ]long)? (?:contract|assignment|engagement)"
    r"|contract (?:position|role|assignment|opportunity|job|engagement|duration|length|term|"
    r"worker|employee)"
    r"|(?:this|is an?|as an?) (?:independent )?contract(?:or)? (?:position|role|assignment)"
    r"|duration of (?:the )?contract|initial contract|contract with (?:possible )?extension"
    r"|contractor position|independent contractor)\b",
    re.I,
)
_TEMPORARY = re.compile(
    r"\b(?:temporary (?:position|role|assignment|employment|appointment|job|project|"
    r"full[- ]time|part[- ]time)"
    r"|(?:this|is an?) temporary\b|temp position|seasonal (?:position|role|job|employment)"
    r"|limited[- ](?:duration|term)|project (?:position|appointment)|term[- ]limited"
    r"|not[- ]to[- ]exceed \d+ (?:months|years?)|time[- ]limited (?:position|appointment))",
    re.I,
)
_PERMANENT = re.compile(
    r"\b(?:permanent(?:,)? (?:full[- ]time|part[- ]time|position|role|employment|job|"
    r"appointment)"
    r"|(?:this is an?|is an?) permanent\b"
    r"|regular(?:,)? (?:full[- ]time|part[- ]time|position|appointment|status)"
    r"|full[- ]time(?:,)? (?:regular|permanent)|direct[- ]hire)\b",
    re.I,
)

_WORDS = {
    "one": 1,
    "two": 2,
    "three": 3,
    "four": 4,
    "five": 5,
    "six": 6,
    "seven": 7,
    "eight": 8,
    "nine": 9,
    "ten": 10,
    "eleven": 11,
    "twelve": 12,
    "fifteen": 15,
}
_ENDASH, _RSQUO = chr(0x2013), chr(0x2019)
_NUM = r"(\d{1,2}|" + "|".join(_WORDS) + r")"
_YEARS = re.compile(
    # Used on text with whitespace collapsed to single spaces (no runaway backtracking).
    rf"\b{_NUM}(?: ?\(\d{{1,2}}\))? ?(?:\+|plus|or more)? ?"
    rf"(?:(?:-|{_ENDASH}|to|or) ?{_NUM}(?: ?\(\d{{1,2}}\))? ?\+? ?)?"
    rf"(?:full[- ]time )?[- ]?(?:years?|yrs?)['{_RSQUO}]?(?![\w-])"
    # A lookahead, so "2 years ..., or 6 years of experience" still sees the second one.
    r"(?=(?P<tail>[^.;:\n]{0,90}))",
    re.I,
)
# The employer talking about itself: a sentence that starts with it ("We have over 25
# years of experience"), with no requirement words before the verb ("We require
# applicants who have 7 years" is still a requirement).
_BOAST = re.compile(
    r"^(?:we|our (?:company|firm|team|organization|agency|business|founders?)"
    r"|the (?:company|firm|team))\b"
    r"(?:(?!\b(?:who|must|should|require[sd]?|need(?:s|ed)?|seek(?:s|ing)?|looking|want)\b)"
    r"[^.]){0,40}"
    r"\b(?:has|have|had|brings?|celebrat(?:es|ing))(?: (?:over|more than|nearly|almost|a))? ?$",
    re.I,
)
_SOFT = re.compile(
    r"\b(?:preferred|preferably|desired|desirable|nice to have|a plus|bonus|ideally|ideal)\b",
    re.I,
)
_HEAD_SOFT = re.compile(r"^(?:preferred|desired|desirable|nice to have|bonus|additional)\b", re.I)
_HEAD_HARD = re.compile(
    r"^(?:minimum|required|requirements|basic|qualifications|must|what you need|"
    r"essential|education and experience|experience)\b",
    re.I,
)


def _number(token: str) -> int:
    return int(token) if token.isdigit() else _WORDS[token.lower()]


def years_required(text: str) -> int | None:
    """The most years of experience the posting requires (preferred ones don't count)."""
    best: int | None = None
    soft_section = False
    for raw in text[:30_000].splitlines():
        raw = " ".join(raw.split())[:2_000]
        line = raw.strip().lstrip("-*•●▪ ").strip()
        if not line:
            continue
        heading = len(line) < 60 and (line.endswith(":") or len(line.split()) <= 5)
        if heading and _HEAD_SOFT.match(line):
            soft_section = True
            continue
        if heading and _HEAD_HARD.match(line):
            soft_section = False
            continue
        if soft_section:
            continue
        low = line.lower()
        if "experience" not in low or not _has(low, "year", "yr"):
            continue
        for sentence in re.split(r"(?<=[.;])\s+", line):
            if _SOFT.search(sentence):
                continue
            for m in _YEARS.finditer(sentence):
                tail = m.group("tail").lower()
                if "experience" not in tail or re.match(r"\s*(?:of age|old)\b", tail):
                    continue
                if _BOAST.search(sentence[: m.start()]):
                    continue  # "our company has 30 years of experience"
                n = _number(m.group(1))
                if 0 < n <= 20 and (best is None or n > best):
                    best = n
    return best


def employment_kind(employment_type: str, text: str) -> str | None:
    """contract, contract_to_hire, temporary, permanent, or None (can't tell)."""
    et = employment_type.lower()
    if _C2H.search(et):
        return "contract_to_hire"
    if re.search(r"\b(?:contract|contractor|freelance)\b", et):
        return "contract"
    if re.search(r"\b(?:temporary|temp|seasonal|limited)\b", et):
        return "temporary"
    if re.search(r"\b(?:permanent|regular)\b", et):
        return "permanent"
    sample = text[:30_000]
    low = sample.lower()
    if _has(low, "to-hire", "to hire", "to-perm", "to perm", "c2h") and _C2H.search(sample):
        return "contract_to_hire"
    if _has(low, "contract", "1099", "c2c", "corp") and _CONTRACT.search(sample):
        return "contract"
    if _has(low, "temp", "seasonal", "limited", "project", "exceed") and _TEMPORARY.search(sample):
        return "temporary"
    if _has(low, "permanent", "regular", "direct") and _PERMANENT.search(sample):
        return "permanent"
    return None


EMPLOYMENT_LABEL = {
    "contract": "Contract",
    "contract_to_hire": "Contract-to-hire",
    "temporary": "Temporary",
    "permanent": "Permanent",
}


# --- putting it together --------------------------------------------------------------------


@dataclass(frozen=True)
class Label:
    key: str  # public ... staffing_agency, equivalent, eligible_list, contract..., years
    text: str
    tone: str  # good | neutral | warn
    why: str = ""


@dataclass(frozen=True)
class Assessment:
    sector: SectorGuess
    employment: str | None
    years: int | None
    equivalent: bool
    eligible_list: bool
    labels: list[Label] = field(default_factory=list)

    def adjustments(self, weights: dict[str, int]) -> list[dict[str, Any]]:
        """[{"key", "points", "label"}] for every non-zero weight that applies."""
        w = {**DEFAULT_WEIGHTS, **weights}
        out: list[tuple[str, int, str]] = []
        s = self.sector.sector
        sector_text = {
            "public": "public employer",
            "regulated": "regulated employer",
            "big_tech": "big tech",
            "private": "private company",
            "staffing_agency": "agency contract",
        }[s]
        out.append((s, w[s], sector_text))
        # An agency posting is already marked down as a contract; don't count it twice.
        if self.employment in ("contract", "contract_to_hire", "temporary") and s != (
            "staffing_agency"
        ):
            out.append(("contract", w["contract"], f"{EMPLOYMENT_LABEL[self.employment].lower()}"))
        if self.years is not None and self.years >= STRETCH_YEARS:
            out.append(("stretch", w["stretch"], f"stretch: asks for {self.years}+ years"))
        if self.equivalent:
            out.append(("equivalent", w["equivalent"], "accepts equivalent experience"))
        if self.eligible_list:
            out.append(("eligible_list", w["eligible_list"], "eligible list"))
        return [{"key": k, "points": p, "label": t} for k, p, t in out if p]


def assess(p: JobPosting | Any, user_list: Sequence[dict[str, str]] | None = None) -> Assessment:
    text = f"{p.title}\n{p.description}"
    sector = classify(p.company, p.description, user_list)
    employment = employment_kind(p.employment_type or "", text)
    years = years_required(p.description)
    sample = text[:30_000]
    low = sample.lower()
    equivalent = _has(low, "equivalent", "in lieu", "substitut") and any(
        r.search(sample) for r in _EQUIVALENT
    )
    eligible = _has(low, "eligib", "list", "register", "roster") and bool(_ELIGIBLE.search(sample))
    labels: list[Label] = []
    tone = {"public": "good", "regulated": "good", "staffing_agency": "warn"}.get(
        sector.sector, "neutral"
    )
    if sector.sector != "private" or sector.source == "yours":
        labels.append(Label(sector.sector, SECTOR_LABEL[sector.sector], tone, sector.why))
    if employment and not (sector.sector == "staffing_agency" and employment == "contract"):
        labels.append(
            Label(
                employment,
                EMPLOYMENT_LABEL[employment],
                "good" if employment == "permanent" else "warn",
            )
        )
    if years is not None:
        stretch = years >= STRETCH_YEARS
        labels.append(
            Label(
                "years",
                f"Stretch: {years}+ years" if stretch else f"{years}+ years",
                "warn" if stretch else "neutral",
                f"Asks for {years} or more years of experience.",
            )
        )
    if equivalent:
        labels.append(
            Label(
                "equivalent",
                "Or equivalent experience",
                "good",
                "Experience can stand in for the stated education.",
            )
        )
    if eligible:
        labels.append(
            Label(
                "eligible_list",
                "Eligible list",
                "neutral",
                "Hiring is from a ranked list of qualified applicants; you may be "
                "contacted later as openings come up.",
            )
        )
    return Assessment(sector, employment, years, equivalent, eligible, labels)


def weights_of(filters: JobFilters | None) -> dict[str, int]:
    stored = (filters.score_weights if filters is not None else None) or {}
    return {k: int(stored.get(k, v)) for k, v in DEFAULT_WEIGHTS.items()}


def employer_list(filters: JobFilters | None) -> tuple[list[dict[str, str]], bool]:
    """The user's employer list, and whether it's the unsaved seed (their preferred
    companies with a guessed sector)."""
    if filters is not None and filters.employer_sectors is not None:
        return list(filters.employer_sectors), False
    preferred = filters.preferred_companies if filters is not None else []
    seen: set[str] = set()
    seed = []
    for name in preferred:
        key = _norm(name)
        if key and key not in seen:
            seen.add(key)
            seed.append({"name": name, "sector": classify(name).sector})
    return seed, True


def apply(base: int, adjustments: list[dict[str, Any]], *, limit: int = 100) -> int:
    return max(0, min(limit, base + sum(int(a["points"]) for a in adjustments)))


async def refresh_adjustments(
    db: AsyncSession, user_id: uuid.UUID, *, only_missing: bool = False
) -> int:
    """Recompute every score's adjustments after the weights or employer list change
    (``only_missing``: just scores stored before adjustments existed). No AI calls: only the
    stored fit score and the posting text are used. Caller commits."""
    # Here to avoid an import cycle.
    from careerline.ai.models import JobScore
    from careerline.ai.scoring import LIMITED_CAP, confidence_of

    filters = await db.get(JobFilters, user_id)
    weights = weights_of(filters)
    employers, _ = employer_list(filters)
    rows = (
        await db.execute(
            select(JobScore, JobPosting)
            .join(
                JobPosting,
                (JobPosting.user_id == JobScore.user_id) & (JobPosting.id == JobScore.posting_id),
            )
            .where(
                JobScore.user_id == user_id,
                JobScore.base_score.is_(None) if only_missing else true(),
            )
        )
    ).all()
    changed = 0
    for score, posting in rows:
        base = score.base_score if score.base_score is not None else score.score
        adjustments = assess(posting, employers).adjustments(weights)
        limited = confidence_of(score.detail or {}) == "limited"
        total = apply(base, adjustments, limit=LIMITED_CAP if limited else 100)
        if (score.base_score, score.adjustments, score.score) != (base, adjustments, total):
            score.base_score, score.adjustments, score.score = base, adjustments, total
            changed += 1
    return changed
