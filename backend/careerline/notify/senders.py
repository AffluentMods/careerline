# SPDX-License-Identifier: Apache-2.0
"""Delivery channels: email (SMTP), ntfy, and chat webhooks (Discord, Slack, generic JSON).

Notification text includes job titles and companies from postings, which are untrusted.
Every channel gets plain text with its own markup escaped, so a posting can't add links,
mentions (@everyone) or formatting to a message. Email also gets an HTML part, built from
escaped text with inline styles only; its links only ever point at CareerLine itself.
"""

from __future__ import annotations

import asyncio
import base64
import html
import ipaddress
import re
import smtplib
import socket
import ssl
from collections.abc import Callable
from dataclasses import dataclass, field
from email.message import EmailMessage
from email.utils import formataddr, formatdate, make_msgid
from typing import Any
from urllib.parse import urlsplit, urlunsplit

from careerline.config import Settings
from careerline.net import FetchError, Resolver, SafeFetcher, is_public_address

_CONTROL = re.compile(r"[\x00-\x08\x0b-\x1f\x7f]")
_DISCORD_SPECIAL = re.compile(r"([\\*_~`|>\[\]()#<@!:-])")
_TOPIC = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
_WEBHOOK_HOSTS = {
    "discord": ("discord.com", "discordapp.com", "ptb.discord.com", "canary.discord.com"),
    "slack": ("hooks.slack.com",),
}
_LABEL = r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,62}[A-Za-z0-9])?"
_HOSTNAME = re.compile(rf"^(?=.{{1,253}}$){_LABEL}(?:\.{_LABEL})*$")
# Mail submission ports. Others (and private addresses) only where private targets are allowed.
SMTP_PUBLIC_PORTS = (25, 465, 587, 2525)
# Google shows app passwords as four groups of four letters; the spaces aren't part of it.
_APP_PASSWORD = re.compile(r"^[a-z]{4}( [a-z]{4}){3}$")


class SendError(Exception):
    pass


@dataclass
class Item:
    """One entry in a section. ``link`` is only ever a CareerLine address, never one taken
    from a posting or an email."""

    text: str
    detail: str = ""
    link: str = ""


@dataclass
class Section:
    heading: str
    items: list[Item] = field(default_factory=list)
    more: int = 0  # how many items were left out


