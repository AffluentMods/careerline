# SPDX-License-Identifier: Apache-2.0
"""Jobs from job-alert emails (LinkedIn, Indeed, Glassdoor, ZipRecruiter, and others).

Job sites that forbid scraping still email you the jobs that match your saved searches.
This source reads those emails from a mailbox you choose, over IMAP with TLS, and turns
each job in them into a posting. It never visits the job sites themselves.

* The mailbox is opened read-only (``EXAMINE``): nothing is marked read, moved, or deleted.
* Only messages from the job sites' alert senders, from the last ``days`` days, are read.
* The IMAP server is checked like any outbound request: no private or local addresses
  unless the server allows them.
* Email HTML is untrusted: it's parsed with the standard library's tolerant parser, links
  are matched against each site's known job-link shapes, and tracking parameters are
  dropped from the links that are kept.
"""

from __future__ import annotations

import asyncio
import base64
import contextlib
import email
import email.policy
import email.utils
import imaplib
import ipaddress
import re
import socket
import ssl
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from email.message import EmailMessage
from html.parser import HTMLParser
from typing import Any
from urllib.parse import parse_qs, unquote, urlsplit

from pydantic import BaseModel, Field, field_validator

from careerline.discovery.normalize import (
    NormalizedPosting,
    Postings,
    clip,
    parse_datetime,
    parse_pay,
)
from careerline.net import SafeFetcher, is_public_address

MAX_MESSAGES = 150
IMAP_TIMEOUT = 30
# For the whole mailbox. The source job itself is stopped after 10 minutes.
IMAP_TOTAL = 240
# Alert emails are tens of kilobytes. Anything far bigger is skipped unread.
MAX_MESSAGE_BYTES = 2_000_000
MAX_HTML_CHARS = 600_000
MAX_ITEMS = 5_000
MAX_CONTEXT = 12


@dataclass(frozen=True)
class Site:
    key: str
    label: str
    # IMAP FROM search terms (matched as substrings of the sender).
    senders: tuple[str, ...]
    # Turns a link into (job id, clean URL), or None if it isn't a job link.
    job_link: Callable[[str], tuple[str, str] | None]
    # The employer, when every job in the site's alerts is at one company.
    company: str = ""
    # The employer from a job's link, when the email doesn't name it (Workday tenants).
    company_from_url: Callable[[str], str] | None = None
    # Only messages whose subject contains this (IMAP SUBJECT search), if set.
    subject: str = ""
    # What the unlabeled lines under a job title are: "company_location" (job boards)
    # or "location" (one employer's own alerts).
    cards: str = "company_location"


def _qs(url: str) -> dict[str, list[str]]:
    return parse_qs(urlsplit(url).query)


def _unwrap(url: str) -> str:
    """Follow common redirect wrappers (?url=, ?u=, ?dest=) to the real link."""
    for _ in range(3):
        params = _qs(url)
        for key in ("url", "u", "dest", "destination", "redirect", "target"):
            inner = params.get(key, [""])[0]
            if inner.startswith(("http://", "https://")):
                url = unquote(inner)
                break
        else:
            return url
    return url


def _linkedin(url: str) -> tuple[str, str] | None:
    m = re.search(r"linkedin\.com/(?:comm/)?jobs/view/(?:[^/?#]*-)?(\d{6,})", url)
    if not m:
        return None
    return m.group(1), f"https://www.linkedin.com/jobs/view/{m.group(1)}/"


def _indeed(url: str) -> tuple[str, str] | None:
    if "indeed." not in urlsplit(url).netloc:
        return None
    params = _qs(url)
    jk = (params.get("jk") or params.get("vjk") or [""])[0]
    if re.fullmatch(r"[0-9a-f]{12,20}", jk):
        host = urlsplit(url).netloc
        return jk, f"https://{host}/viewjob?jk={jk}"
    if "/rc/clk" in url or "/pagead/clk" in url or "/viewjob" in url:
        key = re.sub(r"\W", "", url)[-40:]
        return key, url.split("#")[0]
    return None


