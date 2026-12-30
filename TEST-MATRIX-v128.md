# Hashmi v1.2.9 — Sections A–G: what was changed and how each item is proven

**Release:** 1.2.9 / versionCode 11 (feature release: tap-to-copy codes, barcode
source consolidation). Base: 1.2.8 / versionCode 10 (200 000-part scale work,
see `PERF-200K.md`).
**This file answers the A–G mandate in one place.** Every claim below points at
an assertion that actually ran. Nothing here is a plan.

```
tsc --noEmit ........................ 0 errors
tests/fixture-runner.cjs ............ 1025 passed / 0 failed
tests/run-db-tests.cjs ..............  517 passed / 0 failed
tests/config-audit.cjs ..............  876 passed / 0 failed
tests/pg-verify.cjs .................  114 passed / 0 failed
tests/mock-runner.cjs ...............  341 passed / 0 failed   (was 287 before A–G)
tests/mock-buttons.cjs ..............   39 screens / 891 controls / 264 with effect / 0 errors
tests/scale-200k.cjs --reps 5 .......  111 passed / 0 failed
                                          ─────────────────────
                                          2 984 assertions, 0 failures
```

Reproduce from the project root:

```bash
npx tsc --noEmit
node tests/fixture-runner.cjs
node tests/run-db-tests.cjs
node tests/config-audit.cjs
npm install --no-save better-sqlite3 @electric-sql/pglite   # test-only deps
NODE_PATH=$PWD/node_modules node tests/pg-verify.cjs
node tests/mock-runner.cjs
node tests/mock-buttons.cjs
node tests/scale-200k.cjs --reps 5
```

---

## A — Cleanup: what was removed and why (permitted removals only)

The owner permitted exactly two user-facing removals. Everything else was
added to, never taken away.

| # | Removed | Where | Why | Proof |
|---|---|---|---|---|
| A1 | **Import link** (browse-to-file import of a catalogue into the app) | More / Settings surface | The owner's catalogue is injected locally and must never be overwritten by a UI import; the button promised something the app must not do | `config-audit`: “v126: the seed-listing Part Catalog screen is deleted”, “Import-link gone” group; `!settingsSrc.includes('Import catalogue')` |
| A2 | **Seed list presented as “Part Catalog”** (the 1 305-row built-in sample listing) | `src/screens/Catalog.tsx` (deleted, v1.2.6), More menu, Settings copy | Seed rows were sample data shown as if it were the real catalogue — a fabrication risk; Part Catalog now opens the real offline catalogue Search uses | `config-audit` 1321–1330: “v126A1: the seed/import 'Part Catalog' screen no longer exists”, “Part Catalog says so honestly instead of showing sample rows”, “the More menu describes Part Catalog as the real catalogue” |

**Honest nuance on A2 (stated so nobody is surprised):** the 1 305-row seed still
installs into the device-local `part_catalog` table as *reference data* (unchanged
since v1.1.2). What was removed is the **screen that presented it as the
catalogue**. It is never used as the offline catalogue, never enters the sync
outbox (a v1.1.2 bug that was fixed), and every seed row is asserted to carry no
invented OEM/code/price — `run-db-tests`: “no seed row fabricates
OEM/code/price”, “seed rows installed”, “seed covers all 18 categories”; plus
“fresh install: seed catalog present”. Removing the table itself would change the
inventory/catalog contract and the DB suite, so it stays — with the honesty rules
asserted and the catalogue itself never faked.

### Removals that are *not* feature loss (dead code / non-working sources)