@dataclass
class Message:
    kind: str  # digest | matches | closing | test
    title: str
    lines: list[str] = field(default_factory=list)
    link: str = ""
    sections: list[Section] = field(default_factory=list)

    def all_lines(self) -> list[str]:
        """Every line as plain text: the loose lines, then each section's entries."""
        out = list(self.lines)
        for s in self.sections:
            out.append(f"{s.heading}:")
            out += [i.text + (f" ({i.detail})" if i.detail else "") for i in s.items]
            if s.more:
                out.append(f"and {s.more} more")
        return out

    def plain(self) -> str:
        parts = [clean(self.title)]
        if self.lines:
            parts.append("\n".join(f"- {clean(line)}" for line in self.lines))
        for s in self.sections:
            heading = clean(s.heading)
            block = [heading, "-" * min(len(heading), 60)]
            for i in s.items:
                block.append(f"- {clean(i.text)}")
                if i.detail:
                    block.append(f"  {clean(i.detail)}")
                if i.link:
                    block.append(f"  {i.link}")
            if s.more:
                block.append(f"- and {s.more} more")
            parts.append("\n".join(block))
        if self.link:
            parts.append(f"Open CareerLine: {self.link}")
        return "\n\n".join(parts).strip()

    def html(self) -> str:
        """Email-client-safe HTML: nested tables and inline styles (what Gmail keeps), every
        piece of text escaped, no images or scripts, and links only to CareerLine."""
        e = html.escape
        font = "font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;"
        rows: list[str] = [
            f'<tr><td style="{font}font-size:20px;line-height:28px;font-weight:600;'
            f'color:#14213d;padding:0 0 16px">{e(clean(self.title, 200))}</td></tr>'
        ]
        if self.lines:
            lis = "".join(
                f'<li style="margin:0 0 6px">{e(clean(line))}</li>' for line in self.lines
            )
            rows.append(
                f'<tr><td style="{font}font-size:15px;line-height:22px;color:#1f2937;'
                f'padding:0 0 16px"><ul style="margin:0;padding:0 0 0 20px">{lis}</ul>'
                "</td></tr>"
            )
        for s in self.sections:
            entries = []
            for i in s.items:
                text = e(clean(i.text))
                if i.link:
                    text = (
                        f'<a href="{e(i.link, quote=True)}" style="color:#0f766e;'
                        f'text-decoration:none">{text}</a>'
                    )
                detail = (
                    f'<div style="font-size:13px;line-height:19px;color:#6b7280;'
                    f'margin-top:2px">{e(clean(i.detail))}</div>'
                    if i.detail
                    else ""
                )
                entries.append(
                    f'<tr><td style="{font}font-size:15px;line-height:22px;color:#1f2937;'
                    f'padding:9px 0;border-top:1px solid #e5e7eb">{text}{detail}</td></tr>'
                )
            if s.more:
                entries.append(
                    f'<tr><td style="{font}font-size:13px;color:#6b7280;padding:9px 0;'
                    f'border-top:1px solid #e5e7eb">and {s.more} more</td></tr>'
                )
            rows.append(
                f'<tr><td style="padding:0 0 20px"><div style="{font}font-size:12px;'
                "font-weight:600;letter-spacing:.06em;text-transform:uppercase;"
                f'color:#4b5563;padding:0 0 4px">{e(clean(s.heading))}</div>'
                '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" '
                f'border="0">{"".join(entries)}</table></td></tr>'
            )
        if self.link:
            rows.append(
                f'<tr><td style="padding:4px 0 0"><a href="{e(self.link, quote=True)}" '
                f'style="{font}display:inline-block;background:#0f766e;color:#ffffff;'
                "font-size:14px;font-weight:600;padding:10px 16px;border-radius:6px;"
                'text-decoration:none">Open CareerLine</a></td></tr>'
            )
        table = '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"'
        return (
            '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">'
            '<meta name="viewport" content="width=device-width,initial-scale=1">'
            f"<title>{e(clean(self.title, 200))}</title></head>"
            '<body style="margin:0;padding:0;background:#f3f4f6">'
            f'{table} style="background:#f3f4f6"><tr><td align="center" style="padding:24px 12px">'
            f'{table} style="max-width:600px;background:#ffffff;border-radius:8px">'
            f'<tr><td style="padding:24px">{table}>{"".join(rows)}</table></td></tr></table>'
            f'<p style="{font}font-size:12px;color:#4b5563;margin:12px 0 0">'
            "Sent by your CareerLine server. Change what you get under Settings, Notifications."
            "</p></td></tr></table></body></html>"
        )


def clean(text: str, limit: int = 300) -> str:
    one_line = _CONTROL.sub(" ", text).replace("\n", " ").strip()
    return one_line if len(one_line) <= limit else one_line[: limit - 1] + "…"


# --- URL checks (at save time) ------------------------------------------------------------


def check_ntfy_url(url: str) -> str:
    """``https://ntfy.sh/my-topic`` (or a self-hosted server, optionally under a path)."""
    parts = urlsplit(url.strip())
    if parts.scheme not in ("https", "http") or not parts.hostname:
        raise ValueError("Enter the full topic address, like https://ntfy.sh/your-topic.")
    if parts.username or parts.password or parts.query or parts.fragment:
        raise ValueError("Put the access token in its own field, not in the address.")
    topic = parts.path.rstrip("/").rsplit("/", 1)[-1]
    if not _TOPIC.match(topic):
        raise ValueError("The address must end with a topic name (letters, digits, - and _).")
    return urlunsplit((parts.scheme, parts.netloc, parts.path.rstrip("/"), "", ""))


