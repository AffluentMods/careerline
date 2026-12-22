# SPDX-License-Identifier: Apache-2.0
"""discovery: finer fingerprints, reopened and changed jobs, stored filter results;
worker: run again; notifications: interview and change alerts

Existing postings keep their id, status, scores, and sightings; only the fingerprint column is
recomputed. Two rows that now look alike both stay: the later one gets its own variant.

Revision ID: 0015
Revises: 0014
Create Date: 2026-12-22 12:00:00.000000
"""

import hashlib
import re
import unicodedata
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0015"
down_revision: str | None = "0014"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# --- the fingerprint as of this revision (a frozen copy of discovery/normalize.py) -------------

_CHAR = r"(?:[^\W_]|[\u0483-\u0489\u0591-\u05c7\u0610-\u065f\u0900-\u0dff\u0e00-\u0e7f])"
_WORDS = re.compile(rf"(?<![^\W_])\.{_CHAR}+|\d+(?!{_CHAR})|{_CHAR}+(?:\+\+|\#|\+(?!{_CHAR}))?")
_SUFFIX = re.compile(r"\b(inc|llc|ltd|corp|corporation|co|company|plc|gmbh)\b")
_REMOTE = re.compile(r"\b(remote|anywhere|work from home|wfh)\b")
_US = {"us", "usa", "u s", "u s a", "united states", "united states of america"}
_STATES = {
    "alabama": "al", "alaska": "ak", "arizona": "az", "arkansas": "ar", "california": "ca",
    "colorado": "co", "connecticut": "ct", "delaware": "de", "florida": "fl", "georgia": "ga",
    "hawaii": "hi", "idaho": "id", "illinois": "il", "indiana": "in", "iowa": "ia",
    "kansas": "ks", "kentucky": "ky", "louisiana": "la", "maine": "me", "maryland": "md",
    "massachusetts": "ma", "michigan": "mi", "minnesota": "mn", "mississippi": "ms",
    "missouri": "mo", "montana": "mt", "nebraska": "ne", "nevada": "nv", "new hampshire": "nh",
    "new jersey": "nj", "new mexico": "nm", "new york": "ny", "north carolina": "nc",
    "north dakota": "nd", "ohio": "oh", "oklahoma": "ok", "oregon": "or", "pennsylvania": "pa",
    "rhode island": "ri", "south carolina": "sc", "south dakota": "sd", "tennessee": "tn",
    "texas": "tx", "utah": "ut", "vermont": "vt", "virginia": "va", "washington": "wa",
    "west virginia": "wv", "wisconsin": "wi", "wyoming": "wy", "district of columbia": "dc",
    "puerto rico": "pr",
}  # fmt: skip
_ABBR = frozenset(_STATES.values())


def _fold(value: str) -> str:
    text = unicodedata.normalize("NFKD", value.casefold())
    text = "".join(ch for ch in text if not "\u0300" <= ch <= "\u036f")
    return unicodedata.normalize("NFKC", text)


def _words(value: str) -> str:
    return " ".join(_WORDS.findall(_fold(value)))


def _place(location: str) -> tuple[str, str]:
    text = _fold(location)
    if _REMOTE.search(text):
        rest = re.sub(r"\b(in|the|only|within|based|fully|100)\b", " ", _REMOTE.sub(" ", text))
        region = _words(rest)
        return "remote", "us" if region in _US else region
    text = re.sub(r"\([^)]*\)", " ", text)
    text = re.split(r"[;|\n]| / | or ", text)[0]
    text = re.sub(r"^\s*(?:usa|us|united states)\s*-+\s*", "", text)
    region = ""
    m = re.match(r"\s*([a-z]{2})\s*-\s*(?=\S)", text)
    if m and m.group(1) in _ABBR:
        region, text = m.group(1), text[m.end() :]
    first, *others = text.split(",")
    city = _words(first)
    for other in others:
        name = re.sub(r"\s*\b\d{5}(?: \d{4})?$", "", _words(other)).replace("d c", "dc")
        if name in _ABBR or name in _STATES:
            region = _STATES.get(name, name)
            break
    head, _, last = city.rpartition(" ")
    if not others and head and last in _ABBR:
        city, region = head, region or last
    city = re.sub(r"^(?:greater|downtown|metro|hybrid|onsite|on site) (?=\S)", "", city)
    city = re.sub(r"(?<=\S) (?:metropolitan area|metro area|area|metro)$", "", city)
    city = re.sub(r"^st (?=\S)", "saint ", city)
    return "new york" if city == "new york city" else city, region


def _hash(*parts: str) -> str:
    return hashlib.sha256("|".join(parts).encode("utf-8", "replace")).hexdigest()[:40]


