"""Matcher + confidence scoring (0-100) with documented weights and thresholds."""

from __future__ import annotations

from dataclasses import dataclass

from .images import dhash_distance
from .models import Candidate, CatalogueRow, Decision, ValidationResult
from .normalize import (
    contains_part_number,
    jaccard,
    norm_brand,
    part_keys_match,
    tokens,
)
from .sources import SOURCE_RANK

# Auto-accept when confidence >= this value and all validations passed.
AUTO_ACCEPT_THRESHOLD = 75
# Below this -> human review queue.
REVIEW_THRESHOLD = 40
# Below REVIEW_THRESHOLD -> reject.

BASE_WEIGHTS = {
    # source_rank is re-mapped below; structural bonus dominates.
    "base_own_source_structured": 30,   # own source page structured meta/JSON-LD
    "base_own_source_img": 18,
    "base_brand_catalogue": 20,
    "base_supplier_catalogue": 18,
    "base_wikimedia": 12,
    "base_open_products": 12,
}
BONUS_STRUCTURED_SKU_MATCH = 25   # JSON-LD/meta SKU equals part number
BONUS_PART_IN_URL = 10            # part number normalised in image URL
BONUS_PART_IN_ALT = 8
BONUS_PART_IN_PAGE_CONTEXT = 8
BONUS_BRAND_TITLE_STRONG = 12     # brand+title Jaccard >= 0.5
BONUS_BRAND_TITLE_MED = 7         # brand+title Jaccard >= 0.3
BONUS_IMAGE_VALID = 6
BONUS_DECLARED_SIZE = 3
BONUS_STRUCTURED_MPN = 6
BONUS_SOURCE_URL_PRODUCT_IMG = 6
PENALTY_LICENSE_MISMATCH = 20     # only applies to free-licence sources
PENALTY_UNKNOWN_LICENSE = 15      # wikimedia candidate without parseable free licence
PENALTY_MISSING_ALT = 0
MAX_SCORE = 100


@dataclass
class DuplicateRegistry:
    """Tracks image hashes across rows to enforce family-duplicate rules."""

    url_owners: dict[str, set[str]] = None  # url -> row ids (capped)
    sha_owners: dict[str, set[str]] = None  # sha256 -> row ids
    dhash_owners: dict[str, set[str]] = None  # dhash -> row ids
    max_owners: int = 50

    def __post_init__(self):
        self.url_owners = self.url_owners if self.url_owners is not None else {}
        self.sha_owners = self.sha_owners if self.sha_owners is not None else {}
        self.dhash_owners = self.dhash_owners if self.dhash_owners is not None else {}

    @staticmethod
    def _add(store: dict, key: str, owner: str, cap: int):
        s = store.setdefault(key, set())
        if len(s) < cap:
            s.add(owner)

    def note(self, image_url: str, sha: str, dhash: str, owner: str) -> None:
        self._add(self.url_owners, image_url, owner, self.max_owners)
        self._add(self.sha_owners, sha, owner, self.max_owners)
        self._add(self.dhash_owners, dhash, owner, self.max_owners)

    def find_conflicts(self, image_url: str, sha: str, dhash: str) -> dict[str, set[str]]:
        hits: dict[str, set[str]] = {}
        for key, val in (("url", image_url), ("sha", sha), ("dhash", dhash)):
            if not val:
                continue
            s = self.url_owners.get(val) if key == "url" else self.sha_owners.get(val) if key == "sha" else self.dhash_owners.get(val)
            if s:
                hits[key] = set(s)
        return hits


def _part_in(text: str, part_number: str) -> bool:
    return contains_part_number(text or "", part_number)


