"""Shared data models for the image-enrichment pipeline."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any


@dataclass
class CatalogueRow:
    id: str
    part_number: str
    oem: str = ""
    brand: str = ""
    title: str = ""
    category: str = ""
    source_url: str = ""
    image_url: str = ""

    @classmethod
    def from_csv(cls, d: dict[str, str]) -> "CatalogueRow":
        def g(k: str) -> str:
            return (d.get(k) or "").strip()

        return cls(
            id=g("id"),
            part_number=g("part_number"),
            oem=g("oem"),
            brand=g("brand"),
            title=g("title"),
            category=g("category"),
            source_url=g("source_url"),
            image_url=g("image_url"),
        )

    def as_dict(self) -> dict[str, str]:
        return {
            "id": self.id,
            "part_number": self.part_number,
            "oem": self.oem,
            "brand": self.brand,
            "title": self.title,
            "category": self.category,
            "source_url": self.source_url,
            "image_url": self.image_url,
        }


@dataclass
class Candidate:
    """One image candidate extracted from one legal source."""

    image_url: str
    source: str
    source_page_url: str
    source_kind: str = "img"
    alt: str = ""
    licence: str = ""
    attribution: str = ""
    licence_url: str = ""
    structured: bool = False
    context_sku: str = ""
    context_mpn: str = ""
    context_brand: str = ""
    context_title: str = ""
    context_text: str = ""
    declared_width: int = 0
    declared_height: int = 0
    extra: dict[str, Any] = field(default_factory=dict)


@dataclass
class ValidationResult:
    ok: bool
    reason_code: str = ""
    reason: str = ""
    width: int = 0
    height: int = 0
    fmt: str = ""
    content_type: str = ""
    byte_size: int = 0
    sha256: str = ""
    dhash: str = ""


@dataclass
class Decision:
    row_id: str
    part_number: str
    status: str  # accept | review | reject
    confidence: int = 0
    image_url: str = ""
    source: str = ""
    source_page_url: str = ""
    licence: str = ""
    attribution: str = ""
    licence_url: str = ""
    reason_code: str = ""
    reason_detail: str = ""
    score_breakdown: dict[str, int] = field(default_factory=dict)
    image_sha256: str = ""
    image_dhash: str = ""
    duplicate_note: str = ""
    candidate_count: int = 0
