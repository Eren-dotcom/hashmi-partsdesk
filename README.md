# HASHMI — Mechanical & Car Spare Parts Inventory + Billing

**Stock. Scan. Sell. Sorted.**

Android app (`com.hashmi.inventory`, v1.2.9) for an Indian car-spare-parts shop:
inventory with photos, barcode/QR scanning everywhere, fast GST billing, udhaar
(khata) ledger, suppliers + purchase orders, returns/warranty, staff PIN roles,
owner earnings, Hindi voice, QR shelf labels, and offline-first Supabase sync.

Built with **React Native + Expo SDK 58.1.5** (React 19.3 · RN 0.88.2). All
native dependency versions are pinned **exactly** from the SDK's
`bundledNativeModules` — no mismatched native modules. The app starts **100%
empty** (0 parts, ₹0, no demo data, no default PIN): the owner creates a PIN on
first launch and enters real stock.

Design: GEN-Z neo-brutalism from the reference boards — lime `#C8FF00` / black
`#0A0A0A` / white / electric purple `#7B2FFF` on off-white `#F2F2ED`, thick
borders, hard shadows, sticker badges, floating pill nav with a centre SCAN
button, lime splash with the H logo + "HASHMI".

---

## v1.2.9 — A–G release: tap-to-copy codes, honest barcode sources

Small, sharp release on top of v1.2.8 (which keeps its 202,918-part scale work).

* **Tap-to-copy (G).** Tap the `OEM …` or `Part no …` chip on a part to copy it;
  **long-press** a catalogue row to copy its OEM number (or the part number when
  there is no OEM); **long-press a bill line's SKU** to copy the SKU. Every copy
  confirms with a toast that names the value (`OEM number copied · 55810-63J00`).
  If the clipboard is unavailable the app says “Could not copy …” rather than
  pretending. Uses Expo SDK 58's bundled `expo-clipboard`, imported lazily.
* **Barcode sources consolidated (F/F2/F3).** Only sources that were
  live-verified on 30 Dec 2026 ship: **Open Products Facts** (real hit for
  `5449000000996`, honest 404 for `8901058002274`) and the **UPCitemdb free
  plan** (200 on a UPC). **DuckDuckGo** (answered 200 with an empty Abstract for
  real part codes) and **OpenGTINDB's public test id** (answered 200 with
  `error=5`) were **removed**, with their evidence recorded in the code. Order
  stays offline-first: inventory → offline catalogue → cache → the two free APIs
  → Google/Bing links + manual entry. Pacing (Open Products Facts 1/4 s,
  UPCitemdb 1/10 s) is enforced client-side, and nothing is saved without Review.
* Section-by-section evidence for A–G (per-issue table, removals list, live QR
  evidence, full mock flow) lives in **`TEST-MATRIX-v128.md`**.

| Suite | Before A–G | Now |
|---|---|---|
| `tests/mock-runner.cjs` | 287 | **341** (new F + G groups) |
| `tests/config-audit.cjs` | 849 | **876** (A/C/D/E/G + QR source + native-pin contracts) |
| all suites together | 2 914 | **2 984 assertions, 0 failures** |

---

## v1.2.8 — 202,918-part catalogue: polish, compatibility, speed

The merged catalogue (Honda / Toyota / Maruti / Mahindra / Hyundai / Tata) is
**202,918 parts · 85,959 compatibility rows · 43,781 images**. Everything below
was built and measured against a deterministic simulated database of that size
(`node tests/scale-200k.cjs` — generated in the test, deleted afterwards, never
shipped).

**Your injected catalogue is never touched.** A readable catalogue file on the
phone is **adopted**, not replaced: no delete, no re-extract, no re-seed, no
truncate. Only an explicit `reextractCatalogue({ overwrite: true })` may replace
it, and an unreadable file is renamed aside rather than deleted. The scale
migration itself is `CREATE INDEX IF NOT EXISTS` + one guarded `ANALYZE` — it
never writes a part row (row counts are asserted unchanged by the test suite).

| What | v1.2.7 | v1.2.8 |
|---|---|---|
| Exact code / OEM / SKU lookup | expression evaluated per row (202k scan) | indexed normalised expression → B-tree probe |
| Name search | `LIKE '%word%'` over 7 columns | tiered: exact code → code prefix → normalised name → name token, all indexed ranges |
| Picker counts (make / model / category / brand) | `GROUP BY` on every open | computed once, cached by **content fingerprint** (memory + settings), warmed in the background, placeholders while computing |
| Vehicle filter | exact raw spelling only | every raw spelling of the canonical make (`HYUNDAI`, `Hyundai Motor India` → `Hyundai`), exact `IN (…)`, index-driven |
| Detail fitment | ≤ 20 rows, duplicates possible | merged across all six feeds, deduped, grouped make → model → years, honest total, expandable |
| Recent searches | recent + popular chips | sanitised/repairable, capped, **Clear** control |
| End-of-list load | guard against double-fire | also ignores a momentum burst and a stale filter version |
| Search input | parameterised | also bounded (160 chars, capped tokens) — a 5,000-char paste cannot become seven table scans |