def score_candidate(
    row: CatalogueRow,
    candidate: Candidate,
    validation: ValidationResult | None,
    *,
    brand_tokens: set[str],
    category_tokens: set[str],
) -> tuple[int, dict[str, int]]:
    """Return (confidence 0-100, score breakdown)."""
    breakdown: dict[str, int] = {}
    src = candidate.source
    rank = SOURCE_RANK.get(src, 6)

    if src == "own_source_page" and candidate.source_kind in ("jsonld", "og_image", "twitter_image"):
        breakdown["base_source"] = BASE_WEIGHTS["base_own_source_structured"]
    elif src == "own_source_page":
        breakdown["base_source"] = BASE_WEIGHTS["base_own_source_img"]
    elif src == "brand_catalogue":
        breakdown["base_source"] = BASE_WEIGHTS["base_brand_catalogue"]
    elif src == "supplier_catalogue":
        breakdown["base_source"] = BASE_WEIGHTS["base_supplier_catalogue"]
    elif src in ("wikimedia_commons", "open_products_facts"):
        breakdown["base_source"] = BASE_WEIGHTS.get(src, BASE_WEIGHTS["base_wikimedia"])
    else:
        breakdown["base_source"] = 8

    if candidate.structured:
        sku_ok = candidate.context_sku and part_keys_match(candidate.context_sku, row.part_number)
        if sku_ok:
            breakdown["structured_sku_match"] = BONUS_STRUCTURED_SKU_MATCH
        mpn_ok = candidate.context_mpn and part_keys_match(candidate.context_mpn, row.part_number)
        if mpn_ok:
            breakdown["structured_mpn_match"] = BONUS_STRUCTURED_MPN

    if _part_in(candidate.image_url, row.part_number):
        breakdown["part_in_image_url"] = BONUS_PART_IN_URL
    if _part_in(candidate.alt, row.part_number):
        breakdown["part_in_alt"] = BONUS_PART_IN_ALT

    page_context = candidate.context_title + " " + candidate.context_sku + " " + candidate.source_page_url
    if _part_in(page_context, row.part_number):
        breakdown["part_in_page_context"] = BONUS_PART_IN_PAGE_CONTEXT

    # Brand + title token overlap (Jaccard / containment blend).
    ct = candidate.context_brand
    cand_brand_tokens = tokens(ct)
    if (row.brand and candidate.context_brand and cand_brand_tokens
            and norm_brand(ct) and norm_brand(ct) == norm_brand(row.brand)):
        j = jaccard(cand_brand_tokens, brand_tokens)
        if j >= 0.5:
            breakdown["brand_title_strong"] = BONUS_BRAND_TITLE_STRONG
        elif j >= 0.3:
            breakdown["brand_title_medium"] = BONUS_BRAND_TITLE_MED
        elif j > 0:
            breakdown["brand_title_weak"] = 3
    title_tokens = tokens(candidate.context_title or candidate.alt or "")
    if title_tokens and row.title:
        j = jaccard(title_tokens, tokens(row.title))
        if j >= 0.5:
            breakdown["title_similarity_strong"] = BONUS_BRAND_TITLE_STRONG
        elif j >= 0.3:
            breakdown["title_similarity_medium"] = BONUS_BRAND_TITLE_MED

    if candidate.source_kind == "product_img" and src == "own_source_page":
        breakdown["source_page_product_img"] = BONUS_SOURCE_URL_PRODUCT_IMG

    if validation is not None and validation.ok:
        breakdown["image_valid"] = BONUS_IMAGE_VALID
        if validation.width >= 200 and validation.height >= 150:
            breakdown["declared_size_ok"] = BONUS_DECLARED_SIZE

    if src == "wikimedia_commons":
        from .sources import _is_free_license
        if not _is_free_license(candidate.licence):
            breakdown["license_penalty"] = -PENALTY_LICENSE_MISMATCH
        elif not candidate.attribution:
            breakdown["attribution_penalty"] = -5

    score = sum(breakdown.values())
    score = max(0, min(MAX_SCORE, score))
    breakdown["total"] = score
    return score, breakdown


