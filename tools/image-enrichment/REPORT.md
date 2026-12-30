# Hashmi Image Enrichment — Report

**Scope:** legal, resumable image enrichment for the Hashmi catalogue
(106,227 parts; 31,035 / 29% already have `image_url`; **~75,192 missing**).
Runs in parallel with Muse's detail-page upgrade. **All changes are isolated
under `tools/image-enrichment/`**; no main-app code is touched.

**Status:** implemented end-to-end, tested (39/39 pass), dry-run verified on a
30-row synthetic sample, TypeScript snippets pass `tsc --noEmit --strict`.

**Assumptions (stated per instructions):** catalogue rows carry
`id, part_number, oem, brand, title, category, source_url, image_url`; the
tool runs with Python 3.10+ standard library only; the demo uses a local
fixture server so it works offline; coverage numbers are estimates with stated
bases — they are **not** a promise that all 75k images can be found.

---

## 1. Ranked legal sources + honest coverage estimates

Coverage estimates are **ranges** with the basis stated. The cumulative
realistic total is **well under 75,192** — the honest expectation is that a
large share of missing images will remain unavailable without rights work,
self-hosting agreements, or human sourcing.

| Rank | Source | What it gives | Legality notes | Honest coverage estimate | Basis |
|---|---|---|---|---|---|
| 1 | **Part's own `source_url` page** | `og:image`, `twitter:image`, JSON-LD Product `image`, main product `<img>` | Direct access to the page the catalogue row already references; robots.txt checked; structured metadata is the page owner's own publication | **25–45%** of missing rows (≈19k–34k) | Most rows have a `source_url`; if the page is a product page it usually embeds the product image. Assumes ~60–80% of source_urls are live product pages. Measure on 500-row sample: count rows with live `source_url`, % whose page contains a parseable product image. |
| 2 | **Manufacturer/brand official catalogue** | Exact part-number match on the brand's own domain (catalogue search or direct part page) | Brand domain; robots.txt checked; no login/CAPTCHA bypass; identified UA; rate-limited. Official catalogues publish their own product imagery | **10–25%** of missing rows (≈7.5k–19k) | Depends on how many brands expose searchable catalogues without login. Measure: for the 500-row sample, % of parts whose brand has a discoverable catalogue page with the exact part number and an image. |
| 3 | **Supplier/distributor sites** | Product images on distributor pages, **only** where robots.txt + ToS permit | **Allowlist-only**: each domain must have a reviewed ToS + robots entry (`supplier_allowlist.json`) with a re-verification date; identified UA; per-domain rate limit; **403/429 = stop that domain**; `Retry-After` honoured; no login/CAPTCHA/bot-wall bypass; no scraping blocked sites | **5–15%** of missing rows (≈3.8k–11k) | Only a small, curated set of distributors will permit this. Measure: % of sample rows whose supplier domain is in the verified allowlist and returns a matching product image. |
| 4 | **Wikimedia Commons** | Freely-licensed images (CC0/CC BY/CC BY-SA/GFDL/PD) | Free licences **only** (licence allowlist); licence + attribution recorded per file; `Api-User-Agent` with contact; free licence ≠ trademark permission — brand-logo images still excluded | **1–5%** of missing rows (≈0.8k–3.8k) | Industrial/auto parts are under-represented on Commons; only parts with photographic documentation (rare industrial items, classic parts) will match. Measure: % of sample parts with a Commons file matching brand+title under a free licence. |
| 5 | **Open Products Facts / Open Food Facts** | Product images keyed by barcode | OPF/OFF data are ODbL; images CC BY-SA 3.0; API requires a descriptive User-Agent; live API is **not** for bulk scraping — use nightly dumps for scale | **0.5–3%** of missing rows (≈0.4k–2.3k), **low for auto/industrial parts** | Coverage is dominated by packaged consumer goods; most industrial/auto part numbers are not barcodes. Measure: % of sample parts with a numeric barcode that resolves to a product with images. |

**Cumulative realistic total:** roughly **45–70% of missing rows findable**
(≈34k–53k) under generous assumptions — and realistically lower once
allowlist/ToS attrition and dead `source_url`s are counted. **Do not plan
around finding all 75k.** The remainder needs rights agreements, self-hosted
imagery, or manual sourcing.

### Sources explicitly NOT used

- **Google Images scraping** — search-result scraping is against Google ToS and
  cannot establish image provenance/licence.