Measured on this machine (median / p95, 7 reps, 202,930-part simulation):
exact part number **20.2 / 25.1 ms**, code prefix **18.8 / 23.0 ms**, token search
**51.3 / 67.8 ms**, search + vehicle filter **68.6 / 82.2 ms**, category browse
**39.5 / 43.8 ms**, deep page (offset 3000) **50.5 / 62.5 ms**, picker counts
**182 ms cold → ~0 ms cached**, vehicle → parts join **6 ms → 0 ms cached**,
part → vehicles detail **11.3 ms**. Full method and caveats: `PERF-200K.md`.

Nothing was removed: page size stays **≤ 30**, the in-memory window stays
**≤ 120 rows**, embeddings stay **off by default**, every screen and cap from
1.2.7 is intact.

---

## v1.2.5 — Search scroll fix · catalogue open fix · one-tap Supabase setup (106,227-part catalogue)

The phone force-closed while scrolling Search on a catalogue with 106,227
results. That was a memory bug, not a data bug, and it is fixed at the root:

| Guard | Value | Where |
|---|---|---|
| Rows per page | **30** (was 40, ceiling was 100) | `src/searchWindow.ts`, `src/catalogueBrowse.ts`, `src/catalogue.ts` |
| Rows held in memory | **120 max** (4 pages), then the window is *replaced* | `src/searchWindow.ts` (`MAX_WINDOW_ROWS`, `planLoadMore`, `applyPage`) |
| Concurrent page loads | 1 (guarded by `loadingRef` + generation token) | `src/screens/Catalogue.tsx` |
| FlatList window | `windowSize=5`, `maxToRenderPerBatch=6`, `initialNumToRender=6`, `removeClippedSubviews`, stable `part.id` keys, memoised row | `src/screens/Catalogue.tsx` |
| Remote images mounted | **12** at a time, deferred 120 ms, decoded at 64 px | `ImageBudget` + `resizeMethod="resize"` |
| Text-search candidate pool | **200** rows (`CANDIDATE_CAP`), then one 30-row page leaves the query | `src/catalogue.ts` |
| Embedding model | **OFF by default**, opt-in per user (`search_embeddings`), page-only rerank (≤30 rows) | `src/embeddingSearch.ts`, `src/screens/Catalogue.tsx` |
| Catalogue stamp | chunked `LIMIT/OFFSET` scan (2,000 rows) — no full-table `ORDER BY id` fetch | `src/catalogue.ts`, `src/vectorSidecar.ts` |
| Inventory preload on Search | removed (was `listItems({})` + `getInventoryPriceMap()`); per-page overlay ≤30 parts | `src/db.ts` (`getInventoryMatchesForCodes`) |
| Errors | root + Search error boundaries with retry / clear search / go back, logged locally (last 10) | `src/ErrorBoundary.tsx`, `src/errorLog.ts` |

Scrolling past 120 rows now shows a **“Show next 120 parts →”** button that
moves the window forward instead of growing the array — memory stays flat no
matter how far you scroll. A failed page keeps the rows already on screen and
offers an inline retry.

Verified in the workspace: page size ≤30, cap holds over a simulated 106,227-row
catalogue, embeddings off by default with SQL fallback, stale queries dropped,
boundaries catch throws, `tsc` clean, all four suites green, `expo export`
succeeds. **Not verified here:** a real device scroll (no phone in this
workspace) and the live Supabase project.

### Also in v1.2.5: opening the catalogue / a part no longer crashes

Opening the catalogue list and opening a part used to run the heavy work
up-front (facets over 106,227 rows, 500-row fitment joins, a 40-similar query,
embedding/semantic setup, image prefetch). Both paths are now bounded and the
screen is never blocked by them:

| Open path | Before | v1.2.5 |
|---|---|---|
| List open | facets + browse categories + top chips + quality + categories, all at once, before any row showed | first **30-row page only**, shell + 4 skeleton rows paint, then facets → categories → chips → quality run **350 ms later, one at a time, each individually try/caught** |
| List open (SQL) | `searchCatalogueSemantic` scanned facets on every call, even for a browse (empty query) | facet scan **skipped for browse queries** (nothing to mine) — it is the only caller-side scan left on that path |
| Detail open (rows read) | part + **500** compat rows + **40** same-category + 12 OEM ≈ **550 rows** | **≤ 33 rows total**: 1 part row + `DETAIL_COMPAT_LIMIT` (**20**) fitment rows |
| Similar / “related” parts | computed inline during open | separate `getCataloguePartRelated` call, **150 ms after** the part paints, ≤ **20** category + ≤ **8** OEM rows → sliced to `DETAIL_RELATED_LIMIT` (**12**) |
| Hero image | decoded on open | single lazy image, 150 ms delay, `resizeMethod="resize"`, placeholder box, `onError` → category badge |
| Embeddings / semantic | possible on open | never on open; explicit opt-in user action only, page-scoped |
| Null / missing fields | `part.images`, `part.price`, `fitment`, codes, brand, category could throw during render | every field read through a safe default (`Unnamed part`, `0` → “price not in catalogue”, `[]` fitment → “no fitment listed”, empty image → badge) |
| Missing / deleted part id | blank or crash | friendly **“Part not found in this catalogue”** card with Back (no retry loop) |
| Stale loads | a late response could overwrite the new screen | `genRef` generation token — results for a part you left are dropped, not rendered |
| Boundaries | none on these screens | `catalogue-search`, `catalogue-detail`, `supabase-setup` — Retry + **working Back**, local log (`src/errorLog.ts`, last 10) |

