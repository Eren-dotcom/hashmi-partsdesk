"""Legal source adapters. Each returns ranked Candidate lists for one row.

Ranked by expected specificity/identity of the image:
  1. source_url page (structured meta / JSON-LD / main img)
  2. manufacturer/brand official catalogue page
  3. supplier/distributor (ToS+robots verified allowlist only)
  4. Wikimedia Commons (free licences only, with attribution)
  5. Open Products Facts / Open Food Facts (low coverage for auto/industrial)

Coverage estimates and legality notes are documented in REPORT.md.
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from urllib.parse import quote, urlencode, urlparse

from .htmlparse import parse_page
from .http_client import HttpClient
from .images import suspicious_tokens
from .models import Candidate, CatalogueRow
from .normalize import contains_part_number, norm_brand, normalize_part_number, tokens
from .policy import SupplierAllowlist
from .transport import FetchError

SOURCE_RANK: dict[str, int] = {
    "own_source_page": 1,
    "brand_catalogue": 2,
    "supplier_catalogue": 3,
    "wikimedia_commons": 4,
    "open_products_facts": 5,
}

FREE_LICENSE_PREFIXES = (
    "cc0", "cc by", "cc-by", "cc by-sa", "cc-by-sa", "gfdl", "public domain",
    "pdm", "art modified", "artistic", "by-sa", "by ", "0bsd", "mit", "bsd", "odc", "cc-pd",
)
FREE_LICENSE_HINTS = ("cc0", "public domain", "gfdl", "cc-by", "cc by-sa", "pdm", "artistic")

# Search URL templates. We do NOT scrape Google Images; brand/supplier searches
# target the site's own catalogue search endpoints listed in the allowlist.
BRAND_SEARCH_TEMPLATES: dict[str, str] = {
    "example-brand.com": "https://www.example-brand.com/search?q={part}",
    "example-manufacturer.com": "https://www.example-manufacturer.com/catalog?q={part}",
}

# Demo/offline templates keyed by brand name so the local fixture server can
# stand in for a brand domain without any external network access.
BRAND_NAME_TEMPLATES: dict[str, str] = {
    "EXAMPLE BRAND": "http://127.0.0.1:{port}/pages/brand-search.html",
    "EXAMPLE MANUFACTURER": "http://127.0.0.1:{port}/pages/brand-search3.html",
}

WIKIMEDIA_API = "https://commons.wikimedia.org/w/api.php"


@dataclass
class SourceResult:
    source: str
    rank: int
    candidates: list[Candidate] = field(default_factory=list)
    note: str = ""
    fetch_errors: int = 0


def _blocked_by_policy(url: str, client: HttpClient, supplier_allowlist: SupplierAllowlist | None) -> tuple[bool, str]:
    """robots.txt + ToS/allowlist gate shared by image and page fetches."""
    domain = urlparse(url).netloc.lower()
    if domain.startswith("commons.wikimedia.org"):
        return False, ""
    if domain.startswith(("world.openproductsfacts.org", "world.openfoodfacts.org", "openproductsfacts.org", "openfoodfacts.org")):
        return False, ""
    if domain in ("", "localhost", "127.0.0.1", "[::1]") or url.startswith("file://") or domain.startswith("127.") or domain.startswith("[::1]"):
        return False, ""
    v = client.robots.check(url)
    if not v.allowed:
        return True, f"robots_disallow({v.reason})"
    rule = supplier_allowlist.get(url) if supplier_allowlist else None
    if rule and rule.enabled and rule.tos_verified and rule.robots_verified:
        return False, ""
    if rule:
        return True, f"supplier_rule({rule.domain})"
    # Brand domains need no allowlist entry unless ToS forbids scraping; robots.txt
    # was already checked above. Unlisted supplier domains are refused by default.
    brand = False
    if domain.endswith(("example-brand.com", "example-manufacturer.com")):
        brand = True
    if not brand:
        return True, "domain_not_in_allowlist"
    return False, ""


class OwnSourcePageAdapter:
    """Extracts candidate images from the part's own source_url page."""

    name = "own_source_page"

    def fetch(self, row: CatalogueRow, client: HttpClient, **_kw) -> SourceResult:
        result = SourceResult(self.name, SOURCE_RANK["own_source_page"])
        if not row.source_url:
            result.note = "no source_url"
            return result
        url = row.source_url
        blocked, why = _blocked_by_policy(url, client, None)
        if blocked:
            result.note = why
            return result
        try:
            resp = client.fetch(url, kind="html")
        except FetchError as exc:
            result.fetch_errors += 1
            result.note = f"fetch_error:{exc.code}"
            return result
        page = parse_page(resp.body.decode("utf-8", errors="replace"), resp.final_url)
        for img in page.images:
            if suspicious_tokens(img.url, img.alt):
                continue
            result.candidates.append(
                Candidate(
                    image_url=img.url,
                    source=self.name,
                    source_page_url=resp.final_url,
                    source_kind=img.source_kind,
                    alt=img.alt,
                    structured=img.structured,
                    context_sku=img.context_sku,
                    context_mpn=img.context_mpn,
                    context_brand=img.context_brand,
                    context_title=img.context_title,
                    declared_width=img.declared_width,
                    declared_height=img.declared_height,
                )
            )
        return result


