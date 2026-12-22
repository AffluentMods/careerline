# SPDX-License-Identifier: Apache-2.0
"""Turn source-specific job data into one normalized shape.

All text from sources is untrusted. It is converted to plain text here and is
only ever displayed as plain text (never as HTML).
"""

from __future__ import annotations

import hashlib
import html
import math
import re
import unicodedata
from dataclasses import dataclass, field
from datetime import UTC, date, datetime
from email.utils import parsedate_to_datetime
from html.parser import HTMLParser
from typing import ClassVar

MAX_DESCRIPTION = 50_000

CLEARANCE_LEVELS = ("public_trust", "secret", "top_secret")
SHIFTS = ("day", "early", "evening", "night", "weekend", "rotating", "on_call")
# What an adapter sets when the source says outright that no clearance is needed.
NO_CLEARANCE = "none"

_DASH = "(?:-|\u2013|\u2014|to)"
_CURRENCY = {"$": "USD", "US$": "USD", "\u20ac": "EUR", "\u00a3": "GBP"}
# Characters Postgres can't store in text (NUL) or that can't be encoded (lone surrogates).
_UNSTORABLE = re.compile("[\x00\ud800-\udfff]")
_MIN_YEAR, _MAX_YEAR = 1970, 2200


@dataclass
class NormalizedPosting:
    external_id: str
    title: str
    company: str = ""
    location: str = ""
    work_mode: str | None = None  # onsite / hybrid / remote
    pay_min_cents: int | None = None
    pay_max_cents: int | None = None
    pay_period: str | None = None  # hour / year
    currency: str = "USD"
    description: str = ""
    url: str = ""
    posted_at: datetime | None = None
    closes_on: date | None = None
    employment_type: str = ""
    lat: float | None = None
    lon: float | None = None
    shifts: list[str] = field(default_factory=list)
    clearance: str | None = None

    def finish(self) -> NormalizedPosting:
        """Clip fields and fill in what can be detected from the text."""
        self.external_id = storable(self.external_id)
        self.title = clip(self.title, 200) or "Untitled job"
        self.company = clip(self.company, 200)
        self.location = clip(self.location, 200)
        self.description = storable(self.description)[:MAX_DESCRIPTION]
        self.employment_type = clip(self.employment_type, 50)
        self.url = storable(self.url).strip()
        self.url = self.url[:500] if self.url.startswith(("https://", "http://")) else ""
        self.currency = _currency(self.currency)
        head = f"{self.title}\n{self.location}"
        blob = f"{head}\n{self.description}"
        self.work_mode = (
            self.work_mode or detect_work_mode(head) or detect_work_mode(self.description)
        )
        self.shifts = self.shifts or detect_shifts(blob)
        if self.clearance == NO_CLEARANCE:
            self.clearance = None
        else:
            self.clearance = self.clearance or detect_clearance(blob)
        self._finish_pay()
        if not (_in_range(self.lat, 90) and _in_range(self.lon, 180)):
            self.lat = self.lon = None
        if self.posted_at is not None and not _MIN_YEAR <= self.posted_at.year <= _MAX_YEAR:
            self.posted_at = None
        if self.closes_on is not None and not _MIN_YEAR <= self.closes_on.year <= _MAX_YEAR:
            self.closes_on = None
        return self

    def _finish_pay(self) -> None:
        if self.pay_min_cents is None and self.pay_max_cents is None:
            self.pay_period = None
            pay = parse_pay(f"{self.title}\n{self.description}")
            if pay:
                self.pay_min_cents, self.pay_max_cents, self.pay_period = pay
                self.currency = "USD"
            return
        lo, hi = self.pay_min_cents, self.pay_max_cents
        if lo is not None and hi is not None and lo > hi:
            lo, hi = hi, lo
        top = hi if hi is not None else lo or 0
        period = self.pay_period or guess_period(top)
        # A yearly figure labeled hourly (or the other way round) is a mistake at the source.
        if period == "hour" and top >= 10_000_00:
            period = "year"
        elif period == "year" and top < 300_00:
            period = "hour"
        if period is None or not 0 < top <= MAX_PAY_CENTS or (lo is not None and lo < 0):
            lo = hi = period = None
        self.pay_min_cents, self.pay_max_cents, self.pay_period = lo, hi, period