Measured in `tests/run-db-tests.cjs` (instrumented SQLite handle, simulated
catalogue): detail open reads **≤ 21** rows on a real fixture and **≤ 33** on
a 106,227-row catalogue, every `parts` query is `LIMIT`ed, list open reads
**one 30-row page + one COUNT**, and a row whose name/price/image/fitment are
all NULL still opens.

### Supabase setup for a non-technical shop owner (new)

`Settings → Backend · Supabase → “⚙ Set up cloud backup (4 easy steps)”`, or
tap the Dashboard badge:

1. **Connect** — paste Project URL + **publishable/anon key** (hidden field
   with 👁 show/hide). Values already in Settings, env or `app.json` are
   prefilled; a `service_role` / `sb_secret_…` key is **refused** (the app has
   no code path that can use one). **Test connection** reports five steps —
   address → reach project → tables → login → shop — with plain-English text
   and timings, so “wrong key” and “tables not created” are clearly different.
2. **Sign in** — create shop account or sign in, confirm password, forgot
   password, email-confirmation guidance, friendly validation, no dead ends.
3. **Shop profile** — created automatically from the local shop settings on
   first sign-in (idempotent, never duplicated on re-login). Owner:
   **Invite staff** → shareable code `HSHMI-…-…` (or the manual `profiles`
   row). Staff: **Join with a code** → sees **“Join <shop name>?”** and the
   role, confirms, done. Owner sees the team with Owner/Manager/Staff labels
   and can remove people.
4. **Sync** — automatic on connect, sign-in, app open, reconnect and after a
   key change (debounced, min 8 s), plus **Sync now**. Offline queue and the
   existing conflict rules are unchanged.

Status is always plain English (“Not connected”, “Connected — not signed in”,
“Signed in as me@shop.in — all data synced 2 min ago”, “Offline — 5 changes
waiting”, “Sync problem — tap Fix”). Every failure gets **one primary Fix
button** that does the right next thing, plus **Copy details** for whoever is
helping. No RLS/JWT/PostgREST jargon is shown to the user.
`supabase/staff-invite-migration.sql` adds the `shop_invites` table + four
`SECURITY DEFINER` functions (`lookup_shop_invite`, `redeem_shop_invite`,
`list_shop_staff`, `remove_shop_staff`); it is idempotent and verified against
a real Postgres engine in `tests/pg-verify.cjs`.

## v1.2.6 — rich part details, Part Catalog fixed, easier search

### Part Catalog now opens the REAL catalogue (bug fix)

Home said “Catalogue 1,06,227 offline parts” while **Part Catalog** showed
**1,305 SEED · REFERENCE rows** repeating the same generic items. Cause: the
Part Catalog route rendered an old screen that listed the local
`part_catalog` seed/import table, not the bundled offline catalogue. Fixes:

- the `Catalog` route now renders the **same screen and the same
  `catalogue.db`** as Search (one source of truth, one live count);
- the seed-listing screen, the seed maintenance panel in Settings and **every
  “SEED · REFERENCE” badge** are gone — no screen presents seed rows as the
  catalogue;
- Settings shows the real state: *“Offline catalogue ready · 1,06,227 parts”*
  or, when the bundled file is missing, *“Offline catalogue not installed on
  this phone”* + Retry. It never falls back to sample rows.

### Search is one big box away

A 56 dp search field, results **as you type** (350 ms debounce, stale responses
dropped, 30-row pages, virtualised list, budgeted images, embeddings still OFF
by default), recent + popular chips, and the filter panel **collapsed by
default**. Autofocus only when the caller asks for it, so a cold start never
loses the first tap to the keyboard.

### A part opens on its own screen, and Back returns to your place

Tapping a part pushes the detail as its own screen. The list remembers its
query, filters, loaded pages **and scroll offset**, so Back lands exactly where
you were (with a “Back where you left off” line), instead of throwing you to the
top of a fresh list.

### Rich detail, Boodmo-style — from real fields only

Gallery (lazy, thumbnails when a part has more than one image, category badge
when it has none — 71% of parts), OEM/Aftermarket origin badge, brand, part
number + part-number type, position, hindi alias, generation title (only when a
“3rd Gen” marker really exists in the fitment text), price + separate MRP +
discount %, unit, alternate-source price, **strict replacements** (same OEM, or
same part type with shared fitment — never a loose same-category row, each with
its reason), related parts, paged full compatibility with **View more**, a
**Check compatibility** vehicle picker that answers *fits / does not fit / not
enough data*, a Features & Specification block that hides every empty field, and
wishlist / Add to Inventory / Add to Billing.

Caps unchanged from v1.2.5: detail open still reads **≤ 33 rows**; replacements,
compatibility page 1 and related parts load **150 ms after paint**; every query
is `LIMIT`ed (`compat` pages of 20, fit check ≤6 rows, replacement candidates
≤30+30).

The data inventory, the missing fields and the enrichment pipeline are in
**[CATALOGUE-DETAIL.md](CATALOGUE-DETAIL.md)**; two tools ship with it:
`tools/catalogue-inspector.cjs` (print every table/column/row count/filled % for
a real `.zip`/`.db.gz`/`.db`) and `tools/merge-parts-master.cjs` (merge the
`parts_master.csv` extra columns, idempotent, with `--dry-run`).

### “Import link” removed

The pasted-product-link import (menu entry, route, screen, fetcher and its
tests) is deleted at the user's request. CSV / supplier-invoice bulk import and
photo search are untouched.