def _glassdoor(url: str) -> tuple[str, str] | None:
    if "glassdoor." not in urlsplit(url).netloc:
        return None
    params = _qs(url)
    jid = (params.get("jobListingId") or params.get("jl") or [""])[0]
    if not jid:
        m = re.search(r"[_-]JV.*?_KO\d+,\d+.*?(\d{8,})\.htm|jobListingId=(\d+)", url)
        jid = (m.group(1) or m.group(2)) if m else ""
    if not jid:
        return None
    return jid, f"https://www.glassdoor.com/job-listing/j?jl={jid}"


def _ziprecruiter(url: str) -> tuple[str, str] | None:
    parts = urlsplit(url)
    if "ziprecruiter." not in parts.netloc:
        return None
    m = re.search(r"/(?:jobs|job|c/[^/]+/job)/[^?#]*?([0-9a-f]{8,}|\d{6,})", parts.path)
    if not m and "/ekm/" not in parts.path and "/km/" not in parts.path:
        return None
    key = m.group(1) if m else re.sub(r"\W", "", parts.path)[-40:]
    return key, f"{parts.scheme}://{parts.netloc}{parts.path}"


def _monster(url: str) -> tuple[str, str] | None:
    parts = urlsplit(url)
    if "monster." not in parts.netloc or "/job" not in parts.path:
        return None
    return re.sub(r"\W", "", parts.path)[-40:], f"https://{parts.netloc}{parts.path}"


def _host_is(netloc: str, domain: str) -> bool:
    host = netloc.lower().rpartition("@")[2].split(":")[0]
    return host == domain or host.endswith("." + domain)


def _governmentjobs(url: str) -> tuple[str, str] | None:
    """NEOGOV: governmentjobs.com/careers/<agency>/jobs/<id>/<slug> or /jobs/<id>-<slug>."""
    parts = urlsplit(url)
    if not _host_is(parts.netloc, "governmentjobs.com"):
        return None
    m = re.search(r"^/careers/([A-Za-z0-9_-]{1,80})/jobs/(?:newprint/)?(\d{5,})", parts.path)
    if m:
        return m.group(2), f"https://www.governmentjobs.com/careers/{m.group(1)}/jobs/{m.group(2)}"
    m = re.search(r"^/jobs/(\d{5,})", parts.path)
    if m:
        return m.group(1), f"https://www.governmentjobs.com/jobs/{m.group(1)}"
    return None


_WORKDAY_HOST = re.compile(r"^([a-z0-9-]{1,63})\.wd\d{1,3}\.myworkdayjobs\.com$")


def _workday(url: str) -> tuple[str, str] | None:
    """<tenant>.wd5.myworkdayjobs.com/[en-US/]<site>/job/<location>/<title>_<req id>"""
    parts = urlsplit(url)
    host = parts.netloc.lower().split(":")[0]
    tenant_m = _WORKDAY_HOST.match(host)
    if not tenant_m:
        return None
    m = re.search(r"/job/(?:[^?#]*/)?[^/?#]*?_([A-Za-z0-9-]{3,40})/?$", parts.path)
    if not m or "/job/" not in parts.path:
        return None
    return f"{tenant_m.group(1)}:{m.group(1)}", f"https://{host}{parts.path.rstrip('/')}"


def _microsoft(url: str) -> tuple[str, str] | None:
    parts = urlsplit(url)
    if not _host_is(parts.netloc, "careers.microsoft.com"):
        return None
    m = re.search(r"/job/(\d{5,})", parts.path)
    job_id = m.group(1) if m else (_qs(url).get("pid") or [""])[0]
    if not re.fullmatch(r"\d{5,}", job_id):
        return None
    if m:
        return job_id, f"https://{parts.netloc.lower()}{parts.path[: m.end()]}"
    return job_id, f"https://jobs.careers.microsoft.com/global/en/job/{job_id}"


def _usajobs(url: str) -> tuple[str, str] | None:
    parts = urlsplit(url)
    if not _host_is(parts.netloc, "usajobs.gov"):
        return None
    m = re.search(r"/(?:job|(?:get)?job/viewdetails)/(\d{6,})", parts.path, re.I)
    if not m:
        return None
    return m.group(1), f"https://www.usajobs.gov/job/{m.group(1)}"


