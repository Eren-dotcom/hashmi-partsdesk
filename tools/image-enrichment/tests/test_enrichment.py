"""Tests for matcher / validator / pipeline of the image-enrichment tool.

Run from tools/image-enrichment/:
    python3 -m unittest discover -s tests -v
"""

from __future__ import annotations

import json
import shutil
import sys
import tempfile
import threading
import unittest

from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from enrichment.checkpoint import Checkpoint
from enrichment.htmlparse import parse_page
from enrichment.http_client import HttpClient
from enrichment.images import (
    MIN_BYTES,
    parse_image_dimensions,
    png_dhash,
    suspicious_tokens,
    validate_image_bytes,
)
from enrichment.matcher import DuplicateRegistry, make_decision
from enrichment.models import Candidate, CatalogueRow
from enrichment.normalize import (
    contains_part_number,
    jaccard,
    normalize_part_number,
    part_keys_match,
    same_family,
    FamilyDescriptor,
    tokens,
)
from enrichment.pipeline import Pipeline, read_catalogue
from enrichment.policy import DomainRateLimiter, RobotsPolicy
from enrichment.transport import FetchError, Response, Transport

FIXTURE_ROOT = ROOT / "sample" / "fixtures"
IMAGES = FIXTURE_ROOT / "images"
PAGES = FIXTURE_ROOT / "pages"


def png_bytes(name: str) -> bytes:
    return (IMAGES / name).read_bytes()


def valid_png() -> bytes:
    return png_bytes("product-001.png")


class FixtureServerMixin:
    @classmethod
    def setUpClass(cls):
        from enrichment.fixture_server import start_fixture_server

        cls.server, cls.port = start_fixture_server(FIXTURE_ROOT, 0)

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()


class TestNormalize(unittest.TestCase):
    def test_normalize_part_number(self):
        self.assertEqual(normalize_part_number("AB-0012.34 / X"), "AB1234X")
        self.assertEqual(normalize_part_number("00012345"), "12345")
        self.assertEqual(normalize_part_number("ab_1234"), "AB1234")
        self.assertEqual(normalize_part_number(""), "")

    def test_part_keys_match_variants(self):
        self.assertTrue(part_keys_match("AB-0012.34", "AB001234"))
        self.assertTrue(part_keys_match("00012345", "12345"))
        self.assertTrue(part_keys_match("AB 12-34", "ab1234"))
        self.assertFalse(part_keys_match("AB-1234", "AB-1235"))

    def test_tokens_stopwords(self):
        t = tokens("OEM Fuel Pump Assembly for car")
        self.assertIn("fuel", t)
        self.assertIn("pump", t)
        self.assertNotIn("oem", t)
        self.assertNotIn("car", t)

    def test_jaccard_and_containment(self):
        self.assertAlmostEqual(jaccard({"a", "b"}, {"a", "b"}), 1.0)
        self.assertAlmostEqual(jaccard({"a"}, {"b"}), 0.0)
        self.assertIn("PN2233", normalize_part_number("PN-2233"))
        self.assertTrue(contains_part_number("https://x.com/p/PN-2233.html", "PN2233"))
        self.assertFalse(contains_part_number("https://x.com/p/other", "PN2233"))


