# SPDX-License-Identifier: Apache-2.0
"""The fact check: does a bullet or paragraph say more than the verified facts it cites?

It reads wording with plain rules, no model. For text that cites facts:

* every fact must exist, be usable, and (for a bullet under a role or project) belong to
  that role or project;
* every number must be in the cited facts with the same unit and scale ("$5M" is not
  "5 members"), including numbers written as words;
* every named tool, employer, credential, job title, and leadership or impact claim must be
  in the cited facts (or in the role they belong to);
* the text has to be about the same thing as the facts.

Text that cites nothing may not say anything about the job seeker's work, skills,
credentials, employers, or years at all. The user's own verified wording always passes.

The rules lean towards asking: a false alarm costs the user one click, a missed claim ends
up in front of an employer. They can't understand meaning, so they catch what is added, not
every way a true fact can be twisted.
"""

from __future__ import annotations

import re
from collections.abc import Iterable
from dataclasses import dataclass, field
from decimal import Decimal
from typing import Any

from careerline.ai.facts import Fact

LINKED, FLAGGED, APPROVED = "linked", "flagged", "approved"

NOT_LINKED = "Not linked to any verified fact."


@dataclass(frozen=True)
class About:
    """The job a document is written for. Its own words are not claims about the user."""

    title: str = ""
    company: str = ""
    description: str = ""

    @property
    def text(self) -> str:
        return f"{self.title}. {self.company}. {self.description}"


# --- words -----------------------------------------------------------------------------------


def _words(text: str) -> frozenset[str]:
    return frozenset(text.split())


_WORD = re.compile(r"\.NET\b|(?<!\w)[^\W\d_](?:\w|[.&'\u2019](?=\w))*[+#]*")
_STOP = _words(
    """a an and are as at be been being but by did do does doing for from had has have having he
    her his how i i'm i've if in into is it its me more most my no not of off on onto or other our
    out over own she so some such than that the their them then there these they this those through
    to too under until up us very via was we were what when where which while who whom why will
    with within without would you your about above across after again all also any around because
    before below between both can could during each every few further here just may might much must
    nor now only per plus same should since still toward towards using used use uses new role work
    worked works working help helped helping well including include includes"""
)
_IRREGULAR = {
    "led": "lead",
    "ran": "run",
    "built": "build",
    "wrote": "write",
    "written": "write",
    "taught": "teach",
    "grew": "grow",
    "grown": "grow",
    "drove": "drive",
    "oversaw": "oversee",
    "sold": "sell",
    "kept": "keep",
    "made": "make",
    "held": "hold",
    "won": "win",
    "took": "take",
    "gave": "give",
    "chose": "choose",
    "spoke": "speak",
}


def _bare(word: str) -> str:
    """Lower case, without a possessive ending."""
    return re.sub(r"['\u2019]s?$", "", word.casefold())


def _singular(word: str) -> str:
    return word[:-1] if len(word) > 3 and word.endswith("s") and not word.endswith("ss") else word


def _key(word: str) -> str:
    """A rough stem, so "automates", "automated", and "automation" are the same word."""
    w = _singular(_bare(word))
    return _IRREGULAR.get(w, w)[:5]


def _keys(text: str) -> set[str]:
    return {_key(w) for w in _WORD.findall(text) if _bare(w) not in _STOP and len(_bare(w)) > 1}


def _forms(text: str) -> set[str]:
    """Every word of a source as it could be written: whole, singular, and in parts."""
    out: set[str] = set()
    for word in _WORD.findall(text):
        w = _bare(word)
        out |= {w, _singular(w), w.replace(".", "")}
        out |= {p for p in re.split(r"[.&]", w) if p}
    return out


# --- numbers ---------------------------------------------------------------------------------

