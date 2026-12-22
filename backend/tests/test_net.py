# SPDX-License-Identifier: Apache-2.0
"""Outbound requests: redirects, headers, time limits, and errors that all look the same."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Callable

import httpx
import pytest

from careerline.discovery.adapters import SourceError, run_adapter
from careerline.discovery.page_import import ImportRefused, import_url
from careerline.net import FetchError, SafeFetcher
from tests.fake_web import JOB_PAGE, PUBLIC_IP, RSS, FakeWeb

HTML = {"content-type": "text/html"}


async def _public(host: str, port: int) -> list[str]:
    return [PUBLIC_IP]


def fetcher(handler: Callable[[httpx.Request], httpx.Response], **kw: object) -> SafeFetcher:
    return SafeFetcher(transport=httpx.MockTransport(handler), resolver=_public, **kw)  # type: ignore[arg-type]


async def _code(f: SafeFetcher, url: str = "https://a.example/", **kw: object) -> str:
    with pytest.raises(FetchError) as err:
        await f.request("GET", url, **kw)  # type: ignore[arg-type]
    return err.value.code


async def test_keys_stay_with_the_site_they_were_for() -> None:
    seen: list[tuple[str, dict[str, str]]] = []

    def handler(r: httpx.Request) -> httpx.Response:
        seen.append((r.headers["host"], dict(r.headers)))
        if r.url.path == "/start":
            return httpx.Response(302, headers={"location": "/same"})
        if r.headers["host"] == "a.example":
            return httpx.Response(302, headers={"location": "https://b.example/x"})
        return httpx.Response(200, text="ok")

    await fetcher(handler).get(
        "https://a.example/start",
        headers={"Authorization": "secret", "X-Key": "k", "Accept": "x/y"},
    )
    assert [h for h, _ in seen] == ["a.example", "a.example", "b.example"]
    assert seen[1][1]["authorization"] == "secret"
    assert "authorization" not in seen[2][1] and "x-key" not in seen[2][1]
    assert seen[2][1]["accept"] == "x/y"


async def test_a_body_is_never_sent_to_another_site() -> None:
    hosts: list[str] = []

    def handler(r: httpx.Request) -> httpx.Response:
        hosts.append(r.headers["host"])
        return httpx.Response(307, headers={"location": "https://b.example/x"})

    with pytest.raises(FetchError) as err:
        await fetcher(handler).post("https://a.example/", json={"token": "secret"})
    assert err.value.code == "redirected" and hosts == ["a.example"]


async def test_see_other_becomes_a_get_without_the_body() -> None:
    seen: list[tuple[str, bytes]] = []

    def handler(r: httpx.Request) -> httpx.Response:
        seen.append((r.method, r.content))
        if r.method == "POST":
            return httpx.Response(303, headers={"location": "/done"})
        return httpx.Response(200)

    await fetcher(handler).post("https://a.example/", content=b"data")
    assert seen == [("POST", b"data"), ("GET", b"")]


async def test_trickling_server_hits_the_deadline() -> None:
    async def drip() -> AsyncIterator[bytes]:
        while True:
            yield b"x"
            await asyncio.sleep(0.01)

    f = fetcher(lambda r: httpx.Response(200, content=drip()), deadline=0.2)
    assert await _code(f) == "timeout"


async def test_every_failure_is_a_fetch_error() -> None:
    async def broken() -> AsyncIterator[bytes]:
        yield b"x"
        raise httpx.ReadError("cut off")

    def fail(r: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("no")

    async def no_dns(host: str, port: int) -> list[str]:
        raise UnicodeError("label too long")

    assert await _code(fetcher(fail)) == "connect_failed"
    assert await _code(fetcher(lambda r: httpx.Response(200, content=broken()))) == "bad_response"
    gzip = {"content-encoding": "gzip"}
    bad = fetcher(lambda r: httpx.Response(200, headers=gzip, stream=httpx.ByteStream(b"nope")))
    assert await _code(bad) == "bad_response"
    for location in ("http://[::1", "https://a.example:99999/", "ftp://a.example/"):
        moved = fetcher(lambda r, to=location: httpx.Response(302, headers={"location": to}))  # type: ignore[misc]
        assert await _code(moved) in ("bad_url", "connect_failed")
    assert await _code(fetcher(fail), "https://a.example:99999/") == "bad_url"
    assert await _code(fetcher(fail), "https://a.example/a b") == "bad_url"
    assert await _code(SafeFetcher(resolver=no_dns)) == "dns_failed"
    loop = fetcher(lambda r: httpx.Response(302, headers={"location": "/again"}))
    assert await _code(loop) == "too_many_redirects"


async def test_import_checks_each_redirect() -> None:
    web = FakeWeb(
        {
            "short.example/x": (302, "", {"location": "https://www.linkedin.com/jobs/view/1"}),
            "short.example/y": (302, "", {"location": "https://careers.example.com/private/1"}),
            "short.example/z": (302, "", {"location": "https://careers.example.com/jobs/1"}),
            "careers.example.com/robots.txt": (200, "User-agent: *\nDisallow: /private\n", {}),
            "careers.example.com/jobs/1": (200, JOB_PAGE, HTML),
            "careers.example.com/private/1": (200, JOB_PAGE, HTML),
        }
    )
    with pytest.raises(ImportRefused) as err:
        await import_url(web.fetcher(), "https://short.example/x")
    assert err.value.code == "site_not_allowed"
    with pytest.raises(ImportRefused) as err:
        await import_url(web.fetcher(), "https://short.example/y")
    assert err.value.code == "robots_disallowed"
    # Neither page was opened.
    asked = {f"{r.headers['host']}{r.url.path}" for r in web.requests}
    assert not any("linkedin" in a for a in asked)
    assert "careers.example.com/private/1" not in asked
    assert (
        await import_url(web.fetcher(), "https://short.example/z")
    ).title == "Incident Responder"


async def test_feeds_check_redirects_and_blocked_sites() -> None:
    web = FakeWeb(
        {
            "feeds.example.org/jobs.rss": (302, "", {"location": "https://www.indeed.com/rss"}),
            "www.indeed.com/rss": (200, RSS, {}),
        }
    )
    for url in ("https://feeds.example.org/jobs.rss", "https://www.indeed.com/rss"):
        with pytest.raises(SourceError) as err:
            await run_adapter(web.fetcher(), "rss", {"url": url}, {})
        assert not err.value.retryable
    assert not any(r.headers["host"] == "www.indeed.com" for r in web.requests)
