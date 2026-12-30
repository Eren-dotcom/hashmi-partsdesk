# Hashmi Inventory — v1.3.0 (versionCode 12)

Source-only release. No APK/AAB/IPA is built or attached.

Four things changed, in the order the owner asked for them:

1. **Compatibility is automatic.** The manual Make/Model picker is gone from the part
   screen. The screen now works the compatibility out itself, from every source it has.
2. **Filler copy removed** from every screen, and the Home how-to chips removed.
3. **The search force-close is fixed at the root**: the ONNX / AI re-rank model is no
   longer part of the app. Search is SQL only.
4. **Part screen can no longer crash on one bad section** (per-section boundaries), and
   the catalogue's junk rows are classified instead of being shown.

---

## 1. Automatic compatibility (no picker)

`src/suitableFor.ts` is the engine. `src/screens/CatalogueDetail.tsx` calls it on open
with three inputs, all bounded queries in `src/catalogue.ts`:

| Source | What it is | Label shown |
|---|---|---|
| `compat` | fitment rows recorded for this part | **Confirmed** |
| `fitmentText` | make/model/year parsed out of the fitment text | **Likely — from title/fitment text** |
| `title` | make/model named in the title/description | **Likely — from title/fitment text** |
| `crossRef` | another part with the **same OEM/part number** that has fitment rows | **Likely — via same OEM cross-reference** |

Rules enforced in code and in tests:

* Grouped **Make ▸ Model ▸ years**, deduped (case/punctuation insensitive), overlapping and
  adjacent year ranges merged (`2011–2012 + 2013–2015 → 2011–2015`).
* A weaker source never upgrades to **Confirmed**. When a model appears from two sources,
  the stronger label wins and the wider year span is kept.
* A make is only attributed to a model if **exactly one** make is named in the part's own
  text (`attributeMakeFromText`). No text, or two makes → "Make not recorded". Nothing is
  ever invented.
* Rendering is capped (makes/models per card); the real total is kept and shown, so a part
  with 40 fitment rows still opens instantly.
* Nothing recorded → the exact sentence
  `Compatibility not recorded for this part yet`, plus a list of other parts that *do* have
  fitment, headed `Similar parts with known fitment — similar, not the same part`, each with
  its own cars.
* Raw fitment text is passed through `sanitizeFitmentText()` first: `No specific model
  parsed…`, `null`, `undefined`, `n/a` never reach the screen.

**Contract change (documented):** the manual "Will it fit my vehicle?" picker, its
`✓ FITS / ✕ DOES NOT FIT / ? NOT ENOUGH DATA` verdicts, and the calls to
`getCatalogueVehicleMakes` / `getCatalogueYearsForModel` were removed from the part
screen. Those DB helpers still exist (the Garage screen uses them); the primary flow is
now automatic. Compatibility rows are still listed in full further down the screen under
**ALL FITMENT ROWS** — no feature or data was lost, only the question.

## 2. Filler removed

`src/uiCopy.ts` now owns the rules: `BANNED_FILLER`, `containsFiller()`, `fillerHits()`,
`EMPTY_COPY`, `sanitizeFitmentText()`.

Removed / rewritten: `Nothing here yet — and that's honest`, `No demo data, ever`,
`SHOP EMPTY`, the Home `2-tap · Scan barcode` / `3-tap` / `Tap saved car` chips, the
`Voice (not in this build)` chip, and the lecturing empty-state paragraphs on Home,
Billing, Movements, Photo Search, Code Lookup, Suppliers and Settings.

Kept, because they are features: search, OCR, SCAN, stock/sale summary, quick actions,
category strip, chips, filters, saved parts, garage.

Empty states are now short labels (`No parts yet`, `Add your first part`, `Bill is empty`,
`Ledger is empty`) next to the real button that fills them.

A test renders 15 screens and asserts **zero** banned phrases; another asserts Home has no
`N-tap` chip, no voice chip and no AI control, while its features are still present.

## 3. The crash: ONNX is out of the app

The phone force-closed during `search "shock absorber"` with AI re-rank ON. The cause was the
native ONNX session load on the search path. **The loader was removed, not hidden.**

* `src/embeddingSearch.ts` exports `AI_RERANK_REMOVED = true`; `semanticRerankerFor()`
  returns `undefined` for every query; nothing `require()`s `onnxruntime-react-native`; no
  `model.onnx` asset is referenced; no `InferenceSession`/`Tensor` is created.
* `src/screens/Catalogue.tsx`: no opt-in flag, no `canRerank`, no `withRerankTimeout`, no
  re-rank banner, no memory probe. Search runs with `rerank === undefined` — the SQL +
  Search v2 ranking is untouched, so results are the same rows as before.
* `src/screens/CatalogueDetail.tsx` and `Dashboard.tsx` import nothing from
  `embeddingSearch` / `minilm` / `vectorSidecar`.
