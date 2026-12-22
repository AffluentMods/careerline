# SPDX-License-Identifier: Apache-2.0
"""Per-model prices for cost estimates (USD per million tokens, first-party API rates).

Estimates only: they ignore prompt caching discounts and long-context tiers. For models
not listed (OpenAI-compatible endpoints) the user can enter a price in Settings; without
one, calls show tokens but no cost, and a monthly budget can't be kept. Ollama runs
locally and is free.
"""

from __future__ import annotations

import re

# (input $/MTok, output $/MTok). Source: Anthropic's published pricing (2026-10).
PRICES: dict[str, tuple[float, float]] = {
    "claude-fable-5-1": (10.00, 50.00),
    "claude-fable-5": (10.00, 50.00),
    "claude-opus-5-5": (4.00, 20.00),
    "claude-opus-5": (5.00, 25.00),
    "claude-opus-4-8": (5.00, 25.00),
    "claude-opus-4-7": (5.00, 25.00),
    "claude-opus-4-6": (5.00, 25.00),
    "claude-sonnet-5-5": (2.00, 10.00),
    "claude-sonnet-5": (2.00, 10.00),
    "claude-sonnet-4-6": (3.00, 15.00),
    "claude-haiku-5-5": (0.10, 0.50),
    "claude-haiku-4-5": (1.00, 5.00),
}


Price = tuple[float, float]

# "claude-haiku-4-5-20251001", "claude-opus-5@20260101", "...-latest": the same model.
_DATED = re.compile(r"(?:[-@]\d{8}|[-@]\d{4}-\d{2}-\d{2}|-latest)$")


def price_for(provider: str, model: str, own: Price | None = None) -> Price | None:
    """Dollars per million tokens (input, output), or None when nobody knows.

    ``own`` is the price the user typed in. It wins for endpoints of their choosing;
    Anthropic's published prices win for Anthropic."""
    if provider == "ollama":
        return (0.0, 0.0)
    name = model.rsplit("/", 1)[-1]
    listed = PRICES.get(name) or PRICES.get(_DATED.sub("", name))
    return (listed or own) if provider == "anthropic" else (own or listed)


def cost_micros(
    provider: str, model: str, input_tokens: int, output_tokens: int, own: Price | None = None
) -> int | None:
    """Estimated cost in micro-dollars (1e-6 USD), or None when unknown."""
    price = price_for(provider, model, own)
    if price is None:
        return None
    return round(input_tokens * price[0] + output_tokens * price[1])


def format_usd(micros: int | None) -> str:
    if micros is None:
        return "unknown"
    return f"${micros / 1_000_000:,.4f}"