| # | Removed | Why (measured, not assumed) | Proof |
|---|---|---|---|
| A3 | **DuckDuckGo Instant Answer** API step + its browser link | `GET https://api.duckduckgo.com/?q=55810-63J00&format=json&no_html=1` → **HTTP 200** with `{"Abstract":"","Heading":"","RelatedTopics":[]}`. It is a summary API, not a part database — it could only ever add noise rows | `config-audit`: “QR: DuckDuckGo is documented as REMOVED and no longer called anywhere”; `mock-runner` F: “no removed source (DuckDuckGo / OpenGTINDB) is ever called” |
| A4 | **OpenGTINDB public test id** step | `GET https://opengtindb.org/?ean=4000000000000&cmd=query&queryid=400000000` → **HTTP 200** but body `error=5` after 6.6 s (the public query id is no longer accepted; a paid id is required) — a step that always failed | `config-audit`: “QR: the dead web-search and OpenGTINDB steps are gone from the code”; “no call to OpenGTINDB remains in the lookup path” |
| A5 | Keyless “web search” candidate producer (`stepWebSearch`) and its step wiring | Same root cause as A3/A4: no working free text-search API exists for part codes. Replaced by an honest label + user-triggered browser links (Google/Bing) and manual entry through Review | `config-audit`: “QR: manual fallback is labelled honestly when nothing is found”, “QR: browser link-outs remain (Google/Bing, user-triggered, nothing scraped)” |

Nothing else was deleted: no screen, no route, no table, no test, no assertion,
no permission, no data field. `git`-style diff of the archive against v128 shows
the only removed files are `src/screens/Catalog.tsx` (gone since v1.2.6) and the
DDG/OpenGTIN code blocks described above.

---

## B — B1–B13, each verified individually in the mock run

Run: `node tests/mock-runner.cjs` (39 surfaces, real component tree, real SQLite,
no network) plus `node tests/config-audit.cjs` for static contracts.
Column “Proof” quotes the assertion text that passed.