_SMALL_WORDS = (
    "two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen "
    "sixteen seventeen eighteen nineteen"
)
_ONES = {word: n for n, word in enumerate(_SMALL_WORDS.split(), start=2)}
_TEN_WORDS = "twenty thirty forty fifty sixty seventy eighty ninety"
_TENS = {word: n * 10 for n, word in enumerate(_TEN_WORDS.split(), start=2)}
_SCALES = {
    "k": 10**3,
    "thousand": 10**3,
    "m": 10**6,
    "mm": 10**6,
    "mn": 10**6,
    "million": 10**6,
    "b": 10**9,
    "bn": 10**9,
    "billion": 10**9,
    "hundred": 100,
    "dozen": 12,
}
_TAIL = (
    r"(?:(?P<pct>\s?%|[\s-]?percent(?:age points?)?\b)"
    r"|(?P<times>x\b|[\s-]?times (?=(?:faster|more|less|fewer|as|the)\b)|[\s-]?fold\b))?"
)
_DIGITS = re.compile(
    r"(?:(?P<cur>[$\u20ac\u00a3])\s?|(?<![\w.,$\u20ac\u00a3]))"
    r"(?P<num>\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)\+?"
    r"(?P<scale>(?:[kK]|[mM][mMnN]?|[bB][nN]?)(?!\w)|[\s-]?(?:hundred|thousand|million|billion)\b)?"
    r"\+?" + _TAIL
)
_SPELLED = re.compile(
    r"\b(?:(?P<tens>" + "|".join(_TENS) + r")(?:[\s-](?P<unit>" + "|".join(list(_ONES)[:8]) + r"))?"
    r"|(?P<ones>" + "|".join(_ONES) + r")"
    r"|(?P<a>an?)(?=\s(?:hundred|thousand|million|billion|dozen)\b))"
    r"(?P<scale>[\s-](?:hundred|thousand|million|billion|dozen)\b)?(?![\w])" + _TAIL,
    re.I,
)
_MANY = re.compile(r"\b(dozens|hundreds|thousands|millions|billions)\b", re.I)
_MULTIPLIER = re.compile(
    r"\b(doubled|doubling|tripled|tripling|quadrupled|quadrupling|halved|halving)\b"
    r"|\b(?:in|by) (half)\b",
    re.I,
)
_TIME = {
    "year": "year",
    "yr": "year",
    "month": "month",
    "week": "week",
    "day": "day",
    "hour": "hour",
    "hr": "hour",
    "minute": "minute",
    "min": "minute",
    "second": "second",
}
_PEOPLE = _words(
    """team member people person engineer analyst developer employee staff report technician
    colleague associate agent specialist intern volunteer student teammate headcount fte crew
    direct designer manager contractor nurse representative"""
)


@dataclass(frozen=True)
class Quantity:
    shown: str
    value: Decimal
    unit: str  # plain, percent, money, times, or many ("hundreds")
    after: tuple[str, ...] = ()
    before: str = ""

    @property
    def is_year(self) -> bool:
        return (
            self.unit == "plain"
            and 1900 <= self.value <= 2099
            and "," not in self.shown
            and self.value == self.value.to_integral_value()
        )

    @property
    def time(self) -> str:
        return _TIME.get(self.after[0], "") if self.after else ""

    @property
    def people(self) -> bool:
        return self.before in _PEOPLE or any(w in _PEOPLE for w in self.after)


def _near(text: str, start: int, end: int) -> tuple[tuple[str, ...], str]:
    """The meaningful words right after a number, and the one right before it."""
    tail = re.split(r"[.,;:()\[\]!?\n]", text[end : end + 60], maxsplit=1)[0]
    after = [_singular(_bare(w)) for w in _WORD.findall(tail) if _bare(w) not in _STOP][:3]
    head = re.split(r"[.,;:()\[\]!?\n]", text[max(0, start - 40) : start])[-1]
    before = [_singular(_bare(w)) for w in _WORD.findall(head) if _bare(w) not in _STOP]
    return tuple(after), before[-1] if before else ""


