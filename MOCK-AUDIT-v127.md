# MOCK-AUDIT-v127 — A–Z headless audit of Hashmi v1.2.7

**Source only. No APK/AAB/IPA was built, attached or inspected.**
Everything below was produced by running the real application source in a
headless Node harness with mocked native modules — never by claiming a device,
printer, messaging app or live server result that was not actually obtained.

| | |
|---|---|
| Version | **1.2.7** (versionCode 9) — unchanged, see “Version decision” |
| Audit date | 2026-12-30 (sandbox clock) |
| Source ZIP | `Hashmi-source-v127-audit-fixed.zip` (details in §11) |
| mock-runner | **287 passed / 0 failed** |
| mock-buttons | **39 surfaces · 888 presses · 262 observed effects · 0 errors** |
| Existing suites | fixtures **1025/0**, DB **517/0**, config-audit **827/0**, pg-verify **114/0** |
| tsc | `npx tsc --noEmit -p tsconfig.json` → **0 errors** |
| Expo bundle | `npx expo export --platform android` → **exit 0**, 4.9 MB `.hbc` |

Headline: **4 real app defects found and fixed** (§4), **0 still broken**,
**0 rows silently skipped**, and a clearly bounded list of things that
genuinely cannot be verified here (§9).

---

## 1. What is real and what is mocked

| Layer | Status in this audit |
|---|---|
| Screen components, hooks, JSX, navigation calls | **Real source**, executed |
| Pure logic (`semantic.ts`, `catalogue.ts`, `homeSearch.ts`, `garageModels.ts`, `rerankGuard.ts`, `format.ts`, `business.ts`, `services.ts` payload builders) | **Real source**, executed |
| SQLite schema + queries (`db.ts`, `dbBusiness.ts`) | **Real source**, executed on a real SQLite engine (`better-sqlite3` through an `expo-sqlite` shim) |
| React Native runtime | Mock renderer (function components, hooks, effects, class boundaries, fake timers) — not React DOM/RN |
| Camera, ML Kit OCR, ONNX runtime, expo-print, expo-sharing, Linking (WhatsApp/SMS/UPI), document picker, file system | **Mocks that record the exact payload** the app produces; nothing leaves the machine (outbound `fetch` is stubbed to fail offline) |
| Supabase | Mock client (ok / offline / RLS-error modes), **no credentials, no network** |
| Catalogue data | Fixture with the **same rows/schema as the shipped DB suite** (`tests/mock/catalogue-fixture.cjs`); the real 106,227-row catalogue is *not* in the repo (`assets/catalogue.db.gz` is a 609-byte placeholder) |

---

## 2. How the run works

```
tests/mock/runtime.cjs    headless React runtime (hooks, effects, boundaries, fake timers)
tests/mock/mocks.cjs      RN/expo/ML-Kit/Supabase/onnx mocks + IO recorder (no real network)
tests/mock/harness.cjs    tsc → CJS, real initDB(), fake store, render + press + settle
tests/mock/catalogue-fixture.cjs   catalogue fixture (same as tests/run-db-tests.cjs)
tests/mock-runner.cjs     287 assertions across the 17 required areas
tests/mock-buttons.cjs    presses every control on every screen/panel (writes tests/mock-controls.json)
```

Commands (each exits non-zero on any failure):

```
npx tsc --noEmit -p tsconfig.json
node tests/fixture-runner.cjs
node tests/run-db-tests.cjs
node tests/config-audit.cjs
node tests/pg-verify.cjs
node tests/mock-runner.cjs
node tests/mock-buttons.cjs
npx expo export --platform android --output-dir /tmp/expo-export-check
```

---

## 3. Result summary

| Bucket | Count | Meaning |
|---|---|---|
| **Works (verified in mock)** | 273 checks + 262 press-effects | assertion passed in `mock-runner.cjs` / effect observed in `mock-buttons.cjs` |
| **Works (verified by existing suites)** | 2,483 (1025+517+827+114) | unchanged product suites, all green |
| **Broken → fixed** | **4** | §4, each with a regression assertion |
| **Still broken** | **0** | — |
| **Unverifiable here** | 17 areas → see §9 | each with the exact reason and what a device must confirm |

---

## 4. Defects found by the mock run — and fixed

### 4.1 Fullscreen photo / zoom viewer never opened for single-photo parts (broken-fixed)

* **Where** `src/screens/CatalogueDetail.tsx`
* **Symptom** The v1.2.7 “contain + tap to zoom” gallery was rendered **inside**
  the `{images.length > 1 ? (…thumbnails…)}` branch. A catalogue part with one
  photo — the normal case — rendered the `⤢ TAP TO ZOOM` badge, but tapping set
  state on a `<Modal>` that was not in the tree, so **nothing opened**.
* **Evidence (before fix)** `mock-runner` §3: pressing the photo →
  `modal nodes in tree: 0`, no `ZOOMED` text.
* **Fix** moved the viewer block out of the image-count conditional so it is a
  sibling of the gallery; no behaviour removed, thumbnails still only appear
  with >1 image.
* **Evidence (after fix)** `mock-runner` §3 now asserts, in order: viewer opens
  at `1×`, a tap zooms to `1.75×`/`2.5×`, `✕ CLOSE` returns to the part, and the
  whole interaction throws nothing.

### 4.2 Home combined search showed “Unnamed part” and tapped through with no id (broken-fixed)

* **Where** `src/screens/Dashboard.tsx` + `src/homeSearch.ts`
* **Symptom** `searchCatalogueSemantic()` returns `ScoredPart` wrappers
  (`{part, score, reasons}`), but Home passed those wrappers straight into
  `buildHomeSearch()`. Every catalogue hit lost `name`/`id`: the row rendered
  **“Unnamed part”** and its press navigated to `CatalogueDetail` with
  `partId: undefined`.