class TestImageValidation(unittest.TestCase):
    def test_parse_png_gif_dimensions(self):
        hdr = parse_image_dimensions(png_bytes("product-001.png"))
        self.assertEqual(hdr.fmt, "png")
        self.assertEqual((hdr.width, hdr.height), (640, 480))
        tracker = (IMAGES / "tracker.gif").read_bytes()
        hdr = parse_image_dimensions(tracker)
        self.assertEqual((hdr.width, hdr.height, hdr.fmt), (1, 1, "gif"))

    def test_parse_jpeg_and_webp_headers(self):
        # Minimal valid JPEG SOF0 header
        jpeg = b"\xff\xd8\xff\xe0" + b"\x00\x10JFIF\x00\x01" + b"\x00" * 14
        jpeg += b"\xff\xc0\x00\x11\x08\x00\x48\x00\x64\x03\x01\x11\x00\x02\x11\x01\x03\x11\x01"
        hdr = parse_image_dimensions(jpeg)
        self.assertIsNotNone(hdr)
        self.assertEqual((hdr.width, hdr.height, hdr.fmt), (100, 72, "jpeg"))
        # Minimal WebP (VP8X) header
        webp = b"RIFF" + (42).to_bytes(4, "little") + b"WEBP" + b"VP8X"
        webp += b"\x10\x00\x00" + bytes([0xFF, 0xFF, 0xFF, 0xFF]) + b"\x00" * 4
        webp += b"\x00\x00\x00\x00\x00\x00"
        hdr = parse_image_dimensions(webp)
        self.assertIsNotNone(hdr)
        self.assertEqual(hdr.fmt, "webp")
        self.assertGreater(hdr.width, 0)
        self.assertGreater(hdr.height, 0)

    def test_valid_image(self):
        r = validate_image_bytes(valid_png(), "image/png", url="https://x.com/img/pn-1234-main.png", alt="PN-1234 pump")
        self.assertTrue(r.ok)
        self.assertEqual(r.width, 640)
        self.assertEqual(r.height, 480)
        self.assertEqual(r.fmt, "png")
        self.assertTrue(r.dhash)

    def test_tiny_and_tracking_pixel_rejected(self):
        r = validate_image_bytes(png_bytes("tiny.png"), "image/png", url="https://x.com/img/tiny.png")
        self.assertFalse(r.ok)
        self.assertEqual(r.reason_code, "tiny_dimensions")
        # Distinct 1x1 GIF (not on the placeholder denylist) -> tracking pixel.
        tracker = b"GIF89a\x01\x00\x01\x00\x80\x01\x00\x00\x00\x00\x00\x00\x00\x00\x00"
        r = validate_image_bytes(tracker, "image/gif", url="https://x.com/img/tracker.gif")
        self.assertFalse(r.ok)
        self.assertEqual(r.reason_code, "tracking_pixel")

    def test_wrong_content_type(self):
        r = validate_image_bytes(valid_png(), "text/html", url="https://x.com/img/x.png")
        self.assertFalse(r.ok)
        self.assertEqual(r.reason_code, "wrong_content_type")
        r = validate_image_bytes(valid_png(), "application/octet-stream", url="https://x.com/img/x.png")
        self.assertFalse(r.ok)

    def test_placeholder_hash_denylist(self):
        blank = (IMAGES / "placeholder.png").read_bytes()
        r = validate_image_bytes(blank, "image/png", url="https://x.com/img/placeholder.png")
        self.assertFalse(r.ok)
        self.assertIn(r.reason_code, ("placeholder_hash", "placeholder_or_ui_asset"))

    def test_suspicious_filename_tokens(self):
        for url in (
            "https://x.com/img/logo.png",
            "https://x.com/img/icon.png",
            "https://x.com/img/banner-ad.png",
            "https://x.com/img/no-image.png",
            "https://x.com/img/minions-poster.png",
            "https://x.com/img/sprite.png",
        ):
            self.assertTrue(suspicious_tokens(url), url)
        self.assertEqual(suspicious_tokens("https://x.com/img/pn-1234-main.png"), [])
        # Word boundaries: "star" must not match "starter", "icon" not "iconography"
        self.assertEqual(suspicious_tokens("https://x.com/img/starter-motor.png"), [])
        self.assertEqual(suspicious_tokens("https://x.com/img/iconography.png"), [])

    def test_min_bytes(self):
        r = validate_image_bytes(valid_png()[:MIN_BYTES - 1], "image/png", url="https://x.com/img/x.png")
        self.assertFalse(r.ok)
        self.assertEqual(r.reason_code, "too_small_bytes")


class TestHTMLParse(unittest.TestCase):
    def test_extract_structured_and_img(self):
        html = """
        <html><head><title>part</title>
          <meta property="og:image" content="/img/og.png">
          <meta name="twitter:image" content="/img/tw.png">
          <script type="application/ld+json">{"@context":"https://schema.org","@type":"Product",
            "name":"Pump","brand":"Example","sku":"AB-0012.34","image":["/img/jsonld.png"]}</script>
        </head><body>
          <img class="logo" src="/img/logo.png" alt="logo">
          <img class="product-image" src="/img/main.png" alt="AB-0012.34 pump" width="800" height="600">
        </body></html>
        """
        page = parse_page(html, "https://x.com/p/part")
        urls = {i.url for i in page.images}
        self.assertIn("https://x.com/img/jsonld.png", urls)
        self.assertIn("https://x.com/img/og.png", urls)
        self.assertIn("https://x.com/img/tw.png", urls)
        self.assertIn("https://x.com/img/main.png", urls)
        # logo is deprioritised but still parsed
        jsonld = [i for i in page.images if i.source_kind == "jsonld"][0]
        self.assertEqual(jsonld.context_sku, "AB-0012.34")
        self.assertEqual(page.title, "part")

    def test_part_number_in_page(self):
        page = parse_page("<h1>PN-2233 Alternator</h1>", "https://x.com/search?q=PN-2233")
        self.assertIn("PN-2233", page.text)


