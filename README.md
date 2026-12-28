# HASHMI — Mechanical & Car Spare Parts Inventory + Billing

**Stock. Scan. Sell. Sorted.**

Android app (`com.hashmi.inventory`, v1.1.0) for an Indian car-spare-parts shop:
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
  screens/            Dashboard, Inventory, ItemDetail, AddPart, Billing,
                      InvoiceView, Invoices, LowStock, Khata, Suppliers,
                      SupplierOcr, Returns, Locations, Transfer, BulkScan,
                      Labels, Movements, Earnings, Staff, Settings, More,
                      ScannerScreen, PinGate
supabase/schema.sql   Postgres tables + RLS + storage bucket setup
assets/               icon / adaptive icon / splash (H logo)
.github/workflows/    APK build on GitHub Actions (typecheck + prebuild + gradle)
```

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