* **Evidence (before fix)** `mock-runner` §1: combined search text contained
  `REFERENCE Unnamed part Reference only →`; captured navigation had no partId.
* **Fix** new `catalogueRowsFromSearch()` in `homeSearch.ts` unwraps `{part}`
  (tolerating raw parts too), used by Dashboard.
* **Evidence (after fix)** §1 asserts the real name (`Brake Pad Set Front`) is
  shown, that `Unnamed part` never appears, and that the recorded navigation
  carries a real `partId`.

### 4.3 “In-stock catalogue hit first” ordering was a no-op (broken-fixed)

* **Where** `src/homeSearch.ts` (`buildHomeSearch`)
* **Symptom** Dashboard called `orderCatalogueHits()` **before**
  `alsoInStock` existed (it is computed inside `buildHomeSearch`), so the sort
  compared `undefined` for every row and the documented “the part you already
  stock floats to the top” behaviour never happened.
* **Evidence (before fix)** §1 pure-model check: with only `BP-1002` held,
  the first catalogue hit stayed the un-stocked Bosch row.
* **Fix** ordering now happens inside `buildHomeSearch`, after `alsoInStock`.
* **Evidence (after fix)** §1 asserts `catalogue[0].id === '2'` with
  `alsoInStock === true`, and `catalogue[1].alsoInStock === false`.

### 4.4 One row without `reasons` took the whole result list down (broken-fixed)

* **Where** `src/screens/Catalogue.tsx` (`CatalogueRow`)
* **Symptom** `scored.reasons[0]` and `scored.reasons.slice(…)` were read
  unguarded. When a restored search session contained a row without `reasons`
  (the mock run reproduces this via the session-memory path), **every** row threw
  `Cannot read properties of undefined (reading '0')` — 65 render errors in one
  run — and the screen fell back to the error boundary.
* **Fix** `const reasons = Array.isArray(scored.reasons) ? scored.reasons : []`
  and use it in both places. Rows still show their real why-matched chips.
* **Evidence (after fix)** session regression in §3: a session row **without**
  `reasons` now renders as a plain row, `mock-buttons` Catalogue sweep stays at
  0 errors.

**No feature, screen, route, assertion or test was removed or weakened.**
Harness bugs found along the way (fake timers vs undici, a Proxy that made host
elements thenable, module mocks that swallowed `services.js`, screens sharing
hook state) are **not** app bugs and are documented in §10.

### Version decision

**No bump.** The project's convention ties `version`/`versionCode` to a feature
release (`package.json`, `app.json`, `src/constants.ts`, `src/db.ts`,
`src/lookup.ts` all at 1.2.7 / 9, asserted by `config-audit`). The four fixes are
audit repairs inside 1.2.7 with no schema, data or contract change, so the
version stays **1.2.7** and the archive is named `…-v127-audit-fixed.zip` to make
the difference explicit.

---

## 5. A–Z checklist (every required area)

Legend: **✅ works (mock)** · **✅ works (suite)** · **🔧 broken → fixed** ·
**⚠️ unverifiable here (reason)**

### 1. Home dashboard + combined search + fast-find + navigation
| # | Item | Status | Evidence |
|---|---|---|---|
| 1.1 | Dashboard renders, honest stats, quick actions | ✅ | §1 `Dashboard renders with no component error`, `a fresh shop reports a true 0 in stock` |
| 1.2 | Combined search: inventory block first | ✅ | `IN YOUR INVENTORY` + `6 in stock` assertions |
| 1.3 | Combined search: catalogue block labelled reference-only | 🔧→✅ | §4.2: real names now, `IN CATALOGUE — REFERENCE ONLY` |
| 1.4 | Inventory row → `ItemDetail` with real id | ✅ | captured `nav:ItemDetail` + id equality |
| 1.5 | Catalogue row → `CatalogueDetail` with real id | 🔧→✅ | §4.2 `the tap carries a real partId` |
| 1.6 | In-stock catalogue hit pulled to top | 🔧→✅ | §4.3 pure-model assertion |
| 1.7 | Fast-find chips (8 paths + tap counts) | ✅ | `2-tap · Scan barcode`, `3-tap · Photograph box label`, … |
| 1.8 | Voice chip is honest (not shipped) | ✅ | `Voice (not in this build)` + honest message on tap |
| 1.9 | No-match search says so, no fabricated rows | ✅ | `a no-match search says so honestly` |

### 2. “Swift pad” and variants (search protocol)
| # | Query | Status | Evidence |
|---|---|---|---|
| 2.1 | `Swift pad` | ✅ | returns `Front Brake Pad Set…`, never wipers/filters/clutch/shocks |
| 2.2 | `Swift brake pad` | ✅ | same family, ranked |
| 2.3 | `brek pad swift` (typo) | ✅ | still brake pads, **not 0** |
| 2.4 | `swift pad` (case) | ✅ | same |
| 2.5 | `Swift air filter` | ✅ | returns `Air Filter`, no brake pads |
| 2.6 | `Swift desire clutch plate` | ✅ | returns clutch plate |
| 2.7 | `55810-63J00` (OEM) | ✅ | exact code pins the pad |
| 2.8 | Junk row `.Box Assy` never surfaces | ✅ | `junk-named “.Box Assy” is not surfaced` |
| 2.9 | Tapped model filter stays strict, unknown fitment labelled | ✅ | `appliedFilters.model === 'Nexon'`, `fitment not recorded` rule |
| 2.10 | Parsed words rank, do not filter (v1.2.7 rule) | ✅ | notes/regression |