def _workday_company(url: str) -> str:
    m = _WORKDAY_HOST.match(urlsplit(url).netloc.lower())
    return m.group(1).replace("-", " ").title() if m else ""


SITES: dict[str, Site] = {
    s.key: s
    for s in (
        Site("linkedin", "LinkedIn", ("linkedin.com",), _linkedin),
        Site("indeed", "Indeed", ("indeed.com", "indeedemail.com"), _indeed),
        Site("glassdoor", "Glassdoor", ("glassdoor.com",), _glassdoor),
        Site("ziprecruiter", "ZipRecruiter", ("ziprecruiter.com",), _ziprecruiter),
        Site("monster", "Monster", ("monster.com",), _monster),
        Site(
            "governmentjobs",
            "GovernmentJobs (NEOGOV)",
            ("governmentjobs.com", "neogov.com", "neogov.net"),
            _governmentjobs,
        ),
        Site(
            "workday",
            "Workday career sites",
            ("myworkday.com", "myworkdayjobs.com"),
            _workday,
            company_from_url=_workday_company,
            cards="location",
        ),
        # Microsoft sends lots of other mail, so only messages with "job" in the subject.
        Site(
            "microsoft",
            "Microsoft Careers",
            ("microsoft.com",),
            _microsoft,
            company="Microsoft",
            subject="job",
            cards="location",
        ),
        Site("usajobs", "USAJOBS", ("usajobs.gov",), _usajobs),
    )
}


class EmailAlertsConfig(BaseModel):
    model_config = {"extra": "forbid", "str_strip_whitespace": True}

    host: str = Field(
        default="imap.gmail.com",
        pattern=r"^[A-Za-z0-9.-]{1,253}$",
        description="IMAP server, like imap.gmail.com or outlook.office365.com",
    )
    port: int = Field(default=993, ge=1, le=65535)
    folder: str = Field(default="INBOX", min_length=1, max_length=200)
    sites: list[str] = Field(
        default_factory=lambda: list(SITES), min_length=1, max_length=len(SITES)
    )
    days: int = Field(default=7, ge=1, le=60)

    @field_validator("sites")
    @classmethod
    def _known(cls, value: list[str]) -> list[str]:
        unknown = [s for s in value if s not in SITES]
        if unknown:
            raise ValueError(f"unknown site: {unknown[0]}")
        return list(dict.fromkeys(value))


class EmailAlertsSecret(BaseModel):
    model_config = {"extra": "forbid", "str_strip_whitespace": True}

    username: str = Field(min_length=1, max_length=320)
    password: str = Field(min_length=1, max_length=500)


# --- reading the mailbox ------------------------------------------------------------------


class MailboxError(Exception):
    """Shown to the user. ``retryable``: the connection failed, not the settings."""

    def __init__(self, message: str, *, retryable: bool = False) -> None:
        super().__init__(message)
        self.retryable = retryable


def folder_name(name: str) -> str:
    """A folder name as IMAP wants it: quoted, and non-ASCII letters in its own version of
    UTF-7 ("Offerte di lavoro" as is, "Arbeitsplätze" as "Arbeitspl&AOQ-tze")."""
    out = ""
    for run in re.findall(r"[\x20-\x7e]+|[^\x20-\x7e]+", name):
        if run.isascii() and run.isprintable():
            out += run.replace("&", "&-")
        else:
            code = base64.b64encode(run.encode("utf-16-be", "replace")).decode().rstrip("=")
            out += "&" + code.replace("/", ",") + "-"
    return '"' + out.replace("\\", "\\\\").replace('"', '\\"') + '"'


class _PinnedImap(imaplib.IMAP4_SSL):
    """IMAP over TLS to an address that was already checked, verifying ``host``'s certificate.

    Connecting to the checked address (not resolving the name again) means DNS can't be
    switched to a private address between the check and the connection."""

    def __init__(self, host: str, port: int, address: str) -> None:
        self._address = address
        super().__init__(host, port, ssl_context=ssl.create_default_context(), timeout=IMAP_TIMEOUT)

    def _create_socket(self, timeout: float | None) -> socket.socket:
        sock = socket.create_connection((self._address, self.port), timeout)
        wrapped: socket.socket = self.ssl_context.wrap_socket(sock, server_hostname=self.host)
        return wrapped