- **Watermarked marketplaces** (eBay/Alibaba/Amazon marketplace thumbnails,
  stock-watermarked renders) — watermark = not the clean asset; marketplace
  ToS prohibit scraping; provenance unclear.
- **Login-walled catalogues** — no login/CAPTCHA/bot-wall bypass is
  implemented or permitted; these domains are skipped.
- Any domain that returns 403/429 — the tool **stops** that domain for the run
  (and persists the block across resumes) rather than retrying or rotating
  identities.

### Copyright / hotlinking / self-hosting / takedown

- **URL storage vs hotlinking:** the tool stores the **source URL** plus
  provenance (source page, licence, attribution). Displaying the image by
  hotlinking the third-party URL is allowed only where the source permits
  (own source page, brand catalogues per their ToS, Commons per licence). The
  app snippets reference the stored URL; the pipeline does **not** download and
  re-host images (self-hosting would require per-source licence review and is
  out of scope for this tool).
- **Attribution:** every accepted row records `licence`, `licence_url`, and
  `attribution` where applicable (Commons CC BY/SA, OPF CC BY-SA, supplier
  attribution templates).
- **Takedown:** rows carry `source` + `source_page_url` + `image_sha256`, so any
  image can be traced and removed; a takedown request maps to a targeted
  `image_url` update or a review-queue correction.

---

## 2. Architecture

```
catalogue.csv (missing image_url rows)
        │
        ▼
   Pipeline.run ──── per row:
        │
        ├─ OwnSourcePageAdapter    (rank 1: source_url page)
        ├─ BrandCatalogueAdapter    (rank 2: brand domain search)
        ├─ SupplierCatalogueAdapter (rank 3: ToS+robots allowlist only)
        ├─ WikimediaCommonsAdapter  (rank 4: free licences + attribution)
        └─ OpenProductsFactsAdapter (rank 5: barcode; low coverage)
        │
        ▼
   HttpClient (robots.txt per origin, per-domain rate limit + concurrency cap,
   HEAD-first image checks, Retry-After, 403/429 domain stop, bot-wall stop,
   URL→result cache, image-body cache by SHA-256)
        │
        ▼
   Validator (content-type, min bytes, PNG/JPEG/WebP/GIF header dims, aspect,
   1x1 tracking-pixel, placeholder-hash denylist, UI/logo token filters)
        │
        ▼
   Matcher (normalised part numbers, exact OEM/part first, brand+title token
   overlap, confidence 0–100, duplicate-image rules)
        │
        ▼
   Decision: accept → updates CSV/SQL | review → review_queue.csv |
             reject → rejects.csv (with reason codes)
        │
        ▼
   Checkpoint (processed rows, blocked domains, hash/URL duplicate caches)
```

**Design choices**

- **Python 3.10+, stdlib only** (see README "Why Python"): zero dependencies,
  image-header parsing via `struct`/`zlib`, no Pillow/requests needed.
- **Offline demo**: a local fixture server (`fixture_server.py`) serves
  deterministic pages/images and honours `.meta.json` sidecars (status +
  content-type overrides), so the exact production code path is exercised with
  no external network.
- **Deterministic, resumable**: checkpoint saved every `--batch-size` rows;
  `--resume` skips processed rows and re-imports blocked domains.

## 3. Confidence scoring — weights & thresholds

Score is 0–100, sum of documented bonuses (no hidden weights):

| Component | Weight |
|---|---|
| Base: own source page structured (og/twitter/JSON-LD) | +30 |
| Base: own source page main `<img>` | +18 |
| Base: brand catalogue | +20 |
| Base: supplier catalogue | +18 |
| Base: Wikimedia Commons / Open Products Facts | +12 |
| Structured SKU matches part number | +25 |
| Structured MPN matches part number | +6 |
| Part number normalised into image URL | +10 |
| Part number in alt text | +8 |
| Part number in page/JSON-LD context | +8 |
| Brand+title token Jaccard ≥ 0.5 (strong) | +12 |
| Brand+title token Jaccard ≥ 0.3 (medium) | +7 |
| Title-token similarity strong/medium | +12 / +7 |
| Own source page `product_img` | +6 |
| Image validation passed | +6 |
| Declared size ≥ 200×150 | +3 |
| Wikimedia: non-free licence | −20 |
| Wikimedia: missing attribution | −5 |

**Thresholds**