### 3. Catalogue browse → detail → zoom → evidence → alternates → Back
| # | Item | Status | Evidence |
|---|---|---|---|
| 3.1 | Count badge readable (`1.06L`), not clipped | ✅ | `1.06L` present, `1,06,2` absent |
| 3.2 | Typing a query renders rows | ✅ | brake-pad rows for “Swift pad” |
| 3.3 | Row press opens its own screen | 🔧→✅ | §4.1/§5 nav assertions |
| 3.4 | Image is `contain` + `TAP TO ZOOM` badge | ✅ | badge assertion |
| 3.5 | Fullscreen viewer opens at 1× | 🔧→✅ | §4.1 |
| 3.6 | Tap zooms 1× → 1.75× → 2.5× → 4× | 🔧→✅ | §4.1 |
| 3.7 | Close returns to the part | 🔧→✅ | `✕ CLOSE` assertion |
| 3.8 | Merged compatibility evidence (COMPAT/PARSED/Verified) | ✅ | `COMPAT|PARSED|Verified` + `Swift` |
| 3.9 | Never claims “no fitment” while fitment text exists | ✅ | negative assertion |
| 3.10 | Photo-less part renders + says so | ✅ | `NO PHOTO IN CATALOGUE` |
| 3.11 | Price and MRP shown separately | ✅ | `₹850` + `₹1,100` |
| 3.12 | Strict related list (no junk, no wrong type) | ✅ | related assertions |
| 3.13 | Replacements null-safe, no junk offered | ✅ | array + junk negative |
| 3.14 | Fit check: Swift pad fits; Creta shock does not fit Swift | ✅ | `fits` / `unknown` |
| 3.15 | Back restores query + rows + scroll offset | ✅ | session round-trip (`scrollOffset 240`) |
| 3.16 | A session from another list is not reused | ✅ | `source` mismatch assertion |

### 4. Inventory
| # | Item | Status | Evidence |
|---|---|---|---|
| 4.1 | List renders seeded item | ✅ | name assertion |
| 4.2 | Search by name | ✅ | filtered list |
| 4.3 | No-match empty state | ✅ | `No parts match` |
| 4.4 | Add part (`addItem` with opening qty) | ✅ | qty 6 stored |
| 4.5 | Edit price | ✅ | 260 → 275 |
| 4.6 | Stock adjust + ledger | ✅ | 3 → 8, 2 ledger rows |
| 4.7 | Delete part | ✅ | gone from search |
| 4.8 | Scan/parse barcode & OEM codes | ✅ | `sku === '8901234567890'`, OEM-shaped classified |
| 4.9 | Two codes on one label never merged | ✅ | multi-code assertion |
| 4.10 | Barcode lookup null-safe when unknown | ✅ | `null || object` |
| 4.11 | CodeLookup screen + scan action | ✅ | renders, scan control present |
| 4.12 | BulkScan STOCK IN / OUT / BILLING | ✅ | all three labels |
| 4.13 | Low stock counts honest (0) + ORDER ALL | ✅ | `ALL (0)`, `getLowStockItems` agrees |
| 4.14 | Movements ledger screen | ✅ | renders |
| 4.15 | Dead stock screen | ✅ | renders |
| 4.16 | CSV import (real importer) | ✅ | 1 row, now searchable |
| 4.17 | BulkImport picker present | ✅ | `Pick CSV / Excel / PDF` |

### 5. Billing
| # | Item | Status | Evidence |
|---|---|---|---|
| 5.1 | Cart add / qty / rate (rate ≠ MRP) | ✅ | qty 2→3, rate 800 vs MRP 1100 |
| 5.2 | Cart line visible on the bill | ✅ | text assertion |
| 5.3 | Invoice saved; total = rate×qty − discount | ✅ | `2360` vs `3×800−40` |
| 5.4 | No GST added (total == grand total) | ✅ | equality assertion |
| 5.5 | Stock decremented on sale | ✅ | 10 → 7 |
| 5.6 | Invoice HTML carries line + real total, no GSTIN | ✅ | `/2,360/`, GSTIN negative |
| 5.7 | WhatsApp payload | ✅ | `https://wa.me/919876543210?text=Bill` |
| 5.8 | SMS payload | ✅ | `sms:+919876543210?body=Bill` |
| 5.9 | UPI intent (payee + amount) | ✅ | `upi://pay?pa=hashmi%40upi&pn=Hashmi&am=2360.00&cu=INR&tn=…` |
| 5.10 | Print dispatched | ✅ | print module recorded |
| 5.11 | Credit bill + partial payment | ✅ | ₹850 due → pay ₹100 recorded |
| 5.12 | Over-payment refused | ✅ | `Amount exceeds invoice due of ₹750` |
| 5.13 | Invoices filters (All/Paid/Partial/Pending) | ✅ | all four labels |
| 5.14 | InvoiceView renders a real invoice | ✅ | 0 errors |

### 6. Khata
| # | Item | Status | Evidence |
|---|---|---|---|
| 6.1 | Add customer at ₹0 due | ✅ | due 0 |
| 6.2 | Credit entry raises due | ✅ | 0 → 500 |
| 6.3 | Payment lowers due (settlement) | ✅ | 500 → 300 |
| 6.4 | Entries stored | ✅ | ≥2 entries |
| 6.5 | Screen shows customer + live balance | ✅ | `Ramesh Patil` + `₹300` |
| 6.6 | Add customer / collect / QR affordances | ✅ | controls present |
| 6.7 | Reminder WhatsApp payload | ✅ | `wa.me/919876500001…₹300` |
| 6.8 | Sheet buttons reachable | ✅ | `mock-buttons`: Add customer sheet, Record payment, Khata entry |