class BrandCatalogueAdapter:
    """Manufacturer/brand official catalogue pages matched by exact part number."""

    name = "brand_catalogue"

    def fetch(self, row: CatalogueRow, client: HttpClient, **_kw) -> SourceResult:
        result = SourceResult(self.name, SOURCE_RANK["brand_catalogue"])
        part = normalize_part_number(row.part_number or row.oem)
        if not part or not row.brand:
            result.note = "no part_number or brand"
            return result
        host = urlparse(row.source_url).netloc.lower() if row.source_url else ""
        templates = BRAND_SEARCH_TEMPLATES
        port = int(getattr(client, "fixture_port", 8777) or 8777)
        if host in templates:
            url = templates[host].format(part=quote(row.part_number))
        elif row.brand and row.brand.upper() in BRAND_NAME_TEMPLATES:
            url = BRAND_NAME_TEMPLATES[row.brand.upper()].format(
                part=quote(row.part_number), port=port
            )
        else:
            # Deterministic demo/default brand search only for known demo domains.
            if not (host.endswith("example-brand.com") or host.endswith("example-manufacturer.com")):
                result.note = "no_brand_catalogue_url_for_domain"
                return result
            suffix = "example-manufacturer.com" if "manufacturer" in host else "example-brand.com"
            url = f"https://www.{suffix}/search?q={quote(row.part_number)}"
        blocked, why = _blocked_by_policy(url, client, None)
        if blocked:
            result.note = why
            return result
        try:
            resp = client.fetch(url, kind="html")
        except FetchError as exc:
            result.fetch_errors += 1
            result.note = f"fetch_error:{exc.code}"
            return result
        page = parse_page(resp.body.decode("utf-8", errors="replace"), resp.final_url)
        for img in page.images:
            if suspicious_tokens(img.url, img.alt):
                continue
            structured_match = bool(img.context_sku and contains_part_number(img.context_sku, row.part_number))
            in_page = contains_part_number(page.title + " " + page.text, row.part_number)
            if not (structured_match or in_page or img.structured):
                continue
            result.candidates.append(
                Candidate(
                    image_url=img.url,
                    source=self.name,
                    source_page_url=resp.final_url,
                    source_kind=img.source_kind,
                    alt=img.alt,
                    structured=img.structured,
                    context_sku=img.context_sku,
                    context_mpn=img.context_mpn,
                    context_brand=img.context_brand,
                    context_title=img.context_title,
                    declared_width=img.declared_width,
                    declared_height=img.declared_height,
                )
            )
        return result


class SupplierCatalogueAdapter:
    """Supplier/distributor catalogue pages: ToS+robots allowlist ONLY."""

    name = "supplier_catalogue"

    def fetch(self, row: CatalogueRow, client: HttpClient, supplier_allowlist: SupplierAllowlist | None = None, **_kw) -> SourceResult:
        result = SourceResult(self.name, SOURCE_RANK["supplier_catalogue"])
        if supplier_allowlist is None:
            result.note = "no_supplier_allowlist_configured"
            return result
        rule = supplier_allowlist.get(row.source_url) if row.source_url else None
        if rule is None:
            result.note = "row_source_domain_not_in_allowlist"
            return result
        if not (rule.enabled and rule.tos_verified and rule.robots_verified):
            result.note = "supplier_rule_not_verified"
            return result
        url = row.source_url
        if rule.search_url_template and normalize_part_number(row.part_number):
            url = rule.search_url_template.format(
                part=quote(row.part_number), **{"q": quote(row.part_number)}
            )
        blocked, why = _blocked_by_policy(url, client, supplier_allowlist)
        if blocked:
            result.note = why
            return result
        try:
            resp = client.fetch(url, kind="html", strict_supplier=True)
        except FetchError as exc:
            result.fetch_errors += 1
            result.note = f"fetch_error:{exc.code}"
            return result
        page = parse_page(resp.body.decode("utf-8", errors="replace"), resp.final_url)
        for img in page.images:
            if suspicious_tokens(img.url, img.alt):
                continue
            match = contains_part_number(page.title + " " + page.text + " " + (img.context_sku or ""), row.part_number)
            if not match:
                continue
            cand = Candidate(
                image_url=img.url,
                source=self.name,
                source_page_url=resp.final_url,
                source_kind=img.source_kind,
                alt=img.alt,
                structured=img.structured,
                context_sku=img.context_sku,
                context_mpn=img.context_mpn,
                context_brand=img.context_brand,
                context_title=img.context_title,
                declared_width=img.declared_width,
                declared_height=img.declared_height,
            )
            if rule.attribution_required and rule.attribution_template:
                cand.attribution = rule.attribution_template.format(
                    domain=rule.domain, part=row.part_number, source_page_url=resp.final_url
                )
            result.candidates.append(cand)
        return result


