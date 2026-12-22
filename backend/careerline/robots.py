# SPDX-License-Identifier: Apache-2.0
"""robots.txt rules as RFC 9309 defines them.

Python's ``urllib.robotparser`` applies the first rule that matches, in file order. RFC 9309
(and Google, Bing...) use the most specific rule: the longest matching path wins, and Allow
wins a tie. That matters for sites like Workday career sites, which ``Allow`` a whole site and
``Disallow`` parts of it. Supports ``*`` and ``$`` in paths, groups with several user-agent
lines, and percent-encoding differences.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from urllib.parse import quote, unquote, urlsplit

MAX_LINES = 20_000


def _normalize(path: str) -> str:
    # Compare in one encoding: decode, then re-encode everything but reserved characters.
    return quote(unquote(path), safe="/*$?=&;:@+,!~'()%")


@dataclass
class _Group:
    agents: list[str] = field(default_factory=list)
    rules: list[tuple[bool, str]] = field(default_factory=list)  # (allow, path pattern)


@dataclass
class Robots:
    groups: list[_Group]

    def _rules_for(self, agent: str) -> list[tuple[bool, str]]:
        token = agent.lower()
        specific = [g for g in self.groups if any(a != "*" and a in token for a in g.agents)]
        if specific:
            return [r for g in specific for r in g.rules]
        return [r for g in self.groups if "*" in g.agents for r in g.rules]

    def allows(self, agent: str, url: str) -> bool:
        parts = urlsplit(url)
        path = _normalize((parts.path or "/") + (f"?{parts.query}" if parts.query else ""))
        if path == "/robots.txt":
            return True
        best: tuple[int, bool] | None = None
        for allow, pattern in self._rules_for(agent):
            if not pattern:
                continue  # "Disallow:" with no path allows everything
            if _matches(pattern, path):
                key = (len(pattern), allow)
                if best is None or key > best:
                    best = key
        return True if best is None else best[1]


def _matches(pattern: str, path: str) -> bool:
    """Whether a rule's path matches. Finds each piece between the stars in turn, so a hostile
    pattern full of stars costs no more than a plain one."""
    anchored = pattern.endswith("$")
    first, *rest = (pattern[:-1] if anchored else pattern).split("*")
    if not path.startswith(first):
        return False
    at = len(first)
    if not rest:
        return not anchored or at == len(path)
    last = rest.pop() if anchored else ""
    for piece in rest:
        found = path.find(piece, at)
        if found < 0:
            return False
        at = found + len(piece)
    # With "$" the last piece has to be the very end of the path.
    return not anchored or (len(path) - len(last) >= at and path.endswith(last))


def parse(text: str) -> Robots:
    groups: list[_Group] = []
    current: _Group | None = None
    last_was_agent = False
    for raw in text.splitlines()[:MAX_LINES]:
        line = raw.split("#", 1)[0].strip()
        if ":" not in line:
            continue
        key, value = (s.strip() for s in line.split(":", 1))
        key = key.lower()
        if key == "user-agent":
            if current is None or not last_was_agent:
                current = _Group()
                groups.append(current)
            if value:  # an empty name would match every agent
                current.agents.append(value.lower())
            last_was_agent = True
        elif key in ("allow", "disallow"):
            last_was_agent = False
            if current is not None:
                current.rules.append((key == "allow", _normalize(value)))
        else:
            last_was_agent = False
    return Robots(groups)