def _imap_read(
    host: str, port: int, address: str, cfg: EmailAlertsConfig, sec: EmailAlertsSecret
) -> list[bytes]:
    """Blocking IMAP read. Connects to the pre-checked ``address``, verifies TLS for ``host``."""
    try:
        conn = _PinnedImap(host, port, address)
    except (OSError, imaplib.IMAP4.error, ssl.SSLError) as exc:
        raise MailboxError(f"Couldn't connect to {host}: {exc}", retryable=True) from None
    stop_at = time.monotonic() + IMAP_TOTAL
    out: list[bytes] = []
    try:
        try:
            conn.login(sec.username, sec.password)
        except imaplib.IMAP4.error:
            raise MailboxError(
                "The mail server rejected the sign-in. For Gmail and Outlook, use an app "
                "password, not your normal password."
            ) from None
        except UnicodeError:
            raise MailboxError(
                "The email address or password has characters the mail server can't take. "
                "Use an app password."
            ) from None
        status, _ = conn.select(folder_name(cfg.folder), readonly=True)
        if status != "OK":
            raise MailboxError(f"Couldn't open the folder {cfg.folder!r}.")
        since = (datetime.now(UTC) - timedelta(days=cfg.days)).strftime("%d-%b-%Y")
        ids: list[bytes] = []
        for key in cfg.sites:
            site = SITES.get(key)
            for sender in site.senders if site else ():
                terms = ["SINCE", since, "FROM", f'"{sender}"']
                if site and site.subject:
                    terms += ["SUBJECT", f'"{site.subject}"']
                status, data = conn.search(None, *terms)
                if status == "OK" and data and data[0]:
                    ids += data[0].split()
        for msg_id in sorted(set(ids), key=int, reverse=True)[:MAX_MESSAGES]:
            if time.monotonic() > stop_at:
                break  # a very slow server: keep what was read, newest first
            status, data = conn.fetch(msg_id.decode(), "(RFC822.SIZE)")
            head = data[0] if data and isinstance(data[0], bytes) else b""
            size = re.search(rb"RFC822\.SIZE (\d+)", head)
            if status != "OK" or not size or int(size.group(1)) > MAX_MESSAGE_BYTES:
                out.append(b"")  # counted as skipped, never downloaded
                continue
            # BODY.PEEK leaves the message unread.
            status, data = conn.fetch(msg_id.decode(), "(BODY.PEEK[])")
            if status == "OK":
                out += [part[1] for part in data if isinstance(part, tuple)]
        return out
    except (OSError, imaplib.IMAP4.error) as exc:
        if out:
            return out  # the connection dropped part way: these were read whole
        if isinstance(exc, imaplib.IMAP4.error) and not isinstance(exc, imaplib.IMAP4.abort):
            raise MailboxError(f"Couldn't read the folder {cfg.folder!r}.") from None
        raise MailboxError(f"The connection to {host} dropped.", retryable=True) from None
    finally:
        with contextlib.suppress(Exception):
            conn.logout()


# Tests replace this to serve messages without a server.
Reader = Callable[[str, int, str, EmailAlertsConfig, EmailAlertsSecret], list[bytes]]
_reader: Reader = _imap_read


def set_reader(reader: Reader | None) -> None:
    global _reader
    _reader = reader or _imap_read


async def _check_host(f: SafeFetcher, host: str, port: int) -> str:
    try:
        literal = ipaddress.ip_address(host)
        addresses = [str(literal)]
    except ValueError:
        try:
            addresses = await f.resolver(host, port)
        except OSError:
            raise MailboxError(f"Couldn't find the mail server {host}.", retryable=True) from None
    if not addresses:
        raise MailboxError(f"Couldn't find the mail server {host}.")
    if not f.allow_private and not all(is_public_address(a) for a in addresses):
        raise MailboxError(
            "That mail server is on a private network. Allow private addresses for "
            "outbound requests in the server settings to use it."
        )
    return addresses[0]


