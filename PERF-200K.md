# PERF-200K — Hashmi v1.2.8: polish, compatibility, speed at 202,918 parts

**Release 1.2.8 / versionCode 10 · Source only · no APK/AAB/IPA ·
no catalogue database is shipped or modified by this release.**

Built directly on v1.2.7 (see `PERF-SEARCH-v127.md` and `MOCK-AUDIT-v127.md`).
Nothing from 1.2.7 or earlier was removed, weakened or replaced — every existing
cap (page ≤ 30, 120-row window, embeddings off by default, error boundaries,
bounded detail budget) is still there and still asserted.

| | |
|---|---|
| Simulated scale suite | `node tests/scale-200k.cjs` → **111 assertions, 0 failures** |
| Existing suites | fixtures **1,025/0** · DB **517/0** · config-audit **849/0** · pg-verify **114/0** · mock-runner **287/0** · mock-buttons **39 surfaces / 888 presses / 0 errors** |
| tsc | `npx tsc --noEmit` → 0 errors |
| Version | **1.2.8 / versionCode 10** (feature release: new indexes, cached picker counts, grouped fitment, make normalisation, clearable history) |

---

## 0. The owner's injected catalogue is protected (read this first)

The owner injects their own merged catalogue (202,918 parts / 85,959 compat /
43,781 images) into the app's SQLite directory. Before this release the
first-open path computed a marker from the **bundled** asset and, when it did not
match (which is *always* the case after an injection), deleted the extracted
copy and re-extracted over it. On an injected database that would have replaced
202,918 rows with the bundled placeholder.

Fixed, in three places, all covered by tests:

1. **Adoption guard** (`classifyExistingCatalogue` + `doEnsure`): if a catalogue
   file exists and is readable with ≥ 1 part it is **adopted as-is** — no delete,
   no copy, no re-seed, no truncate, no write of any kind. Status shows
   *“Using the catalogue already on this phone”*. A file that exists but is
   unreadable is **renamed aside** (`catalogue.db.unusable-<ts>`), never deleted
   in place.
