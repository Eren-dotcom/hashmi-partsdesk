"""Part-number normalisation, token similarity, and part-family rules."""

from __future__ import annotations

import re
from typing import Iterable

SEPARATORS = re.compile(r"[\s\-_./\\:+(),#*]+")
NON_ALNUM = re.compile(r"[^a-z0-9]+")
CONFUSABLES = str.maketrans({"O": "0", "I": "1", "L": "1", "B": "8", "S": "5"})

STOPWORDS = frozenset(
    {
        "a", "an", "and", "as", "at", "by", "for", "from", "in", "is", "it",
        "new", "of", "on", "or", "oem", "part", "parts", "product", "replacement",
        "the", "to", "with", "genuine", "original", "aftermarket", "fit",
        "fits", "compatible", "assembly", "kit", "set", "unit", "item",
        "image", "photo", "pictures", "picture", "view", "front", "back",
        "no", "id", "type", "model", "series", "brand", "code", "number",
        "auto", "car", "vehicle", "industrial", "heavy", "duty",
    }
)


def normalize_part_number(value: str) -> str:
    """Uppercase, strip separators/spaces, drop leading zeros per digit group.

    'AB-0012.34 / X' -> 'AB1234X'; '00012345' -> '12345'; 'ab_1234' -> 'AB1234'.
    """
    if not value:
        return ""
    groups = [g for g in SEPARATORS.sub(" ", value.strip().upper()).split(" ") if g]
    out = []
    for g in groups:
        if g.isdigit():
            g = g.lstrip("0") or "0"
        out.append(g)
    s = "".join(out)
    # Strip leading zeros in the digit run after letters ("AB001234" -> "AB1234").
    s = re.sub(r"(?<=[A-Z])0+(?=\d)", "", s)
    return s


def part_number_variants(value: str) -> set[str]:
    """Normalised keys including leading-zero and common OCR/confusable variants."""
    base = normalize_part_number(value)
    if not base:
        return set()
    variants = {base}
    if base.isdigit():
        variants.add(base.lstrip("0") or "0")
    conf = base.translate(CONFUSABLES)
    variants.add(conf)
    variants.add(conf.lstrip("0") or "0")
    return {v for v in variants if v}


def part_keys_match(a: str, b: str) -> bool:
    return bool(part_number_variants(a) & part_number_variants(b))


def tokens(text: str) -> set[str]:
    """Lowercase alphanumeric tokens, stopwords and 1-char tokens removed."""
    if not text:
        return set()
    return {
        t for t in NON_ALNUM.split(text.lower())
        if len(t) >= 2 and t not in STOPWORDS and not t.isdigit()
    }


def jaccard(a: Iterable[str] | set[str], b: Iterable[str] | set[str]) -> float:
    sa, sb = set(a), set(b)
    if not sa or not sb:
        return 0.0
    return len(sa & sb) / len(sa | sb)


def containment(a: Iterable[str] | set[str], b: Iterable[str] | set[str]) -> float:
    """Token containment against the smaller set (1.0 when one is a subset)."""
    sa, sb = set(a), set(b)
    if not sa or not sb:
        return 0.0
    return len(sa & sb) / min(len(sa), len(sb))


def title_similarity(a: str, b: str) -> float:
    """Blend of containment (0.6) and Jaccard (0.4) over cleaned tokens."""
    ta, tb = tokens(a), tokens(b)
    if not ta or not tb:
        return 0.0
    return round(0.6 * containment(ta, tb) + 0.4 * jaccard(ta, tb), 4)


def norm_brand(value: str) -> str:
    return re.sub(r"[^a-z0-9]", "", (value or "").lower())


def part_prefix_ratio(a: str, b: str) -> float:
    """Longest common prefix / shorter length for two normalised part numbers."""
    na, nb = normalize_part_number(a), normalize_part_number(b)
    if not na or not nb:
        return 0.0
    n = min(len(na), len(nb))
    i = 0
    while i < n and na[i] == nb[i]:
        i += 1
    return i / n


def contains_part_number(haystack: str, part_number: str) -> bool:
    """Check for a normalised part number inside free text/URL/filename."""
    key = normalize_part_number(part_number)
    if len(key) < 3:
        return False
    hay = normalize_part_number(haystack or "")
    return key in hay or any(v in hay for v in part_number_variants(part_number) if len(v) >= 4)


def same_family(
    a: "FamilyDescriptor", b: "FamilyDescriptor"
) -> tuple[bool, str]:
    """Two images may be shared across parts only within the same part family.

    Rule (all required): same normalised brand (both non-empty), same normalised
    category (both non-empty), AND either title-token Jaccard >= 0.45 OR
    normalised part-number prefix ratio >= 0.60.
    """
    if not a.brand or not b.brand or norm_brand(a.brand) != norm_brand(b.brand):
        return False, "brand_mismatch_or_missing"
    if not a.category or not b.category or a.category.strip().lower() != b.category.strip().lower():
        return False, "category_mismatch_or_missing"
    tj = jaccard(tokens(a.title), tokens(b.title))
    pr = part_prefix_ratio(a.part_number, b.part_number)
    if tj >= 0.45:
        return True, f"same_family_title_jaccard={tj:.2f}"
    if pr >= 0.60:
        return True, f"same_family_part_prefix={pr:.2f}"
    return False, f"different_family(jaccard={tj:.2f},prefix={pr:.2f})"


class FamilyDescriptor:
    """Minimal shape needed by same_family."""

    def __init__(self, part_number: str, brand: str, category: str, title: str):
        self.part_number = part_number
        self.brand = brand
        self.category = category
        self.title = title