def quantities(text: str) -> list[Quantity]:
    out: list[Quantity] = []

    def add(m: re.Match[str], value: Decimal, unit: str = "plain") -> None:
        after, before = _near(text, m.start(), m.end())
        if unit == "plain":
            if m.group("pct"):
                unit = "percent"
            elif m.group("times"):
                unit = "times"
            elif m.groupdict().get("cur") or (after and after[0] in ("dollar", "usd", "euro")):
                unit = "money"
        out.append(Quantity(m.group(0).strip(), value, unit, after, before))

    for m in _DIGITS.finditer(text):
        scale = (m.group("scale") or "").strip(" -").lower()
        add(m, Decimal(m.group("num").replace(",", "")) * _SCALES.get(scale, 1))
    for m in _SPELLED.finditer(text):
        base = (
            _TENS[m.group("tens").lower()] + _ONES.get((m.group("unit") or "").lower(), 0)
            if m.group("tens")
            else _ONES[m.group("ones").lower()]
            if m.group("ones")
            else 1
        )
        scale = (m.group("scale") or "").strip(" -").lower()
        add(m, Decimal(base * _SCALES.get(scale, 1)))
    for m in _MANY.finditer(text):
        word = m.group(1).lower()
        out.append(Quantity(m.group(0), Decimal(_SCALES[word[:-1]]), "many"))
    for m in _MULTIPLIER.finditer(text):
        word = (m.group(1) or "half").lower()
        if word.startswith("hal"):
            out.append(Quantity(m.group(0), Decimal(50), "percent"))
        else:
            times = {"d": 2, "t": 3, "q": 4}[word[0]]
            out.append(Quantity(m.group(0), Decimal(times), "times"))
    return out


def _same_quantity(claim: Quantity, source: Quantity) -> bool:
    if claim.unit == "many":
        if source.unit == "many":
            return source.value >= claim.value
        return source.unit == "plain" and not source.is_year and source.value >= 2 * claim.value
    units = {claim.unit, source.unit}
    if units == {"times", "percent"}:  # "doubled" is "by 100%"
        times, percent = (claim, source) if claim.unit == "times" else (source, claim)
        return (times.value - 1) * 100 == percent.value
    if claim.unit != source.unit or claim.value != source.value:
        return False
    if claim.unit != "plain" or (claim.is_year and source.is_year):
        return True
    if not claim.after or not source.after:
        # "a team of 5." has no word after it; the one before still says what it counts.
        return not (claim.time or source.time) or claim.before == source.before
    if claim.time or source.time:
        return claim.time == source.time
    if claim.people and source.people:
        return True
    left = {_key(w) for w in (*claim.after, claim.before) if w}
    return bool(left & {_key(w) for w in (*source.after, source.before) if w})


# --- names, credentials, titles, leadership ---------------------------------------------------

_NOT_NAMES = _words(
    """i a am pm us usa uk eu ok it hr id tv pc january february march april may june july august
    september october november december jan feb mar apr jun jul aug sep sept oct nov dec monday
    tuesday wednesday thursday friday saturday sunday mr ms mrs dr dear sincerely hello hi thank
    thanks"""
)
# Tools people also write in lower case (without the ones that are everyday words, like
# "excel"). Anything capitalized is caught by its shape.
_TOOLS = _words(
    """airflow ansible aws azure bash c++ c# cassandra confluence crowdstrike css databricks django
    docker elasticsearch figma firewall flask gcp git github gitlab golang grafana graphql
    hadoop html hubspot java javascript jenkins jira kafka kotlin kubernetes k8s linux matlab
    mongodb mysql nessus netsuite nginx nmap node.js numpy okta pandas perl photoshop php
    postgres postgresql powershell prometheus puppet python pytorch qualys quickbooks redis
    ruby salesforce sap scala selenium sentinel servicenow snowflake splunk sql
    tableau tensorflow terraform tomcat typescript unix vmware wireshark 
    zendesk"""
)
_TITLES = _words(
    """accountant administrator analyst architect attorney auditor captain ceo cfo chief cio ciso
    clerk consultant coordinator coo cto designer developer director engineer executive founder
    cofounder intern investigator lawyer librarian manager mechanic nurse officer owner paralegal
    pharmacist physician president principal professor programmer recruiter researcher scientist
    senior sergeant specialist strategist supervisor teacher technician therapist vp"""
)
_TITLE_RE = r"(?:" + "|".join(sorted(_TITLES)) + r"|team lead|tech lead|head of)"