## Build the APK (GitHub Actions — recommended)

1. Create a GitHub repo and push this whole folder to it.
2. Open the **Actions** tab → workflow **“Build Hashmi APK”** runs on push (or
   run it manually via *Run workflow*). It installs deps, type-checks
   (`tsc --noEmit`), generates the Android project with `expo prebuild`, and
   builds `app-debug.apk`.
3. Download the **`Hashmi-debug-apk`** artifact and install it on your phone
   (allow “install from unknown sources” for the browser/files app).

For a signed release build, add your keystore as repo secrets and switch the
workflow's `assembleDebug` step to a signed `assembleRelease` (steps are
commented in `.github/workflows/build-apk.yml`).

### Local / EAS alternative

```bash
npm install
npx expo start            # dev server (scan the QR with Expo Go for a quick look)
npx expo run:android      # local dev build against a connected phone/emulator
# or, after linking your own EAS project (app.json ships with NO project link):
npx eas build -p android --profile preview
```

`eas.json` defines development/preview/production profiles but deliberately
contains **no projectId** — run `eas init` yourself if you want EAS builds.

## First launch

1. **Set owner PIN** (4–6 digits) — stored hashed in SecureStore, never synced.
2. Add parts (scan barcodes, photo, prices, GST %, HSN, location rack/shelf/bin,
   car fitment). Opening quantity is recorded as a ledger entry.
3. **Settings**: shop name/address, GSTIN, UPI ID (enables invoice payment QR),
   intra/inter-state GST default, language (English/Hindi).
4. Staff: Owner → **Staff & PINs** creates per-person PINs. Staff never see
   earnings or purchase prices.

## Features (all wired to the local SQLite database)

- **Scanner everywhere** (shared component): dashboard, inventory find, Add
  Part, stock IN/OUT, bulk queue, billing add/bulk, supplier invoice, PO
  receive lookup, returns, transfer, low-stock, labels, khata QR. QR JSON/URL
  payloads auto-fill part/customer fields; unknown codes pre-fill, never
  invent. Permission-denied and camera-error states show real fallback screens
  (manual entry + gallery OCR) — the scanner never opens blank. IN/OUT toggle,
  torch, qty stepper, haptics, 1.8 s debounce, oversell guard (qty never < 0).
- **Bulk scan**: duplicates merge; *Confirm All* applies known parts in **one
  transaction** (or into the billing cart); unknown codes are listed with
  one-tap Add-Part.
- **Inventory**: photo cards, search by name/SKU/OEM/brand/car/rack,
  category+brand chips, 5 sorts, low-stock filter, brand tiles with live
  counts, 18 default categories + custom, brands + custom.
- **Part detail**: fitment/position/warranty grid, Warehouse›Rack›Shelf›Bin
  location, guarded Stock IN/OUT, Edit/Delete (owner), QR label, ledger history,
  internet lookup by SKU/OEM (UPCitemdb + DuckDuckGo — real results or an
  honest error, never fabricated).
- **Locations & transfer**: location tree with live part/unit counts; full-lot
  moves and partial split-lots with TRANSFER_IN/OUT ledger pairs.
- **Fast Billing**: customer/walk-in, scan/search/bulk add, CGST+SGST or IGST,
  discount ₹/%, amount in words (EN + Hindi), Paid/Partial/Pending, `HSH-0001`
  numbering, stock decrease with oversell re-check, PDF share/print, WhatsApp
  message, UPI QR for dues, invoice photo attach.
- **Udhaar khata**: balances, FIFO payment allocation to oldest invoices,
  manual ± entries, opening dues, WhatsApp reminders, spoken balances, khata QR
  scan-back. Due amounts block overpayment.
- **Suppliers & PO**: suppliers, PO creation (from stock or manually), partial
  receiving (creates parts when needed), cancel, scan-PO lookup.
- **Supplier invoice OCR**: document-scanner/camera/gallery capture →
  OCR.space lines (review/edit/delete) → *Add All* stocks in; fully working
  manual fallback offline. (Add your own OCR.space key in Settings — the shared
  demo key is rate-limited.)
- **Low stock**: critical/low/out tabs, suggested reorder qtys, per-part and
  all-in PO generation with cost estimates (owner).
- **Returns/Warranty**: against a bill or manual, refund + optional restock,
  exchange replacement into the cart, warranty expiry computed from sale date,
  khata refund entries.
- **Earnings (owner)**: today/month/year/custom, net profit after discount +
  returns, collected, pending udhaar, GST separate, avg bill, vs-previous %,
  daily/category bar charts, top parts, PDF/CSV export, daily closing records.
- **Labels**: batch QR shelf labels (SKU+name+price+location encoded), copies
  per part, PDF export/print.
- **Hindi**: full UI toggle + spoken totals/balances (expo-speech).
- **Backup**: JSON export/import (replace or merge, quantity re-derived from
  ledger — a true round trip), CSV export/import for items/customers/suppliers,
  cloud backup/restore (see below), clear-data back to a true zero.

## Offline-first + Supabase sync

SQLite (`hashmi.db`) is the source of truth; the app works completely offline
in the shop/godown. Every mutation writes an **outbox** row in the same
transaction. When online (and configured + signed in), sync pushes the outbox,
pulls remote changes, and re-derives quantities **from `stock_ledger` rows
only** — `items.qty` is never overwritten from the server, so two phones can
merge stock safely. Other records are last-write-wins by `updated_at`.