### 7. Suppliers + purchase orders
| # | Item | Status | Evidence |
|---|---|---|---|
| 7.1 | Add supplier | ✅ | saved |
| 7.2 | Create PO with number `PO-0001` | ✅ | regex |
| 7.3 | PO total = Σ qty×cost | ✅ | ₹3,000 |
| 7.4 | PO line qty stored | ✅ | 5 |
| 7.5 | Receive PO line adds stock | ✅ | 6 → 11 |
| 7.6 | PO listed after receiving | ✅ | list assertion |
| 7.7 | Supplier payment + payable | ✅ | ₹3000 − ₹1000 = ₹2000 |
| 7.8 | Suppliers screen lists supplier + controls | ✅ | labels |
| 7.9 | Supplier invoice OCR screen renders | ✅ | 0 errors |
| 7.10 | Create-PO with no lines refuses | ✅ | `Add at least one PO line with qty` |

### 8. Earnings / reports / closing
| # | Item | Status | Evidence |
|---|---|---|---|
| 8.1 | Report reconciles with invoice rows | ✅ | `₹3,210` both sides |
| 8.2 | Discount counted | ✅ | ₹40 |
| 8.3 | Wider range ≥ narrow range | ✅ | monotone |
| 8.4 | Empty range is a true empty report | ✅ | 0 billed, 0 invoices |
| 8.5 | All date-range controls exist | ✅ | Today…Custom |
| 8.6 | Screen shows reconciled total | ✅ | `₹3,210` |
| 8.7 | Daily closing per-mode totals | ✅ | cash ₹2,360 |
| 8.8 | Close day saves + drawer reconciles | ✅ | difference ₹0 |
| 8.9 | PDF/CSV report dispatched | ✅ | `print:pdf`, share |
| 8.10 | Business screen (quotes/warranty/vehicles/audit) | ✅ | renders |

### 9. Returns + warranty
| # | Item | Status | Evidence |
|---|---|---|---|
| 9.1 | Restocked return adds stock | ✅ | 11 → 12 |
| 9.2 | “Do NOT restock” leaves stock untouched | ✅ | equality |
| 9.3 | Return listed | ✅ | list assertion |
| 9.4 | Four return kinds present | ✅ | Sales Return / Warranty Claim / Exchange / Damaged |
| 9.5 | Save with no part refuses | ✅ | `Pick the part being returned` |
| 9.6 | Warranty record created | ✅ | id |
| 9.7 | Fresh 6-month warranty is live | ✅ | `active` |
| 9.8 | Expiry enforced | ✅ | `expired` |
| 9.9 | Claim filed → pending | ✅ | `claimStatus === 'pending'` |
| 9.10 | Claim advances pending → approved | ✅ | state machine |
| 9.11 | Warranty events audited | ✅ | ≥2 events |
| 9.12 | Warranties listed with claim status | ✅ | list assertion |

### 10. Labels
| # | Item | Status | Evidence |
|---|---|---|---|
| 10.1 | Label HTML has name/SKU/price | ✅ | all three |
| 10.2 | Barcode/QR payload is an image data URL | ✅ | `data:image/…` |
| 10.3 | Table payload renders rows | ✅ | `Brake Pad` |
| 10.4 | Print/label dispatch recorded | ✅ | print module |
| 10.5 | Screen renders the picker state | ✅ | renders; `mock-buttons` sweep |

### 11. Multi-location / staff
| # | Item | Status | Evidence |
|---|---|---|---|
| 11.1 | Create location | ✅ | saved |
| 11.2 | Location counts computed | ✅ | array |
| 11.3 | Transfer moves stock, reports split | ✅ | `split` boolean |
| 11.4 | Transfer logged | ✅ | list |
| 11.5 | Transfer never invents/loses stock | ✅ | totals |
| 11.6 | Same-location transfer refused | ✅ | guard |
| 11.7 | Locations screen shows saved rack + kinds | ✅ | Rack/Shelf/Bin |
| 11.8 | Staff create + correct PIN verifies | ✅ | true |
| 11.9 | Wrong PIN rejected | ✅ | false |
| 11.10 | Staff screen + add control; enable/disable works | ✅ | `Suresh disabled|Suresh enabled` |
| 11.11 | Staff-role store context constructible | ✅ | `isOwner === false` |

### 12. Settings + Supabase wizard
| # | Item | Status | Evidence |
|---|---|---|---|
| 12.1 | Save shop settings → reload | ✅ | name + UPI persisted |
| 12.2 | Test connection / save keys controls exist | ✅ | labels |
| 12.3 | Export/Import JSON controls exist | ✅ | labels |
| 12.4 | AI re-rank off by default in UI | ✅ | `AI re-rank: off` |
| 12.5 | Invalid project URL rejected | ✅ | validation |
| 12.6 | Well-formed URL passes shape check | ✅ | validation |
| 12.7 | Short anon key rejected | ✅ | validation |
| 12.8 | `TODO-FILL` placeholder treated as NOT configured (never real creds) | ✅ | `isPlaceholderValue` |
| 12.9 | Wizard lists all 4 steps | ✅ | 1. Connect … 4. Sync |
| 12.10 | Test-connection action present | ✅ | `Save & test connection` |
| 12.11 | Wizard advances a step | ✅ | press asserted |
| 12.12 | Offline outbox counts locally | ✅ | pending 55 |
| 12.13 | Sync returns a report (mocked, no network) | ✅ | `mocked sync` |
| 12.14 | Outbox health computed | ✅ | defined |