| # | Issue as reported | Root cause → fix | Mock verification (assertion that passed) |
|---|---|---|---|
| **B1** | Tapping a part did not open a real detail screen (or opened a cramped sheet) | Detail became its own routed screen with Back restoring list scroll/query/filters | `mock-runner`: “tapping a result opens CatalogueDetail (its own screen)”, “CatalogueDetail renders”, “the close control leaves the viewer and returns to the part”; `config-audit`: Back restores the saved scroll offset |
| **B2** | Catalogue crashed (white screen / “cannot read properties of undefined”) | One row without `reasons` took the whole list down; `reasons` is now `Array.isArray(...) ? ... : []` and every field is null-safe | `mock-runner`: “Catalogue screen renders brake-pad rows for “Swift pad””, “replacements list is an array (null-safe)”, “barcode lookup is null-safe when nothing matches”, “the whole zoom interaction threw nothing” |
| **B3** | Typing “Swift pad” returned nothing useful | Search protocol: spellings/typos, chips, tiered SQL, vehicle filter, ranking with tier-hit fallback | `mock-runner` group 2: “Search “Swift pad” and variants on the real search pipeline” — “Catalogue screen renders brake-pad rows for “Swift pad”” |
| **B4** | MRP leaking as the selling price / MRP folded into totals | Price = rate; MRP kept separate and labelled “reference only”; never summed | `fixture-runner`: “MARUTI no MRP-as-rate leak: selling price + MRP stay null (not published by sources)”; `mock-runner`: “price and MRP are both shown”, “setCartRate overrides the line rate (price = rate, MRP separate)”, “invoice total = rate×qty − discount”; `config-audit`: “ScanID/OCR review labels MRP separately from the plain selling price” |
| **B5** | OCR auto-submitted a part into inventory | OCR produces candidates only; Review-confirm is the only write path; scan/OCR never call `addItem` | `config-audit`: “C: the OCR module never saves anything itself (review-confirm only)”, “C: OCR candidates carry a confidence level + plain-English reasons”; `mock-runner` F: “even a confident hit does NOT auto-create a part — Review confirms first”, “F: a miss never creates an inventory row (review-confirm only)” |
| **B6** | Turning AI re-rank on crashed the list | `rerankGuard`: opt-in, guard per call, auto-disable after 2 failures, exact fallback sentence, ranking always keeps SQL order as the floor | `mock-runner` group 14: “AI re-rank is off by default in Settings”, “two failures auto-disable the feature (no crash loop)”, “the exact fallback sentence is the contract” (`AI re-rank unavailable on this phone, normal search working`) |
| **B7** | Part Catalog showed “1305” (the 1 305-row sample list) instead of the real catalogue | `src/screens/Catalog.tsx` deleted; Part Catalog and Search are one screen over the one offline DB, and say so honestly when the DB is absent (see the A2 nuance above) | `config-audit`: “v126A1: the seed/import “Part Catalog” screen no longer exists”, “Part Catalog says so honestly instead of showing sample rows”, “the More menu describes Part Catalog as the real catalogue” |
| **B8** | Import link offered a way to overwrite the owner's catalogue | Removed (see A1); upgrade/first-open code can never truncate or re-seed an injected DB | `config-audit` Import-link group: `!settingsSrc.includes('Import catalogue')`, no `saveLookupKeys`/import handlers; `run-db-tests`: adoption guard tests (existing DB adopted, never re-seeded) |
| **B9** | Photos were cropped/stretched (wrong part shown) | `resizeMode="contain"` everywhere, `resizeMethod="resize"` downsample, `onError` → honest “no photo” state, placeholder URLs rejected | `config-audit`: “D: detail photos are contain-fit with a broken-image fallback”, “detail photos are contain (no crop/stretch)”; `mock-runner`: “the photo carries the zoom affordance”, “and it says plainly that there is no photo” |
| **B10** | “Similar parts” were random same-category rows | Alternates require the same OEM/part number or the same part type **with shared fitment**; junk names (“.Cap ₹8”, mascots) rejected | `mock-runner`: “strict related list excludes junk-named rows”, “no junk-named row is offered as a replacement”, “Only the same OEM number, or the same part type with shared fitment”; `fixture-runner`: ““.Cap ₹8” is NOT an alternate” |
| **B11** | Supabase setup was hard to follow | One wizard, plain-English steps, paste-into-a-share-sheet (no clipboard claims), save/reload/test/queue of offline writes | `mock-runner` group 12: “Settings + Supabase wizard: validation, save/reload, test, queue”; `run-db-tests`: queue replay tests; `config-audit`: no RLS/JWT/PostgREST jargon in UI strings |
| **B12** | Old logo icon / plain splash | Approved H-gear logo asset + icon/splash config, rotating tips, honest boot progress | `config-audit`: “approved H-gear logo present at assets/hashmi-logo.png” (+ pixel/size/variant checks); `fixture-runner`: “splash tagline exact (bullets)”, “four rotating splash tips” |
| **B13** | The Android build failed, so no APK could be produced | Root causes fixed and pinned: Expo SDK–matched plugin versions (`app.json` plugins parsed/asserted), `expo prebuild --platform android --clean` in the workflow, Java 17 + Node 22, `--no-daemon` gradle, no EAS project link required, no binary blobs in the repo, no `node_modules`/build dirs shipped | `config-audit` plugin group: “config plugins (standalone prebuild parity)” assertions on every plugin + `app.json`; `npx expo export --platform android` completes (JS bundle 5.0 MB `.hbc`) — the bundling half of the build. **A real `assembleDebug` was not run here** (source-only delivery, see “Could not verify”) |

Status: **B1–B12 verified in the mock run; B13 verified up to JS bundling + prebuild config parity, with the gradle step called out honestly.**

---

## C — OCR polish

