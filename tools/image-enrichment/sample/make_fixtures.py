#!/usr/bin/env python3
"""Generate deterministic sample fixtures for the offline image-enrichment demo.

Creates, under this directory's fixtures/:
  - PNG/GIF product images, a logo, banner, 1x1 tracker, blank placeholder,
    tiny image, "minions" unrelated image, duplicate images (bad-family / good-family)
  - HTML pages with og:image / JSON-LD Product / main product <img> / logo / banner
  - robots.txt (allows all) and .meta.json sidecars for status/content-type overrides
  - supplier_allowlist.json (ToS+robots verified entry for the local fixture host)

Run:  python3 make_fixtures.py
Then: python3 -m enrichment.cli --input catalogue.csv --local-fixture-dir fixtures
      --supplier-allowlist supplier_allowlist.json --offline --output out
"""

from __future__ import annotations

import json
import struct
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parent
FIX = ROOT / "fixtures"
PAGES = FIX / "pages"
IMAGES = FIX / "images"


def _lcg(seed: int):
    state = seed & 0xFFFFFFFF
    while True:
        state = (1103515245 * state + 12345) & 0xFFFFFFFF
        yield state


def write_png(path: Path, width: int, height: int, seed: int, base_rgb=(90, 120, 200)) -> None:
    """Minimal 8-bit RGB PNG writer (no third-party deps)."""
    rnd = _lcg(seed)
    raw = bytearray()
    for y in range(height):
        raw.append(0)  # filter: none
        for x in range(width):
            noise = (next(rnd) % 24) - 12
            r = max(0, min(255, base_rgb[0] + (x * 60) // width + noise))
            g = max(0, min(255, base_rgb[1] + (y * 60) // height + noise))
            b = max(0, min(255, base_rgb[2] + ((x + y) * 30) // (width + height) + noise))
            raw += bytes((r, g, b))
    def chunk(ctype: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + ctype + data + struct.pack(">I", zlib.crc32(ctype + data) & 0xFFFFFFFF)
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    png = (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", ihdr)
        + chunk(b"IDAT", zlib.compress(bytes(raw), 9))
        + chunk(b"IEND", b"")
    )
    path.write_bytes(png)


# Distinct 1x1 GIF (NOT on the placeholder denylist) so tracking-pixel rejection
# is exercised distinctly from the canonical blank-placeholder denylist.
GIF_1X1_TRANSPARENT = (
    b"GIF89a\x01\x00\x01\x00\x80\x00\x00\x00\x00\x00\x00!\xf9\x04\x01\x00\x00\x00\x00"
    b",\x00\x00\x00\x00\x01\x00\x01\x00\x00\x02\x02D\x01\x00;"
)


def write_meta(path: Path, status: int = 200, content_type: str | None = None) -> None:
    headers: dict[str, str] = {}
    if content_type:
        headers["Content-Type"] = content_type
    if content_type is None and path.suffix.lower() == ".png":
        headers["Content-Type"] = "image/png"
    elif content_type is None:
        ext = path.suffix.lower()
        headers["Content-Type"] = {
            ".html": "text/html", ".gif": "image/gif", ".json": "application/json",
        }.get(ext, "application/octet-stream")
    (path.with_name(path.name + ".meta.json")).write_text(
        json.dumps({"status": status, "headers": headers}, indent=2), encoding="utf-8"
    )


def product_png(name: str, w: int = 640, h: int = 480, seed: int = 1) -> Path:
    p = IMAGES / name
    write_png(p, w, h, seed, base_rgb=(70, 110, 180))
    write_meta(p)
    return p


def page(name: str, body: str) -> Path:
    p = PAGES / name
    p.write_text(
        "<!doctype html><html><head><meta charset='utf-8'>"
        f"<title>{name}</title></head><body>{body}</body></html>",
        encoding="utf-8",
    )
    write_meta(p)
    return p


def main() -> None:
    for d in (FIX, PAGES, IMAGES):
        d.mkdir(parents=True, exist_ok=True)

    # ---- images -------------------------------------------------------------
    product_png("product-001.png", seed=11)
    product_png("product-002.png", 500, 500, seed=22)
    product_png("product-003.png", seed=33)
    product_png("product-004.png", seed=44)
    product_png("og-only.png", seed=55)
    product_png("no-struct-main.png", seed=66)
    product_png("part-in-url-main.png", seed=77)
    product_png("brand-main.png", seed=88)
    product_png("PN-6677-gearbox.png", seed=109)
    product_png("PN-3355-pad.png", seed=110)
    product_png("supplier-main.png", seed=99)
    product_png("dup-bad.png", seed=101)          # shared across different families
    product_png("dup-good.png", seed=102)         # shared across same family
    product_png("dup-good-alt.png", seed=103)
    product_png("logo.png", 200, 200, seed=104)
    product_png("banner.png", 300, 60, seed=105)
    product_png("tiny.png", 100, 80, seed=106)
    product_png("minions-poster.png", 600, 400, seed=107)
    (IMAGES / "tracker.gif").write_bytes(GIF_1X1_TRANSPARENT)
    write_meta(IMAGES / "tracker.gif")
    (IMAGES / "placeholder.png").write_bytes(
        b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x06\x00\x00\x00"
        b"\x1f\x15\xc4\x89\x00\x00\x00\nIDATx\x9cc\x00\x01\x00\x00\x05\x00\x01\r\n-\xb4\x00\x00"
        b"\x00\x00IEND\xaeB`\x82"
    )
    write_meta(IMAGES / "placeholder.png")
    product_png("wrong-ct.png", seed=108)
    write_meta(IMAGES / "wrong-ct.png", content_type="text/html")

    # ---- pages -------------------------------------------------------------
    # Structured JSON-LD + og:image -> strong accept (H0001)
    page("part-001.html", """
      <script type="application/ld+json">{"@context":"https://schema.org","@type":"Product",
        "name":"Fuel Pump Assembly","brand":"Example Brand","sku":"AB-0012.34",
        "image":"/images/product-001.png"}</script>
      <meta property="og:image" content="/images/product-001.png">
      <img class="product-image" src="/images/product-001.png" alt="AB-0012.34 fuel pump">
    """)

    # JSON-LD sku with leading zeros -> normalised match (H0002)
    page("part-002.html", """
      <script type="application/ld+json">{"@context":"https://schema.org","@type":"Product",
        "name":"Thermostat Kit","brand":"Example Brand","sku":"00012345",
        "image":["/images/product-002.png"]}</script>
      <meta property="og:image" content="/images/product-002.png">
    """)

    # JSON-LD sku mismatch, but og:image + strong brand/title (H0003)
    page("part-003.html", """
      <script type="application/ld+json">{"@context":"https://schema.org","@type":"Product",
        "name":"Oil Filter","brand":"Example Brand","sku":"ZZ-9999",
        "image":"/images/product-003.png"}</script>
      <meta property="og:image" content="/images/og-only.png">
      <img src="/images/og-only.png" alt="Oil Filter for Example Brand engine">
    """)

    # Only main product img, part number in URL + alt (H0004)
    page("part-004.html", """
      <img class="product-image" src="/images/part-in-url-main.png" alt="PN-7788 hydraulic seal kit">
      <h1>PN-7788 Hydraulic Seal Kit</h1>
    """)

    # No structured data at all; main img only (H0025 low-ish -> review)
    page("part-005.html", """
      <img class="product-image" src="/images/no-struct-main.png" alt="Brake Pad Set Example Brand">
    """)

    # Main img with part in URL + alt; no structured data (H0021 -> review)
    page("part-006.html", """
      <h1>PN-3355 Brake Pad Set Front</h1>
      <img class="product-image" src="/images/PN-3355-pad.png" alt="PN-3355 Brake Pad Set">
    """)

    # Brand catalogue search result page (H0005-H0006, H0020 no source_url)
    page("brand-search.html", """
      <h1>Example Brand PN-2233 Alternator</h1>
      <img class="product-image" src="/images/brand-main.png" alt="PN-2233 alternator Example Brand">
      <script type="application/ld+json">{"@context":"https://schema.org","@type":"Product",
        "name":"Alternator","brand":"Example Brand","sku":"PN-2233",
        "image":"/images/brand-main.png"}</script>
      <h2>PN-4455 Alternator</h2>
      <img src="/images/brand-main.png" alt="PN-4455 alternator">
    """)

    # Brand catalogue page 3: no JSON-LD, part in URL + alt -> review
    page("brand-search3.html", """
      <h1>Example Manufacturer PN-6677 Gearbox</h1>
      <img class="product-image" src="/images/PN-6677-gearbox.png" alt="PN-6677 gearbox">
    """)

    # Supplier catalogue page (H0010-H0012)
    page("supplier-page.html", """
      <h1>Distributor PN-5566 Starter Motor</h1>
      <img class="product-image" src="/images/supplier-main.png" alt="PN-5566 starter motor">
      <img class="logo" src="/images/logo.png" alt="logo">
    """)

    # Logo-only page (H0013 reject)
    page("logo-only.html", """
      <meta property="og:image" content="/images/logo.png">
      <img src="/images/logo.png" alt="Example Brand logo">
    """)

    # Tracker-pixel og:image (H0015 reject)
    page("tracker-page.html", """
      <meta property="og:image" content="/images/tracker.gif">
      <img src="/images/tracker.gif" alt="">
    """)

    # Placeholder-hash page (H0016 reject)
    page("placeholder-page.html", """
      <meta property="og:image" content="/images/placeholder.png">
    """)

    # Tiny image page (H0017 reject)
    page("tiny-page.html", """
      <meta property="og:image" content="/images/tiny.png">
    """)

    # Wrong content-type page (H0018 reject)
    page("wrong-ct-page.html", """
      <meta property="og:image" content="/images/wrong-ct.png">
    """)

    # Unrelated "minions" image (H0019 reject)
    page("minions-page.html", """
      <meta property="og:image" content="/images/minions-poster.png">
      <img src="/images/minions-poster.png" alt="minions poster">
    """)

    # Duplicate-bad pages: different brands/categories share one image
    page("dup-bad-a.html", """
      <script type="application/ld+json">{"@context":"https://schema.org","@type":"Product",
        "name":"Brake Rotor","brand":"Example Brand","sku":"DUP-A",
        "image":"/images/dup-bad.png"}</script>
      <meta property="og:image" content="/images/dup-bad.png">
    """)
    page("dup-bad-b.html", """
      <script type="application/ld+json">{"@context":"https://schema.org","@type":"Product",
        "name":"Door Hinge","brand":"Other Brand","sku":"DUP-B",
        "image":"/images/dup-bad.png"}</script>
      <meta property="og:image" content="/images/dup-bad.png">
    """)

    # Duplicate-good pages: same brand+category+family share one image
    page("dup-good-a.html", """
      <script type="application/ld+json">{"@context":"https://schema.org","@type":"Product",
        "name":"Brake Rotor Front","brand":"Example Brand","sku":"DUP-G1",
        "image":"/images/dup-good.png"}</script>
      <meta property="og:image" content="/images/dup-good.png">
    """)
    page("dup-good-b.html", """
      <script type="application/ld+json">{"@context":"https://schema.org","@type":"Product",
        "name":"Brake Rotor Front Heavy Duty","brand":"Example Brand","sku":"DUP-G2",
        "image":"/images/dup-good.png"}</script>
      <meta property="og:image" content="/images/dup-good.png">
    """)

    # No-image page (H0026)
    page("no-image.html", "<h1>Nothing here</h1><p>No images at all.</p>")

    # robots.txt: allows everything on the local fixture host
    (FIX / "robots.txt").write_text("User-agent: *\nAllow: /\n", encoding="utf-8")

    # Supplier allowlist for the local fixture host (demo: ToS+robots verified)
    allowlist = {
        "domains": [
            {
                "domain": "127.0.0.1",
                "enabled": True,
                "tos_verified": True,
                "robots_verified": True,
                "tos_checked_on": "2026-12-01",
                "contact": "demo@example.invalid",
                "allowed_paths": ["/pages/supplier-page.html"],
                "search_url_template": "http://127.0.0.1:8777/pages/supplier-page.html",
                "max_requests_per_min": 30,
                "attribution_required": True,
                "attribution_template": "Image from {source_page_url} (supplier: {domain}, part {part})",
                "notes": "Demo only. In production this rule requires a real ToS review and re-verification."
            }
        ]
    }
    (ROOT / "supplier_allowlist.json").write_text(
        json.dumps(allowlist, indent=2), encoding="utf-8"
    )

    print(f"fixtures written to {FIX}")


if __name__ == "__main__":
    main()