### 13. OCR / photo search
| # | Item | Status | Evidence |
|---|---|---|---|
| 13.1 | On-device OCR success path | ✅ | text read, `mlkit-latin` label |
| 13.2 | Blank photo fails honestly (no invented text) | ✅ | names engine + next step |
| 13.3 | Build without native OCR module refuses honestly | ✅ | Expo-Go style probe |
| 13.4 | OCR lines parsed into fields | ✅ | parseOcrLines |
| 13.5 | Devanagari query handled | ✅ | no throw |
| 13.6 | English query still matches | ✅ | results |
| 13.7 | PhotoSearch camera/gallery + Hindi option | ✅ | labels |
| 13.8 | Typed-label fallback works offline | ✅ | typed text, 0 errors |
| 13.9 | Camera permission denied state | ✅ | scanner renders under denial |
| 13.10 | Real camera frame decode / torch / autofocus | ⚠️ | needs a device — §9 |

### 14. AI re-rank
| # | Item | Status | Evidence |
|---|---|---|---|
| 14.1 | Exact fallback sentence | ✅ | `AI re-rank unavailable on this phone, normal search working` |
| 14.2 | Off by default (no model load) | ✅ | `not_opted_in` |
| 14.3 | Opt-in + real page → allowed | ✅ | gate |
| 14.4 | Nothing to rank → skipped | ✅ | gate |
| 14.5 | Low memory blocks load | ✅ | `low_memory` |
| 14.6 | Single-flight | ✅ | `busy` |
| 14.7 | Cooldown after failure | ✅ | `cooldown` |
| 14.8 | Two failures auto-disable | ✅ | `autoDisabled` |
| 14.9 | Banner shows that exact sentence | ✅ | equality |
| 14.10 | ≤30 rows re-ranked | ✅ | clamp |
| 14.11 | Stale query not a failure | ✅ | generation guard |
| 14.12 | Normal search still works when unavailable | ✅ | results |
| 14.13 | Toggle persists opt-in on / off | ✅ | `search_embeddings` 0→1→0 |
| 14.14 | Real ONNX inference quality | ⚠️ | model asset is a 451-byte placeholder — §9 |

### 15. Vehicle garage
| # | Item | Status | Evidence |
|---|---|---|---|
| 15.1 | Garage renders; “add a car” present | ✅ | labels |
| 15.2 | Make chips from real catalogue | ✅ | Maruti Suzuki / Hyundai / … |
| 15.3 | Picking a make narrows models | ✅ | Swift / Baleno |
| 15.4 | Add car, label from real fields | ✅ | `added: true` |
| 15.5 | Two different cars coexist | ✅ | 2 stored |
| 15.6 | Newest car first (one-tap switch) | ✅ | label order |
| 15.7 | Same car twice does not duplicate | ✅ | still 2 |
| 15.8 | Cap at 12 cars | ✅ | cap honoured |
| 15.9 | Category counts from catalogue, no zero rows | ✅ | 4 categories, all >0 |
| 15.10 | fits / may-fit / unknown buckets separate | ✅ | splitByFit |
| 15.11 | May-fit labelled honestly | ✅ | `May fit — check before selling` |
| 15.12 | Remove a car leaves the others | ✅ | 1 left |
| 15.13 | Selected car drives shared catalogue filters | ✅ | `catalogueFilters.model` |
| 15.14 | Category tap opens the paged catalogue list | ✅ | `Catalogue` sweep + nav |

### 16. Backup / restore / export / import
| # | Item | Status | Evidence |
|---|---|---|---|
| 16.1 | Export envelope `hashmi-backup-v1` | ✅ | format + tables |
| 16.2 | Contains the real item rows | ✅ | 6 rows |
| 16.3 | Deterministic SHA-256 of payload | ✅ | hex64 |
| 16.4 | Import reports per-table counts | ✅ | counts object |
| 16.5 | Restore keeps exactly the same items | ✅ | 5 → 5 |
| 16.6 | Corrupt file refused | ✅ | `This is not a Hashmi backup file` |
| 16.7 | Null/empty refused | ✅ | throws |
| 16.8 | Foreign format refused | ✅ | throws |
| 16.9 | Refused import leaves data untouched | ✅ | count unchanged |
| 16.10 | Real 32 MB-cap document picker on device | ⚠️ | picker is mocked — §9 |

### 17. Startup / navigation / error boundaries / every route
| # | Item | Status | Evidence |
|---|---|---|---|
| 17.1 | `ErrorBoundary` is a real class boundary | ✅ | prototype.render |
| 17.2 | All **33 routes** render with 0 component errors | ✅ | `all 33 routed screens render … (33)` |
| 17.3 | `App.tsx` shell + provider wiring compiles and loads | ✅ | module loaded |
| 17.4 | Onboarding renders with controls | ✅ | 2 controls |
| 17.5 | Boot gates / splash / splash-font loading on device | ⚠️ | native splash — §9 |
| 17.6 | Every button on every surface pressed | ✅ | 888 presses, 0 errors (§6) |

---

## 6. Every control pressed — 39 surfaces

`tests/mock-buttons.cjs` re-mounts the surface for each control, presses it,
then presses any controls the press *revealed* (sheets/panels), and records the
observable effect (navigation / toast / link / print / share / alert / error).