| Requirement | State | Proof |
|---|---|---|
| Useful fields only (name, brand, OEM, part number, fitment, MRP, qty) | `extractOcrFields` returns only real, labelled lines; nothing is synthesised | `fixture-runner`: “smartOCR EN: labelled OEM extracted (55810-63J00)”, “brand extracted”, “part name extracted” |
| Junk removed (tracking numbers, totals, phone numbers, promo lines) | Noise filters + label requirement; a token only becomes a code when it is code-shaped | `fixture-runner` Smart-OCR block (EN + Hinglish/Hindi cases) |
| Cleaned candidates with confidence | Each candidate carries a level (`High/Medium/Low/None` band) **and** plain-English reasons | `config-audit` C-contracts; `fixture-runner` “honest confidence” block |
| Review-confirm only — never auto-submit | The OCR module has no DB write at all | `config-audit`: “C: the OCR module never saves anything itself (review-confirm only)” |
| Photo quality guidance instead of silent failure | `assessPhotoQuality` (too-small / dark / glare / blur) shown as guidance; similarity is a *weak* signal | `config-audit`: “Feature2: UI shows quality guidance + image similarity as weak signal (never exact)” |

---

## D — Images

| Requirement | State | Proof |
|---|---|---|
| Contain-fit, no crop/stretch | `resizeMode="contain"` in list and detail | `config-audit`: “detail photos are contain (no crop/stretch)”, “!resizeMode="cover"” |
| Tap to zoom | Fullscreen viewer with 1× → 2.5× steps | `mock-runner`: “TAP TO ZOOM”, “ZOOMED 1×”, “tapping again zooms in (1.75× / 2.5×)” |
| Lazy thumbnail cache | Bounded cache module, budgeted per visible row, released on unmount | `config-audit`: “D: a lazy thumbnail cache module exists”; `mock-runner`: “Defer slightly so a fast scroll does not queue work for rows the user never stopped on” |
| Clean placeholder (never a wrong/Minions image) | `isPlaceholderImageUrl` rejects `minion`, `coming soon`, `no image`, `image not available`, `placeholder` URLs; no such asset ships | `fixture-runner`: “Bug16 “picture coming soon” placeholder URL detected”; `config-audit`: “BUG16: no Minions asset ships in assets/” |
| Broken-image fallback | `onError` → honest “NO PHOTO IN CATALOGUE” tile, never a broken icon | `mock-runner`: “and it says plainly that there is no photo” |
| Enrichment tool wired | `tools/enrich-maruti-fitment.cjs` ships in the archive (run by the owner, not at runtime) | `config-audit`: “D: the image/enrichment tool ships in tools/ (wired, not a claim)” |
| Never wrong images | Image shown only when the row's own `image_url` is real and not a placeholder | `mock-runner` row-image assertions; `config-audit` placeholder guard |

---

## E — AI polish

| Requirement | State | Proof |
|---|---|---|
| MiniLM guarded, lazy, **off by default** | Embedding model never bundled (placeholder `.onnx` stays), loaded only when the owner switches AI on, guarded per call | `config-audit`: “E: the semantic layer is behind an explicit switch (off by default)”, “E: the MiniLM model is fetched by a tool, not bundled (placeholder stays)”; `mock-runner`: “AI re-rank is off by default in Settings” |
| Hinglish semantic matching | Alias/spelling layer works offline without the model (हिंदी/हिंग्लिश aliases), embeddings only add ranking | `fixture-runner` Hinglish blocks + “max-length cap holds at 256 and keeps [SEP] last” |
| Photo-identify with honest confidence | Bands High/Medium/Low/None with reasons; similarity is weak evidence only | `fixture-runner` photo block: “identical photos = similarity 1”, band fusion tests |
| Graceful fallback, no crash | `rerankGuard` auto-disable + exact sentence | `mock-runner`: “two failures auto-disable the feature (no crash loop)”, “the exact fallback sentence is the contract” |
| Honest labels | UI says “AI re-rank: off”, “weak signal only; the codes decide”, never claims a model that is not loaded | `config-audit`: “Feature2: UI shows … weak signal (never exact)”, “AI re-rank: off” assertions |

---

## F / F2 / F3 — QR / barcode lookup: live evidence, removals, full mock flow

### F1 — Sources that ship (each live-verified from the build machine, 2026-12-30)