**Conflicts are detected and resolved, never silently dropped** (`src/conflicts.ts`):

| Row class | Rule | Loser |
|---|---|---|
| Ledgers (`stock_ledger`, `khata_entries`, `invoice_lines`, `returns`, `daily_closings`, `audit_log`…) | identical rows are no-ops; different content with the same id is **keep-both** | archived |
| `items` | `qty` stays ledger-derived; newer descriptive fields are merged field-by-field | archived |
| Money documents (`invoices`, `supplier_invoices`, `quotations`) | strictly newer wins; **identical timestamps keep both** so two phones always agree | archived |
| Everything else | newer `updated_at` wins | archived |

The losing version is written to `sync_conflicts` and shown in **More → Business → Audit**
(“Sync conflicts”, with *Mark reviewed* which is audited). The sync toast reports
the count of conflicts resolved in that run.

Setup (tables, RLS per shop, storage buckets, auth users) is one SQL paste —
see **[BACKEND-SETUP.md](BACKEND-SETUP.md)** and `supabase/schema.sql`. Without
keys the app runs local-only and Settings says so plainly (“Backend not
connected”). The UI sync badge shows Synced / Syncing / Offline / error plus the
exact pending count, with **Sync Now** on demand.

## Project structure

```
App.tsx               Splash gate, PIN gates, floating pill nav, scanner overlay
index.ts              registerRootComponent
src/
  db.ts               SQLite schema + all transactions (ledger-only quantities)
  sync.ts             Outbox push/pull engine (qty never overwritten remotely)
  supabase.ts         Client, config resolution, SecureStore session, storage
  services.ts         Camera/gallery/documents, OCR, internet search, PDFs,
                      WhatsApp/UPI/speech, CSV helpers
  store.tsx           Navigation stack, PIN session, cart, scanner ctx, sync UI
  components.tsx      Neo-brutalist design system (stickers, tiles, steppers…)
  format.ts           ₹ grouping, dates, GST split, amount-in-words EN/HI, CSV
  i18n.ts             English/हिंदी strings
  fitment.ts          Fitment evidence/provenance (confirmed/text/title/none) + Maruti coverage
  enrichment.ts       Idempotent data cleanup (category/brand/unit/position, model+year from titles)
  business.ts         Pure money + state machines (quotation, warranty, drawer, vehicle links)
  suggest.ts          Sunny suggestions (additive, explainable, local history only)
  conflicts.ts        Offline/online conflict detection + deterministic resolution rules
  audit.ts            Hash-chained audit entries + verification
  roles.ts            Owner/manager/staff permission matrix (mirrored in SQL)
  dbBusiness.ts       Quotations, warranty, vehicles, expenses, day-end drawer persistence
  dbAudit.ts          Audit trail, sync conflicts, catalogue normalisation pass
  screens/            Dashboard, Inventory, ItemDetail, AddPart, Billing,
                      InvoiceView, Invoices, LowStock, Khata, Suppliers,
                      SupplierOcr, Returns, Locations, Transfer, BulkScan,
                      Labels, Movements, Earnings, Staff, Settings, More,
                      ScannerScreen, PinGate, Business (quotes/warranty/vehicles/audit)
supabase/schema.sql   Postgres tables + RLS + storage bucket setup
supabase/business-audit-roles-migration.sql  Business tables + role matrix + audit/conflict RLS
tools/enrich-maruti-fitment.cjs  Offline coverage roll-up (writes data/maruti-fitment-coverage.json)
assets/               icon / adaptive icon / splash (H logo)
.github/workflows/    APK build on GitHub Actions (typecheck + prebuild + gradle)
```

## Business flows (quotations · warranty · vehicles · closing)

One screen: **More → Business** (tabs: Quotes · Warranty · Vehicles · Audit).

- **Quotations** — build from inventory search, validity 3/7/15/30 days, PDF
  share, **Convert to bill** (refused when expired/already converted, never
  silently). Money maths is a single pure function (`computeTotals` in
  `src/business.ts`) so a quotation converts to a bill with **no paisa drift**
  (tested). `Q-0001`, `Q-0002`… numbering; stock is never reserved by a quote.
- **Warranty** — created per bill line (`months` 0 = *no warranty*, never
  “lifetime”), expiry = issue date + N months clamped to month-end, claims move
  `pending → approved|rejected`, `approved → completed` (replacement) only;
  every transition is written to `warranty_events`. Claims are refused when the
  warranty is expired/void/replaced.
- **Vehicles** — garage vehicles stay on the phone until you tap **Link garage
  vehicles to records**; linked rows carry the customer and expose
  bills/quotations/warranties in one history sheet.
- **Audit** — hash-chained log (each entry carries the previous hash) of price
  changes, stock adjustments, deletions, role changes, invoice void, closing
  lock/reopen, quotation conversion, warranty claims and conflict resolutions.
  `verifyAudit()` reports the first broken entry, so an edited or deleted row is
  detectable. It is tamper-**evident** (FNV-1a chain), not cryptographically
  signed — stated plainly in the UI.
- **Data cleanup** — *Run cleanup now* canonicalises category/brand/position/
  unit and parses make/model/year from titles where structured fitment is
  missing. Original text is preserved in `raw_name`/`raw_category`/
  `raw_position`; a second run changes nothing (idempotent, tested); prices,
  stock and photos are never touched; unreadable part types stay **Other-Verify**.

