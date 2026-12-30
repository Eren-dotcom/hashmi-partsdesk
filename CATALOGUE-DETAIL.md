# Hashmi — catalogue detail data map (v1.2.6)

Everything the part-detail screen and the list cards show comes from **real
columns in the catalogue file**. Nothing is invented: a field that is empty in
the data is hidden, and a field that does not exist in the catalogue is labelled
as not available.

This document has four parts:

1. the measured data inventory of the real catalogue,
2. what each screen section reads from it,
3. the fields that are **missing** + the enrichment plan (schema/import ready),
4. the two tools that verify and enrich the file.

---

## 1. Data inventory (measured from `Hashmi-catalogue-106227.zip`)

`catalogue.db.gz` → `catalogue.db` (SQLite).

### `parts` — 106,227 rows

| Column | Filled % | Used in the UI as |
|---|---|---|
| `id` | 100 | part identity (row key, detail id) |
| `name` | 100 | title (falls back to “Unnamed part”) |
| `title` | 99 | search text; generation parsing |
| `category` | 89 | category chip / breadcrumb |
| `subcategory` | 88 | type label when no type column |
| `brand` | 100 | brand badge |
| `part_number` | 78 | “Part no …” line, code search |
| `oem` | 61 | “OEM …” line, exact-replacement matching |
| `position` | 31 | identity line + spec row |
| `fitment` | 100 | fitment evidence, generation title, spec row |
| `unit` | 100 | “PER SET” badge + net quantity spec row |
| `hsn` | 83 | HSN spec row |
| `price` | 82 | price (= rate); 0 → “Price not in catalogue” |
| `mrp` | 68 | separate MRP + discount % (only when both are real) |
| `image_url` | 29 | gallery/hero + list thumbnails (71% show the category badge) |
| `source` | 100 | source spec row |
| `source_url` | 99 | “Open source page ↗” |
| `verified` | 83 | verification label (spec/verification line) |
| `year_from` / `year_to` | 22 / 10 | year bounds in the year filter + fitment display |
| `fuel` | 3 | fuel filter + compat line (sparse — never guessed) |
| `hindi_alias` | 7 | secondary title line |
| `verified_rank` | 100 | ranking boost (never above exact-code tiers) |

### `compat` — 36,726 rows

| Column | Filled % | Used as |
|---|---|---|
| `part_id` | 100 | join key |
| `make` | 100 | compatibility row + fit check |
| `model` | 100 | compatibility row + fit check |
| `confidence` | 100 | “% match” on the compatibility row |
| `year` / `year_from` / `year_to` | 41 | year bounds for “fits / does not fit” |
| `fuel` | 15 | fuel column in the compatibility row |

There is **no variant / engine column in `compat`** — the detail screen says so
explicitly instead of inventing one.

### `vehicles` — 337 rows

| Column | Filled % | Used as |
|---|---|---|
| `make` | 100 | “Check compatibility” make chips |
| `model` | 100 | model chips |
| `year_from` / `year_to` | 48 / 19 | year chips (expanded from the real range) |

### `parts_master.csv` (89,084 rows) — the extra fields

These are **not** in the slim DB; they are in the original CSV and the app now
reads them the moment they are merged in (see §4).

| CSV field | Filled % | Mapped app field | Shown as |
|---|---|---|---|
| `brand_type_guess` | 100 | `origin` | GENUINE OEM / AFTERMARKET badge (or “Origin not in catalogue”) |
| `part_number_type` | 100 | `partNumberType` | “Part no … · OE” + spec row |
| `replacement_interval_hint` | 100 | `replacementInterval` | spec row “Replacement interval” |
| `other_source_price_inr` | 8 | `otherPrice` | “Another source lists this at ₹…” |
| `other_source_url` | 8 | `otherSourceUrl` | “Open ↗” on that line |
| `manufacturer_verified` | 3 | `manufacturerVerified` | spec row |
| `crosscheck_source` | 84 | `crosscheckSource` | spec row |
| `crosscheck_status` | 84 | `crosscheckStatus` | spec row (keeps stock / warranty text as supplied) |
| `verification_status` | 100 | `verificationStatus` | spec row |
| `notes` | 88 | `notes` | prose under the specs (never duplicated with description) |
| `compatible_model_count` | 100 | `compatibleModelCount` | “catalogue states N compatible models” |
| `source_category_raw` | 100 | `sourceCategoryRaw` | breadcrumb tail + spec row |
| `fuel_applicability` | 4 | `fuelApplicability` | spec row |
| `year_applicability_raw` | 9 | `yearApplicabilityRaw` | spec row |

---

## 2. What the detail screen shows (real data only)

