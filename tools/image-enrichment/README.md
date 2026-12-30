# Hashmi Image Enrichment (isolated tool)

Legal, resumable, offline-capable batch tool that finds `image_url` values for
catalogue rows that are missing them. **Isolation guarantee:** everything here
lives under `tools/image-enrichment/`; no main-app code is modified. The
TypeScript snippets in `app-snippets/` are reference examples only.

- Runtime: **Python 3.10+ standard library only** (no pip install needed).
- Tests: `python3 -m unittest discover -s tests -v` (39 tests).
- Demo: runs entirely offline against a local fixture server.

## Why Python (not Node)

1. **Zero third-party dependencies**: the whole pipeline (HTML parsing, PNG/JPEG/
   WebP/GIF header parsing, dHash, robots.txt, CSV/SQL output) uses only the
   Python standard library. No `pip install`, no `node_modules`, no supply-chain
   risk — it runs on any stock Python 3.10+ image.
2. **The team's data tooling is Python** (catalogue exports, DB scripts), so the
   SQL/CSV outputs and checkpoint format integrate directly with existing
   post-processing.
3. **Image header parsing without heavy deps** is easier in Python's `struct` /
   `zlib` than in Node without a native addon (Pillow/sharp would be required
   on the Node side).

## Layout

```
tools/image-enrichment/
├── enrichment/            # the tool (Python package, stdlib only)
│   ├── cli.py             # CLI entry point (python3 -m enrichment.cli)
│   ├── pipeline.py        # batch orchestration, CSV/SQL outputs
│   ├── matcher.py         # confidence scoring + accept/review/reject
│   ├── images.py          # image validation, placeholder denylist, dHash
│   ├── htmlparse.py       # og:image / twitter:image / JSON-LD / <img>
│   ├── sources.py         # legal source adapters (ranked)
│   ├── policy.py          # robots.txt, rate limits, supplier allowlist
│   ├── http_client.py     # cached, robots-checked, rate-limited fetches
│   ├── transport.py       # HTTP(S) + local fixture transports
│   ├── checkpoint.py      # resumable checkpoint + URL/hash caches
│   ├── fixture_server.py  # local fixture HTTP server (honours .meta.json)
│   └── models.py          # dataclasses
├── app-snippets/          # isolated TypeScript snippets (strict tsc clean)
│   ├── ProductImage.tsx
│   ├── CategoryIconPlaceholder.tsx
│   └── imageCacheNotes.ts
├── sample/
│   ├── catalogue.csv      # 30-row synthetic catalogue (edge cases)
│   ├── supplier_allowlist.json
│   ├── make_fixtures.py   # deterministic fixture generator
│   └── fixtures/          # generated pages + images + robots.txt
├── tests/
│   └── test_enrichment.py # 39 unit + e2e tests
└── REPORT.md              # legal sources, coverage, architecture, risks
```

## Quick start (offline demo)

```bash
cd tools/image-enrichment

# 1. (re)generate the deterministic sample fixtures
python3 sample/make_fixtures.py

# 2. dry-run the tool on the sample CSV (default: dry-run, no DB writes)
python3 -m enrichment.cli \
  --input sample/catalogue.csv \
  --local-fixture-dir sample/fixtures \
  --supplier-allowlist sample/supplier_allowlist.json \
  --offline \
  --output out

# 3. run the tests
python3 -m unittest discover -s tests -v
```

Outputs land in `out/`:

| File | Contents |
|---|---|
| `image_url_updates.csv` | accepted updates: `id, part_number, image_url, source, source_page_url, confidence, licence, attribution, licence_url, status, image_sha256, image_dhash, duplicate_note, reason_detail` |
| `updates.sql` | parameterised-style `UPDATE catalogue SET ...` statements (SQLite/DB variant) |
| `review_queue.csv` | same columns + `reason_code` — needs human review |
| `rejects.csv` | same columns + `reason_code`, `candidate_count` — rejected with reasons |
| `summary.json` | run summary (counts, output paths) |
| `run_report.txt` | human-readable progress + summary |

## CLI flags