def check_webhook_url(kind: str, url: str) -> str:
    parts = urlsplit(url.strip())
    if parts.scheme != "https" and not (kind == "generic" and parts.scheme == "http"):
        raise ValueError("Webhook addresses must start with https://.")
    host = (parts.hostname or "").lower()
    if not host or parts.username or parts.password:
        raise ValueError("That isn't a plain web address.")
    allowed = _WEBHOOK_HOSTS.get(kind)
    if allowed and host not in allowed:
        raise ValueError(
            f"A {kind.capitalize()} webhook address starts with https://{allowed[0]}/."
        )
    return url.strip()


def mask_url(url: str) -> str:
    """Show where a secret URL points without revealing its token."""
    parts = urlsplit(url)
    return f"{parts.scheme}://{parts.hostname}/…" if parts.hostname else ""


# --- payloads -------------------------------------------------------------------------------


def _render(msg: Message, heading: Callable[[str], str], bullet: Callable[[str], str]) -> str:
    out = [bullet(line) for line in msg.lines]
    for sec in msg.sections:
        if out:
            out.append("")
        out.append(heading(sec.heading))
        out += [bullet(i.text + (f" ({i.detail})" if i.detail else "")) for i in sec.items]
        if sec.more:
            out.append(bullet(f"and {sec.more} more"))
    return "\n".join(out)


def discord_payload(msg: Message) -> dict[str, Any]:
    def esc(s: str) -> str:
        return _DISCORD_SPECIAL.sub(r"\\\1", clean(s))

    lines = _render(msg, lambda h: f"__{esc(h)}__", lambda t: f"• {esc(t)}")
    link = f"\n{msg.link}" if msg.link else ""
    content = f"**{esc(msg.title)}**\n{lines}"[: 1990 - len(link)] + link
    # No @everyone/@here/role pings, whatever the text says.
    return {"username": "CareerLine", "content": content, "allowed_mentions": {"parse": []}}


def slack_payload(msg: Message) -> dict[str, Any]:
    def esc(s: str) -> str:
        return clean(s).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")

    lines = _render(msg, lambda h: f"*{esc(h)}*", lambda t: f"• {esc(t)}")
    link = f"\n<{msg.link}|Open CareerLine>" if msg.link else ""
    return {"text": f"*{esc(msg.title)}*\n{lines}{link}"[:3900], "unfurl_links": False}


def generic_payload(msg: Message) -> dict[str, Any]:
    return {
        "source": "careerline",
        "kind": msg.kind,
        "title": clean(msg.title),
        "items": [clean(line) for line in msg.all_lines()],
        "sections": [
            {
                "heading": clean(sec.heading),
                "items": [
                    {"text": clean(i.text), "detail": clean(i.detail), "link": i.link}
                    for i in sec.items
                ],
                "more": sec.more,
            }
            for sec in msg.sections
        ],
        "link": msg.link,
    }


def ntfy_payload(url: str, msg: Message) -> tuple[str, dict[str, Any]]:
    """ntfy's JSON publishing: POST to the server root with the topic in the body. A server
    under a path (https://example.com/ntfy/topic) is published to at that path."""
    parts = urlsplit(url)
    base_path, _, topic = parts.path.rstrip("/").rpartition("/")
    server = urlunsplit((parts.scheme, parts.netloc, base_path + "/", "", ""))
    message = _render(msg, lambda h: f"{clean(h)}:", lambda t: f"• {clean(t)}")
    body: dict[str, Any] = {
        "topic": topic,
        "title": clean(msg.title, 200),
        "message": message[:3900] or clean(msg.title),
        "tags": ["briefcase"],
    }
    if msg.link:
        body["click"] = msg.link
    return server, body


def ntfy_auth(token: str) -> str:
    """An access token (tk_...) is sent as a bearer token; "user:password" as basic auth."""
    if ":" in token and not token.startswith("tk_"):
        return "Basic " + base64.b64encode(token.encode()).decode()
    return f"Bearer {token}"