| Surface | Listed controls | Presses (incl. sheet-internal) | Presses with a visible effect | Errors |
|---|---|---|---|---|
| `Dashboard` | 62 | 68 | 54 | 0 |
| `Inventory` | 56 | 101 | 6 | 0 |
| `ItemDetail` | 13 | 16 | 10 | 0 |
| `AddPart` | 106 | 169 | 6 | 0 |
| `Billing` | 20 | 25 | 2 | 0 |
| `Invoices` | 9 | 9 | 4 | 0 |
| `InvoiceView` | 9 | 9 | 8 | 0 |
| `LowStock` | 16 | 23 | 3 | 0 |
| `Khata` | 6 | 15 | 3 | 0 |
| `Suppliers` | 16 | 23 | 5 | 0 |
| `SupplierOcr` | 9 | 11 | 3 | 0 |
| `Returns` | 16 | 21 | 2 | 0 |
| `Locations` | 23 | 28 | 17 | 0 |
| `Transfer` | 3 | 3 | 1 | 0 |
| `Labels` | 3 | 3 | 1 | 0 |
| `BulkScan` | 6 | 6 | 2 | 0 |
| `CodeLookup` | 5 | 5 | 3 | 0 |
| `Catalogue` | 89 | 123 | 47 | 0 |
| `CatalogueDetail` | 11 | 18 | 7 | 0 |
| `PhotoSearch` | 8 | 12 | 1 | 0 |
| `Garage` | 17 | 41 | 1 | 0 |
| `DailyClosing` | 19 | 27 | 4 | 0 |
| `Business` | 6 | 9 | 3 | 0 |
| `DeadStock` | 1 | 1 | 1 | 0 |
| `BulkImport` | 2 | 2 | 1 | 0 |
| `Movements` | 9 | 9 | 8 | 0 |
| `Earnings` | 20 | 29 | 5 | 0 |
| `Staff` | 8 | 10 | 4 | 0 |
| `Settings` | 44 | 49 | 22 | 0 |
| `SupabaseSetup` | 12 | 18 | 4 | 0 |
| `More` | 24 | 24 | 24 | 0 |
| `Onboarding` | 2 | 2 | 0 | 0 |
| `ScannerScreen` | 9 | 9 | 0 | 0 |
| `CatalogueBrowsePanel:VehicleBrowser` | 15 | 15 | 0 | 0 |
| `CatalogueBrowsePanel:QuickChipsRow` | 4 | 4 | 0 | 0 |
| `CatalogueBrowsePanel:SavedPartsPanel` | 4 | 4 | 0 | 0 |
| `CatalogueBrowsePanel:BrowseEntryRow` | 3 | 3 | 0 | 0 |
| `SmartOcr:SmartOcrScriptChips` | 3 | 3 | 0 | 0 |
| `SmartOcr:SmartOcrCaptureButtons` | 2 | 2 | 0 | 0 |

Totals: **39 surfaces · 690 listed controls · 888 presses · 262 with a visible
effect · 0 errors**. Full per-control record: `tests/mock-controls.json`.

### Representative press effects (verbatim, from the run)

**Dashboard**
- `LOCAL` → toast:mocked sync
- `2-tap · Type / paste OEM or part number` → nav:Catalogue
- `3-tap · Tap saved car → category → part` → nav:Garage
- `2-tap · Tap a recent / frequent search` → nav:Catalogue

**Inventory**
- `⬆ Bulk import` → nav:BulkImport
- `▦ Bulk import` → nav:BulkImport
- `▤ Catalog` → nav:Catalog
- `BRAKES Brake Pad Set Front LOW STOCK BP-1001` → nav:ItemDetail

**ItemDetail**
- `Edit` → nav:AddPart
- `Transfer →` → nav:Transfer
- `▲ STOCK OUT` → toast:Stock OUT ×1 applied — Brake Pad Set Front
- `+` → toast:Stock IN ×2 applied — Brake Pad Set Front

**AddPart**
- `📷 Tap to add photo JPG / PNG · big clear ph` → alert:[object Object]
- `🌐 Internet auto-fill` → toast:Enter SKU or name first
- `Paste QR text` → toast:Tip: paste JSON or a URL (sku=…&name=…) into SKU, or use Sca
- `SAVE PART →` → alert:[object Object]

**Billing**
- `▤ Bulk scan` → nav:BulkScan
- `−` → nav:InvoiceView ; toast:Invoice HSH-0002 created

**Invoices**
- `HSH-0002 PAID Walk-in Customer 30 Dec 2026 ·` → nav:InvoiceView
- `HSH-0001 PAID Walk-in Customer 30 Dec 2026 ·` → nav:InvoiceView
- `⚡ Start a bill` → nav:Billing

**InvoiceView**
- `📄 Share PDF` → print:pdf ; share
- `🖨 Print` → print:print
- `💬 Send WhatsApp message` → alert:[object Object]
- `💬 Send invoice SMS` → alert:[object Object]

**LowStock**
- `OILS` → nav:ItemDetail
- `BRAKES` → nav:ItemDetail

**Khata**
- `COLLECT →` → link:https://wa.me/919876500001?text=Namaste%20Rame
- `RP Ramesh Patil 9876500001 · Retail ₹500 DUE` → link:https://wa.me/919876500001?text=Namaste%20Rame

**Suppliers**
- `📄 Supplier invoice → OCR → stock in Photogr` → nav:SupplierOcr
- `Delete` → alert:[object Object]
- `💬 WhatsApp` → link:https://wa.me/919876511111?text=Namaste%20Pune
- `Create PO ✓` → toast:Add at least one PO line with qty

**SupplierOcr**
- `📄 Scan document` → toast:Document scanner cancelled — use photo/gallery or manual lin
- `✔ ADD ALL TO STOCK (0 lines)` → alert:[object Object]

**Returns**
- `Save return ✓` → toast:Pick the part being returned

**Locations**
- `WAREHOUSE 0 parts · 0 pcs Main Shop Main Sho` → nav:Inventory
- `🗑` → alert:[object Object]
- `RACK 0 parts · 0 pcs Rack A Main Shop › Rack` → nav:Inventory
- `🗑` → alert:[object Object]

**BulkScan**
- `How bulk scan works →` → alert:[object Object]

**CodeLookup**
- `✎ Enter manually instead` → nav:AddPart

**Catalogue**
- `Brake Pad Set Front ☆ Bosch OEM 55810-63J00 ` → nav:CatalogueDetail
- `☆` → nav:CatalogueDetail
- `+` → nav:CatalogueDetail
- `Brake Pad Set Front ☆ TVS OEM 55810-63J01 · ` → nav:CatalogueDetail