### Roles

`src/roles.ts` defines owner / manager / staff and every capability; the same
matrix is `public.role_can()` in SQL and **pg-verify asserts the two agree for
every action × role**. Unknown roles fail closed to `staff`.

| | owner | manager | staff |
|---|---|---|---|
| bill.create | ✓ | ✓ | ✓ |
| bill.discount | ✓ | ✓ | — |
| bill.void / item.delete | ✓ | — | — |
| stock.adjust / supplier.manage | ✓ | ✓ | — |
| quote.manage | ✓ | ✓ | ✓ |
| closing.lock | ✓ | ✓ | — |
| closing.reopen / staff.manage / role.change / settings.change | ✓ | — | — |
| audit.view / warranty.manage | ✓ | ✓ | — |

## Daily closing operation (day-end routine)

1. **More → Daily Closing** (owner). All figures come from real invoices for
   the local calendar day — nothing is estimated.
2. Enter the **opening float** and the **cash counted** in the drawer.
3. Add **cash expenses** as they happen (category chips: Tea/Snacks, Transport,
   Salary, Rent, Electricity, Packing, Tools, Other).
4. The drawer line shows `expected = float + cash received − cash refunds −
   expenses` and the **difference**. A difference is displayed, never hidden or
   auto-adjusted.
5. **Save today's closing** locks the day. Locking is refused when the drawer
   differs and no note explains it; with a note it locks and the difference is
   stored.
6. A locked day cannot be closed twice. **Reopen** (owner only, reason required)
   clears the lock and increments `reopened_count`; max 3 reopens per day.
7. Share the closing as PDF (per-mode totals, returns, expenses, udhaar).

## Supabase: what to run for v1.2.1

1. `supabase/schema.sql` (existing installs: re-running is safe).
2. `supabase/business-audit-roles-migration.sql` — quotations, warranty,
   vehicles, expenses, `audit_log`, `sync_conflicts`, the `daily_closings`
   drawer columns, `role_can()`/`can_do()`/`shop_role()`, and RLS for all of it.
   `audit_log` gets SELECT+INSERT grants and policies only — no UPDATE/DELETE,
   so history cannot be rewritten from a client.
3. Owner profile row (`role = 'owner'`) is created by the app at first sign-in.
   To add a manager: `insert into profiles(id, shop_id, role) values
   ('<staff-auth-uid>', '<owner-uid>', 'manager');`
4. (v1.2.5, optional) `supabase/staff-invite-migration.sql` — in-app staff
   invites (`shop_invites` + lookup/redeem/list/remove functions). Idempotent.
5. `uq_closing_day` (one closing per shop per day) is attempted; if a live
   project already has duplicates the migration prints a notice instead of
   deleting business rows — clean those up and re-run.

## Notes

- Permissions: CAMERA, INTERNET, RECORD_AUDIO (manifest + plugin config).
- Portrait only, light theme only, package `com.hashmi.inventory`.
- `npm run typecheck` must pass before every build (the CI workflow enforces it).
- Sample numbers/photos on the design boards are design references only; this
  source ships **zero** business data.

## V3 additions in this source

- **Structured fitment** on every part: sub-category, unit of sale (pcs/set/pair/litre/kg/box/roll),
  MRP, and compatible-car Make / Model / Year / Variant-Engine — all searchable in Inventory.
- **Per-line billing rate override**: type a different ₹ rate on any cart line at the till;
  the invoice line keeps the billed rate and the list-price difference is shown inline.
- **Customer GSTIN** captured at billing, shown on the invoice screen and printed on the PDF.
  Invoice screen also shows a scannable invoice QR + printed barcode strip.
- **Supplier payables**: every supplier card shows payable = received PO value + supplier bills − payments.
  Record Cash/UPI/Card/Bank payments with history; WhatsApp the payable statement or a full PO to the supplier.
- **Scan-to-add / scan-to-receive**: scan a part onto a PO draft, scan received goods against PO lines;
  receiving is labelled GRN with cycle-count guidance.
- **Earnings presets**: Yesterday, Last 7 days, Last month (plus Today/Month/Year/Custom),
  Cash/UPI/Card/Credit collected split, daily-closing cash/UPI/udhaar rows, and a
  **dead-stock (90+ days)** list with locked cost value. All included in PDF/CSV exports.
- **Scanner**: frame turns red for OUT and lime for IN; bulk queue lines have quantity steppers.
- **Polish**: pull-to-refresh on Dashboard/Inventory, skeleton loaders, undo-delete on parts
  (with restore), sync retry backoff (automatic sync pauses after repeated failures; manual
  Sync Now forces a retry), bounded photo capture (quality 0.7), honest voice-search fallback
  (mic buttons explain that no speech engine is bundled and fall back to typing/scanning).
- Supabase schema now includes `supplier_payments` and the new item/invoice columns
  (idempotent `add column if not exists` upgrades included). Run `supabase/schema.sql`
  again in the SQL editor if you connected an earlier build.

## Graphics pass (bundled, no hotlinks)

- **Icon/splash**: polished H-tile artwork (lime, black tile, purple hard shadow, halftone corners) —
  `assets/icon.png`, `assets/adaptive-icon.png` (safe-zone foreground), `assets/splash-icon.png` with wordmark.