| Flag | Default | Meaning |
|---|---|---|
| `--input PATH` | *(required)* | Catalogue CSV with columns `id, part_number, oem, brand, title, category, source_url, image_url` |
| `--output DIR` | `out` | Output directory for CSV/SQL/JSON |
| `--limit N` | `0` | Process at most N missing-image rows (0 = all) |
| `--batch-size N` | `10` | Rows processed before the checkpoint is saved |
| `--dry-run` | **on** | Report only; **no DB writes** (default) |
| `--no-dry-run` | off | Allow DB writes (the tool still never writes to a DB directly; it emits SQL) |
| `--min-confidence N` | `0` | Minimum confidence for accept (auto-accept needs ≥ 75 regardless) |
| `--resume` | off | Resume from `--checkpoint`, skipping already-processed rows |
| `--rate-limit SECONDS` | `1.0` | Minimum seconds between requests per domain (also honours robots `Crawl-delay`) |
| `--concurrency N` | `4` | Adapters in flight per row (per-domain pacing still applies) |
| `--cache DIR` | `.cache/enrichment` | URL→result + image body cache |
| `--checkpoint PATH` | `.checkpoint.json` | Checkpoint file (used with `--resume`) |
| `--supplier-allowlist PATH` | *(none)* | JSON allowlist of ToS+robots-verified supplier domains |
| `--user-agent STRING` | `HashmiImageEnrichment/1.0 (+...; contact: ...)` | Identified User-Agent sent with every request |
| `--offline` | off | Skip API-backed sources (Wikimedia/OPF); no external network |
| `--local-fixture-dir DIR` | *(none)* | Serve sample fixtures over local HTTP (offline demo) |
| `--fixture-port N` | `8777` | Port for the local fixture server |
| `--timeout SECONDS` | `10` | HTTP timeout |
| `--json` | off | Print summary JSON to stdout |

## Input CSV (catalogue)

```
id,part_number,oem,brand,title,category,source_url,image_url
H0001,AB-0012.34,AB001234,Example Brand,Fuel Pump Assembly,Engine,https://...,
```

Only rows with an **empty `image_url`** are processed. Rows that already have an
image are skipped. The SQLite/DB variant is documented in `REPORT.md`
(column mapping + `updates.sql` application).

## Sources (ranked) and legality

See `REPORT.md` for the full ranked list, honest coverage estimates, and the
500-row pilot procedure. Summary:

1. **Own `source_url` page** — og:image / twitter:image / JSON-LD Product image
   / main product `<img>`.
2. **Manufacturer/brand official catalogue** — exact part number on brand domain.
3. **Supplier/distributor** — only with an explicit ToS+robots-verified
   allowlist entry, identified User-Agent, rate limiting; 403/429 = stop that
   domain; no login/CAPTCHA/bot-wall bypass.
4. **Wikimedia Commons** — freely-licensed images only, licence + attribution
   recorded.
5. **Open Products Facts / Open Food Facts** — barcode lookup; low coverage for
   auto/industrial parts (stated explicitly).

**Never used:** Google Images scraping, watermarked marketplaces,
login-walled catalogues.

## Resumability & caching

- Checkpoint (`--checkpoint`) records processed rows, blocked domains, and the
  URL/hash duplicate caches; `--resume` skips processed rows and re-imports
  blocked domains.
- Per-domain rate limiting honours robots `Crawl-delay` and `Retry-After`;
  403/429 stop the domain for the run (persisted across resumes).
- URL→result cache avoids re-downloading/validating the same image; image bodies
  are cached by SHA-256.

## Tests

`python3 -m unittest discover -s tests -v` — 39 tests covering: exact OEM match,
normalised-number match, brand+title match, logo/placeholder rejection,
duplicate-image-across-parts rejection, same-family duplicate allowed,
tiny/1x1 rejection, wrong content-type, low-confidence → review queue,
robots policy (allow/disallow/4xx/5xx/429), 403/429 domain stop, bot-wall stop,
SQL generation, dry-run (no DB writes), resume.

## TypeScript snippets

`app-snippets/` contains lazy-thumbnail, category-icon placeholder, and cache
policy examples. They are **not wired into the app**. Verified with:

```
tsc --noEmit --strict --jsx react-jsx --lib es2020,dom --target es2020 \
    --module esnext --moduleResolution bundler \
    ProductImage.tsx CategoryIconPlaceholder.tsx imageCacheNotes.ts
# TypeScript 5.9.3 — exit code 0, no errors
```