# --- senders --------------------------------------------------------------------------------


async def _post(fetcher: SafeFetcher, url: str, payload: Any, headers: dict[str, str]) -> None:
    try:
        res = await fetcher.post(url, json=payload, headers=headers, max_redirects=0)
    except FetchError as exc:
        raise SendError(str(exc)) from None
    if res.status in (401, 403):
        raise SendError(f"The server refused the request (status {res.status}). Check the token.")
    if not 200 <= res.status < 300:
        raise SendError(f"The server answered with status {res.status}.")


async def send_webhook(fetcher: SafeFetcher, kind: str, url: str, msg: Message) -> None:
    payload = {"discord": discord_payload, "slack": slack_payload}.get(kind, generic_payload)(msg)
    await _post(fetcher, url, payload, {"Content-Type": "application/json"})


async def send_ntfy(fetcher: SafeFetcher, url: str, token: str, msg: Message) -> None:
    server, body = ntfy_payload(url, msg)
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = ntfy_auth(token)
    await _post(fetcher, server, body, headers)


# --- email ----------------------------------------------------------------------------------


@dataclass(frozen=True)
class SmtpConfig:
    """A mail server to send through: the instance's (environment variables) or a user's own
    (Settings, Notifications; stored encrypted). ``address`` pins the connection to an IP
    address that was checked, so DNS can't be switched to an internal one afterwards."""

    host: str
    port: int
    security: str  # starttls | tls | none
    username: str
    password: str = field(repr=False)
    sender: str
    address: str = ""

    @classmethod
    def from_settings(cls, settings: Settings) -> SmtpConfig:
        password = settings.smtp_password.get_secret_value() if settings.smtp_password else ""
        return cls(
            host=settings.smtp_host,
            port=settings.smtp_port,
            security=settings.smtp_security,
            username=settings.smtp_username,
            password=password,
            sender=settings.smtp_from,
        )


def check_smtp_host(host: str) -> str:
    host = host.strip().rstrip(".").lower()
    try:
        ipaddress.ip_address(host)
        return host
    except ValueError:
        pass
    if not _HOSTNAME.match(host):
        raise ValueError("Enter just the mail server's name, like smtp.gmail.com.")
    return host


def normalise_app_password(password: str) -> str:
    return password.replace(" ", "") if _APP_PASSWORD.match(password) else password


async def pin_smtp(config: SmtpConfig, resolver: Resolver, allow_private: bool) -> SmtpConfig:
    """Resolve a user's mail server once and check it like any outbound address."""
    if not allow_private and config.port not in SMTP_PUBLIC_PORTS:
        raise SendError("Use a standard mail port: 587 (STARTTLS), 465 (TLS) or 25.")
    try:
        literal = ipaddress.ip_address(config.host)
        addresses = [str(literal)]
    except ValueError:
        try:
            addresses = await resolver(config.host, config.port)
        except FetchError as exc:
            raise SendError(exc.message) from None
    if not addresses:
        raise SendError(f"Couldn't find the mail server {config.host!r}.")
    if not allow_private and not all(is_public_address(a) for a in addresses):
        raise SendError("That mail server is on a private network, which is blocked.")
    return SmtpConfig(**{**config.__dict__, "address": addresses[0]})


class _PinnedSMTP(smtplib.SMTP):
    def __init__(self, address: str, **kw: Any) -> None:
        self._address = address
        super().__init__(**kw)

    def _get_socket(self, host: str, port: int, timeout: float) -> socket.socket:
        # starttls() checks the certificate against self._host, which smtplib only sets
        # when the host is given to the constructor. Set it to the real name here.
        self._host = host
        return socket.create_connection((self._address or host, port), timeout, self.source_address)