class TestMatcher(unittest.TestCase):
    def row(self, **kw) -> CatalogueRow:
        base = dict(
            id="R1", part_number="PN-1234", oem="PN1234", brand="Example Brand",
            title="Fuel Pump Assembly", category="Engine", source_url="", image_url="",
        )
        base.update(kw)
        return CatalogueRow(**base)

    def cand(self, **kw) -> Candidate:
        base = dict(
            image_url="https://x.com/img/pn-1234-main.png", source="own_source_page",
            source_page_url="https://x.com/part", source_kind="jsonld", structured=True,
            context_sku="PN-1234", context_brand="Example Brand", context_title="Fuel Pump Assembly",
            alt="PN-1234 fuel pump",
        )
        base.update(kw)
        return Candidate(**base)

    def validation(self, ok=True):
        from enrichment.models import ValidationResult
        return ValidationResult(ok=ok, width=640, height=480, fmt="png", content_type="image/png",
                                byte_size=10_000, sha256="abc", dhash="0123456789abcdef")

    def test_exact_oem_structured_accept(self):
        d = make_decision(self.row(), self.cand(), self.validation(),
                          brand_tokens=tokens("Example Brand"), category_tokens=tokens("Engine"))
        self.assertEqual(d.status, "accept")
        self.assertGreaterEqual(d.confidence, 75)

    def test_normalised_number_match_accept(self):
        c = self.cand(context_sku="1234", image_url="https://x.com/img/pn-1234.png")
        d = make_decision(self.row(part_number="0001234"), c, self.validation(),
                          brand_tokens=tokens("Example Brand"), category_tokens=tokens("Engine"))
        self.assertEqual(d.status, "accept")
        self.assertIn("structured_sku_match", d.score_breakdown)

    def test_brand_title_match_review(self):
        c = self.cand(structured=False, source="brand_catalogue", context_sku="",
                      context_brand="Example Brand", context_title="Fuel Pump Assembly",
                      image_url="https://brand.com/img/fuel-pump.png", alt="Fuel Pump")
        d = make_decision(self.row(), c, self.validation(),
                          brand_tokens=tokens("Example Brand"), category_tokens=tokens("Engine"))
        self.assertEqual(d.status, "review")
        self.assertGreaterEqual(d.confidence, 40)

    def test_low_confidence_reject(self):
        c = self.cand(structured=False, source="brand_catalogue", context_sku="",
                      context_brand="", context_title="Unrelated Thing",
                      image_url="https://brand.com/img/other.png", alt="other")
        d = make_decision(self.row(), c, self.validation(),
                          brand_tokens=tokens("Example Brand"), category_tokens=tokens("Engine"))
        self.assertEqual(d.status, "reject")
        self.assertEqual(d.reason_code, "low_confidence")

    def test_logo_or_placeholder_rejected_by_validator(self):
        r = validate_image_bytes(valid_png(), "image/png", url="https://x.com/img/logo.png", alt="logo")
        d = make_decision(self.row(), self.cand(image_url="https://x.com/img/logo.png"), r,
                          brand_tokens=tokens("Example Brand"), category_tokens=tokens("Engine"))
        self.assertEqual(d.status, "reject")
        self.assertEqual(d.reason_code, "placeholder_or_ui_asset")

    def test_validation_failure_reject(self):
        bad = self.validation(ok=False)
        bad.reason_code = "too_small_bytes"
        d = make_decision(self.row(), self.cand(), bad,
                          brand_tokens=tokens("Example Brand"), category_tokens=tokens("Engine"))
        self.assertEqual(d.status, "reject")
        self.assertEqual(d.reason_code, "too_small_bytes")


