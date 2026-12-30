# Hashmi Inventory — v1.3.1 (versionCode 13)

Final polish pass on top of v1.3.0. **Source only** — no APK/AAB/IPA is built or attached.
Everything from v1.3.0 stays: automatic compatibility, no filler copy, no AI re-rank, no
manual Make picker, bounded queries, crash caps.

## 1. Photos now load, and zoom actually works

### Why they were blank
The catalogue was written by several scrapers, so `imageUrl` holds `//cdn/x.jpg`,
`⊔http://…` with stray spaces, `%20`/raw spaces, HTML entities, `data:` blobs, `file:`
paths, page URLs and plain junk (`null`, `N/A`). React Native will not load a
protocol-relative URL, chokes on a raw space, blocks cleartext `http` on Android 9+, and
shows a broken box for `"null"`. The old code passed the string straight through, and
`galleryImages()` dropped anything that did not start with `http(s)://`.

### What changed
* **`src/imageUrl.ts` (new, pure)** — one place that decides what may load:
  trim / zero-width strip / quote strip / `&amp;` decode; `//host` → `https://host`;
  `http://` → `https://` for public hosts (LAN/`localhost`/`10.x`/`192.168.x` kept as http
  and flagged `needsCleartext`); raw spaces/spaces in names → `%20` (existing escapes
  untouched); `file://`, `content://` and real `data:image/…;base64,` kept; junk,
  placeholders, relative paths, page URLs and 2 048+ char blobs rejected with a reason.
  `source` / `sourceUrl` / `otherSourceUrl` are **page links and are never used as photos**
  (`isPageLinkField`, `imageFieldsOf`).
* **`src/imageCache.ts` (new, pure)** — bounded LRU index (64 entries / 24 MB estimate) over
  the platform image cache (Fresco/Glide, no new native dependency), retry policy
  (hero: 2 retries at 400 ms → 800 ms; **lists: zero retries**), a retry gate so one dead
  URL cannot retry twice at once and is marked dead after its budget, a bounded prefetch
  plan (part photo + 2 neighbours) and a 4-state loader machine
  (`rejected → loading → ready | missing`).
* **`src/imageRuntime.tsx` (new)** — `useSafeImage()` + `<SafeImage>`: normalise → render
  `contain` → on error retry with backoff → else an honest placeholder line
  (“No photo for this part”, “Photo link is incomplete”). The part screen's hero, its
  thumbnails, the search rows and the viewer all go through it.
* `galleryImages()` now normalises via `normalizeImageList` (so `//cdn/…` and `data:` survive
  and junk is dropped), and the catalogue row photo is normalised before the existing
  image budget runs.

### Zoom
The old viewer was tap-to-step, and — the real regression — it only rendered inside the
`images.length > 1` branch, so a part with **one** photo (the normal case) opened nothing.
`src/screens/PhotoViewer.tsx` (new) replaces it:

| Gesture | Behaviour |
|---|---|
| pinch (2 fingers) | scale 1×…4×, clamped |
| drag while zoomed | pan, clamped to the photo edges (`clampPan`) |
| double-tap | 1× ⇄ 2.5× |
| swipe at 1× | previous / next photo (multi-image only, no wrap-around) |
| ✕ / Android back | close — always available |
| Reset button | appears only when zoomed |

Single-photo parts open the viewer too (`canOpenViewer(1)`), get no prev/next and cannot
swipe into nothing. Two-finger pinch/pan use `PanResponder`, which ships with React Native —
**no new native dependency, no APK growth**. Scale/pan are mirrored in refs because
`PanResponder.create` runs once; without that the second pinch restarted from 1×.

## 2. Settings / cloud-backup screen fits at 360dp

* **The actual cut-off bug:** `SupabaseSetup.tsx` had **no scroll container** — the last card
  and its buttons sat below the fold on a 360×640 phone with no way to reach them. It is now
  a `ScrollView` with `contentContainerStyle={{ flexGrow: 1, paddingBottom: screenBottomPad(insets.bottom) }}`,
  `keyboardShouldPersistTaps`, and wrapping button rows.
* **`src/layout.ts` (new, pure)** — the 360dp rulebook: `SCREEN_PAD`, `BOTTOM_NAV_HEIGHT`,
  `screenBottomPad()`, `MIN_TOUCH=44`, `NARROW_WIDTH=360`, `MAX_FIXED_WIDTH=360`,
  `layoutFor(width, height)` (narrow flag, two-up flag, hero height, art size, key length),
  `ellipsizeMiddle()` and the `rowStyle`/`shrinkChild` fragments.