class _PinnedSMTPSSL(smtplib.SMTP_SSL):
    def __init__(self, address: str, **kw: Any) -> None:
        self._address = address
        super().__init__(**kw)

    def _get_socket(self, host: str, port: int, timeout: float) -> socket.socket:
        self._host = host
        raw = socket.create_connection((self._address or host, port), timeout, self.source_address)
        # The certificate is checked against the real host name, not the pinned address.
        return self.context.wrap_socket(raw, server_hostname=host)


def _smtp_send(config: SmtpConfig, message: EmailMessage) -> None:
    context = ssl.create_default_context()
    smtp: smtplib.SMTP
    if config.security == "tls":
        smtp = _PinnedSMTPSSL(config.address, timeout=20, context=context)
    else:
        smtp = _PinnedSMTP(config.address, timeout=20)
    with smtp:  # closes the socket even when the greeting or TLS setup fails
        code, _ = smtp.connect(config.host, config.port)
        if code != 220:
            raise smtplib.SMTPConnectError(code, b"unexpected greeting")
        if config.security == "starttls":
            smtp.starttls(context=context)
            smtp.ehlo()
        if config.username:
            smtp.login(config.username, config.password)
        smtp.send_message(message)


EmailTransport = Callable[[SmtpConfig, EmailMessage], None]
_email_transport: EmailTransport = _smtp_send


def set_email_transport(transport: EmailTransport | None) -> None:
    """Tests swap in a fake SMTP transport."""
    global _email_transport
    _email_transport = transport or _smtp_send


def build_email(config: SmtpConfig, to: str, msg: Message) -> EmailMessage:
    email = EmailMessage()
    email["From"] = formataddr(("CareerLine", config.sender))
    email["To"] = to
    email["Subject"] = clean(msg.title, 150)
    email["Date"] = formatdate(localtime=False)
    email["Message-ID"] = make_msgid(domain=config.sender.rpartition("@")[2] or None)
    email["Auto-Submitted"] = "auto-generated"
    email.set_content(msg.plain() + "\n")
    email.add_alternative(msg.html(), subtype="html")
    return email


def _smtp_error(exc: BaseException) -> str:
    """A safe explanation. Server replies aren't shown: they can echo the username."""
    if isinstance(exc, smtplib.SMTPAuthenticationError):
        return (
            "The mail server didn't accept the username or password. "
            "Gmail and Outlook need an app password, not your normal one."
        )
    if isinstance(exc, smtplib.SMTPRecipientsRefused):
        return "The mail server refused the address you're sending to."
    if isinstance(exc, smtplib.SMTPSenderRefused):
        return "The mail server refused the From address. Use the account's own address."
    if isinstance(exc, smtplib.SMTPNotSupportedError):
        return "The mail server doesn't support that. Try STARTTLS on 587 or TLS on 465."
    if isinstance(exc, smtplib.SMTPServerDisconnected):
        return "The mail server hung up. Check the port and security setting."
    if isinstance(exc, smtplib.SMTPException):
        return "The mail server refused the message."
    if isinstance(exc, ssl.SSLCertVerificationError):
        return "The mail server's certificate isn't valid for that server name."
    if isinstance(exc, ssl.SSLError):
        return (
            "Couldn't set up a secure connection. Port 587 uses STARTTLS and 465 uses TLS; "
            "check that they match."
        )
    if isinstance(exc, TimeoutError):
        return "The mail server didn't answer in time."
    if isinstance(exc, UnicodeError):
        return "The username or password has characters the mail server can't take."
    if isinstance(exc, ValueError):
        return "The mail server settings don't work together. Check the security setting."
    return "Couldn't connect to the mail server. Check the server name and port."


async def send_email(config: SmtpConfig, to: str, msg: Message) -> None:
    email = build_email(config, to, msg)
    try:
        await asyncio.wait_for(asyncio.to_thread(_email_transport, config, email), timeout=60)
    except (smtplib.SMTPException, OSError, TimeoutError, ValueError) as exc:
        raise SendError(_smtp_error(exc)) from None