class TestDuplicateRules(unittest.TestCase):
    def row(self, rid, part, brand, title, category):
        return CatalogueRow(id=rid, part_number=part, brand=brand, title=title,
                            category=category, source_url="", image_url="")

    def test_duplicate_across_parts_rejected(self):
        reg = DuplicateRegistry()
        reg.note("https://x.com/img/dup.png", "sha1", "dhash1", owner="OTHER")
        r1 = self.row("A", "DUP-A", "Example Brand", "Brake Rotor", "Brake")
        c = Candidate(image_url="https://x.com/img/dup.png", source="own_source_page",
                      source_page_url="https://x.com/a", structured=True, context_sku="DUP-A")
        from enrichment.models import ValidationResult
        v = ValidationResult(ok=True, width=640, height=480, fmt="png", content_type="image/png",
                             byte_size=10_000, sha256="sha1", dhash="dhash1")
        d = make_decision(r1, c, v, brand_tokens=tokens("Example Brand"),
                          category_tokens=tokens("Brake"), duplicate_registry=reg,
                          family_lookup=lambda a, b: False)
        self.assertEqual(d.status, "reject")
        self.assertEqual(d.reason_code, "duplicate_image_across_parts")

    def test_same_family_duplicate_allowed(self):
        reg = DuplicateRegistry()
        reg.note("https://x.com/img/dup.png", "sha1", "dhash1", owner="A")
        a = self.row("A", "DUP-G1", "Example Brand", "Brake Rotor Front", "Brake")
        b = self.row("B", "DUP-G2", "Example Brand", "Brake Rotor Front Heavy Duty", "Brake")
        ok, why = same_family(
            FamilyDescriptor(a.part_number, a.brand, a.category, a.title),
            FamilyDescriptor(b.part_number, b.brand, b.category, b.title),
        )
        self.assertTrue(ok, why)
        from enrichment.models import ValidationResult
        v = ValidationResult(ok=True, width=640, height=480, fmt="png", content_type="image/png",
                             byte_size=10_000, sha256="sha1", dhash="dhash1")
        c = Candidate(image_url="https://x.com/img/dup.png", source="own_source_page",
                      source_page_url="https://x.com/b", structured=True, context_sku="DUP-G2")
        d = make_decision(b, c, v, brand_tokens=tokens("Example Brand"),
                          category_tokens=tokens("Brake"), duplicate_registry=reg,
                          family_lookup=lambda x, y: True)
        self.assertIn(d.status, ("accept", "review"))
        self.assertIn("same_family", d.duplicate_note)

    def test_different_family_duplicate_rejected_via_same_family(self):
        a = self.row("A", "DUP-A", "Example Brand", "Brake Rotor", "Brake")
        b = self.row("B", "DUP-B", "Other Brand", "Door Hinge", "Doors")
        ok, why = same_family(
            FamilyDescriptor(a.part_number, a.brand, a.category, a.title),
            FamilyDescriptor(b.part_number, b.brand, b.category, b.title),
        )
        self.assertFalse(ok)
        self.assertIn("brand", why)


class _FakeRobotsTransport(Transport):
    def __init__(self, robots_body: str | None, status: int = 200):
        self.robots_body = robots_body
        self.status = status
        self.calls = 0

    def request(self, url, method, headers):
        self.calls += 1
        if url.endswith("robots.txt"):
            if self.robots_body is None:
                raise FetchError("http_error", f"HTTP {self.status}", self.status)
            return Response(self.status, {"content-type": "text/plain"}, self.robots_body.encode(), url)
        raise FetchError("unexpected", url)