# --- parsing alert emails -------------------------------------------------------------------

_GENERIC = re.compile(
    r"^(view( (all|more|similar))?( jobs?)?|see (all|more)( jobs)?|apply( now)?|easy apply|"
    r"save|unsubscribe|manage alerts?|more jobs|new|promoted|job alert|\d+ new jobs?.*|"
    r"show more|search jobs|update your preferences|view job|view (job )?details|"
    r"learn more|read more|more info(rmation)?)$",
    re.I,
)

# "Label: value" lines in government and Workday alerts. Each label maps to a field.
_LABELS: dict[str, str] = {}
for _field, _names in {
    "company": (
        "agency",
        "department",
        "employer",
        "organization",
        "company",
        "hiring agency",
        "hiring organization",
        "hiring department",
    ),
    "location": ("location", "locations", "job location", "work location", "duty location"),
    "pay": (
        "salary",
        "pay",
        "pay range",
        "salary range",
        "compensation",
        "wage",
        "hourly rate",
        "pay scale",
    ),
    "closes": (
        "closing date",
        "closing",
        "closes",
        "close date",
        "closing date/time",
        "apply by",
        "application deadline",
        "deadline",
        "open until",
    ),
    "employment_type": (
        "job type",
        "employment type",
        "position type",
        "appointment type",
        "work schedule",
        "schedule",
        "time type",
    ),
}.items():
    for _name in _names:
        _LABELS[_name] = _field
_LABEL_NAMES = "|".join(re.escape(n) for n in sorted(_LABELS, key=len, reverse=True))
# "Location: Tacoma, WA" or "Location - Tacoma, WA" ...
_LABEL_RE = re.compile(rf"^({_LABEL_NAMES})(?:\s*:\s*|\s+-\s+)(.+)$", re.I)
# ... or "Location" alone, with the value on the next line.
_BARE_LABEL_RE = re.compile(rf"^({_LABEL_NAMES})\s*:?$", re.I)

_MONTH_NUMBER = {
    name: n
    for n, name in enumerate(
        ("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"), 1
    )
}
_MONTHS = "|".join(_MONTH_NUMBER)
_DATE_RE = re.compile(
    r"(\d{4})-(\d{1,2})-(\d{1,2})"
    r"|(\d{1,2})/(\d{1,2})/(\d{2,4})"
    rf"|\b({_MONTHS})[a-z]*\.?\s+(\d{{1,2}}),?\s+(\d{{4}})",
    re.I,
)
_OPEN_PERIOD = re.compile(
    r"\bopen(?:ing)?(?: period)?:?\s+(\S+(?:\s+\d{1,2},?\s+\d{4})?)\s+"
    r"(?:to|through|-|\N{EN DASH})\s+(.{6,20})",
    re.I,
)
_CLOSES_PHRASE = re.compile(
    r"\b(?:clos(?:es|ing)(?: on| date)?|apply by|deadline)\b\W{0,3}(.{6,30})", re.I
)
_GENERIC_SENDER = re.compile(
    r"governmentjobs|neogov|usajobs|workday|no-?reply|do.?not.?reply|job ?alerts?|careers?$|"
    r"notifications?|talent|recruit",
    re.I,
)


_BLOCKS = frozenset(
    [
        "p",
        "div",
        "td",
        "th",
        "tr",
        "li",
        "ul",
        "ol",
        "table",
        "tbody",
        "br",
        "hr",
        "h1",
        "h2",
        "h3",
        "h4",
        "h5",
        "h6",
        "section",
        "article",
    ]
)