2. **Re-extraction is opt-in only**: `reextractCatalogue()` (what the Catalogue
   screen's Retry calls) now re-validates and re-uses the existing file. Only
   `reextractCatalogue({ overwrite: true })` — an explicit owner action — is
   allowed to replace it.
3. **The scale layer is additive**: every migration statement is
   `CREATE INDEX IF NOT EXISTS` plus one guarded `ANALYZE`. There is no
   `DELETE`, `UPDATE`, `DROP` or `INSERT` anywhere in `src/catalogueScale.ts`
   (asserted statically in `config-audit`). The suite measures the parts, compat
   and image row counts **before and after** the migration and asserts they are
   identical.

The shipped asset `assets/catalogue.db.gz` is untouched (still the 609-byte
placeholder), and no generated database is inside the source ZIP.

---

## 1. What already existed vs what this release changed

| Area | Already in 1.2.7 | Added/changed in 1.2.8 |
|---|---|---|
| Search protocol | Part-type gate, `parsed words rank` rule, bounded 200-row candidate pool, FTS + LIKE + fuzzy pool | **SQL tiered search**: tier 1 exact normalised code → tier 2 code prefix → tier 3 normalised alphanumeric name → tier 4 name token, each an **indexed B-tree range**; tier rank survives into page order |
| Indexes | single-column indexes on brand/category/type/oem/part-no/barcode/make/model + `compat(part_id)`, `compat(vehicle_id)` | **expression/composite plan (`v3`)**: normalised OEM / part-number / barcode, `lower(name)` + alphanumeric name, flattened brand, `(category, id)` and `(type, id)` composites, `compat(part,vehicle)` + `(vehicle,part)` + `(part, years)`, `vehicles(make, model, year_from, year_to)`, `part_images(part_id)`; version- and fingerprint-guarded, `ANALYZE` after build |
| Picker counts | `SELECT … GROUP BY` on every open, in-memory + marker-keyed facets | **fingerprint-keyed counts cache** (memory → settings KV → compute), background warm-up, snapshot with placeholders, raw make spellings stored so filters are exact `IN (…)` lists |
| Compatibility join | `EXISTS` per row, `enrichFitment` batched in chunks of 200 | unchanged joins **plus** composite indexes both directions, verified with `EXPLAIN QUERY PLAN`; detail fitment **merged + deduped + grouped make→model→years** with an honest total |
| Category / brand normalisation | 18 canonical categories, brand alias table | **vehicle-make canonicalisation** for the six merged feeds (`Hyundai Motor India` → `Hyundai`, `TATA MOTORS` → `Tata`, …) with suffix stripping that keeps `Hyundai Mobis` distinct; deterministic, tested both ways (folds variants, never merges different makes) |
| Why-matched | `reasons` guarded (`Array.isArray`) after the v127 audit fix | reasons now state the **tier that actually hit** (exact part number / prefix / name / fits vehicle / category / brand), always non-empty, falls back to “Catalogue match” — never invented |
| Recent / frequent searches | record, dedupe, cap 8, recent + popular order | **`sanitizeRecentList`** (repairs junk counts/timestamps, drops junk rows), `recentChips` / `popularChips` caps, **Clear** control on the search screen |
| End-of-list loading | `planLoadMore` + generation token + `loadingRef` | **`shouldLoadMoreOnEndReached`**: ignores a firing while loading, a momentum double-fire (<250 ms), a stale filter version, and the real end |
| Query safety | parameterised SQL, clamped limit/offset | **`boundSearchQuery`** (160 chars) and token caps (4 LIKE / 3 fuzzy) so a 5,000-character paste cannot become seven unbounded `LIKE '%…%'` scans |
| Detail open | 1 row + ≤20 compat + separate related call | same budget, plus deduped fitment and `getCatalogueCompatibilityGrouped` (2 bounded queries for a part with hundreds of rows) |
| Pagination | `ORDER BY id LIMIT/OFFSET`, page ≤ 30 | unchanged contract, now **proven at 202k**: composite `(category, id)` index means no temp B-tree sort, and 6 consecutive pages are strictly ascending with zero duplicates |

---

## 2. Method (what was indexed, cached, changed and why)

### 2.1 Indexes — every catalogue query path, upgrade-safe

`src/catalogueScale.ts` owns one declarative plan (`scaleIndexSpecs`). Each
spec is column-guarded (an older/placeholder DB simply skips a missing column),
`IF NOT EXISTS`, and additive. Example of the runtime shape:

```
CREATE INDEX IF NOT EXISTS idx_parts_norm_oem_v3      ON parts (<norm(oem_number)>)
CREATE INDEX IF NOT EXISTS idx_parts_norm_partno_v3   ON parts (<norm(part_no)>)
CREATE INDEX IF NOT EXISTS idx_parts_norm_barcode_v3  ON parts (<norm(ean)>)
CREATE INDEX IF NOT EXISTS idx_parts_norm_name_v3     ON parts (trim(lower(<title>)))
CREATE INDEX IF NOT EXISTS idx_parts_norm_namealpha_v3 ON parts (<norm(<title>)>)
CREATE INDEX IF NOT EXISTS idx_parts_norm_brand_v3    ON parts (<flat(<manufacturer>)>)
CREATE INDEX IF NOT EXISTS idx_parts_cat_id_v3        ON parts (<category>, <id>)
CREATE INDEX IF NOT EXISTS idx_parts_type_id_v3       ON parts (<part_type>, <id>)
CREATE INDEX IF NOT EXISTS idx_compat_part_vehicle_v3 ON compat (<part_id>, <vehicle_id>)
CREATE INDEX IF NOT EXISTS idx_compat_vehicle_part_v3 ON compat (<vehicle_id>, <part_id>)
CREATE INDEX IF NOT EXISTS idx_compat_part_years_v3   ON compat (<part_id>, <year_from>, <year_to>)
CREATE INDEX IF NOT EXISTS idx_veh_make_model_v3      ON vehicles (<make>, <model>, <year_from>, <year_to>)
CREATE INDEX IF NOT EXISTS idx_images_part_v3         ON part_images (<part_id>)
```

`<norm(x)>` is `REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(UPPER(COALESCE(x,'')),' ',''),'-',''),'.',''),'/',''),'_','')`
— the same expression the queries use, which is what makes an index usable at
all (SQLite only matches expression indexes when the SQL is identical).

Why expression indexes instead of new columns: the catalogue file belongs to the
owner. Adding generated columns would mean rewriting 202,918 rows (a write to
their data). An expression index achieves the same B-tree probe with **no data
change**.

Guards: `SCALE_INDEX_VERSION` (`v3`) + a **content fingerprint**
(`parts`, `compat`, `images`, `vehicles`, `MAX(id)`, schema columns) stored in
the shop settings. A newly injected catalogue changes the fingerprint → the
migration re-runs automatically; an unchanged one is skipped in ~1 read. A
failed index is *not* recorded as done, so it retries next open.

`ANALYZE` runs once after a build (`PRAGMA analysis_limit = 400`), giving the
planner real statistics; it writes only `sqlite_stat*`.

### 2.2 Counts — cached, fingerprint-keyed, non-blocking

Cold: two index-only `GROUP BY`s (categories, brands), one
`GROUP BY make` + one `GROUP BY make, model` over the compat→vehicles join, plus
four cheap `COUNT`s. Everything is folded through the canonical taxonomy, and the
raw spellings per canonical make are stored so a vehicle filter becomes an exact
parameterised `IN (…)` — no `LIKE` scan, no over-matching.

Persisted in the settings KV under `catalogue_scale_counts_v3` with
`{ payload, fingerprint, … }`. On open, `readCachedCounts()` restores it
synchronously from memory or disk; if absent, `warmCatalogueCounts()` computes in
the background and the UI shows `…` placeholders. A fingerprint mismatch **refuses**
the payload (tested), so injected/merged catalogues can never show stale numbers.

### 2.3 Search execution

```
tier 1  exact normalised code        norm(oem|part_no|ean) = ?            → B-tree probe
tier 2  code prefix                  norm(...) >= ? AND norm(...) < ?+U+FFFF
tier 3  normalised alphanumeric      norm(title) >= code AND < code+U+FFFF   ("brakepad")
tier 4  name token / word prefix     lower(title) >= tok / ' '+tok (range)
then    FTS5 (if present) and the bounded LIKE fallback (unchanged)
last    bounded fuzzy pool (≤200), JS re-rank
```

Tiers are evaluated in order; the tier map is applied as a **stable sort before
the page is cut**, so an exact part-number hit can never be ranked below a fuzzy
one. Vehicle / category / brand filters compose in SQL and stay index-driven.

### 2.4 Compatibility

Both directions are index-driven composites; no N+1: a page of ≤ 30 rows is one
part query + one batched compat query (`IN (…)` chunks) + image URLs already on
the row (or one `part_images` fetch). Detail opens with 1 row + ≤ 20 deduped
compat rows + a separate related call, and
`getCatalogueCompatibilityGrouped()` answers “what does this fit?” in two bounded
queries (COUNT + `GROUP BY make, model`) — 40 ms worth of fitment for a part with
hundreds of rows never reaches JS.

---

## 3. Measured evidence — simulated 202,930-part catalogue

Deterministic dataset generated **in the test only** (`tests/scale-200k.cjs`,
seeded `mulberry32(202918)`), 125 vehicles over 19 raw make spellings, 14
categories, 10 brands; deleted at the end of the run. Columns, nulls and
spelling variance mirror the merged feeds (same OEM written with hyphen / space /
dot; `MSGP` vs `Maruti Genuine Parts`; `HYUNDAI` vs `Hyundai Motor India`).

Environment: this sandbox — Node 20, SQLite 3.53 (better-sqlite3), desktop CPU,
**not a phone**. 7 repetitions per operation, warm-up run excluded; median and
p95 below.

| Operation (page = 30 rows) | median | p95 |
|---|---|---|
| Exact part-number search (`10001-100001`) | **20.2 ms** | 25.1 ms |
| Prefix search (`10001-10`) | **18.8 ms** | 23.0 ms |
| Token search (`brake pad`) | **51.3 ms** | 67.8 ms |
| Search + vehicle filter (`brake pad` + Hyundai Creta) | **68.6 ms** | 82.2 ms |
| Category browse (page 1, real COUNT) | **39.5 ms** | 43.8 ms |
| Pagination: first page | **41.4 ms** | 47.3 ms |
| Pagination: deep page (offset 3000) | **50.5 ms** | 62.5 ms |
| Counts: cold compute (all pickers) | **182.1 ms** | 183.1 ms |
| Counts: cached read (memory/persisted) | **0.0 ms** | 0.0 ms |
| Vehicle → parts compat join (Creta categories, uncached) | **6.0 ms** | 11.2 ms |
| Vehicle → parts compat join (cache hit) | **0.0 ms** | 0.0 ms |
| Vehicle picker: makes (cold counts path) | **194.9 ms** | 209.6 ms |
| Part → vehicles detail open (busiest part) | **11.3 ms** | 13.1 ms |
| Part → vehicles grouped (make → model) | **5.0 ms** | 13.1 ms |

(Run-to-run variation between the two recorded runs is ±1–3 ms on the small
operations and up to ~10 ms on the token search; both runs are in
`tests/scale-200k.log` history.)

Index migration itself: **≈ 9 s** on this machine for all 13 indexes + `ANALYZE`
over 202,930 parts / 85,959 compat / 43,781 images — a **one-time** cost per new
catalogue, not per launch (fingerprint skip afterwards). Dataset generation
(202k inserts + FTS rebuild) is a test-fixture cost only.

Raw JSON: `tests/scale-200k-timings.json` (shipped as evidence, no database).

### What the timings mean (honest expected on-device range)

These are **desktop numbers for the SQL + JS layer**, not device numbers. What
transfers: the *shape* (index probes instead of table scans) and the *relative*
gaps — exact search is ~2.5× cheaper than a token search, cached counts are free,
deep pages cost the same as the first page, and the compat join is single-digit
ms.

What does not transfer: the absolute milliseconds. A mid-range Android phone runs
SQLite roughly **3–8× slower** than this machine for the same statements, and
expo-sqlite adds a JSI bridge hop per call. So a defensible expectation on a
mid-range phone is roughly **0.1–0.5 s** for the first page of a text search and
**well under 100 ms** for exact-code lookups, with cached counts effectively
instant. **I cannot measure your device from here and I am not going to invent a
number for it** — the honest way to get the real figures is
`node tests/scale-200k.cjs` on the owner's machine (SQL layer) plus a release
build on the actual phone with the real 202k database.

---

## 4. Correctness assertions in the scale suite (111 total)

Beyond timings, `tests/scale-200k.cjs` asserts — on the simulated 202k DB:

- page size **≤ 30** on every measured call (absurd `limit: 5000`, `offset: -20` clamped);
- **6 consecutive pages**: no duplicate ids, strictly ascending (stable sort + unique tie-breaker);
- rank order: an exact part-number hit is index 0 even when prefix/token tiers also match;
- `EXPLAIN QUERY PLAN` for **9 hot paths** uses an index (no `SCAN parts`);
- index migration is idempotent (`created` then `existed`), row counts unchanged, `ANALYZE` recorded;
- fingerprint invalidation: insert a row → new fingerprint → cached counts refused; remove it → original cache restored;
- make normalisation: 6 spellings of Maruti fold to 1; the six merged makes stay 6; `Hyundai Mobis` ≠ `Hyundai`;
- category/brand folding: 5 brake spellings → 1; different categories never merge;
- compat merge: 6 rows from 3 feeds → 3 real fitments, one Swift line; grouping caps respected; total equals the real COUNT; zero compat rows → empty grouped list; null input safe;
- why-matched: every row has ≥ 1 reason, reasons are real strings, no-signal row says “Catalogue match”;
- recent/frequent: dedupe by case, counts merge, caps respected, corrupt JSON → empty list, clear wipes storage;
- malformed input: 27 hostile queries (`'`, `"`, `%`, `_`, `\`, `'; DROP TABLE parts; --`,
  Devanagari, emoji, `NEAR(...)`, `*`, 5,000 chars, `\u0000`) return a well-formed result; the parts table is intact afterwards;
- adoption guard: readable 202,918-part file → `adopt`; unreadable → `invalid`; missing → `extract`; empty parts table → `invalid`.

---

## 5. Version decision (one line)

Bumped to **1.2.8 / versionCode 10** because this adds user-visible behaviour
(new indexes + tiered search, cached picker counts, merged/grouped fitment,
canonical vehicle makes, clearable search history) — under this project's
convention that is a feature release; `config-audit` was updated to the new
pinned version at every site (827 → 849 checks: the version pin updated at every site plus 22 new v1.2.8 checks, none removed).

---

## 6. What still needs the owner's real database / a real device

| Item | Why it cannot be verified here |
|---|---|
| Real 202,918-part catalogue behaviour | The workspace can only contain the 609-byte placeholder; the suite proves the **query paths** against a deterministic 202k simulation, not your file's actual schema quirks. First open on your phone is the real test; `getLastIndexRun()` reports what was created. |
| Index build duration on the phone | Migration took ≈ 9 s here; on-device it will be slower (storage + CPU). It happens once per new catalogue, guarded and non-blocking, but the exact figure needs your device. |
| FTS availability in your file | If your merged catalogue ships its own `parts_fts` we use it; if not, tiers 1–4 + bounded LIKE carry the load. Check `getCatalogueCapabilities()` after first open. |
| RAM / frame times while scrolling | Node has no UI thread. Virtualisation props, window caps and memoised rows are unchanged and asserted, but real FPS needs the device. |
| Real device search latency | Desktop numbers are in §3; device numbers must be measured on the device. |
| Printing / sharing / UPI / WhatsApp / SMS | Mocked payloads only, unchanged from v1.2.7 — no real payment or message was sent. |
| Live Supabase sync | No credentials, no network by instruction. |

---

## 7. Files touched (summary)

- **New**: `src/catalogueScale.ts` (index plan, fingerprints, counts cache, tier queries, why-matched, adoption classifier), `tests/scale-200k.cjs`, `PERF-200K.md`.
- **Changed**: `src/catalogue.ts` (adoption guard, scale index hook, tiered search, fingerprint-keyed facets, counts-backed browse with make variants, deduped detail fitment, grouped compat, bounded query), `src/catalogueTaxonomy.ts` (make canonicalisation), `src/catalogueDetail.ts` (`groupCompatibility`), `src/recentSearches.ts` (sanitise/repair, chips, clear), `src/searchWindow.ts` (`shouldLoadMoreOnEndReached`), `src/screens/Catalogue.tsx` (end-reached guard, recent/frequent chips + Clear), `src/constants.ts` / `src/db.ts` / `src/lookup.ts` / `package.json` / `app.json` (version 1.2.8 / 10), `tests/config-audit.cjs` (version pin + 22 new v1.2.8 static checks).
- **Unchanged on purpose**: every v1.2.7 UI screen and feature, the page-30 cap, the 120-row window, `ImageBudget`, embeddings-off-by-default, error boundaries, `assets/catalogue.db.gz`.