* `Settings` no longer has the toggle; it states `Search mode: SQL search`.
* A stale `search_embeddings = 1` left on an upgraded phone is inert.

Search-header layout: the mode line, result count and notes are single/double-line with
`flexShrink: 1, minWidth: 0`; section labels never wrap into the right slot; chips live in
their own horizontal scroll rows, so nothing overlaps the AI button (which no longer exists).

**Proof, three independent layers:**

| Layer | Assertions |
|---|---|
| Static (`tests/config-audit.cjs`) | no screen file references ONNX; part detail / Home import nothing from the embedding stack; `AI_RERANK_REMOVED === true`; glue has no `require(`, no `model.onnx`, no `InferenceSession` |
| Mock (`tests/mock-runner.cjs`) | a spy on `onnxruntime-react-native` records any session/tensor creation — **0 while rendering 15 screens + Home + searching "shock absorber"** |
| Scale (`tests/scale-200k.cjs`) | simulated 202,918-part catalogue: 10 repeated queries ("shock absorber" / "brake pad") + 12 detail opens → **0 model loads**, every page ≤ 30 rows, fitment ≤ 20, similar ≤ 4, cross-ref ≤ 12 parts / 12 rows, no junk in the rendered payload |

## 4. Junk rows: classified, never deleted

`src/dataQuality.ts` (pure) detects: `empty-name`, `leading-dot`, `price-in-name`,
`code-only-name`, `junk-name` (mascots/merch), `no-code`, duplicates. It also gives the safe
display name used by the UI (`name → Brand · Category → Part <code> → Part`), search keys and
`isSearchableBy()` (dashes/spaces/case normalised).

`tools/audit-data-quality.cjs` is a **read-only** CLI for the owner:

```
node tools/audit-data-quality.cjs --db /path/to/catalogue.db   # writes DATA-QUALITY-REPORT.md + data-quality-junk.csv
node tools/audit-data-quality.cjs --fixtures                   # self-check on the built-in fixture
```

It opens the database with `readonly: true` and writes only its two report files. It never
deletes, rewrites or re-seeds a row, and the app ships no generated catalogue.

## 5. Robustness

* `ErrorBoundary` around the compatibility card (a failing side-query shows a short line
  instead of taking the screen down).
* Hero and zoom images: `resizeMode="contain"`, `resizeMethod="resize"`, `onError` → the
  placeholder, budgeted/deferred in search rows.
* Every new query is `LIMIT`ed and clamped; every new function is null-safe on empty ids and
  on a catalogue that lacks `compat`/`vehicles`.

---

## Version

`1.3.0` / `versionCode 12` in `package.json`, `app.json`, `src/constants.ts` (`APP_VERSION`),
`src/db.ts` (backup string) and the outbound `User-Agent` in `src/lookup.ts`.

## Suites in this release

| Suite | Result |
|---|---|
| `npx tsc --noEmit` | 0 errors |
| `tests/fixture-runner.cjs` | 1071 passed, 0 failed |
| `tests/run-db-tests.cjs` | 517 passed, 0 failed |
| `tests/config-audit.cjs` | 897 passed, 0 failed |
| `tests/mock-runner.cjs` | 352 passed, 0 failed |
| `tests/mock-buttons.cjs` | 39 screens · 875 controls · 259 effects · 0 errors |
| `tests/pg-verify.cjs` | 114 passed, 0 failed |
| `tests/scale-200k.cjs` | 199 passed, 0 failed |
| `tests/mock-suitable-for.cjs` | 36 passed, 0 failed |

Control count fell from 891 to 875 because the removed instruction chips and the AI
toggle were controls — no working control was dropped.

## What could not be verified here

* **Not run on a physical phone.** The crash is proven gone by static proof + mock spies +
  the 200k stress run; no device or native build was executed in this environment.
* `assets/catalogue.db.gz` in this repo is still the **placeholder**; the owner's real
  catalogue is injected locally. So the data-quality report must be run against the real
  file by the owner (`--db` path above) — the numbers quoted here come from the fixture.
* Barcode lookups were probed over the network only for the earlier release; no live
  lookup was part of this change.

## Test assertions changed (contract notes)

Removed/rewritten because the feature they described was removed on purpose:
`fast-find` chip assertions, `AI re-rank is off by default`, `the search screen exposes the
AI re-rank toggle`, the `embeddingsOptInEnabled` expectations, the `checkCatalogueFit`
picker assertion and its three verdicts, `Settings has the AI re-rank toggle`, `Home shows
the ranked fastest-find shortcuts`, and the version pins (now 1.3.0 / 12). All were replaced
with assertions for the *new* contract, so coverage went up (876 → 897 in config-audit,
341 → 352 in mock-runner, 1025 → 1071 fixtures, 111 → 199 scale), not down.