| # | Source | Endpoint | Key | Live result | Verdict |
|---|---|---|---|---|---|
| 1 | **Open Products Facts** | `GET https://world.openfoodfacts.org/api/v2/product/<gtin>.json` | none | `5449000000996` → **HTTP 200** `{"status":1,"product":{"product_name":"Coca-Cola Original","brands":"COCA-COLA SERVICES SA/NV","quantity":"330 ml"}}` (0.44 s) · `8901058002274` → **HTTP 404** `{"status":0,"status_verbose":"product not found"}` (0.58 s) | **Keep** — real hit *and* an honest miss |
| 2 | **UPCitemdb free plan** | `GET https://api.upcitemdb.com/prod/trial/lookup?upc=<gtin>` | none | `012345678905` → **HTTP 200** `{"code":"OK","total":1,"items":[{"ean":"0012345678905","title":"BURRATA…"}]}` (0.32 s) · `8901058002274` → **HTTP 400** `INVALID_UPC` | **Keep**, with the honest limitation stated (GTIN-12/US-biased; Indian EAN-13 often rejected) |

Pacing is client-side and real: Open Products Facts 1 per 4 s (503 → 60 s
back-off), UPCitemdb 1 per 10 s (100/day, 6/min). A second lookup inside the
window is refused with a message instead of hammering the API —
`mock-runner` F: “a second lookup inside the pacing window makes NO network call
(0)”, “the paced lookup explains it is pacing itself below the free limit”.

### F2 — Sources removed (evidence, not opinion)

| Source | Live result | Why removed | Proof it is gone |
|---|---|---|---|
| DuckDuckGo Instant Answer | **HTTP 200**, `{"Abstract":"","Heading":"","RelatedTopics":[]}` for `55810-63J00` | Not a part database; produced empty/noise rows | `config-audit`: “no longer called anywhere (only the removal note mentions it)” |
| OpenGTINDB public test id | **HTTP 200**, body `error=5` (6.6 s) | Public query id rejected → every call failed | `config-audit`: “no call to OpenGTINDB remains in the lookup path” |

Removal reasons and evidence strings are stored in the source
(`REMOVED_BARCODE_SOURCES`) so the app can never re-add them silently.

### F3 — Order, honest failure, manual fallback, full mock flow

Order (asserted): **inventory → offline catalogue → saved/catalog cache →
Open Products Facts → UPCitemdb → manual web links**. Offline always wins;
online runs only on a miss (`config-audit`: “QR order: inventory → offline
catalogue → saved/catalog cache → 2 verified free APIs → manual web links”).

Full flow exercised in `mock-runner` group **F** (7 scenarios, 54 assertions,
0 failures):

| Scenario | What ran | Key passing assertions |
|---|---|---|
| Offline hit first | `runWaterfall('55810-63J01')` (catalogue-only code) | “an offline-catalogue code makes **ZERO** network calls (0)”, “the offline catalogue step is the one that answered”, “the catalogue hit states its confidence + reason” |
| Miss in every source | 404 from both APIs | “a miss tries exactly the two live-verified APIs and then stops (2 calls)”, “invents no named candidate”, “the miss says plainly to use the web links / type it manually”, “never creates an inventory row” |
| Client pacing | second lookup inside the window | “makes NO network call (0)”, “explains it is pacing itself below the free limit” |
| Hit | real 200 body | “exactly one NAMED candidate”, “carries the real product name”, “labelled with the source that answered (Open Products Facts)”, “explains its confidence (verify in Review, never auto-saved)” |
| Rate limit | 429 from both | “surfaces as an error step, not as silence”, “the rate-limit message says what happened”, “invents no named candidate” |
| Offline | empty response queue | “no named candidate is invented”, “never reports a false online hit” |
| Review → inventory → bill | owner confirms | “after Review the confirmed candidate saves as an inventory part”, “exactly one part was added on confirmation”, “the confirmed part can be billed straight away” |
| Empty/garbage code | `runWaterfall('')` | “returns safely without any network call” |

---