- **≥ 75 → auto-accept** (`image_url_updates.csv`).
- **40–74 → human review** (`review_queue.csv`).
- **< 40 → reject** (`rejects.csv`) with a reason code.
- `--min-confidence` raises the accept bar; validation failures (wrong
  content-type, tiny, 1x1, placeholder, duplicate across parts, etc.) reject
  regardless of score.

**Part-number normalisation:** uppercase, separators (`space - _ . / \ : + ( ) , # *`)
removed, leading zeros stripped per digit group and after letters
(`AB-0012.34` → `AB1234`; `00012345` → `12345`; `AB001234` → `AB1234`), plus
OCR/confusable variants (O→0, I/L→1, B→8, S→5). Match order: **exact
OEM/part_number first**, then brand + title-token overlap (Jaccard 0.4 /
containment 0.6 blend).

**Duplicate-image rule:** an image URL or exact hash already **accepted** for a
different row rejects the new row, **unless** both rows are in the same part
family — defined as: same normalised brand **and** same category **and**
(title-token Jaccard ≥ 0.45 **or** normalised part-number prefix ratio ≥ 0.60).
Exploration candidates that were not accepted do **not** register as duplicates.

**Placeholder/UI rejection:** filename/URL/alt word-boundary token filters
(logo, icon, sprite, placeholder, no-image, banner, minions, watermark, …),
dimension/aspect rules (min 200×150, aspect within 0.25–4.0), exact-hash
denylist of known 1×1/blank placeholders, and 1×1 tracking-pixel rejection.

## 4. Pilot (500 rows) → scale procedure

1. **Extract a stratified 500-row sample** of missing-image rows (by category,
   brand, and whether `source_url` is present), e.g.:
   ```bash
   python3 -m enrichment.cli --input pilot500.csv --output pilot-out \
       --supplier-allowlist supplier_allowlist.json --rate-limit 1.0
   ```
2. **Measure per-source hit rates** from the outputs:
   - `accept`/`review` counts per `source` column → per-source coverage.
   - `rejects.csv` reason-code distribution → dead `source_url`s, robots blocks,
     no-candidates share.
   - Compare against the table in §1; recalibrate the coverage ranges with the
     measured numbers before scaling.
3. **Review the review queue** (confidence 40–74) — sample 20–30 rows to tune
   weights/thresholds; adjust `--min-confidence` if the accept rate is too
   aggressive.
4. **Scale in batches** with the checkpoint:
   ```bash
   # batch 1
   python3 -m enrichment.cli --input catalogue.csv --output batch1 --limit 5000 \
       --supplier-allowlist supplier_allowlist.json
   # subsequent batches (resumes, skips done rows)
   python3 -m enrichment.cli --input catalogue.csv --output batchN --resume \
       --checkpoint .checkpoint.json --supplier-allowlist supplier_allowlist.json
   ```
5. **Apply** the accepted updates via `updates.sql` (parameterised-style
   `UPDATE catalogue SET image_url = ?, enrichment_source = ?, ...`) using the
   DB driver's parameter binding — the file shows escaped values for
   readability; bind parameters in production.
6. **Re-verify** after applying: re-run validation on a sample of applied
   URLs; monitor 403/429 domain blocks and add/remove supplier allowlist
   entries as ToS reviews complete.

## 5. Test results (real terminal output)

```
$ python3 -m unittest discover -s tests -v
...
Ran 39 tests in 2.023s

OK
```

Coverage of the test suite (39 tests): exact OEM match, normalised-number
match, brand+title match, logo/placeholder rejection, duplicate-image-across-
parts rejection, same-family duplicate allowed, tiny/1x1 image rejection,
wrong content-type, low-confidence → review queue, suspicious-token word
boundaries, PNG/JPEG/WebP/GIF header parsing, min-bytes, JSON-LD/og/twitter/img
extraction, robots allow/disallow/4xx/5xx/429, 403 domain stop, 429 Retry-After,
bot-wall stop, dry-run outputs, SQL generation, resume, no-DB-writes check,
end-to-end duplicate/review/reject routing on the sample catalogue.

Dry-run on the synthetic sample (`--local-fixture-dir sample/fixtures --offline
--supplier-allowlist sample/supplier_allowlist.json`):

```
local fixture server: http://127.0.0.1:8777 (root: sample/fixtures)
processed=28 skipped=0 accept=6 review=8 reject=14 dry_run=True
```