* `Settings.tsx`: rows wrap (`flexWrap: 'wrap'`, `minWidth: 0`), the scroll bottom padding is
  the shared rule, and a saved project URL is shown once, middle-ellipsised, with a **Copy**
  button — a 60-character URL can no longer widen the card.
* `components.tsx`: `NBButton` may shrink (`minWidth: 0`, `flexShrink: 1`, `maxWidth: 100%`),
  `ScreenHeader` caps the badge at 46 % so the title still fits.
* `Onboarding.tsx`: scrolls, art size follows the window (230 → `max(140, min(230, w/2))`),
  headline auto-fits — the NEXT button can no longer be pushed off-screen.
* Audited every screen: **no screen hardcodes a width above 360dp**; the two screens that had
  no scroll container now do.

## 3. Regression gate (A–Z)

`tests/mock-runner.cjs` now ends with a **26-row gate**: every flaw the owner ever reported,
its guard, and a pass/fail. The run fails if any row fails, and the table is printed and
written to `REGRESSION-GATE.md`.

| # | Reported flaw | Guard | Result |
|---|---|---|---|
| A | search crash with AI re-rank ON | no ONNX in any code path, 0 loads | PASS |
| B | detail crash on open | 5/5 section error boundaries | PASS |
| C | manual Make picker | picker gone, automatic engine present | PASS |
| D | honest/demo/SHOP EMPTY filler | banned-phrase list | PASS |
| E | Home 2-tap/3-tap chips | chip patterns absent | PASS |
| F | search header text overlap | `numberOfLines` + shrink rules | PASS |
| G | junk similar parts | related rows junk-free | PASS |
| H | "Swift pad" 0 results | returns rows | PASS |
| I | EcoSport fitment missing | evidence names EcoSport | PASS |
| J | Part Catalog seed rows | short "catalogue missing" line, no "sample rows" | PASS |
| K | Import link | absent | PASS |
| L | MRP leak | sell ₹850 / shop ₹900, MRP ₹1100 separate | PASS |
| M | OCR auto-submit | no auto-add path | PASS |
| N | crop / zoom not working | contain + PanResponder + single-photo open | PASS |
| O | count badge overflow | 1-line + shrinkable sticker | PASS |
| P | junk/unsearchable rows | classifier + normalised search keys | PASS |
| Q | Settings cut off at 360dp | scroll + bottom pad + wrapping | PASS |
| R | photos blank | URL normalisation cases | PASS |
| S | retry storm | list retries = 0 | PASS |
| T | viewer trapped in multi-image | `canOpenViewer(1)` | PASS |
| U | inferred shown as confirmed | cross-ref ≠ confirmed | PASS |
| V | raw parser junk | sanitiser empties it | PASS |
| W | 200k slow/unbounded | caps + clamping | PASS |
| X | billing maths | price vs MRP | PASS |
| Y | version drift | 5 places agree | PASS |
| Z | binary/DB in the ZIP | builder excludes them | PASS |

## Version

`1.3.1` / `versionCode 13` in `package.json`, `app.json`, `src/constants.ts` (`APP_VERSION`),
`src/db.ts` (backup string) and the outbound `User-Agent` in `src/lookup.ts`.

## Suites in this release

| Suite | Result |
|---|---|
| `npx tsc --noEmit` | 0 errors |
| `tests/fixture-runner.cjs` | 1174 passed, 0 failed |
| `tests/run-db-tests.cjs` | 517 passed, 0 failed |
| `tests/config-audit.cjs` | 919 passed, 0 failed |
| `tests/mock-runner.cjs` (A–Z + gate) | 430 passed, 0 failed · gate 26/26 |
| `tests/mock-buttons.cjs` | 39 screens · 877 controls · 259 effects · 0 errors |
| `tests/pg-verify.cjs` | 114 passed, 0 failed |
| `tests/scale-200k.cjs` | 206 passed, 0 failed |
| `tests/mock-suitable-for.cjs` | 39 passed, 0 failed |

## What could not be verified here

* **No physical phone / native build was run.** Pinch, pan and swipe are driven through the
  mock's `PanResponder` (the same handlers a finger would call) and the maths is unit-tested,
  but multi-touch on real glass is not something this environment can execute.
* `assets/catalogue.db.gz` is still the placeholder; the owner must run
  `node tools/audit-data-quality.cjs --db <their catalogue.db>` for real data-quality numbers.
* Cleartext images: a private/LAN `http://` photo is kept and flagged `needsCleartext`; on
  Android 9+ it will not render unless the app allows cleartext. Public hosts are upgraded to
  https automatically, so this only affects an owner running their own LAN image server.