| Section | Source | Hidden when |
|---|---|---|
| **Gallery** | `image_url`, an `images_json` column if present, pipe/comma lists | no usable http(s) URL → category badge + “No photo in catalogue”; capped at 8 slides |
| **Origin badge** | `brand_type_guess` (or `brand_type` / `origin`) | value is not clearly OEM/Aftermarket → “ORIGIN NOT IN CATALOGUE”, never a guess |
| **Identity** | `name`, `hindi_alias`, `brand`, `part_number` + `part_number_type`, `oem`, `position`, `category › subcategory › source_category_raw` | each line independently |
| **Generation title** | a real “3rd Gen / 2nd Generation” marker in `fitment`/`title` | no marker in the data → nothing (the plain fitment line is used) |
| **Price block** | `price` (rate), `mrp` (separate), `unit` | price 0 → “Price not in catalogue — set it when adding”; discount only when both are real and MRP > price |
| **Alternate source** | `other_source_price_inr`, `other_source_url` | both empty |
| **Compatibility (paged)** | `compat` + `vehicles` join — make/model/years/fuel/confidence + `compatible_model_count` | no rows |
| **View more** | next `LIMIT 20 OFFSET n` page + a COUNT for the total | no more rows |
| **Check compatibility** | make/model/year chips from `vehicles`; verdict from ≤6 `compat` rows | no `vehicles`/`compat` table |
| **Replacements** | same OEM (normalised) **or** same part type + shared fitment, ≤10 rows, each with its reason | no strictly matching part |
| **Related parts** | same-category neighbours, ≤12, clearly labelled *related — not interchangeable* | no rows |
| **Price compare** | only the strict replacement set | fewer than 2 comparable rows |
| **Features & specification** | `unit`, `position`, `part_number_type`, `hsn`, `replacement_interval_hint`, `country_of_origin`, `weight`, `dimensions`, `manufacturer_name`, `manufacturer_address`, `warranty`, `manufacturer_verified`, `crosscheck_source`, `crosscheck_status`, `verification_status`, `source_category_raw`, `fuel_applicability`, `year_applicability_raw`, `oem`, `part_number`, `barcode`, `fitment`, `source` | each row individually; no rows → no section |
| **Seller offers / price history** | `offers` / `price_history` tables | this catalogue has neither → sections do not render at all |
| **Actions** | Save/wishlist (local), Add to Inventory (prefilled review), Add to Billing | — |

### List cards

Card = thumbnail (budgeted, lazy) · name · brand · **OEM / AFTERMARKET** chip ·
position · `OEM …  ·  #part no` · generation line · type chip · fitment line ·
price · `MRP ~~x~~ n% off`. Every element is optional and simply absent when the
field is empty.

### Search / filters

Year, Type, Part brand, Vehicle brand, Model, **Fuel** and **Origin**
(OEM/Aftermarket — offered only when the catalogue really contains those
values). Generation/variant/engine are **not** offered as filters: the shipped
data has no reliable generation column and no variant/engine at all.

---

## 3. Missing fields + enrichment plan

**Not present anywhere in the shipped zip** — schema-ready, hidden in the UI,
reported as missing rather than fabricated:

| Wanted | Status | What is already in place |
|---|---|---|
| Dimensions (L×W×H) | missing | `dimensions` column alias + spec row |
| Weight | missing | `weight` / `weight_g` alias + spec row |
| Manufacturer name + address | missing | `manufacturer_name`, `manufacturer_address` aliases + spec rows |
| Country of origin | missing | `country_of_origin` alias + spec row |
| Warranty term | partly (only as free text inside `crosscheck_status`) | `crosscheck_status` row shows the real text; `warranty` alias ready for a dedicated column |
| Variant / engine per fitment | missing (`compat` has no such column) | the screen states this explicitly |
| Seller / supplier offers | missing (single `other_source_price_inr` only) | `offers` table detection + hidden section + generator in the merge tool |
| Price history | missing | `price_history` table detection + hidden section + generator in the merge tool |
| Multiple images per part | missing (one `image_url`) | `images_json` / pipe-comma parsing, capped at 8 slides |

**Enrichment pipeline (ready today):**

1. Put the new values in `parts_master.csv` (or a separate CSV) using the
   column names above.
2. `node tools/merge-parts-master.cjs --db catalogue.db --csv parts_master.csv --dry-run`
   → shows how many rows would match, writes nothing.
3. Drop `--dry-run` to add the columns (idempotent `ALTER TABLE ADD COLUMN`,
   nothing is dropped or renamed) and copy only non-empty cells.
4. Add `--create-ready-tables` to also create the empty `offers` and
   `price_history` tables (the UI stays hidden until rows exist).
5. `node tools/catalogue-inspector.cjs catalogue.db --table parts` to confirm the
   new fill rates.
6. Rebuild the app with the new `assets/catalogue.db.gz`.

No app code changes are needed for any of these fields — the screen reads them
through the same alias map and shows them as soon as they hold real values.

---

## 4. Tools

### `tools/catalogue-inspector.cjs`

```
node tools/catalogue-inspector.cjs Hashmi-catalogue-106227.zip
node tools/catalogue-inspector.cjs catalogue.db.gz --samples 5 --json inventory.json
node tools/catalogue-inspector.cjs catalogue.db --table compat
```

Accepts a `.zip` (finds the `catalogue.db.gz` inside), a `.gz`, or a plain
`.db`. Prints every table, every column, the row count, the filled % per field
and sample rows, read-only. `--json` writes the same data as JSON so the
inventory can be diffed between catalogue builds.

### `tools/merge-parts-master.cjs`

```
node tools/merge-parts-master.cjs --db catalogue.db --csv parts_master.csv --dry-run
node tools/merge-parts-master.cjs --db catalogue.db --csv parts_master.csv
node tools/merge-parts-master.cjs --db catalogue.db --csv parts_master.csv --create-ready-tables
```

Matches CSV rows to parts by `part_number` → `oem` → `id`, copies only non-empty
cells, never blanks an existing value, and reports matched / unmatched counts
(unmatched rows are left alone — no invented links).