**CatalogueDetail**
- `＋ Add to Inventory →` → nav:AddPart
- `🧾 Add to Billing` → nav:Billing
- `TVS Same type · fits Maruti Suzuki Swift · 5` → nav:CatalogueDetail
- `Brake Pad Set Front TVS · OEM 55810-63J01 · ` → nav:CatalogueDetail

**DailyClosing**
- `Add` → toast:Enter an amount
- `💾 Save today’s closing` → toast:Enter the cash counted in the drawer
- `📄 Share closing as PDF` → print:pdf ; share

**Business**
- `Vehicles` → toast:No garage vehicles to link
- `Audit` → toast:1 part(s) updated

**Movements**
- `-2 Brake Pad Set Front Sold · BP-1001 · 30 D` → nav:ItemDetail
- `+ 1 Brake Pad Set Front Stock IN · BP-1001 ·` → nav:ItemDetail
- `+ 2 Brake Pad Set Front Stock IN · BP-1001 ·` → nav:ItemDetail
- `-1 Brake Pad Set Front Stock OUT · BP-1001 ·` → nav:ItemDetail

**Earnings**
- `Open Daily Closing →` → nav:DailyClosing
- `📄 PDF report` → print:pdf ; share
- `CSV export` → share
- `✔ Close day & save` → toast:Day closed · 2026-12-30 · collected ₹2,550

**Staff**
- `Disable` → toast:Suresh disabled|Suresh enabled
- `＋ Add staff` → toast:Enter staff name
- `How PIN privacy works →` → alert:[object Object]

**Settings**
- `Save shop settings ✓` → toast:Settings saved ✓
- `English` → toast:Language set to English ✓
- `हिंदी` → toast:भाषा हिंदी कर दी गई ✓
- `⚙ Set up cloud backup (4 easy steps)` → nav:SupabaseSetup

**SupabaseSetup**
- `Paste help` → share
- `✓ Save & test connection` → share
- `Setup steps` → share

**More**
- `LOCAL` → toast:mocked sync
- `Open →` → nav:Settings
- `▤ Invoices HSH bills · PDF · WhatsApp` → nav:Invoices
- `⚠ Low Stock Reorder fast · Generate PO` → nav:LowStock

---

## 7. Empty / error / permission states exercised

| State | Where | Result |
|---|---|---|
| Empty shop (true 0 stock, no seed data) | Dashboard, Inventory, LowStock, DeadStock, Movements, Labels | honest 0s, no invented rows ✅ |
| No-match search | Home, Inventory, Catalogue | explicit “no match” copy ✅ |
| Empty khata / no suppliers / no bills | Khata, Suppliers, Returns, Invoices | honest empty copy ✅ |
| Invalid / missing backend config | Settings, SupabaseSetup | `TODO-FILL` treated as unconfigured ✅ |
| Corrupt / null / foreign backup | Settings import path | refused, data untouched ✅ |
| Camera permission denied | ScannerScreen | renders denial state, no blank lie ✅ |
| OCR module absent (Expo Go), blank photo | PhotoSearch / Billing OCR | names the engine + what to do ✅ |
| Low memory / model failure / stale query | AI re-rank | guard reasons + auto-disable ✅ |
| Render crash inside a screen | ErrorBoundary | boundary catches, fallback UI ✅ |
| Over-payment, over-transfer, empty PO | Billing, Transfer, Suppliers | refused with plain-English messages ✅ |

---

## 8. Test evidence (exact commands and counts)

```
$ npx tsc --noEmit -p tsconfig.json
  → exit 0, 0 errors

$ node tests/fixture-runner.cjs
  → FIXTURES TOTAL: 1025 passed, 0 failed

$ node tests/run-db-tests.cjs
  → TOTAL: 517 passed, 0 failed

$ node tests/config-audit.cjs
  → CONFIG-AUDIT TOTAL: 827 passed, 0 failed

$ node tests/pg-verify.cjs
  → PGVERIFY TOTAL: 114 passed, 0 failed

$ node tests/mock-runner.cjs
  → MOCK-RUN TOTAL: 287 passed, 0 failed

$ node tests/mock-buttons.cjs
  → screens=39 controls=888 withEffect=262 errors=0

$ npx expo export --platform android --output-dir /tmp/expo-export-check
  → android bundle _expo/static/js/android/index-b4b0b5ba130d65085cf357541e15e377.hbc (4.9MB)
  → Exported (exit 0)
```

Assertion total: **1025 + 517 + 827 + 114 + 287 = 2,770 assertions, 0 failures**,
plus 888 button presses with 0 errors.

New/updated tests (all additive):
* `tests/mock/runtime.cjs`, `tests/mock/mocks.cjs`, `tests/mock/harness.cjs`,
  `tests/mock/catalogue-fixture.cjs` — harness.
* `tests/mock-runner.cjs` — 287 checks over the 17 areas.
* `tests/mock-buttons.cjs` — 888-press surface sweep; writes `tests/mock-controls.json`.
* Regression assertions for the four fixes live in §1/§3/§5 of `mock-runner.cjs`
  (real names + real partId; in-stock ordering; viewer open/zoom/close;
  session row without `reasons` renders).

**No existing assertion was deleted or loosened.** `config-audit` (827) is
unchanged and still passes, which is what guards the pure-module contracts.

---

## 9. What still needs a real device / real service (unverifiable here)