def _fingerprint(company: str, title: str, location: str) -> str:
    name = _words(company)
    name = " ".join(_SUFFIX.sub(" ", name).split()) or name
    return _hash("v2", name, _words(title), _place(location)[0])


def _refingerprint() -> None:
    bind = op.get_bind()
    rows = bind.execute(
        sa.text(
            "SELECT id, user_id, company, title, location FROM job_postings "
            "ORDER BY user_id, first_seen_at, id"
        )
    ).all()
    used: set[tuple[str, str]] = set()
    out = []
    for r in rows:
        base = _fingerprint(r.company, r.title, r.location)
        region = _place(r.location)[1]
        choices = [base, _hash(base, f"region:{region}")] if region else [base]
        choices.append(_hash(base, f"row:{r.id}"))
        fp = next(c for c in choices if (str(r.user_id), c) not in used)
        used.add((str(r.user_id), fp))
        out.append({"i": r.id, "f": fp})
    bind.execute(sa.text("UPDATE job_postings SET fingerprint = 'old:' || md5(id::text)"))
    for n in range(0, len(out), 1000):
        bind.execute(
            sa.text("UPDATE job_postings SET fingerprint = :f WHERE id = :i"), out[n : n + 1000]
        )


def upgrade() -> None:
    ts = sa.DateTime(timezone=True)
    op.add_column("job_postings", sa.Column("reopened_at", ts, nullable=True))
    op.add_column("job_postings", sa.Column("changed_at", ts, nullable=True))
    op.add_column(
        "job_postings",
        sa.Column(
            "changes",
            postgresql.JSONB(),
            server_default=sa.text("'[]'::jsonb"),
            nullable=False,
        ),
    )
    op.add_column("job_postings", sa.Column("filter_rev", sa.String(16), nullable=True))
    op.add_column("job_postings", sa.Column("filter_passed", sa.Boolean(), nullable=True))
    op.add_column("job_postings", sa.Column("filter_preferred", sa.Boolean(), nullable=True))
    op.create_index("ix_job_postings_user_seen", "job_postings", ["user_id", "first_seen_at"])
    op.add_column("posting_sightings", sa.Column("seen_values", postgresql.JSONB(), nullable=True))
    op.add_column("job_sources", sa.Column("config_changed_at", ts, nullable=True))
    op.add_column("jobs", sa.Column("rerun_after", ts, nullable=True))
    op.add_column(
        "notification_settings",
        sa.Column("interviews_enabled", sa.Boolean(), server_default=sa.true(), nullable=False),
    )
    op.add_column(
        "notification_settings",
        sa.Column(
            "interview_lead_minutes", sa.Integer(), server_default=sa.text("60"), nullable=False
        ),
    )
    op.add_column(
        "notification_settings",
        sa.Column("changes_enabled", sa.Boolean(), server_default=sa.true(), nullable=False),
    )
    op.create_check_constraint(
        op.f("ck_notification_settings_interview_lead_range"),
        "notification_settings",
        "interview_lead_minutes BETWEEN 15 AND 1440",
    )

    _refingerprint()
    # "Security clearance: Not Required" used to be read as needing Secret.
    op.execute(
        sa.text(
            "UPDATE job_postings SET clearance = NULL WHERE clearance = 'secret' AND description ~* "
            r"'security clearance\s*[:]\s*(not required|not applicable|none|other|no)\M'"
        )
    )
    # Keyword scores are worked out again: thin postings no longer score as strong matches.
    op.execute("UPDATE job_scores SET vault_hash = '' WHERE method = 'rules'")
    op.execute(
        "INSERT INTO jobs (kind, payload, user_id, dedupe_key, status, attempts, max_attempts, "
        "last_error, locked_by) "
        "SELECT DISTINCT 'score_postings', '{}'::jsonb, p.user_id, 'score:' || p.user_id::text, "
        "'queued', 0, 3, '', '' FROM job_postings p ON CONFLICT DO NOTHING"
    )


def downgrade() -> None:
    # Fingerprints stay as they are: they're still unique, and jobs are found by sighting.
    op.drop_constraint(
        op.f("ck_notification_settings_interview_lead_range"), "notification_settings"
    )
    for column in ("changes_enabled", "interview_lead_minutes", "interviews_enabled"):
        op.drop_column("notification_settings", column)
    op.drop_column("jobs", "rerun_after")
    op.drop_column("job_sources", "config_changed_at")
    op.drop_column("posting_sightings", "seen_values")
    op.drop_index("ix_job_postings_user_seen", table_name="job_postings")
    for column in (
        "filter_preferred",
        "filter_passed",
        "filter_rev",
        "changes",
        "changed_at",
        "reopened_at",
    ):
        op.drop_column("job_postings", column)