- **Vector art library** (`src/art.tsx`, react-native-svg 15.16.0 — the SDK 58 aligned version):
  distinct neo-brutalist illustration for all 18 default categories (CategoryArt/CategoryBadge),
  per-brand initials sticker marks (generated from the name, never real logos), empty-state scenes
  (inventory/search/invoice/khata/low-stock/movements/cart), halftone dot backdrops, onboarding scenes,
  and the success-check sticker. All drawn in-repo — no external images, no trademarks, no seed data.
- **Photo placeholder**: parts without photos show their category illustration on cream halftone
  instead of a grey box.
- **Dashboard**: halftone hero backdrop, category art on category tiles, brand marks on brand tiles,
  and real-count stickers on stat tiles (BILLS/LOW/OUT/DUE — live numbers only).
- **Onboarding**: 3 skippable first-run slides (Scan / Bill / Khata), persisted via `onboarding_seen`.
- **Loading**: sticker-style skeletons (white, 3px border, hard shadow, pulsing) everywhere.
- **Success animation**: springy check-sticker pop on invoice creation, payment recorded, and
  stock IN/OUT — uses RN Animated, honours Reduce Motion, never blocks interaction.

## Animated splash (Addendum 3)

- Native splash (lime `#C8FF00` + `assets/splash-icon.png`, `contain`) is held via
  `SplashScreen.preventAutoHideAsync()` and hidden the moment the animated splash mounts,
  so the first frames match (same lime field, centered H artwork).
- Animated sequence (`App.tsx` · `AnimatedSplash`): H logo spring-pops in with a slight
  sticker rotation settle and overshoot → **HASHMI** letters stagger in → tagline
  "Stock. Scan. Sell. Sorted." fades up → lime loading bar (bordered, hard shadow) fills
  toward 82% and completes the moment real app data is ready → shop tips rotate every
  640ms ("Scan = no typing" / "Hisab clear" / "Check low stock") over a halftone backdrop.
  Version footer reads `Constants.expoConfig.version` (no hard-coded string).
- Timing is hard-capped: minimum 1.4s, forced exit at 1.65s (+250ms fade/scale-out =
  ≤1.9s on screen). If data is somehow still loading after the cap, a static composed
  splash (`SplashStatic`) shows instead of holding the animation or going blank — screens
  then hand off to the sticker skeletons. Reduce Motion shows the static composition
  (exit at ready or 1.2s). Gate order is unchanged: splash → onboarding (first run) → PIN → app.


## Unknown-code details fetch waterfall (Addendum 4)

Scanning or typing a code that is not in inventory now opens a **“Fetching details…”**
sheet (`src/screens/CodeLookup.tsx`) that works through sources in order and records
what each one actually said. Nothing is invented and nothing saves without an explicit
tap — every candidate lands in an editable Review form (or the full Add Part form)
first. Every step can be skipped; manual entry is always available.

1. **Local match** — remembered code→part mapping first, then exact SKU/OEM/barcode
   match, then normalised (trim/case/space/hyphen-insensitive) match. A hit opens the
   part and wins over everything below, including cache.
2. **Payload parse** — the scanned text itself: JSON, URLs, `key=value` / `key:value`
   pairs, and GS1 Application Identifiers `(01)` GTIN, `(10)` batch/lot, `(17)` expiry
   (YYMMDD → date), `(21)` serial, plus `(00)` SSCC, `240/241` part numbers, `400/401`
   order numbers and quantity where present. Unknown AIs never break parsing. Batch,
   expiry, serial and GTIN are shown and carried into the saved part’s notes.
3. **Barcode APIs** (8 s timeout each, honest 404/429/timeout/offline errors):
   - UPCitemdb — free trial `GET https://api.upcitemdb.com/prod/trial/lookup?upc=<code>`;
     with a key, `GET https://api.upcitemdb.com/prod/v1/lookup?upc=<code>` with
     `user_key` + `key_type` headers.
   - OpenGTINDB — `GET https://opengtindb.org/?ean=<gtin>&cmd=query&queryid=<id>`
     (plain-text reply; the Settings “OpenGTIN key” is your query id — blank uses the
     public test id `400000000`, which is rate-limited and often replies `error=5`).
4. **Internet search** — keylessly via the DuckDuckGo Instant Answer API
   (`api.duckduckgo.com`, quoted code + `OEM spare part`), plus one-tap browser
   link-outs to Google / DuckDuckGo / Bing. No search-engine scraping is performed;
   link-out results stay in the browser. DDG Instant Answers are frequently empty for
   raw codes — the link-outs are the dependable part of this step.
5. **Label photo OCR** — “Scan label” / “Pick photo” runs the photo through the existing
   OCR.space service (`ocrImageFile`, needs internet + OCR key in `app.json`), shows the
   raw OCR text unedited, and extracts candidate OEM/name/brand/fitment lines with
   transparent heuristics. OCR guesses are **never auto-saved**; offline, the guidance
   is to type the label manually (which works fully offline). There is no on-device OCR.
6. **Manual fallback + remember** — Add Part prefilled with everything genuinely
   obtained. After save, the code→part mapping is persisted, so re-scanning resolves
   locally at step 1.

**Candidate actions:** *Apply* fills the in-sheet Review form, *Edit* opens Add Part
prefilled, and Review’s **Add to Inventory** saves the part *and* records a stock-IN
movement through the normal ledger (quantity editable, default 1).