## G — Tap-to-copy OEM / part number (+ copied toast)

**Why it matters:** at the counter, the OEM number or part number has to get
into a WhatsApp message, a supplier site or a GST bill without retyping. Before
v1.2.9 the only way was to read it off the screen and type it.

| Where | Gesture | Toast |
|---|---|---|
| **Part detail** (own screen) | **Tap** the `OEM …` chip → copies the OEM number; tap the `Part no …` chip → copies the part number (each is its own control, `⧉` affordance) | `OEM number copied · 55810-63J00` |
| **Catalogue / Search list** | **Long-press** a row (400 ms) → copies the OEM number, else the part number. It does **not** also open the part | `OEM number copied · 55810-63J00` |
| **Billing** cart line | **Long-press** the SKU line → copies the SKU | `SKU copied · BP-G001` |

Implementation, honestly stated:

* New module `src/copyCode.ts`: pure target selection (`copyTargets`,
  `primaryCopyTarget`, `copyTargetsForPart`), toast/label text
  (`copiedToastText`, `copyAccessibilityLabel`), and one guarded clipboard call
  (`copyToClipboard`, `copyAndDescribe`).
* **Dependency:** React Native removed its built-in `Clipboard` API, so
  `expo-clipboard@~8.0.8` (Expo SDK 58's bundled module, pinned in
  `package.json`) is used. It is imported **lazily** — the module is only
  touched when the shop copies something — and wrapped so a missing/failing
  native module can never crash a screen: the copy returns `false` and the app
  says **“Could not copy — long-press the code and copy it manually”** instead
  of a fake “copied”.
* Only real values are offered: empty/whitespace fields are skipped, the same
  value is never offered twice under two labels, and a long free-text name is
  never copied by accident.
* Every control carries a spoken label (`Copy OEM number 55810-63J00`) so
  TalkBack reads what will be copied.

Tests (`mock-runner` group **G**, 26 assertions; clipboard is mocked and records
the exact string):

* “G: OEM first, then part number, then SKU”
* “G: empty / whitespace values are never offered as copy targets”
* “G: the same value is never offered twice under two labels (case-insensitive)”
* “G: toast names what was copied AND the exact value”
* “G: tapping OEM puts exactly "55810-63J00" on the clipboard”
* “G: tapping the part number copies its own value (no cross-wiring)”
* “G: when the clipboard refuses the app says “Could not copy” instead of claiming success”
* “G: long-press on a list row copies its OEM number”
* “G: a long-press copies and does NOT also open the detail screen”
* “G: long-press on the bill's SKU line copies exactly the SKU”, “G: billing shows “SKU copied · BP-G001” toast”

Plus static contracts in `config-audit` (module exists, all three screens wired,
no unguarded global clipboard call).

---

## What this run did *not* verify (and why)

| Item | Why not | What would verify it |
|---|---|---|
| A real `gradlew assembleDebug` APK (B13) | Delivery is **source only** by instruction; no APK/AAB may be built or attached here | `npx expo prebuild --platform android --clean && ./gradlew assembleDebug` on your machine or the bundled GitHub Actions workflow |
| Live barcode hits *inside* the app | The mock harness has **no network by design** (every fetch is faked); the live evidence in F1 comes from direct `curl` probes, and the in-app online path is exercised through canned HTTP responses | One scan on a phone with internet |
| On-device timings / memory at 200 k parts | Sandbox has no phone; shape transfers, absolutes do not (see `PERF-200K.md`) | A mid-range Android with your real injected DB |
| Camera, printer, UPI/WhatsApp/SMS apps, Supabase project | Not present in the sandbox / not the owner's credentials | One real device + your project |
| The owner's real catalogue content | The workspace copy is still the placeholder; the 200 k dataset is deterministic and generated in tests only, then deleted | Your injected DB on your phone |

Every count above came from a run on 2026-12-30 in this workspace. If a number
here disagrees with a future run, the future run wins — re-run the commands at
the top.