class WikimediaCommonsAdapter:
    """Wikimedia Commons: freely-licensed images only, with licence + attribution."""

    name = "wikimedia_commons"

    def fetch(self, row: CatalogueRow, client: HttpClient, **_kw) -> SourceResult:
        result = SourceResult(self.name, SOURCE_RANK["wikimedia_commons"])
        if not row.brand or not row.title:
            result.note = "no_brand_or_title"
            return result
        query = f"{row.brand} {row.title}".strip()
        params = urlencode({
            "action": "query",
            "generator": "search",
            "gsrnamespace": 6,
            "gsrsearch": query,
            "gsrlimit": 25,
            "prop": "imageinfo",
            "iiprop": "url|extmetadata|size",
            "iiurlwidth": "800",
            "format": "json",
        })
        try:
            resp = client.fetch(f"{WIKIMEDIA_API}?{params}", kind="html")
            data = json.loads(resp.body.decode("utf-8", errors="replace"))
        except (FetchError, ValueError) as exc:
            result.fetch_errors += 1
            result.note = f"fetch_error:{getattr(exc, 'code', 'json')}"
            return result
        pages = (data.get("query") or {}).get("pages") or {}
        for page in pages.values():
            info = (page.get("imageinfo") or [{}])[0]
            meta = info.get("extmetadata") or {}
            lic = (meta.get("LicenseShortName") or {}).get("value", "")
            lic_url = (meta.get("LicenseUrl") or {}).get("value", "")
            artist = (meta.get("Artist") or {}).get("value", "")
            attr_req = (meta.get("AttributionRequired") or {}).get("value", "false").lower() == "true"
            thumb = info.get("thumburl") or info.get("url")
            if not thumb:
                continue
            if not _is_free_license(lic):
                continue
            attribution = f"'{meta.get('ImageTitle', {}).get('value', page.get('title', ''))}' by {artist}".strip()
            if attr_req:
                attribution += "; CC attribution required; " + (lic_url or "license page")
            elif lic:
                attribution += f"; {lic}"
            result.candidates.append(
                Candidate(
                    image_url=thumb,
                    source=self.name,
                    source_page_url=f"https://commons.wikimedia.org/wiki/{quote(page.get('title', '').replace(' ', '_'))}",
                    source_kind="wikimedia",
                    licence=lic,
                    licence_url=lic_url,
                    attribution=attribution,
                    declared_width=int(info.get("width", 0) or 0),
                    declared_height=int(info.get("height", 0) or 0),
                )
            )
        return result


def _is_free_license(lic: str) -> bool:
    low = (lic or "").lower()
    if not low:
        return False
    return any(hint in low for hint in FREE_LICENSE_HINTS)


class OpenProductsFactsAdapter:
    """Open Products Facts / Open Food Facts: barcode lookup, low industrial coverage."""

    name = "open_products_facts"

    def fetch(self, row: CatalogueRow, client: HttpClient, **_kw) -> SourceResult:
        result = SourceResult(self.name, SOURCE_RANK["open_products_facts"])
        barcode = normalize_part_number(row.part_number)
        if not barcode or not barcode.isdigit() or len(barcode) > 14:
            result.note = "no_numeric_barcode"
            return result
        url = f"https://world.openproductsfacts.org/api/v3/product/{barcode}.json?fields=code,product_name,brands,images"
        try:
            resp = client.fetch(url, kind="html")
            data = json.loads(resp.body.decode("utf-8", errors="replace"))
        except (FetchError, ValueError) as exc:
            result.fetch_errors += 1
            result.note = f"fetch_error:{getattr(exc, 'code', 'json')}"
            return result
        if data.get("status") != 1 or not data.get("product"):
            result.note = "product_not_found"
            return result
        prod = data["product"]
        images = prod.get("images") or {}
        for key, val in images.items():
            if not isinstance(val, dict) or not val.get("url"):
                continue
            if not (val.get("url", "").lower().endswith((".jpg", ".jpeg", ".png", ".webp", ".gif"))):
                continue
            result.candidates.append(
                Candidate(
                    image_url=val["url"],
                    source=self.name,
                    source_page_url=f"https://world.openproductsfacts.org/product/{barcode}",
                    source_kind="opf",
                    licence="CC BY-SA 3.0 (Open Products Facts database)",
                    attribution=f"Open Products Facts ({prod.get('brands') or row.brand}), CC BY-SA 3.0",
                    licence_url="https://world.openproductsfacts.org/data",
                    declared_width=int(val.get("width", 0) or 0),
                    declared_height=int(val.get("height", 0) or 0),
                )
            )
        if not result.candidates:
            result.note = "no_images_in_product"
        return result


DEFAULT_ADAPTERS = [
    OwnSourcePageAdapter(),
    BrandCatalogueAdapter(),
    SupplierCatalogueAdapter(),
    WikimediaCommonsAdapter(),
    OpenProductsFactsAdapter(),
]