**Cache:** results are cached per normalised code (timestamp + source, max 80 entries)
and shown instantly labelled “CACHED · <date>” with a Refresh button. Local/mapped
parts always override cache.

**Offline:** network steps report offline honestly; the lookup is queued persistently
and retried on reconnect (NetInfo), on app open, or via the Retry buttons (lookup sheet
+ Settings). Queued retries only update the cache — they never duplicate or overwrite
saved parts. Payload parse, local match, manual entry and (with a photo already taken)
manual label transcription work offline.

**Settings → BARCODE LOOKUP APIs:** optional UPCitemdb key and OpenGTIN query id
(masked entry, clearable; app works with no keys on free/trial limits), queued-lookup
status + retry, and cache clear. Keys live in the existing on-device settings store.

Limitations: OpenGTINDB’s success-response shape could not be sampled live (the test
query id returns `error=5` for probed codes), so that parser is generic/defensive and
only surfaces fields the service actually sends. DDG Instant Answer coverage for raw
part codes is thin. OCR is cloud OCR.space, not on-device. Candidate photos download
best-effort at save time.


## Link import, part catalog & bulk import (Addendum 5)

### Import from link (Inventory / Dashboard → “Import from link”)
Paste any supplier product URL (Boodmo, Moglix, IndiaMART, Amazon.in/.com, any
page). Hashmi fetches it **once, manually, with an honest `Hashmi/<version>`
User-Agent**, checks the site's `robots.txt` for the path first (disallowed →
fetch stops with a plain explanation), and reads **only public metadata**:
JSON-LD Product schema (name/brand/SKU/MPN/GTIN/image/offers price+currency),
OpenGraph + Twitter cards, microdata, `<title>`, meta description, canonical.
An OEM is extracted from the title only when the title labels it (shown as
Low confidence). Everything lands in an editable Review form — price is
explicitly chosen as **MRP (selling)** or **Cost (purchase)** — then
**Add to Inventory** (part + stock-IN ledger movement, photo downloaded
best-effort) or **Save to catalog only**.

Rules enforced in code (`src/linkfetch.ts`): robots.txt respected; no login
bypass, no captcha solving, no cookies/sessions, no anti-bot evasion, no
background crawling. HTTP 403/429, captcha pages, sign-in walls and JS-only
shells produce an honest named failure + “Open in browser” + manual entry
prefilled with the source URL. Rate limits are persisted and visible:
**≥3s between fetches, ≥30s per domain** (or the site's robots Crawl-delay if
higher), with a live countdown in the UI.

### Part catalog (local SQLite `part_catalog` + Supabase)
A knowledge cache separate from inventory: code/GTIN, OEM, SKU, name, brand,
category, fitment, image URL (+ downloaded file), price+currency, description,
source + source URL, fetched/updated timestamps, created_by. It works fully
offline locally (`src/db.ts`), and syncs to Supabase `public.part_catalog`
(run `supabase/catalog-migration.sql` once — see BACKEND-SETUP.md) with
last-write-wins by `updated_at` and dedupe by normalized code/OEM/SKU
(Settings → PART CATALOG shows count/last sync, a sync toggle, clear, and the
link-fetch rate-limit status; unconfigured backend = clearly labelled
local-only).

Scan/search integration: the CodeLookup waterfall checks **local inventory →
catalog → fetch cache → payload → APIs → web**; a catalog hit shows a
`CATALOG · <source> · fetched <date>` candidate offline. Inventory search also
lists catalog hits not yet in stock. The Catalog screen (Catalog nav buttons)
searches by code/OEM/SKU/name/brand, shows fetched date/source, flags entries
older than 90 days as STALE (never auto-refreshed), and offers Add-to-inventory
(via the lookup review), manual refresh from the source URL (rate-limited,
URL sources only), and delete.

**Candidate → catalog:** applying or saving any internet candidate (APIs, web,
link import, OCR-confirmed) writes its full details + image URL/download into
the catalog with source + fetched_at, so the next scan on either phone hits
offline. Empty/negative fetch results are **not** cached (nothing honest to
store; the offline queue retries them instead).

### Bulk import (CSV / Excel / PDF supplier lists)
Inventory → “Bulk import”. Parsers (`src/bulkparse.ts`): CSV with
quote-aware cells, delimiter sniffing (comma/semicolon/tab/pipe) and header
detection; `.xlsx` via a built-in reader (ZIP + sheet XML — SheetJS's npm
build is the old vulnerable line and its CDN was unreachable when this was
written, so no extra dependency was added beyond `pako`, which also inflates
PDF streams); PDF via best-effort embedded-text line extraction (text PDFs
only — scanned/image PDFs honestly error). Legacy `.xls` is rejected with
instructions to save as .xlsx/CSV.

Column mapping auto-guesses from headers (code/OEM/SKU/name/brand/category/
fitment/price/MRP/qty/image URL) and every field can be remapped by tap.
The preview shows the first 50 rows with per-row verdicts and counts
(new / duplicate-in-catalog / duplicate-in-inventory / duplicate-in-file /
invalid with reason: missing name/code, bad price), tap-to-include/exclude,
targets **Catalog only** or **Catalog + Inventory** (stock-IN from the qty
column), and a duplicate mode (skip vs update catalog fields). Import shows
progress and a summary with per-row failures. **Re-importing the same file is
resumable-safe:** rows already in stock are duplicates and never receive a
second stock-IN. Cap: 5,000 rows per import (clearly messaged).