class _Walker(HTMLParser):
    """Flattens an email into a sequence of ("text", str) and ("link", href, text).

    Nothing is executed or fetched: scripts, styles and the head are dropped, and only
    link targets and visible text are kept."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.items: list[tuple[str, ...]] = []
        self._href: str | None = None
        self._link_text: list[str] = []
        self._skip = 0

    def _add(self, item: tuple[str, ...]) -> None:
        if len(self.items) < MAX_ITEMS:
            self.items.append(item)

    def _end_link(self) -> None:
        if self._href is not None:
            self._add(("link", self._href, " ".join(self._link_text).strip()[:300]))
            self._href = None

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag in ("style", "script", "head", "title", "noscript", "template"):
            self._skip += 1
        # A link left open runs into the next row or block: end it there.
        if tag in _BLOCKS and self._href is not None and self._link_text:
            self._end_link()
        if tag == "a":
            self._end_link()
            self._href = (dict(attrs).get("href") or "")[:2000]
            self._link_text = []

    def handle_endtag(self, tag: str) -> None:
        if tag in ("style", "script", "head", "title", "noscript", "template") and self._skip:
            self._skip -= 1
        if tag == "a":
            self._end_link()

    def handle_data(self, data: str) -> None:
        if self._skip:
            return
        text = re.sub(r"\s+", " ", data).strip()
        if not text:
            return
        if self._href is not None:
            if len(self._link_text) < 20:
                self._link_text.append(text)
        else:
            self._add(("text", text[:500]))


def _html_body(msg: EmailMessage) -> tuple[str, str]:
    html = plain = ""
    for part in msg.walk():
        ctype = part.get_content_type()
        if part.get_content_disposition() == "attachment":
            continue
        try:
            content = part.get_content()
        except (LookupError, UnicodeError, AssertionError, ValueError):
            continue
        if ctype == "text/html" and not html and isinstance(content, str):
            html = content[:MAX_HTML_CHARS]
        elif ctype == "text/plain" and not plain and isinstance(content, str):
            plain = content[:MAX_HTML_CHARS]
    return html, plain


def _plain_to_items(plain: str) -> list[tuple[str, ...]]:
    items: list[tuple[str, ...]] = []
    for line in plain.splitlines():
        line = line.strip()
        if not line:
            items.append(("break",))
            continue
        for url in re.findall(r"https?://\S+", line):
            items.append(("link", url.rstrip(">).")[:2000], ""))
        rest = re.sub(r"<?https?://\S+>?", "", line).strip(" -:|")
        if rest:
            items.append(("text", rest[:500]))
        if len(items) >= MAX_ITEMS:
            break
    return items


def _looks_like_title(text: str) -> bool:
    words = text.split()
    return (
        1 <= len(words) <= 16
        and not _GENERIC.match(text)
        and len(text) <= 150
        and not _LABEL_RE.match(text)
        and not _BARE_LABEL_RE.match(text)
    )


def parse_date(text: str) -> date | None:
    """A date like 12/15/2026, 2026-12-15 or December 15, 2026 (US order)."""
    m = _DATE_RE.search(text)
    if not m:
        return None
    try:
        if m.group(1):
            return date(int(m.group(1)), int(m.group(2)), int(m.group(3)))
        if m.group(4):
            year = int(m.group(6))
            return date(year + 2000 if year < 100 else year, int(m.group(4)), int(m.group(5)))
        return date(int(m.group(9)), _MONTH_NUMBER[m.group(7).lower()], int(m.group(8)))
    except ValueError:
        return None


@dataclass
class _Fields:
    company: str = ""
    location: str = ""
    pay: str = ""
    closes: str = ""
    employment_type: str = ""
    rest: list[str] = field(default_factory=list)


def _fields(lines: list[str]) -> _Fields:
    """Split a job's lines into labeled fields ("Location: Tacoma, WA", or the label and
    value on separate lines) and the rest."""
    out = _Fields()
    pending: str | None = None
    for line in lines:
        m = _LABEL_RE.match(line)
        if m:
            key = _LABELS[m.group(1).lower()]
            if not getattr(out, key):
                setattr(out, key, m.group(2).strip())
            pending = None
            continue
        m = _BARE_LABEL_RE.match(line)
        if m:
            pending = _LABELS[m.group(1).lower()]
            continue
        if pending is not None:
            if not getattr(out, pending):
                setattr(out, pending, line)
            pending = None
            continue
        out.rest.append(line)
    return out


def _closes_on(f: _Fields, lines: list[str]) -> date | None:
    if f.closes:
        return parse_date(f.closes)  # "Continuous" and the like: no date
    blob = " ".join(lines)
    m = _OPEN_PERIOD.search(blob)
    if m:
        return parse_date(m.group(2))
    m = _CLOSES_PHRASE.search(blob)
    return parse_date(m.group(1)) if m else None


_COUNTRY_PREFIX = re.compile(r"^(?:USA|US|United States)\s*-+\s*", re.I)


def _sender_company(display_name: str) -> str:
    name = display_name.strip().strip('"')
    if not name or "@" in name or _GENERIC_SENDER.search(name):
        return ""
    return clip(name, 200)


def _job_link(site: Site, href: str) -> tuple[str, str] | None:
    try:
        return site.job_link(_unwrap(href))
    except ValueError:  # one broken link doesn't spoil the rest of the email
        return None


class _Unrecognized(Exception):
    """From a chosen site's sender, but no jobs could be read from it."""