_DEGREE_SOURCE = (
    r"degree|diploma|bachelor|master|associate|doctor|ph\.?\s?d|\bmba\b|\bged\b|graduat"
    r"|\b[abm]\.?\s?(?:a|s|sc|eng|f\.?a)\b"
)
# (what a claim looks like, what the cited facts must contain for it to stand)
_SENSITIVE: tuple[tuple[re.Pattern[str], re.Pattern[str]], ...] = tuple(
    (re.compile(claim, re.I), re.compile(source, re.I))
    for claim, source in (
        (r"\bcertifi(?:ed|cations?|cates?)\b", r"certif"),
        (r"\blicen[sc](?:ed|ure|es?)\b", r"licen[sc]"),
        (r"\b(?:security )?clearance\b", r"clearance"),
        (r"\bbachelor(?:['\u2019]?s)?\b|\bb\.\s?[as]\.", r"bachelor|\bb\.?\s?(?:a|s|sc|eng)\b"),
        (
            r"\bmaster(?:['\u2019]s|s\b| of\b| degree)|\bmba\b",
            r"master|\bm\.?\s?(?:a|s|sc|eng|ba)\b",
        ),
        (r"\bph\.?\s?d\b|\bdoctora(?:te|l)\b", r"ph\.?\s?d|doctor"),
        (r"(?<!high )(?<!some )\bdegrees?\b(?! of)|\bdiplomas?\b|\bgraduated?\b", _DEGREE_SOURCE),
        (r"\baccredited\b|\bchartered\b", r"accredit|charter"),
        (
            r"\b(?:led|headed|directed|oversaw|oversees?|overseeing|supervis(?:ed?|es|ing)"
            r"|spearhead\w*)\b|(?<!-)\bleading (?:an?|the|our|teams?|\d+)\b"
            r"|\b(?:team|tech|technical|shift|project|squad) lead\b"
            r"|\blead (?:engineer|analyst|developer|designer|architect|consultant)\b",
            r"\b(?:led|lead\w*|head(?:ed|s)?|direct(?:ed|ing|or|s)|overs\w+|supervis\w+"
            r"|spearhead\w*|manag\w+|ran|run\w*|own(?:ed|er|s)|coordinat\w+|chief|principal"
            r"|captain|chair\w*|founder|founded|president)\b",
        ),
        (r"\b(?:mentor|coach)(?:ed|ing|s)?\b", r"mentor|coach|train|teach|taught|guid|onboard"),
        (r"\b(?:co-?)?founded\b", r"found"),
        (r"\barchitected\b", r"architect|design|buil[dt]|creat|develop|engineer"),
        (
            r"\b(?:manag(?:ed?|es|ing)|ran|run|running|hired|hiring|grew)\b[^.;]{0,40}"
            r"\b(?:teams?|staff|departments?|divisions?|engineers|analysts|employees|people"
            r"|direct reports)\b",
            r"\b(?:teams?|staff|departments?|divisions?|engineers|analysts|employees|people|crew"
            r"|members|reports|supervis\w+|hir(?:ed|ing)|manager|director|headcount)\b",
        ),
        (r"\bdepartments?\b", r"department|dept"),
        (r"\bdivisions?\b", r"division"),
        (r"\brevenues?\b", r"revenue|sales"),
        (r"\bprofits?(?:ab\w+)?\b", r"profit"),
        (r"\bbudgets?\b", r"budget"),
        (r"\baward(?:s|ed|-winning)?\b", r"award"),
        (r"\bpromot(?:ed|ions?)\b", r"promot"),
        (r"\bpatent(?:s|ed)?\b", r"patent"),
        (r"\bpublished\b", r"publish|publication|author"),
        (r"\b(?:entire|whole)\b", r"entire|whole|\ball\b|every"),
        (r"\b(?:solely|single-?handed(?:ly)?)\b", r"sole|single|alone|only"),
        (
            r"\b(?:company|enterprise|organi[sz]ation)[- ]wide\b|\bnationwide\b|\bnationally\b",
            r"wide|national|entire|whole|\ball\b",
        ),
        (r"\b(?:global(?:ly)?|worldwide|international(?:ly)?)\b", r"global|world|international"),
        (r"\bexpert (?:in|at|with|level)\b", r"expert"),
    )
)
_PROGRESS = re.compile(
    r"in progress|pursuing|expected|working (?:on|toward)|studying|candidate|completing"
    r"|preparing|expire|former|previous|training for|currently|enrolled|toward",
    re.I,
)


def _source_text(facts: Iterable[Fact]) -> str:
    """Everything the facts say, including fields their one-line text leaves out."""

    def values(node: Any) -> Iterable[str]:
        if isinstance(node, dict):
            # Metrics read as one phrase, so the number keeps its unit.
            if "value" in node:
                yield " ".join(str(node[k]) for k in ("value", "unit", "context") if node.get(k))
            else:
                for v in node.values():
                    yield from values(v)
        elif isinstance(node, str):
            yield node

    parts: list[str] = []
    for f in facts:
        parts.append(f.text)
        parts += values(f.data)
    return ". \n".join(parts)