Accepted (6): H0001, H0002 (own source structured), H0005 (brand catalogue),
H0015, H0017, H0018 (duplicate first owner + same-family duplicate allowed).
Review (8): H0003, H0004, H0006, H0007, H0008, H0020, H0021, H0027.
Rejected (14) with reason codes: `tracking_pixel` (H0010),
`tiny_dimensions` (H0012), `wrong_content_type` (H0013),
`duplicate_image_across_parts` (H0016, H0024, H0025, H0030),
`low_confidence` (H0028), `no_candidates` (H0009, H0011, H0014, H0019, H0023,
H0026).

TypeScript snippets:

```
$ tsc --noEmit --strict --jsx react-jsx --lib es2020,dom --target es2020 \
    --module esnext --moduleResolution bundler \
    ProductImage.tsx CategoryIconPlaceholder.tsx imageCacheNotes.ts
# TypeScript 5.9.3 — exit code 0, no errors
```

## 6. Merge instructions for Muse (no conflicts)

The entire deliverable is one new directory. Merge steps:

1. **Add** `tools/image-enrichment/` to the repo (new files only — nothing
   under existing app paths is modified).
2. **App side:** the TypeScript snippets in
   `tools/image-enrichment/app-snippets/` are **reference examples**. Copy
   `ProductImage.tsx`, `CategoryIconPlaceholder.tsx`, and the cache policy from
   `imageCacheNotes.ts` into the app's component library when the detail-page
   upgrade needs them; they are self-contained and dependency-light
   (`React` only). No imports from `enrichment/` (Python) exist, so there is
   no cross-language coupling.
3. **Data side:** apply `updates.sql` (parameterised-style) to the catalogue
   DB after reviewing the review queue. Column mapping:
   `image_url`, `enrichment_source`, `enrichment_source_page`,
   `enrichment_confidence`, `enrichment_licence`, `enrichment_attribution`,
   `enrichment_licence_url`.
4. **Run the tool** with `--dry-run` first (default), then with `--resume`
   batches; keep `--checkpoint` and `--cache` on persistent storage.
5. **No conflicts** with the detail-page work: the only shared surface is the
   `image_url` column and the new enrichment columns, which the detail-page
   upgrade reads but does not write.

## 7. Risks

| Risk | Mitigation |
|---|---|
| **Copyright infringement** | Only robots+ToS-permitted sources; Commons free licences only with recorded licence/attribution; supplier allowlist with re-verification dates; no Google Images / watermarked marketplaces / login-walled sources; every accepted row keeps provenance for takedown. |
| **Hotlink breakage** | URLs are stored, not self-hosted; hotlink breakage is detected by the validator on re-runs (HEAD/GET reachability) and rows can be re-enriched or moved to review. Cache headers/CDN notes in `imageCacheNotes.ts`. |
| **Wrong-image harm** | Auto-accept only at confidence ≥ 75 with full validation; 40–74 goes to human review; duplicate-across-parts and placeholder/UI filters block the most common wrong-image modes; review queue is a mandatory human gate before applying updates. |
| **Rate-limit / legal overreach** | Per-domain pacing (rate limit + robots Crawl-delay), 403/429 = stop domain (persisted), Retry-After honoured, no bot-wall bypass, descriptive identified User-Agent. |
| **Scale cost** | URL/hash caches, resumable checkpoints, `--limit` batching; live OPF/OFF API is not used for bulk (dumps recommended in REPORT §1). |
| **False duplicates** | Duplicate rule requires same brand+category+family; explored-but-unaccepted candidates never register as duplicates. |

## 8. What still needs human review

- **The entire review queue** (confidence 40–74) — by design, no auto-accept
  below 75.
- **Supplier allowlist entries** — each domain requires a documented ToS review
  and robots re-verification before it is enabled; the sample entry is a demo.
- **Coverage claims** — the §1 ranges must be recalibrated from the 500-row
  pilot before any scale-up commitment.
- **Licence/attribution text** for Commons/OPF rows — auto-generated
  attribution strings should be spot-checked for correctness before display.
- **Any row where the matched image is a brand logo or unrelated artwork** that
  slipped past the filters — the reject reasons are auditable per row.
- **Applying `updates.sql`** to production — review the accepted set, then
  apply with parameter binding in a controlled transaction.

## 9. Deliverable contents

`tools/image-enrichment/` containing: the Python tool (`enrichment/`), tests
(`tests/`), synthetic sample data + fixtures (`sample/`), isolated TypeScript
snippets (`app-snippets/`), `README.md`, and this `REPORT.md`.