def _parse(raw: bytes, site_keys: list[str]) -> list[NormalizedPosting] | None:
    """The jobs in one alert email; None if it isn't from a chosen site.

    Raises _Unrecognized when the sender matched but no jobs were found in it."""
    if not raw or len(raw) > MAX_MESSAGE_BYTES:
        raise _Unrecognized
    msg = email.message_from_bytes(raw, policy=email.policy.default)
    assert isinstance(msg, EmailMessage)  # noqa: S101
    display, address = email.utils.parseaddr(str(msg.get("From", "")))
    domain = address.rpartition("@")[2].lower().rstrip(".")
    sites = [SITES[k] for k in site_keys if k in SITES]
    # The sender's domain must be the site's domain or a subdomain of it, so look-alikes
    # such as linkedin.com.example.net don't count.
    site = next(
        (s for s in sites if any(domain == d or domain.endswith("." + d) for d in s.senders)),
        None,
    )
    if site is None:
        return None
    if site.subject and site.subject not in str(msg.get("Subject", "")).lower():
        return None
    html, plain = _html_body(msg)
    items: list[tuple[str, ...]] = []
    if html:
        walker = _Walker()
        try:
            walker.feed(html)
            walker.close()
            walker._end_link()
        except Exception:
            walker.items = []
        items = walker.items
    # Plain-text alerts list each job's lines first, then its link.
    plain_mode = not items
    if plain_mode:
        items = _plain_to_items(plain)
    received = parse_datetime(str(msg.get("Date") or ""))

    jobs: dict[str, dict[str, Any]] = {}
    order: list[str] = []
    current: str | None = None
    block: list[str] = []  # plain text: the lines since the last blank line or link
    for item in items:
        if plain_mode:
            if item[0] == "break":
                block = []
            elif item[0] == "text":
                if not _GENERIC.match(item[1]) and len(block) < MAX_CONTEXT:
                    block.append(item[1])
            else:
                found = _job_link(site, item[1])
                if found and found[0] not in jobs and block:
                    title = next((b for b in block if _looks_like_title(b)), "")
                    jobs[found[0]] = {
                        "url": found[1],
                        "title": title,
                        "context": [b for b in block if b != title],
                    }
                    order.append(found[0])
                block = []
            continue
        if item[0] == "break":
            continue
        if item[0] == "link":
            found = _job_link(site, item[1])
            if found is None:
                current = None if item[2] and not _GENERIC.match(item[2]) else current
                continue
            job_id, url = found
            job = jobs.get(job_id)
            if job is None:
                job = {"url": url, "title": "", "context": []}
                jobs[job_id] = job
                order.append(job_id)
            text = item[2]
            if text and _looks_like_title(text) and not job["title"]:
                job["title"] = text
            elif text and not _GENERIC.match(text) and len(job["context"]) < MAX_CONTEXT:
                job["context"].append(text)
            current = job_id
        elif current is not None and len(jobs[current]["context"]) < MAX_CONTEXT:
            text = item[1]
            if not _GENERIC.match(text) and len(text) <= 200:
                jobs[current]["context"].append(text)

    out = []
    fallback_company = site.company or _sender_company(display)
    for job_id in order:
        job = jobs[job_id]
        context = [c for c in job["context"] if c != job["title"]]
        title = job["title"] or next((c for c in context if _looks_like_title(c)), "")
        if not title:
            continue
        lines = [c for c in context if c != title]
        f = _fields(lines)
        plain_lines = [r for r in f.rest if "$" not in r and len(r) <= 100]
        if f.company or f.location:
            # Labeled layout: the labels say what's what. An unlabeled first line is
            # usually the employer.
            first = "" if site.cards == "location" else next(iter(plain_lines), "")
            company, location = f.company or first, f.location
        elif site.cards == "location":
            # Single-employer alerts (Workday, Microsoft): the line under the title is
            # the location, like "USA - Auburn, WA".
            company, location = "", next(iter(plain_lines), "")
        else:
            company, location = _company_location(plain_lines)
        location = _COUNTRY_PREFIX.sub("", location)
        company = site.company or company or fallback_company
        if not company and site.company_from_url:
            company = site.company_from_url(job["url"])
        pay = parse_pay(f.pay or next((r for r in lines if "$" in r), ""))
        snippet = "\n".join(lines[:8])
        posting = NormalizedPosting(
            external_id=f"{site.key}:{job_id}"[:300],
            title=clip(title, 200),
            company=clip(company, 200),
            location=clip(location, 200),
            description=(f"{snippet}\n\n" if snippet else "")
            + f"From a {site.label} job alert email. Open the link for the full description, "
            "or paste it into the job to improve the fit score.",
            url=job["url"],
            posted_at=received,
            closes_on=_closes_on(f, lines),
            employment_type=f.employment_type,
        )
        if pay:
            posting.pay_min_cents, posting.pay_max_cents, posting.pay_period = pay
        out.append(posting.finish())
    if not out:
        raise _Unrecognized
    return out