class TestRobotsPolicy(unittest.TestCase):
    def test_allow(self):
        transport = _FakeRobotsTransport("User-agent: *\nAllow: /\n")
        policy = RobotsPolicy(transport, "TestBot/1.0")
        v = policy.check("https://example.com/page")
        self.assertTrue(v.allowed)
        self.assertEqual(v.reason, "robots_allow")

    def test_disallow(self):
        transport = _FakeRobotsTransport("User-agent: *\nDisallow: /search\n")
        policy = RobotsPolicy(transport, "TestBot/1.0")
        v = policy.check("https://example.com/search?q=1")
        self.assertFalse(v.allowed)
        self.assertEqual(v.reason, "robots_disallow")

    def test_404_no_rules_allows_non_supplier(self):
        transport = _FakeRobotsTransport(None, status=404)
        policy = RobotsPolicy(transport, "TestBot/1.0")
        v = policy.check("https://example.com/page")
        self.assertTrue(v.allowed)
        self.assertEqual(v.reason, "robots_4xx_no_rules")

    def test_404_supplier_strict_denies(self):
        transport = _FakeRobotsTransport(None, status=404)
        policy = RobotsPolicy(transport, "TestBot/1.0")
        v = policy.check("https://supplier.com/page", strict_supplier=True)
        self.assertFalse(v.allowed)

    def test_5xx_fail_closed(self):
        transport = _FakeRobotsTransport(None, status=503)
        policy = RobotsPolicy(transport, "TestBot/1.0")
        v = policy.check("https://example.com/page")
        self.assertFalse(v.allowed)

    def test_429_robots_backoff(self):
        transport = _FakeRobotsTransport(None, status=429)
        policy = RobotsPolicy(transport, "TestBot/1.0")
        v = policy.check("https://example.com/page")
        self.assertFalse(v.allowed)
        self.assertEqual(v.reason, "robots_429_backoff")


class _FakeHTTPTransport(Transport):
    def __init__(self, responses):
        self.responses = responses  # list of callables(url, method) -> Response or raise
        self.calls = []

    def request(self, url, method, headers):
        self.calls.append((url, method, dict(headers)))
        fn = self.responses[len(self.calls) - 1]
        return fn(url, method)


class TestHttpClientSafety(unittest.TestCase):
    def test_403_blocks_domain_and_stops(self):
        transport = _FakeHTTPTransport([
            lambda u, m: Response(200, {"content-type": "text/plain"}, b"User-agent: *\nAllow: /\n", u),
            lambda u, m: Response(403, {"content-type": "text/html"}, b"Access denied", u),
        ])
        client = HttpClient(transport=transport, limiter=DomainRateLimiter(rate_limit=100))
        with self.assertRaises(FetchError) as ctx:
            client.fetch("https://example.com/img/a.png", kind="image")
        self.assertTrue(str(ctx.exception.code).startswith("domain_blocked"))
        self.assertIn("example.com", client.limiter.blocked)
        with self.assertRaises(FetchError):
            client.fetch("https://example.com/img/b.png", kind="image")

    def test_429_honours_retry_after(self):
        transport = _FakeHTTPTransport([
            lambda u, m: Response(200, {"content-type": "text/plain"}, b"User-agent: *\nAllow: /\n", u),
            lambda u, m: Response(429, {"content-type": "text/plain", "retry-after": "1"}, b"", u),
        ])
        client = HttpClient(transport=transport, limiter=DomainRateLimiter(rate_limit=100))
        with self.assertRaises(FetchError):
            client.fetch("https://example.com/img/a.png", kind="image")
        self.assertIn("retry_after", client.limiter.blocked["example.com"])

    def test_bot_wall_detected_and_stop(self):
        transport = _FakeHTTPTransport([
            lambda u, m: Response(200, {"content-type": "text/plain"}, b"User-agent: *\nAllow: /\n", u),
            lambda u, m: Response(200, {"content-type": "text/html"},
                                 b"<html>Please sign in to view this page</html>", u),
        ])
        client = HttpClient(transport=transport, limiter=DomainRateLimiter(rate_limit=100))
        with self.assertRaises(FetchError) as ctx:
            client.fetch("https://example.com/page", kind="html")
        self.assertEqual(ctx.exception.code, "bot_wall")
        self.assertIn("example.com", client.limiter.blocked)