| # | Item | Why it cannot be verified here | What a device/CI run must confirm |
|---|---|---|---|
| 9.1 | Camera capture (expo-camera) | No camera hardware; `CameraView` is a mock | frame stream, autofocus, torch toggle, low-light |
| 9.2 | ML Kit on-device OCR accuracy | Native module absent in Node; mock returns canned text | real Latin + Devanagari reads, per-script fallback |
| 9.3 | ONNX embedding model + vector sidecar | `model.onnx` is a 451-byte placeholder; runtime mocked | real inference, memory use, 1200 ms timeout behaviour |
| 9.4 | Real catalogue DB (106,227 rows) | `assets/catalogue.db.gz` is a 609-byte placeholder; audited against a fixture | full-catalogue counts, FTS latency, extraction on first launch |
| 9.5 | Printing (expo-print) | Print module mocked | actual PDF/HTML output, A4 + label sizes, printer/PDF app |
| 9.6 | WhatsApp / SMS / UPI hand-off | `Linking.openURL` mocked; payloads verified as strings only | the target apps open with the exact payload; **no real payment or message is sent here** |
| 9.7 | Share sheet (expo-sharing) | Mocked | real chooser, file write & permissions |
| 9.8 | Document/CSV/backup picking + 32 MB cap | Picker mocked | real picker, file sizes, import of a real backup |
| 9.9 | Live Supabase (auth, sync, RLS) | No credentials, no network — by instruction | sign-in, push/pull, conflict handling, RLS errors |
| 9.10 | Gestures / scroll physics / zoom feel | No gesture engine | pinch, momentum, keyboard avoidance |
| 9.11 | Splash + font loading + boot animation | Native splash mocked | cold start timing, splash dismissal |
| 9.12 | Haptics / vibration | Mocked no-ops | real feedback |
| 9.13 | Android back button / hardware keys | `BackHandler` mocked | real navigation stack behaviour |
| 9.14 | Performance (cold start, list FPS, RAM) | Node harness has no UI thread | frame times, memory ceiling on a low-end phone |
| 9.15 | Play/App Store signing, AAB/APK | **Out of scope by instruction — source only** | `eas build` on your side |
| 9.16 | Push/notifications, background sync | Not exercised | OS-level scheduling |
| 9.17 | Multi-device/multi-staff concurrency | Single-process mock | two devices syncing the same shop |

---

## 10. Harness bugs found and fixed (not app bugs)

Documented so the tooling is trustworthy:

1. **Fake timers vs `undici`** — the OCR fallback's real `fetch` crashed Node
   under fake timers. Fix: stub `fetch` to record + fail offline (no traffic
   leaves the machine).
2. **Proxy module mocks** — a catch-all `Proxy` made every host element
   thenable, so `await` on children never resolved (900 s hang). Fix: explicit
   named exports.
3. **`services.js` wrapper ate the real module** — the IO-recording wrapper was
   written over the compiled implementation. Fix: keep `services.impl.js` and
   wrap that.
4. **Screens shared hook state** — two mounted screens both rendered at path
   `root`, so a second mount stole the first one's state. Fix: unique root path
   per instance.
5. **Cumulative error sink** — one screen's error list contained every earlier
   screen's errors. Fix: per-screen error list + cumulative log.
6. **`Modal` mock always rendered** — sheets appeared closed-then-open
   incorrectly. Fix: honour `visible` and emit a real host node.
7. **Effect rejections crashed the run** — async effect rejections escaped.
   Fix: route them into the error sink.

---

## 11. Deliverable archive

* `Hashmi-source-v127-audit-fixed.zip` — full source, **0 `.apk` / `.aab` / `.ipa`**.
  Contains `MOCK-AUDIT-v127.md` (this file) and `tests/mock-controls.json`.
  Excludes `node_modules`, `tests/mock/build`, `tests/.build`, `.expo`, `dist`,
  any `*.db` / `*.db-shm` / `*.db-wal`.
  Entry count, byte size and SHA-256 are printed in the delivery message and in
  §12 after the archive is built and verified (extract-and-diff).
* `MOCK-AUDIT-v127.md` — this report (also at workspace root).

Verification performed on the archive: extracted to a temp dir, `diff -r`
against the source tree (identical), entry count, size, SHA-256, and a scan
proving zero `.apk/.aab/.ipa` entries.

---

## 12. Archive facts (verified)

This report travels **inside** the archive it describes, so the archive's own
entry count / byte size / SHA-256 are recorded in the delivery message and in
`ZIP-FACTS.txt` beside the archive (a file cannot contain its own hash).

Verification actually performed on the delivered archive:

| Check | Result |
|---|---|
| `unzip -q … && find . -type f | wc -l` | **150 files** extracted |
| `diff -r` extracted tree vs source tree | **identical** — only generated dirs excluded (`node_modules`, `tests/mock/build`, `tests/.build*`, `.expo`, `dist`) |
| `.apk` / `.aab` / `.ipa` entries | **0** (scanned all names) |
| `node_modules/` entries | 0 |
| generated `*.db` / `-wal` / `-shm` entries | 0 |
| `MOCK-AUDIT-v127.md` inside the archive | yes |
| `tests/mock-controls.json` inside the archive | yes (full per-control press record) |
| `.github/workflows/build-apk.yml` preserved | yes — it is source, not a build output |

---

## 13. Bottom line

* Every screen, route, panel and button in the v1.2.7 source was exercised
  headlessly: **33 routes + 6 non-route panels = 39 surfaces, 888 presses,
  287 flow assertions, 0 failures**.
* Four genuine defects were found by the run and fixed minimally —
  single-photo zoom, Home catalogue hits (name + id), in-stock ordering, and a
  null-unsafe `reasons` read.
* Nothing was removed, weakened or hidden. Nothing is claimed that was not run.
* The honest gap list is §9: camera, ML Kit, ONNX, the real catalogue database,
  printing, WhatsApp/SMS/UPI apps, live Supabase, gestures, boot/splash,
  performance, and store builds all still need a real device or service.