def _ancestors(facts: Iterable[Fact], known: dict[str, Fact]) -> list[Fact]:
    out: dict[str, Fact] = {}
    for f in facts:
        parent = f.parent_id
        for _ in range(4):
            if parent is None or parent not in known or parent in out:
                break
            out[parent] = known[parent]
            parent = known[parent].parent_id
    return list(out.values())


def _names(text: str) -> Iterable[tuple[str, bool]]:
    """Named things in a text, with whether each is surely one (a tool or an acronym) or only
    looks like one (a capitalized word inside a sentence)."""
    for m in _WORD.finditer(text):
        word = re.sub(r"['\u2019]s$", "", m.group(0))
        if re.match(r"I['\u2019]", word):  # I'm, I've
            continue
        low = word.casefold()
        if low in _NOT_NAMES or _singular(low) in _NOT_NAMES:
            continue
        if low in _TOOLS or any(c.isupper() for c in word[1:]):
            yield word, True
        elif word[0].isupper():
            before = text[: m.start()].rstrip(" \"'(\u201c\u2018")
            starts = not before or before[-1] in ".!?:;\n\u2022"
            if not starts and not (text[m.start() - 1 : m.start()] in "-/" and m.start()):
                yield word, False


def _has(word: str, forms: set[str]) -> bool:
    w = _bare(word)
    return bool({w, _singular(w), w.replace(".", "")} & forms)


def _without_job(text: str, about: About | None) -> str:
    """Drop "the Security Engineer role at Litware": naming the job isn't claiming it."""
    if about is None:
        return text
    if about.title.strip():
        title = re.escape(about.title.strip())
        text = re.sub(
            rf"\b(the|your|this|for|to)\s+(?:open\s+|vacant\s+)?{title}(?!\w)",
            r"\1 job",
            text,
            flags=re.I,
        )
        text = re.sub(
            rf"(?<!\w){title}\s+(role|position|job|opening|opportunity|vacancy)\b",
            r"\1",
            text,
            flags=re.I,
        )
    if about.company.strip():
        text = re.sub(
            rf"(?<!\w){re.escape(about.company.strip())}(?!\w)", "the company", text, flags=re.I
        )
    return text


# --- text that cites nothing -------------------------------------------------------------------

_FEELINGS = _words(
    """admired loved enjoyed wanted hoped followed noticed appreciated liked wished excited
    interested impressed inspired thrilled delighted pleased attached enclosed included decided
    applied intrigued motivated need indeed asked"""
)
_DID = _words(
    """built led ran wrote held won grew cut taught made drove took gave kept sold spent brought
    began oversaw set met lead manage build design develop run hold own maintain specialize
    specialise work write create deliver support know teach use bring handle code program oversee
    train operate administer automate analyze analyse secure deploy have hold possess earn excel"""
)
_I_VERB = re.compile(
    r"\bI(?:['\u2019]ve| have| had| can| could)?"
    r"((?:\s+(?:\w+ly|also|then|once|even|now|both))*)\s+([a-z]+)\b",
    re.I,
)
_I_AM = re.compile(r"\bI(?:['\u2019]m| am| was|['\u2019]ve been| have been)\b([^.;!?]{0,90})", re.I)
_NOT_ABOUT_WORK = re.compile(
    r"^\s*(?:(?:so|very|truly|really|also|now|most|\w+ly)\s+)*(?:writing|excited|applying"
    r"|interested|thrilled|eager|glad|happy|delighted|pleased|keen|reaching|looking|drawn"
    r"|impressed|inspired|grateful|available|sure|confident|hoping|intrigued|ready)\b",
    re.I,
)
_QUALIFIED = re.compile(
    r"^\s*(?:(?:currently|also|now|an?|the|\w+ly)\s+)*(?:certified|fluent|proficient|experienced"
    r"|skilled|experts?|responsible|trained|qualified|licensed|seasoned|employed|promoted"
    r"|working|managing|leading|building|running|studying|in charge)\b",
    re.I,
)
_MY_WORK = re.compile(
    r"\bmy\b[^.;!?]{0,60}\b(?:experiences?|background|career|expertise|skills?|skillset"
    r"|track record|years|work (?:at|on|with|as|in)|roles? (?:at|as|in)|time (?:at|as|with|in)"
    r"|degree|teams?|clients|projects?|training|portfolio|accomplishments?|achievements?"
    r"|results|knowledge|job (?:at|as))\b",
    re.I,
)
_EXPERIENCE = re.compile(
    r"(?<!your )(?<!their )\b(?:(?:years?|decades?) of|expertise|track record|proficien\w+"
    r"|fluent in|skilled (?:in|at)|seasoned|veteran|hands-on experience"
    r"|experience (?:in|with|as|at|building|leading|managing|running|designing))\b",
    re.I,
)
_STARTS_WITH_DEED = re.compile(r"^\W*(?:\w+ly\s+)?([a-z]+)\b", re.I)
_AS_A = re.compile(rf"\bas an?\b[^,.;]{{0,60}}\b{_TITLE_RE}\b", re.I)
_SELF = re.compile(r"\b(?:I|me|my|mine|myself)\b")