class Postings(list[NormalizedPosting]):
    """What a source returned.

    ``note`` is shown on the source when something was left out. ``complete`` means the list
    is everything the employer has open, so a job missing from it was taken down."""

    note: str = ""
    complete: bool = False
    skipped: int = 0


def _in_range(value: float | None, limit: float) -> bool:
    return value is not None and math.isfinite(value) and abs(value) <= limit


def _currency(value: str) -> str:
    text = (value or "USD").strip().upper()
    text = _CURRENCY.get(text, text)[:3]
    return text if len(text) == 3 and text.isascii() and text.isalpha() else "USD"


def storable(value: str) -> str:
    return _UNSTORABLE.sub("", value)


def clip(value: str | None, limit: int) -> str:
    text = re.sub(r"\s+", " ", storable(value or "")).strip()
    return text[:limit].rstrip()


class _TextExtractor(HTMLParser):
    _BLOCK: ClassVar[frozenset[str]] = frozenset(
        {"p", "div", "br", "li", "ul", "ol", "h1", "h2", "h3", "h4", "h5", "h6", "tr", "section"}
    )
    _SKIP: ClassVar[frozenset[str]] = frozenset(
        {"script", "style", "noscript", "template", "svg", "head", "iframe"}
    )

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.parts: list[str] = []
        self._skip = 0

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag == "body":
            self._skip = 0  # a <head> that was never closed
        elif tag in self._SKIP:
            self._skip += 1
        elif tag == "li":
            self.parts.append("\n• ")
        elif tag in self._BLOCK:
            self.parts.append("\n")

    def handle_endtag(self, tag: str) -> None:
        if tag in self._SKIP and self._skip:
            self._skip -= 1
        elif tag in self._BLOCK:
            self.parts.append("\n")

    def handle_data(self, data: str) -> None:
        if not self._skip:
            self.parts.append(data)