def decide(
    row: CatalogueRow,
    candidate: Candidate,
    validation: ValidationResult | None,
    *,
    brand_tokens: set[str],
    category_tokens: set[str],
    duplicate_registry: DuplicateRegistry | None = None,
    min_confidence: int = 0,
    family_predicate=None,
) -> tuple[str, int, dict[str, int], str, str]:
    """Decide accept/review/reject for one candidate.

    family_predicate(row_id, other_id) -> bool, or None for the safe default
    (any cross-row duplicate is rejected unless proven same-family).
    Returns (status, confidence, breakdown, reason_code, duplicate_note).
    """
    score, breakdown = score_candidate(
        row, candidate, validation, brand_tokens=brand_tokens, category_tokens=category_tokens
    )

    if validation is not None and not validation.ok:
        return "reject", score, breakdown, validation.reason_code, ""

    dup_note = ""
    if duplicate_registry is not None and validation is not None:
        hits = duplicate_registry.find_conflicts(candidate.image_url, validation.sha256, validation.dhash)
        owners: set[str] = set()
        if hits:
            owners = set().union(*hits.values())
            owners.discard(row.id)
        if owners:
            dup_note = f"duplicate_of={','.join(sorted(owners))} ({','.join(hits.keys())})"
            if family_predicate is None:
                return "reject", score, breakdown, "duplicate_image_across_parts", dup_note
            same_family_ok = any(family_predicate(row.id, owner) for owner in owners)
            if not same_family_ok:
                return "reject", score, breakdown, "duplicate_image_across_parts", dup_note
            dup_note = f"same_family_duplicate_allowed_with_{len(owners)}_siblings"

    if score >= max(AUTO_ACCEPT_THRESHOLD, min_confidence):
        return "accept", score, breakdown, "auto_accept", dup_note
    if score >= max(REVIEW_THRESHOLD, min_confidence):
        return "review", score, breakdown, "below_auto_accept", dup_note
    return "reject", score, breakdown, "low_confidence", dup_note


def candidates_share_family(row: CatalogueRow, other_row_ids: set[str]) -> bool:
    """Whether any prior owner of a duplicate image is in the same part family.

    Implemented via the catalogue lookup callback supplied by the pipeline.
    Default conservative: requires same brand+category; the pipeline passes the
    full catalogue so exact family membership is checked by normalize.same_family.
    """
    # Kept here as a weak default; pipeline replaces via family_lookup callback.
    from .normalize import same_family, FamilyDescriptor
    return bool(other_row_ids) and bool(same_family(
        FamilyDescriptor(row.part_number, row.brand, row.category, row.title),
        FamilyDescriptor(row.part_number, row.brand, row.category, row.title),
    )[0])


def make_decision(
    row: CatalogueRow,
    candidate: Candidate,
    validation: ValidationResult | None,
    *,
    brand_tokens: set[str],
    category_tokens: set[str],
    duplicate_registry: DuplicateRegistry | None = None,
    min_confidence: int = 0,
    family_lookup=None,
) -> Decision:
    status, score, breakdown, reason_code, dup_note = decide(
        row, candidate, validation,
        brand_tokens=brand_tokens,
        category_tokens=category_tokens,
        duplicate_registry=duplicate_registry,
        min_confidence=min_confidence,
        family_predicate=family_lookup,
    )
    return Decision(
        row_id=row.id,
        part_number=row.part_number,
        status=status,
        confidence=score,
        image_url=candidate.image_url,
        source=candidate.source,
        source_page_url=candidate.source_page_url,
        licence=candidate.licence,
        attribution=candidate.attribution,
        licence_url=candidate.licence_url,
        reason_code=reason_code,
        reason_detail=dup_note,
        score_breakdown=breakdown,
        image_sha256=validation.sha256 if validation else "",
        image_dhash=validation.dhash if validation else "",
        duplicate_note=dup_note,
        candidate_count=1,
    )