def _sentences(text: str) -> list[str]:
    return [s for s in re.split(r"(?<=[.!?;])\s+|\n+", text) if s.strip()]


def _is_claim(sentence: str, about: About | None, about_forms: set[str]) -> bool:
    """Does this sentence say something about the job seeker's work or qualifications?"""
    s = sentence
    if any(claim.search(s) for claim, _ in _SENSITIVE[:8]):  # credentials
        return True
    for m in _I_VERB.finditer(s):
        verb = m.group(2).lower()
        if verb in _DID or (verb.endswith("ed") and verb not in _FEELINGS):
            return True
    for m in _I_AM.finditer(s):
        rest = m.group(1)
        if _NOT_ABOUT_WORK.search(rest):
            continue
        if _QUALIFIED.search(rest) or re.search(rf"\b{_TITLE_RE}\b", rest, re.I):
            return True
    if _MY_WORK.search(s) or _EXPERIENCE.search(s) or _AS_A.search(s):
        return True
    first = _STARTS_WITH_DEED.match(s)
    if first:
        word = first.group(1).lower()
        if word in _IRREGULAR or (word.endswith("ed") and word not in _FEELINGS and len(word) > 4):
            return True
    if any(sure and not _has(name, about_forms) for name, sure in _names(s)):
        return True
    about_numbers = quantities(about.text) if about else []
    me = bool(_SELF.search(s))
    for q in quantities(s):
        personal = q.unit != "plain" or q.time == "year" or (me and (q.people or q.is_year))
        if personal and not any(_same_quantity(q, a) for a in about_numbers):
            return True
    return False


# --- the check --------------------------------------------------------------------------------


def fact_line(f: Fact) -> str:
    """A fact as a resume bullet: the user's own words, with its metric worked in naturally
    (``fact_text``'s "[metric: ...]" is for prompts, not for the page)."""
    if f.kind not in ("achievement", "responsibility"):
        return f.text
    text = str(f.data.get("text", "")).strip().rstrip(".")
    metric = f.data.get("metric")
    if isinstance(metric, dict) and metric.get("value"):
        value = str(metric["value"]).strip()
        if value and not re.search(rf"(?<![\d.,]){re.escape(value)}(?![\d]|[.,]\d)", text):
            detail = " ".join(
                str(x).strip() for x in (value, metric.get("unit"), metric.get("context")) if x
            )
            text = f"{text} ({detail})"
    return text or f.text


def _plain(text: str) -> str:
    return re.sub(r"\s+", " ", text).strip().rstrip(".").casefold()


def _own_wording(f: Fact) -> list[str]:
    options = {fact_line(f), f.text, str(f.data.get("text", ""))}
    return sorted((o.strip().rstrip(".") for o in options if len(o.strip()) > 3), key=len)[::-1]


@dataclass
class _Support:
    cited: str
    wider: str  # the cited facts plus the role or project they belong to
    forms: set[str] = field(default_factory=set)
    keys: set[str] = field(default_factory=set)
    cited_keys: set[str] = field(default_factory=set)


