# SPDX-License-Identifier: Apache-2.0
"""robots.txt matching per RFC 9309 (most specific rule wins), not file order."""

from __future__ import annotations

import pytest

from careerline.robots import parse

AGENT = "CareerLineBot"

WORKDAY = """
User-agent: *
Allow: /External/
Disallow: /External/job/Hidden-Washington/
Disallow: /refreshFacet/
Sitemap: https://northwind.wd1.myworkdayjobs.com/External/siteMap.xml
"""


@pytest.mark.parametrize(
    ("robots", "path", "allowed"),
    [
        # Longest match wins, whatever the order in the file.
        (WORKDAY, "/External/job/Tacoma-Washington/Analyst_R1", True),
        (WORKDAY, "/External/job/Hidden-Washington/Analyst_R2", False),
        (WORKDAY, "/refreshFacet/x", False),
        (WORKDAY, "/Other/", True),  # no rule matches
        ("User-agent: *\nDisallow: /a/\nAllow: /a/b/\n", "/a/b/c", True),
        ("User-agent: *\nAllow: /a/b/\nDisallow: /a/\n", "/a/c", False),
        # Allow wins a tie.
        ("User-agent: *\nDisallow: /page\nAllow: /page\n", "/page", True),
        # Wildcards and end anchors (Google's documented examples).
        ("User-agent: *\nDisallow: /*.pdf$\n", "/files/a.pdf", False),
        ("User-agent: *\nDisallow: /*.pdf$\n", "/files/a.pdf?x=1", True),
        ("User-agent: *\nDisallow: /fish*\n", "/fishheads", False),
        ("User-agent: *\nDisallow: /\nAllow: /$\n", "/", True),
        ("User-agent: *\nDisallow: /\nAllow: /$\n", "/page", False),
        # An empty Disallow allows everything; comments are ignored.
        ("User-agent: *\nDisallow:\n", "/anything", True),
        ("User-agent: * # all\nDisallow: /private # secret\n", "/private/x", False),
        # Percent-encoding differences don't matter.
        ("User-agent: *\nDisallow: /caf%C3%A9\n", "/café", False),
        # Our own group beats the * group; groups with several agents count for each.
        ("User-agent: *\nDisallow: /\n\nUser-agent: CareerLineBot\nAllow: /\n", "/x", True),
        ("User-agent: careerlinebot\nUser-agent: other\nDisallow: /x\n", "/x", False),
        ("User-agent: Googlebot\nDisallow: /\n", "/x", True),  # not for us
        ("", "/x", True),
    ],
)
def test_rules(robots: str, path: str, allowed: bool) -> None:
    assert parse(robots).allows(AGENT, f"https://example.com{path}") is allowed


def test_robots_txt_itself_is_always_allowed() -> None:
    assert parse("User-agent: *\nDisallow: /\n").allows(AGENT, "https://example.com/robots.txt")