def parse_alert(raw: bytes, site_keys: list[str]) -> list[NormalizedPosting]:
    """The jobs listed in one alert email ([] if it isn't one, or can't be read)."""
    try:
        return _parse(raw, site_keys) or []
    except Exception:
        return []


def _company_location(lines: list[str]) -> tuple[str, str]:
    """Alert cards show "Company · Location" or company and location on separate lines."""
    for line in lines[:3]:
        for sep in (" \N{MIDDLE DOT} ", " \N{BULLET} ", " - ", " | ", " \N{EN DASH} "):
            if sep in line:
                left, _, right = line.partition(sep)
                return clip(left.strip(), 200), clip(right.strip(), 200)
    company = lines[0] if lines else ""
    location = lines[1] if len(lines) > 1 and len(lines[1]) <= 80 else ""
    return clip(company, 200), clip(location, 200)


async def fetch_email_alerts(f: SafeFetcher, config: BaseModel, secret: BaseModel) -> Postings:
    from careerline.discovery.adapters import MAX_POSTINGS_PER_FETCH, SourceError

    assert isinstance(config, EmailAlertsConfig) and isinstance(secret, EmailAlertsSecret)  # noqa: S101
    try:
        address = await _check_host(f, config.host, config.port)
        raw_messages = await asyncio.to_thread(
            _reader, config.host, config.port, address, config, secret
        )
    except MailboxError as exc:
        raise SourceError(str(exc), retryable=exc.retryable) from None
    seen: set[str] = set()
    out = Postings()
    skipped = 0
    for raw in raw_messages:
        try:
            found = _parse(raw, config.sites) or []
        except Exception:
            # Unknown layouts, broken or oversized messages: skipped and counted, never fatal.
            skipped += 1
            continue
        for p in found:
            if p.external_id not in seen:
                seen.add(p.external_id)
                out.append(p)
    if skipped:
        out.note = (
            f"Skipped {skipped} alert email{'s' if skipped != 1 else ''} that CareerLine "
            "couldn't read (an unknown layout, or too large)."
        )
    del out[MAX_POSTINGS_PER_FETCH:]
    return out