def _unsupported(
    text: str, cited: list[Fact], support: _Support, about: About | None, *, claim: bool = True
) -> str:
    """Why this text says more than its facts, or "" when it doesn't.

    ``claim=False`` is for sentences in a letter that aren't about the job seeker: those may
    also use names and numbers from the job posting."""
    job = quantities(about.text) if about and not claim else []
    have = [*quantities(support.cited), *job]
    years = {q.value for q in quantities(support.wider) if q.is_year}
    for q in quantities(text):
        if any(_same_quantity(q, s) for s in have) or (q.is_year and q.value in years):
            continue
        return f"Mentions {q.shown}, which isn't in the facts it cites."
    about_forms = _forms(about.text) if about else set()
    for name, sure in _names(text):
        if _has(name, support.forms) or (not (sure and claim) and _has(name, about_forms)):
            continue
        return f"Mentions {name}, which isn't in the facts it cites."
    if not claim:
        return ""
    for wording, source in _SENSITIVE:
        m = wording.search(text)
        if m and not source.search(support.wider):
            return f"Says \u201c{m.group(0)}\u201d, which the facts it cites don't back up."
    for word in _WORD.findall(text):
        w = _bare(word)
        if w in _TITLES and not _has(w, support.forms):
            return f"Says \u201c{word}\u201d, which the facts it cites don't back up."
    for f in cited:
        unfinished = {"in_progress": "still in progress", "expired": "expired"}.get(
            str(f.data.get("status", ""))
        )
        if f.kind in ("certification", "education") and unfinished and not _PROGRESS.search(text):
            name = f.data.get("name") or f.data.get("credential") or "A credential it cites"
            return f"{name} is {unfinished}, and this doesn't say so."
    return ""


def check(
    text: str,
    fact_ids: list[str],
    known: dict[str, Fact],
    *,
    allow_uncited: bool = False,
    scope: set[str] | None = None,
    about: About | None = None,
) -> tuple[str, str]:
    """Fact-check one bullet or paragraph. Returns (status, reason).

    ``allow_uncited`` is for cover letters, where a paragraph may cite nothing as long as it
    says nothing about the job seeker. ``scope`` limits which facts may be cited (the role or
    project a bullet sits under)."""
    if any(i not in known for i in fact_ids):
        return FLAGGED, "Cites something that isn't one of your verified facts."
    if scope is not None and any(i not in scope for i in fact_ids):
        return FLAGGED, "Cites a fact that belongs somewhere else on your resume."
    cited = [known[i] for i in fact_ids]
    stripped = _without_job(text, about)
    about_forms = _forms(about.text) if about else set()
    if not cited:
        if allow_uncited and not any(
            _is_claim(s, about, about_forms) for s in _sentences(stripped)
        ):
            return LINKED, ""
        return FLAGGED, NOT_LINKED

    # The user's own verified words are true by definition, wherever they appear.
    rest = re.sub(r"\s+", " ", stripped)
    if any(_plain(text) == _plain(own) for f in cited for own in _own_wording(f)):
        return LINKED, ""
    quoted = False
    for f in cited:
        for own in _own_wording(f):
            shorter = re.sub(re.escape(re.sub(r"\s+", " ", own)), " ", rest, flags=re.I)
            quoted = quoted or shorter != rest
            rest = shorter

    source = _source_text(cited)
    wider = source + ". \n" + _source_text(_ancestors(cited, known))
    support = _Support(source, wider, _forms(wider), _keys(wider), _keys(source))
    if allow_uncited:
        for s in _sentences(rest):
            claim = _is_claim(s, about, about_forms)
            if reason := _unsupported(s, cited, support, about, claim=claim):
                return FLAGGED, reason
            if claim and not quoted and not _overlaps(s, support.keys, source):
                return FLAGGED, "Says something the facts it cites don't cover."
        return LINKED, ""
    if reason := _unsupported(rest, cited, support, about):
        return FLAGGED, reason
    if quoted:
        return LINKED, ""
    said = _keys(rest)
    if said and not _overlaps(rest, support.cited_keys, source):
        return FLAGGED, "Doesn't match the facts it cites."
    if len(said) >= 6 and len(said & support.keys) / len(said) < 0.25:
        return FLAGGED, "Says more than the facts it cites."
    return LINKED, ""


def _overlaps(text: str, keys: set[str], source: str) -> bool:
    """Is the text about the same thing: a shared word, or a shared number?"""
    if _keys(text) & keys:
        return True
    have = quantities(source)
    return any(_same_quantity(q, s) for q in quantities(text) for s in have)