class TestPipelineE2E(FixtureServerMixin, unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.tmp = Path(tempfile.mkdtemp(prefix="imgen-e2e-"))
        rows = read_catalogue(ROOT / "sample" / "catalogue.csv")
        for r in rows:
            r.source_url = r.source_url.replace("8777", str(cls.port))
        allowlist = json.loads((ROOT / "sample" / "supplier_allowlist.json").read_text())
        for d in allowlist["domains"]:
            d["search_url_template"] = d["search_url_template"].replace("8777", str(cls.port))
        allowlist_path = cls.tmp / "allowlist.json"
        allowlist_path.write_text(json.dumps(allowlist))
        cls.rows = rows
        cls.allowlist_path = allowlist_path

    @classmethod
    def tearDownClass(cls):
        super().tearDownClass()
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def _run(self, resume: bool, cache: str | None = None, ckpt: str = "ckpt.json"):
        ckpt_path = self.tmp / ckpt
        if not resume:
            ckpt_path.unlink(missing_ok=True)
        client = HttpClient(
            transport=None,
            cache_dir=cache or (self.tmp / "cache"),
            limiter=DomainRateLimiter(rate_limit=100),
            fixture_port=self.port,
        )
        from enrichment.policy import SupplierAllowlist
        pipe = Pipeline(
            client=client,
            checkpoint=Checkpoint(ckpt_path),
            supplier_allowlist=SupplierAllowlist(self.allowlist_path),
            min_confidence=0,
            concurrency=2,
            dry_run=True,
            offline=True,
        )
        out = self.tmp / "out"
        return pipe.run([r for r in self.rows if not r.image_url], out)

    def test_dry_run_outputs_and_counts(self):
        summary = self._run(resume=False)
        out = self.tmp / "out"
        for name in ("image_url_updates.csv", "review_queue.csv", "rejects.csv", "updates.sql", "summary.json"):
            self.assertTrue((out / name).is_file(), name)
        self.assertEqual(summary["dry_run"], True)
        self.assertEqual(summary["skipped_existing_or_done"], 0)
        # Rows with pre-set image_url are excluded (2 rows)
        self.assertEqual(summary["processed"], 28)
        self.assertGreaterEqual(summary["accept"], 3)
        self.assertGreaterEqual(summary["review"], 4)
        self.assertGreaterEqual(summary["reject"], 8)

    def test_duplicate_across_parts_and_same_family(self):
        self._run(resume=False)
        import csv as _csv
        rejects = {r["id"]: r for r in _csv.DictReader((self.tmp / "out" / "rejects.csv").open())}
        updates = {r["id"]: r for r in _csv.DictReader((self.tmp / "out" / "image_url_updates.csv").open())}
        self.assertIn("H0016", rejects)
        self.assertEqual(rejects["H0016"]["reason_code"], "duplicate_image_across_parts")
        self.assertIn("H0015", updates)
        # Same-family duplicate must NOT be rejected for duplicate_image_across_parts
        self.assertNotIn("H0018", rejects)
        self.assertIn("H0018", updates)
        self.assertIn("same_family", updates["H0018"].get("duplicate_note", ""))

    def test_rejection_reasons(self):
        self._run(resume=False)
        import csv as _csv
        rejects = {r["id"]: r for r in _csv.DictReader((self.tmp / "out" / "rejects.csv").open())}
        self.assertEqual(rejects["H0010"]["reason_code"], "tracking_pixel")
        self.assertEqual(rejects["H0012"]["reason_code"], "tiny_dimensions")
        self.assertEqual(rejects["H0013"]["reason_code"], "wrong_content_type")
        self.assertEqual(rejects["H0016"]["reason_code"], "duplicate_image_across_parts")
        self.assertEqual(rejects["H0019"]["reason_code"], "no_candidates")

    def test_low_confidence_goes_to_review(self):
        self._run(resume=False)
        import csv as _csv
        review = {r["id"]: r for r in _csv.DictReader((self.tmp / "out" / "review_queue.csv").open())}
        self.assertIn("H0021", review)
        self.assertIn("H0003", review)

    def test_sql_uses_parameterised_style(self):
        self._run(resume=False)
        sql = (self.tmp / "out" / "updates.sql").read_text()
        self.assertIn("UPDATE catalogue SET image_url", sql)
        self.assertIn("BEGIN;", sql)
        self.assertIn("COMMIT;", sql)
        # No unescaped quotes injection from sample data
        self.assertNotIn("'; DROP", sql)

    def test_resume_skips_processed(self):
        s1 = self._run(resume=False, ckpt="resume.json")
        s2 = self._run(resume=True, ckpt="resume.json")
        self.assertEqual(s1["processed"], s2["skipped_existing_or_done"])
        self.assertEqual(s2["processed"], 0)

    def test_no_db_writes_in_dry_run(self):
        # Dry run must not touch any DB file; only checkpoint + caches + outputs.
        s = self._run(resume=False)
        self.assertTrue(s["dry_run"])
        dbs = list(self.tmp.glob("*.db")) + list(self.tmp.glob("*.sqlite*"))
        self.assertEqual(dbs, [])


if __name__ == "__main__":
    unittest.main(verbosity=2)
