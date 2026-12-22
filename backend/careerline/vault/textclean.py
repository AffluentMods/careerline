# SPDX-License-Identifier: Apache-2.0
"""Removing characters that no document, database column, or file format wants.

Text pasted from PDFs and Word files can carry control characters, NULs, and lone
surrogates. Postgres refuses NULs and surrogates, Word files refuse control characters,
and PDFs show them as junk, so they are dropped when text comes in and again on export.
"""

from __future__ import annotations

import re
from typing import Any

# Vertical tab and form feed separate words or lines, so they become a space.
_BREAKS = re.compile(r"[\x0b\x0c]+")
_BAD = re.compile("[\x00-\x08\x0e-\x1f\x7f-\x84\x86-\x9f\ufffe\uffff\ud800-\udfff]")


def clean_text(value: str) -> str:
    """``value`` without control characters and lone surrogates (tabs and newlines stay)."""
    return _BAD.sub("", _BREAKS.sub(" ", value))


def clean_value(value: Any) -> Any:
    """:func:`clean_text` for every string inside a JSON-like value."""
    if isinstance(value, str):
        return clean_text(value)
    if isinstance(value, list):
        return [clean_value(v) for v in value]
    if isinstance(value, dict):
        return {k: clean_value(v) for k, v in value.items()}
    return value