def html_to_text(markup: str) -> str:
    """Plain text from HTML. Handles HTML that arrives entity-escaped (Greenhouse does this)."""
    if "&lt;" in markup and "<" not in markup:
        markup = html.unescape(markup)
    parser = _TextExtractor()
    parser.feed(storable(markup))
    parser.close()
    text = "".join(parser.parts).replace("\xa0", " ")
    text = re.sub(r"[ \t]+", " ", text)
    text = re.sub(r" *\n *", "\n", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()[:MAX_DESCRIPTION]


_ACCENTS = re.compile("[\u0300-\u036f]")
# A letter or digit in any script, or a mark that belongs to one (Hebrew, Arabic, Hindi, Thai).
_CHAR = r"(?:[^\W_]|[\u0483-\u0489\u0591-\u05c7\u0610-\u065f\u0900-\u0dff\u0e00-\u0e7f])"
_WORD = re.compile(
    # ".net", a plain number ("5+ years" is about 5), or a word that may end in "++", "#" or
    # "+" (C++, C#, Security+).
    rf"(?<![^\W_])\.{_CHAR}+|\d+(?!{_CHAR})|{_CHAR}+(?:\+\+|\#|\+(?!{_CHAR}))?"
)


def fold(value: str) -> str:
    """Lowercase without Latin accents. Other scripts are kept as they are."""
    text = _ACCENTS.sub("", unicodedata.normalize("NFKD", value.casefold()))
    return unicodedata.normalize("NFKC", text)


def words(value: str) -> str:
    """The words of a text, separated by single spaces, for whole-word matching. Keeps what
    tells names apart: C, C++ and C# are different words."""
    return " ".join(_WORD.findall(fold(value)))


_COMPANY_SUFFIX = re.compile(r"\b(inc|llc|ltd|corp|corporation|co|company|plc|gmbh)\b")
_REMOTE_LOC = re.compile(r"\b(remote|anywhere|work from home|wfh)\b")
_US_NAMES = {"us", "usa", "u s", "u s a", "united states", "united states of america"}
US_STATES = {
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
_STATE_CODES = frozenset(US_STATES.values())


def company_key(name: str) -> str:
    """A company name without case, punctuation, and endings like Inc or LLC."""
    full = words(name)
    return " ".join(_COMPANY_SUFFIX.sub(" ", full).split()) or full


def split_places(location: str) -> list[str]:
    """ "Tacoma, WA; Seattle, WA" -> each place."""
    text = re.sub(r"\([^)]*\)", " ", location)
    return [p.strip() for p in re.split(r"[;|\n]| / | or ", text) if p.strip()]


def place_of(location: str) -> tuple[str, str]:
    """(city, US state) of the first place in a location: "Tacoma, WA 98402" -> ("tacoma",
    "wa"). The state is "" when none is given. A remote job gives ("remote", region)."""
    text = fold(location)
    if _REMOTE_LOC.search(text):
        rest = re.sub(r"\b(in|the|only|within|based|fully|100)\b", " ", _REMOTE_LOC.sub(" ", text))
        region = words(rest)
        return "remote", "us" if region in _US_NAMES else region
    text = re.sub(r"\([^)]*\)", " ", text)
    text = re.split(r"[;|\n]| / | or ", text)[0]
    text = re.sub(r"^\s*(?:usa|us|united states)\s*-+\s*", "", text)
    region = ""
    m = re.match(r"\s*([a-z]{2})\s*-\s*(?=\S)", text)  # "WA-Seattle"
    if m and m.group(1) in _STATE_CODES:
        region, text = m.group(1), text[m.end() :]
    first, *others = text.split(",")
    city = words(first)
    for other in others:
        name = re.sub(r"\s*\b\d{5}(?: \d{4})?$", "", words(other)).replace("d c", "dc")
        if name in _STATE_CODES or name in US_STATES:
            region = US_STATES.get(name, name)
            break
    before, _, last = city.rpartition(" ")
    if not others and before and last in _STATE_CODES:
        city, region = before, region or last
    city = re.sub(r"^(?:greater|downtown|metro|hybrid|onsite|on site) (?=\S)", "", city)
    city = re.sub(r"(?<=\S) (?:metropolitan area|metro area|area|metro)$", "", city)
    city = re.sub(r"^st (?=\S)", "saint ", city)
    return "new york" if city == "new york city" else city, region


def _hash(*parts: str) -> str:
    return hashlib.sha256("|".join(parts).encode("utf-8", "replace")).hexdigest()[:40]


def fingerprint(company: str, title: str, location: str) -> str:
    """Same job from different sources -> same fingerprint (case, punctuation, suffixes and
    the state ignored). Migration 0015 has a frozen copy: a change here needs a new one."""
    return _hash("v2", company_key(company), words(title), place_of(location)[0])


def variant(base: str, tag: str) -> str:
    """The fingerprint of a job that looks like another one but isn't it (the same city name
    in another state, or two openings with the same title)."""
    return _hash(base, tag)


# --- what the text says --------------------------------------------------------------------

_NEGATED_BEFORE = re.compile(r"\b(?:no|not|non|without|never|\w+n't)\b[^.,;:!?\n]{0,30}$")
_NEGATED_AFTER = re.compile(
    r"^(?:[^.,;:!?\n]{0,25}?\b(?:not|isn't|aren't)\s+(?:be )?(?:currently )?"
    r"(?:required|needed|necessary|available|offered|possible|eligible|an option|considered|"
    r"supported|allowed)\b"
    r"|[^.,;:!?\n]{0,12}[:?=]\s*(?:no|none|not|n/a|false|other)\b)"
)
_SOFT_AFTER = re.compile(
    r"^[^.,;:!?\n]{0,40}\b(?:preferred|a plus|desired|desirable|nice to have|a bonus|beneficial)\b"
)
_SOFT_BEFORE = re.compile(
    r"\b(?:preferred|preferably|nice to have|bonus|desired|ideally)\b[^.,;!?\n]{0,30}$"
)


def _says(text: str, pattern: str, *, required: bool = False) -> bool:
    """Whether ``text`` says ``pattern`` applies: "no weekend work" and "remote work is not
    available" don't count. With ``required``, neither does "secret clearance preferred"."""
    for m in re.finditer(pattern, text):
        before, after = text[max(0, m.start() - 60) : m.start()], text[m.end() : m.end() + 60]
        if _NEGATED_BEFORE.search(before) or _NEGATED_AFTER.search(after):
            continue
        if required and (_SOFT_AFTER.search(after) or _SOFT_BEFORE.search(before)):
            continue
        return True
    return False


# "Hybrid cloud" and "remote desktop" are about technology, not about where you work.
_HYBRID = (
    r"\bhybrid\b(?![- ]?(?:cloud|multi|infrastructure|environments?|it\b|networks?|architectures?|"
    r"identity|azure|aws|data|solutions?|deployments?|active|exchange|apps?\b|applications?|"
    r"mobile|vehicles?|electric|integrations?|search|join|systems?|platforms?|workloads?|"
    r"storage|server|computing|threat|warfare|bikes?))"
    r"(?!\s*(?:,|/|&|and|or)\s*(?:multi[- ]?)?(?:public |private )?cloud)"
)
_REMOTE_PHRASES = (
    r"\b(?:fully remote|100% remote|remote[- ]first|work from home|"
    r"remote (?:position|role|job|opportunity|eligible|ok))\b"
)
_REMOTE_LABEL = (
    r"(?:^|[\n,(|/:.-]) ?remote\b(?! ?(?:access|desktops?|support|offices?|sites?|sens(?:ing|ors?)|"
    r"monitoring|locations?|control|hands|servers?|users?|teams?|systems?|management|"
    r"connect\w*|employees|devices?|clients?|patient|code|procedure|network|assistance|"
    r"troubleshooting|areas?|communities|sales))"
)
_ONSITE = (
    r"\b(?:on[- ]?site|in[- ]office|in person)\b(?! (?:gym|caf|parking|day ?care|child ?care|"
    r"fitness|clinic|interview|meals?|amenities|training|health))"
)


def detect_work_mode(text: str) -> str | None:
    t = _plain_quotes(text)
    if _says(t, _HYBRID):
        return "hybrid"
    if _says(t, _REMOTE_PHRASES) or _says(t, _REMOTE_LABEL):
        return "remote"
    if _says(t, _ONSITE):
        return "onsite"
    return None


def _plain_quotes(text: str) -> str:
    return text.lower().replace("\N{RIGHT SINGLE QUOTATION MARK}", "'")


_SHIFT_PATTERNS: dict[str, str] = {
    "early": (
        r"\b(early (morning |day )?shift|starts? at [4-6](:\d\d)? ?a\.?m"
        rf"|[4-6](:\d\d)? ?a\.?m\.? ?{_DASH} ?\d)"
    ),
    "day": rf"\b(day shift|first shift|1st shift|business hours|9 ?(am)? ?{_DASH} ?5\b)",
    "evening": r"\b(evening shift|swing shift|second shift|2nd shift)\b",
    "night": r"\b(night shift|overnight|graveyard|third shift|3rd shift)\b",
    "weekend": r"\b(weekend shift|weekends required|work(ing)? weekends|saturday and sunday)\b",
    "rotating": r"\b(rotating shifts?|shift rotation|rotating schedule|24x7 rotation)\b",
    "on_call": r"\b(on[- ]call)\b",
}


def detect_shifts(text: str) -> list[str]:
    t = _plain_quotes(text)
    return [name for name, pattern in _SHIFT_PATTERNS.items() if _says(t, pattern)]


_CLEARANCE_PATTERNS: list[tuple[str, str]] = [
    ("top_secret", r"\b(top secret|ts/sci|ts sci|ts-sci|tssci)\b"),
    (
        "secret",
        r"\b((?<!top )secret (?:security )?clearance|active secret|dod secret"
        r"|clearance(?: level)?\s*[:=-]\s*secret)\b",
    ),
    ("public_trust", r"\b(public trust)\b"),
    (
        "secret",
        r"\b(security clearance|(?<!medical )(?<!background )(?<!abuse )clearance (is )?required"
        r"|(?:able|ability) to (?:obtain|get)(?: and maintain)? (?:an? )?"
        r"(?:\w+ ){0,2}clearance)\b",
    ),
]


def detect_clearance(text: str) -> str | None:
    """The clearance a posting requires. One that's only preferred doesn't count."""
    t = _plain_quotes(text)
    for level, pattern in _CLEARANCE_PATTERNS:
        if _says(t, pattern, required=True):
            return level
    return None


def clearance_rank(level: str | None) -> int:
    return 0 if level is None or level == "none" else CLEARANCE_LEVELS.index(level) + 1


# --- pay -------------------------------------------------------------------------------------

MAX_PAY_CENTS = 100_000_000_000
# Everything that isn't hourly is turned into a yearly figure.
_PER_YEAR = {"day": 260, "week": 52, "biweek": 26, "semimonth": 24, "month": 12, "year": 1}


def pay_unit(text: str) -> str | None:
    """hour, day, week, biweek, semimonth, month or year from a source's own wording
    ("per-hour-wage", "1 YEAR", "Biweekly"). None when it says something else."""
    t = text.lower()
    if re.search(r"semi[- ]?month|bi[- ]?month|twice (?:a|per) month", t):
        return "semimonth"
    if re.search(r"bi[- ]?week|every (?:two|2|other) weeks?", t):
        return "biweek"
    if re.search(r"hour|\bhrs?\b", t):
        return "hour"
    if re.search(r"\bda(?:y|ily)\b|per[-_ ]?day|per[-_ ]?diem", t):
        return "day"
    if re.search(r"week|\bwk\b", t):
        return "week"
    if re.search(r"month|\bmo\b", t):
        return "month"
    if re.search(r"year|annual|annum|\byr\b", t):
        return "year"
    return None


def to_period(
    lo: int | None, hi: int | None, unit: str | None
) -> tuple[int | None, int | None, str | None]:
    """Pay for ``unit`` as hourly or yearly pay. An unknown unit gives no pay: a guess would
    be wrong by a factor of 12 or 52."""
    if unit is None or (lo is None and hi is None):
        return None, None, None
    if unit == "hour":
        return lo, hi, "hour"
    n = _PER_YEAR[unit]
    return lo * n if lo is not None else None, hi * n if hi is not None else None, "year"


def cents_of(value: object) -> int | None:
    """Cents from a source's own amount: 85000, "85,000.00", "$41.50". None when it isn't a
    usable positive number."""
    if value is None or isinstance(value, bool):
        return None
    try:
        number = float(str(value).strip().lstrip("$").replace(",", "")[:40])
    except ValueError:
        return None
    return round(number * 100) if 0 < number <= MAX_PAY_CENTS / 100 else None


_AMOUNT = (
    r"(\d{1,3}(?:,\d{3}){1,3}|\d{1,9})(?:\.(\d{1,2}))?(?![\d,]*\d)"
    r"(?:\s?(k|mm?|million|bn?|billion)\b)?(?:\s?usd\b)?"
)
_UNIT_WORD = (
    r"(?:\s{0,3}(?:(?:per|/|an|a|each|every)\s{0,3}(hour|hr|day|week|wk|month|mo|year|yr|annum)\b"
    r"|[(,]?\s{0,3}(hourly|daily|biweekly|bi-weekly|weekly|semi-monthly|semimonthly|monthly|"
    r"annually|yearly|per annum)\b))"
)
_PAY_RANGE = re.compile(
    rf"\$\s?{_AMOUNT}{_UNIT_WORD}?\s{{0,3}}{_DASH}\s{{0,3}}\$?\s?{_AMOUNT}{_UNIT_WORD}?", re.I
)
_PAY_SINGLE = re.compile(rf"\$\s?{_AMOUNT}{_UNIT_WORD}?", re.I)
_UNIT_BEFORE = re.compile(
    r"\b(hourly|daily|biweekly|bi-weekly|weekly|semi-monthly|monthly|annual|annually|yearly)\b"
    r"(?:\s+(?!bonus)[\w/&]+){0,4}\s*(?:[:=-]|is|of|from|between)?\s*$",
    re.I,
)
# Dollar amounts in a posting that aren't the pay.
_NOT_PAY = (
    r"(?:bonus(?:es)?|stipend|allowance|reimbursement|referral|relocation|funding|revenue|"
    r"valuation|assets|budgets?|portfolio|tuition|sales|savings|grants?|contributions?|"
    r"deductible|coverage|insurance|housing|parking|phone|gym|investment)"
)
_NOT_PAY_BEFORE = re.compile(
    rf"\b(?:{_NOT_PAY}|sign[- ]?on|signing|raised|raising|worth|valued at|manag(?:e|es|ing))\b"
    r"(?:\s+(?:of|up|to|is|from|between|over|about|a|an|at))*\s*:?\s*$",
    re.I,
)
_NOT_PAY_AFTER = re.compile(
    r"^\s*(?:in\s+)?(?:(?:annual|monthly|one-time|signing|sign-on|performance|retention|hiring|"
    rf"new hire|employee|health|total|wellness)\s+){{0,2}}{_NOT_PAY}\b",
    re.I,
)


def _cents(whole: str, frac: str | None, scale: str | None) -> int:
    value = int(whole.replace(",", "")) * 100 + int((frac or "0").ljust(2, "0"))
    return value * 1000 if scale else value


def guess_period(cents: int) -> str | None:
    """Hourly or yearly, going by the size. None for amounts that could be either (or a
    monthly figure): $300 to $10,000."""
    return "hour" if cents < 300_00 else "year" if cents >= 10_000_00 else None


def _plausible(lo: int, hi: int, period: str) -> bool:
    least, most = (5_00, 1_000_00) if period == "hour" else (8_000_00, 5_000_000_00)
    return least <= lo <= hi <= most


def parse_pay(text: str) -> tuple[int, int, str] | None:
    """Find pay like "$50 - $65 per hour", "$110,000 - $130,000" or "$5,200 a month"."""

    def unit_of(m: re.Match[str], *groups: str | None) -> str | None:
        said = next((g for g in reversed(groups) if g), None)
        if said is None:
            line_start = text.rfind("\n", 0, m.start()) + 1
            before = _UNIT_BEFORE.search(text[max(line_start, m.start() - 80) : m.start()])
            said = before.group(1) if before else None
        return pay_unit(said) if said else None

    def is_pay(m: re.Match[str]) -> bool:
        line_start = text.rfind("\n", 0, m.start()) + 1
        return not (
            _NOT_PAY_BEFORE.search(text[max(line_start, m.start() - 60) : m.start()])
            or _NOT_PAY_AFTER.search(text[m.end() : m.end() + 60])
        )

    for m in _PAY_RANGE.finditer(text):
        w1, f1, s1, u1, v1, w2, f2, s2, u2, v2 = m.groups()
        if any(s and s.lower() != "k" for s in (s1, s2)) or not is_pay(m):
            continue
        # "$85-105k" means both are thousands.
        lo, hi = _cents(w1, f1, s1), _cents(w2, f2, s2)
        if s2 and not s1 and lo < 1_000_00:
            lo *= 1000
        unit = unit_of(m, u1, v1, u2, v2)
        low, high, period = to_period(lo, hi, unit or guess_period(hi))
        if low is not None and high is not None and period and _plausible(low, high, period):
            return low, high, period
    for m in _PAY_SINGLE.finditer(text):
        w1, f1, s1, u1, v1 = m.groups()
        if (s1 and s1.lower() != "k") or not is_pay(m):
            continue
        low, _, period = to_period(_cents(w1, f1, s1), None, unit_of(m, u1, v1))
        if low is not None and period and _plausible(low, low, period):
            return low, low, period
    return None


def hourly_cents(cents: int, period: str | None) -> int:
    return cents if period == "hour" else round(cents / 2080)


def parse_datetime(value: object) -> datetime | None:
    """A date from a source, or None when there isn't a usable one. Never raises."""
    if value is None or value == "" or isinstance(value, bool):
        return None
    text = str(value).strip()[:100]
    try:
        if isinstance(value, int | float) or re.fullmatch(r"\d{10}(?:\d{3})?", text):
            seconds = float(text)
            # Lever sends milliseconds since the epoch.
            parsed = datetime.fromtimestamp(
                seconds / 1000 if seconds > 10_000_000_000 else seconds, tz=UTC
            )
        else:
            try:
                parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
            except ValueError:
                parsed = parsedate_to_datetime(text)
    except (TypeError, ValueError, IndexError, OverflowError, OSError):
        return None
    if not _MIN_YEAR <= parsed.year <= _MAX_YEAR:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=UTC)
