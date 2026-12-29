# Hashmi — Supabase backend setup (free tier, step by step)

The app is **offline-first**: SQLite on the phone is the source of truth and
the app is fully functional with no backend at all. Supabase adds multi-phone
sync and cloud backup. Until you finish these steps the app honestly shows
**“Backend not connected”** and keeps everything local — it never pretends to
sync. Nothing here can break your local data: worst case, sync shows an error
and your changes stay queued on the phone.

⚠️ **Always paste the ANON (publishable) key into the app — never the
`service_role` / secret key.** The anon key is safe to embed in an app: Row
Level Security (RLS) in the SQL below is what actually protects your data.

---

## 0. The easy way — the in-app 4-step wizard (added in v1.2.5)

You do **not** have to use the SQL snippets in this document to get connected.
The app now carries the whole setup:

**Settings → Backend · Supabase → “⚙ Set up cloud backup (4 easy steps)”**
(or tap the badge on the Dashboard).

| Step | What the app asks | What you do |
|---|---|---|
| **1 Connect** | Project URL + publishable (anon) key | Copy both from Supabase → **Project Settings → API**, paste, tap **Test connection** |
| **2 Sign in** | Email + password | **Create shop account** (first phone) or **Sign in** (second phone). “Forgot password” sends a reset mail |
| **3 Shop profile** | Shop name / phone / address | Confirm — the app creates your shop record automatically, and on a staff phone it asks **“Join <shop name>?”** before linking |
| **4 Sync** | nothing | It syncs by itself now: on connect, on sign-in, on app open, on reconnect, and after a key change. **Sync now** is there if you are impatient |

Things worth knowing:

- **Paste fields are validated before anything is sent.** The key is shown
  hidden with a 👁 show/hide toggle, and a `service_role` / `sb_secret_…`
  key is refused outright with a plain-English explanation — the app only ever
  stores the publishable key.
- **Test connection explains itself, step by step** — check the address,
  reach the project, find the tables, then (optional) your login and shop.
  Each line turns green with how long it took, so “wrong key” and “tables not
  created yet” are obviously different problems.
- **Every problem gets one clear Fix button** plus **Copy details** for your
  helper: “Not connected”, “Connected — not signed in”, “Signed in as
  me@shop.in — all data synced 2 min ago”, “Offline — 5 changes waiting”,
  “Sync problem — tap Fix”.
- **Linking a second phone needs no SQL at all any more:** the owner opens
  **Step 3 → Invite staff**, shares the code/link (**“HSHMI-…-…”**) with the
  staff phone over WhatsApp, and the staff phone taps **Join with a code**,
  sees the shop name it is about to join, and confirms. The owner can see and
  remove linked staff in the same screen.
- If you prefer the manual route (or you set the backend up before v1.2.5),
  everything below still works exactly as documented.

---

## 1. Create the free Supabase account + project

1. Sign up at <https://supabase.com> (email + password).
2. **New project** — name it anything (e.g. `hashmi-shop`), pick the region
   closest to you, set a database password and **save it somewhere safe**.
3. Wait ~1 minute for provisioning ("project is ready").

## 2. Find your Project URL + anon key (you'll paste these in step 7)

1. In the dashboard go to **Project Settings → API** (newer dashboard:
   **Settings → API Keys**).
2. Copy:
   - **Project URL** — looks like `https://abcdefghijklmno.supabase.co`
   - **anon public** key (or the **publishable** key) — a long `eyJ…` string.

## 3. Create the tables (run the SQL — order matters)

In the dashboard open **SQL Editor → New query**, paste, and click **Run**:

- **Brand-new setup:** paste the whole of **`supabase/schema.sql`** — that is
  the only file you need. It creates every table (including the part
  catalog), indexes, Row Level Security for the shared-shop model, and the
  private `part-photos` / `invoice-photos` storage buckets.
- **Updating an existing install** (you ran an older schema.sql before):
  run the **updated `supabase/schema.sql` once more**. It is safe to re-run —
  it never deletes data; it adds the shared-shop RLS policies, widens
  `deleted_at` columns, and adds location tombstone columns.
- `supabase/catalog-migration.sql` is a standalone alternative that creates
  **only** the catalog table (for shops that don't want to re-run the big
  file). It contains the same shared-shop policies. **There is no
  `supabase/catalog.sql` file** — older notes calling it that mean this file.

After Run, check the **Table Editor**: you should see `items`,
`invoices`, `khata_entries`, `part_catalog`, `profiles`, etc.

**Step 3c — v1.2.1 business tables + roles + audit (run once, after schema.sql):**

Paste **`supabase/business-audit-roles-migration.sql`** in the SQL Editor and
Run. Safe to re-run. It adds:

- `quotations`, `warranty_records`, `warranty_events`, `vehicle_records`,
  `expenses`, `audit_log`, `sync_conflicts` (same columns as the phone, so sync
  stays 1:1) and the day-end drawer columns on `daily_closings`
  (`opening_float`, `counted_cash`, `cash_difference`, `expenses_total`,
  `refunds_total`, `by_mode_json`, `locked_at`, `locked_by`, `reopened_count`,
  `close_note`).
- RLS on every new table using the same shared-shop predicate as `schema.sql`.
- `public.role_can(role, action)`, `public.can_do(action)`, `public.shop_role(shop)`.
  These mirror `src/roles.ts` exactly — the test suite `tests/pg-verify.cjs`
  compares both for every action × role, so the app can never offer something
  the server refuses.
- `audit_log` is append-only in **both** layers: `authenticated` gets only
  SELECT + INSERT, and there is no UPDATE/DELETE policy. Inserts additionally
  require the `audit.view` capability (owner/manager).
- `supabase/staff-invite-migration.sql` — **optional but recommended**: adds
  the `shop_invites` table plus four `SECURITY DEFINER` functions
  (`lookup_shop_invite`, `redeem_shop_invite`, `list_shop_staff`,
  `remove_shop_staff`) that make “Invite staff” work from inside the app with
  **no SQL for the shop owner**. Safe to run twice; without it the invite
  buttons still work for owners, but staff can only join with the manual
  `profiles` row below.
- `profiles_role_guard` trigger (defence in depth under the existing
  owner-only profile policy) and the `uq_closing_day` unique index
  (one closing per shop per day). If duplicates already exist the migration
  prints a NOTICE instead of deleting business rows.

**What still needs doing on a live project (not verifiable offline):** actually
running the two SQL files, creating the owner login, and (optionally) adding
manager/staff profiles rows:
`insert into profiles(id, shop_id, role) values ('<staff-uid>', '<owner-uid>', 'manager');`

**Step 3b — profiles RLS check (existing installs):** if Table Editor shows
`profiles` with **RLS disabled**, run **`supabase/profiles-rls-fix.sql`** once
(SQL Editor → Run). It enables RLS on `profiles` and installs the three
owner policies, idempotently. The app creates your owner `profiles` row
automatically at first sign-in (see step 5) — this file is what allows that
insert on projects set up before the policies existed. Fresh `schema.sql`
installs already include these policies; running 3b anyway is harmless.

## 4. Turn email confirmation OFF (recommended for a 2-phone shop)

1. **Authentication → Providers → Email**.
2. Turn **“Confirm email” OFF**, then Save.

Why: with confirmation OFF, accounts created in the app or dashboard work
immediately — no inbox dance on a shop phone. This is safe for your data
because RLS still locks every row to your shop: someone who somehow got your
URL + anon key could create their own login, but they land in *their own*
empty shop partition and cannot see or join yours (joining needs a `profiles`
link in step 6, which only someone with dashboard/SQL access can add).

(If you prefer confirmation ON: dashboard-created users can tick
**“Auto confirm user”** when adding them — see step 5.)

## 5. Create the OWNER login

Either way works — pick one:

- **In the app (easiest):** Settings → Backend → fill URL + anon key →
  **Save backend keys** → enter your email + a 6+ character password →
  **Create shop account**. You're signed in immediately (confirmation OFF),
  and the app **creates your shop profile automatically** (`profiles` row:
  you are the owner of your own shop partition) — no SQL needed for the
  owner's first phone. If the profile insert ever fails, the app says so on
  screen ("⚠ Signed in, but your shop profile could not be created…") —
  run `supabase/profiles-rls-fix.sql` (step 3b), then Sync Now.
- **In the dashboard:** **Authentication → Users → Add user** → email +
  password → tick **“Auto confirm user”** → Create. Then sign in with those
  details in the app (step 7).

**Password reset:** the app deliberately has no “email me a reset link”
button (reset links need a website redirect the phone app doesn't claim).
Reset it yourself in the dashboard: **Authentication → Users → your user →
⋯ menu → Reset password**, set a new password, then sign in with it in the
app. The shop owner can do the same for the staff login.

## 6. Link the two phones to ONE shop (do this BEFORE phone 2 first syncs)

Each phone signs in with its **own** login, but both must sync into the
owner's shop partition. The link is one row in `profiles`. In the SQL Editor
(run each snippet once, replacing the emails):

Owner row (makes the owner the shop): **the app creates this automatically**
at first sign-in / account creation — you do NOT need to run it. It is kept
here only as a manual fallback (e.g. you created the owner login in the
dashboard and changed the display name):

```sql
insert into public.profiles (id, shop_id, role, display_name, created_at)
values (
  (select id from auth.users where email = 'you@yourshop.in'),
  (select id from auth.users where email = 'you@yourshop.in'),
  'owner', 'Shop Owner', (extract(epoch from now()) * 1000)::bigint)
on conflict (id) do update set shop_id = excluded.shop_id, role = 'owner';
```

Phone-2 staff row (points the staff login at the owner's shop) — create the
staff login first (dashboard **Add user** + auto-confirm, or “Create shop
account” on phone 2), then run:

```sql
insert into public.profiles (id, shop_id, role, display_name, created_at)
values (
  (select id from auth.users where email = 'staff@yourshop.in'),
  (select id from auth.users where email = 'you@yourshop.in'),
  'staff', 'Staff Name', (extract(epoch from now()) * 1000)::bigint)
on conflict (id) do update set shop_id = excluded.shop_id, role = 'staff';
```

⚠️ **Order matters:** link first, *then* tap Sync Now on phone 2. If phone 2
syncs before linking, its rows land in its own separate partition and do not
auto-merge later (you'd re-enter them). The snippets are re-runnable
(`on conflict … do update`), so fixing a wrong link later is safe.

How the app uses this: on every sync it reads your own `profiles` row and
syncs to that `shop_id` (falling back to your own user id when no row
exists — single-phone shops work without this step). RLS lets any member of
the shop (owner + linked staff) read/write the shop's rows; everyone else
gets nothing.

## 6b. Staff invites (no SQL — v1.2.5)

The owner (phone 1) opens **Settings → Backend → Set up cloud backup → Step 3
(Shop profile) → Invite staff**, picks **Manager** or **Staff**, and taps
**Share code**. The code looks like `HSHMI-4K7Q-2M9XA` (tolerates lower case
and spaces; a typo is caught by the built-in check character).

On phone 2: **Step 3 → Join with a code**, paste the code, and the app shows
**“Join <shop name> as Manager?”** before anything is written — the shop name
comes from the server, so the staff member can confirm it is the right shop.
Confirm → one `profiles` row links phone 2 to the owner's shop, and the app
starts syncing that shop's data.

Notes:

- Joining is **idempotent**: entering the same code again never creates a
  second profile and never duplicates data.
- A phone that is already an **owner of its own shop is refused** (`already_an
  _owner`) — it will not be silently demoted into someone else's shop.
- The owner sees everyone linked to the shop, with role labels
  **Owner / Manager / Staff**, and can remove a person. Staff cannot remove
  anyone, cannot list the team, and cannot change roles — enforced in the SQL,
  not just in the UI.
- Revoking a code stops it working immediately (already-joined people stay
  joined until removed).
- Everything is still protected by the same RLS: a staff phone reads and writes
  only its own shop's rows.

If you set the backend up before v1.2.5 and prefer the manual way, the
`profiles` snippets in §6 above do exactly the same thing.

## 7. Connect the app and verify

On the shop phone (Hashmi → **Settings → Backend · Supabase**):

1. Paste **Project URL** and **anon key** → **Save backend keys**.
2. **Test connection** — it runs a real query. ✓ means URL/key/tables are right.
3. **Sign in** (or Create shop account, step 5) → **Sync Now**.
4. The badge flips to **✓ SYNCED** only after the server confirms. Pending
   counts and errors stay visible — nothing is marked synced on hope.

**Verify it really worked:** Supabase dashboard → **Table Editor → items**
(or `invoices`) — after a sync you should see your shop's rows with
`shop_id` = the owner's user id. Then sync the second phone: its items
should appear and phone 1's items should arrive on phone 2.

Alternative config (useful for shop-signed builds): set environment secrets
`EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_ANON_KEY`. The app reads
Settings values first, then env, then the `TODO-FILL-…` placeholders shipped
in `app.json` (treated as “not configured”). **The app never uses a
service-role key** — there is no such code path.

## 8. Everyday notes

- **Offline is fine.** Changes queue in the phone's outbox (SQLite — survives
  restarts) and flush when you're back online. If ONE change keeps failing
  (a "poison" row — e.g. a corrupt payload), the app no longer wedges behind
  it: after 8 failed attempts that row is skipped (left queued, error shown
  in Settings → Backend) while everything behind it still syncs. Tapping
  **Sync Now** manually resets attempt counters and retries stuck rows.
  Failed rows are never silently dropped.
- **Conflicts:** most records are last-write-wins by `updated_at`. Two
  exceptions never double-count: **stock quantity** always recomputes from
  `stock_ledger` rows, and **customer udhaar dues** recompute from
  `khata_entries` after every pull. Deletes travel as soft-delete tombstones
  (`deleted_at`) so a deletion on one phone disappears on the other.
- **Invoice numbers** (`HSH-0001…`) are per-phone counters — two phones
  billing offline at the same moment can both mint `HSH-0007`. The records
  themselves never collide (unique phone-generated IDs); only the printed
  numbers can repeat. Acceptable for a small shop; call out the rare
  duplicate when reconciling.
- **Photos** upload best-effort to Storage under the signed-in user's own
  folder during sync. Rows sync even if a photo fails; originals always stay
  on the phone. The app does not download photos back — the phone that took
  the photo is its home.
- **Free tier pauses** after inactivity. If sync shows an error, open the
  dashboard and resume the project, then tap **Sync Now**. Local data is
  never at risk.

## Common errors

| Message in app | Cause → fix |
|---|---|
| “Backend not connected” | URL/key are still placeholders or wrong. URL must look like `https://<ref>.supabase.co`; paste the **anon/publishable** key (step 2), Save, then Test connection. |
| “Invalid email or password” | Wrong password, or the user doesn't exist yet (step 5). Reset via dashboard (step 5) if locked out. |
| “Email not confirmed yet…” | Confirmation is ON for that user. Confirm via email, or re-create/confirm in dashboard with **Auto confirm user**, or turn “Confirm email” OFF (step 4). |
| Sync error mentioning `profiles` / permission (RLS) | You ran an old schema.sql, or the staff link (step 6) is missing/wrong email. Re-run the updated `supabase/schema.sql` once, fix the link snippet, Sync again. |
| Sync error mentioning a column (`deleted_at`, `updated_at`…) | Old schema in the cloud. Re-run the updated `supabase/schema.sql` (step 3) — your queued changes then flush; nothing was lost. |
| Phone 2 doesn't see phone 1's data | Staff `profiles` link missing or done after first sync (step 6). Fix the link, then Sync Now on phone 2. |
| “Push incomplete — … failed this run” / stuck changes | One queued change keeps being rejected (see the error text). Healthy changes still synced. Fix the cause (often a missing column → re-run `schema.sql`), then tap **Sync Now** to retry stuck rows. |
| “⚠ … shop profile could not be created” | Signed in, but the automatic `profiles` insert was rejected — usually RLS off/missing on `profiles`. Run `supabase/profiles-rls-fix.sql` (step 3b), then Sync Now. |
| Project paused errors | Free-tier pause. Resume the project in the dashboard, Sync Now. |

## What syncs, what doesn't

| Synced (both phones, via outbox) | Stays on device only |
|---|---|
| items, stock_ledger, invoices + lines, customers, khata_entries, suppliers, purchase_orders + lines, supplier_invoices, supplier_payments, returns, locations (incl. tombstones), stock_transfers, daily_closings | **the part catalogue** (seed catalog + imported/scanned reference parts + the bundled offline catalogue DB) — reference-only on each device, never synced; shop settings, PINs/hashes, cart, sync watermarks, OCR key, staff PIN directory, original photo files (best-effort copies in Storage) |

`profiles` is not synced as data — it is the linking table the app reads once
per sync to find your shop. `settings` (remote) is only a connectivity probe;
real settings never leave the phone.

## Part catalog note (changed in v1.2.1)

The part catalogue is **device-local reference data and never syncs** — this
is deliberate: catalogue counts/search must never mix with your real stock.
The bundled offline catalogue DB, the seed catalog, and parts you
scan/import into the catalog all stay on the phone. When you tap
**Add to Inventory** on a catalogue part, Hashmi copies it into your
inventory (you confirm quantity and price) — only that inventory copy syncs.
`public.part_catalog` still exists in `schema.sql` for older installs; the
app no longer reads or writes it, and any queued catalogue rows from older
builds are purged automatically on upgrade.

## Scan flow (how a scanned part becomes synced stock)

1. **Scan** a barcode/QR/OEM in the Scanner (or type a code). The camera
   permission is requested only here, when you tap Scan.
2. **Offline Catalogue** lookup first — details (name, brand, category,
   fitment, OEM, part number, barcode, price/MRP, HSN, unit, years) come from
   the bundled on-device catalogue DB. No network is needed for this step.
3. **Review** — everything is prefilled into an editable form. SKU is never
   blank (part number, else generated from OEM/barcode/scanned code). The
   storage spot Warehouse › Rack › Shelf › Bin is **suggested** (the same
   part's existing spot, else your last used spot) and clearly labelled —
   edit it before saving. Fields the catalogue doesn't have stay honestly
   empty; nothing is invented.
4. **Save** creates the **inventory** row (+ opening stock) on this phone.
5. **Sync** — only that inventory copy syncs to Supabase (both phones).
   **The catalogue itself never syncs** — it is reference data on each device.

Barcode learning: every save teaches Hashmi that barcode → this part, so the
next scan of the same barcode resolves instantly from local data first. When
a catalogue part is also in your stock, your **inventory price overrides the
catalogue price** everywhere the part is shown ("YOUR PRICE").

## Catalogue DB upgrade (real file injected before APK build)

The source ZIP ships a tiny placeholder (`assets/catalogue.db.gz`, 609 B) so
the repo stays light. Before building the APK, replace it with the real
catalogue database (~11 MB, SHA-256
`f836d32a8c008ec5b1efea42490e50d55ea8ee38c1284fdf2dece0d694f435c7`).
This build uses its new columns: `parts.year_from/year_to` (the Year filter
reads them directly), `fuel` (fuel filter/search token — recorded on only
~3.6k rows, so fuel-less parts honestly don't match a fuel filter),
`hindi_alias` (Devanagari search), `verified_rank` (verified parts float up
among equals, but never above an exact OEM/part-number/barcode match), plus
indexes on year/fuel. Older/placeholder DBs without these columns still work —
every new column is optional.

## Permissions (complete list — nothing else is requested, ever)

| Permission | Why | Declared | Runtime flow | If denied |
|---|---|---|---|---|
| `CAMERA` | Scanner (barcode/QR), part photos, label/invoice photos | Yes (`app.json` + expo-camera plugin) | Requested per feature, only when you tap Scan / Take photo | Honest message + "open Settings → allow Camera" guidance; scanner keeps manual-code entry + gallery fallback |
| `READ_MEDIA_IMAGES` | Pick part/invoice photos from gallery | Yes (`app.json` + expo-image-picker) | Requested only when you tap Gallery | Honest message + Settings guidance; camera/manual paths unaffected |
| `INTERNET` | Supabase sync, optional cloud OCR/lookups | Yes | No prompt (normal permission) | n/a — features that need network say so and queue/fall back |
| **Microphone** | — voice was removed | **Absent** (`recordAudioAndroid: false` stops the camera plugin adding it) | never requested | — |
| **Location** | — not used anywhere | **Absent** (no location dependency) | never requested | — |
| **Notifications** | — reminders are in-app only (Returns due list + Khata WhatsApp button) | **Absent** (no notifications dependency) | never requested | — |
| **Legacy storage** (`READ/WRITE_EXTERNAL_STORAGE`) | — not needed | **Absent** | Backup/export/share/PDF use scoped app storage + share sheet | — |

## Troubleshooting: “Auth users = 0 / no requests in the logs”

If Supabase shows **zero** Auth users and zero API activity, sign-up never
reached the server. Checklist (in order):

1. **You created a local owner, not a Supabase account.** The app opens
   straight into a local Owner view (no launch PIN/account gate) and works
   fully offline — creating a PIN or using the app does **not** talk to
   Supabase. The cloud account is created only in
   **Settings → Backend → Create shop account** (or **Sign in** if the user
   already exists in Authentication → Users).
2. **Keys really saved?** Settings → Backend shows the config source
   ("configured via settings"). If it says "not configured", paste the
   Project URL (`https://<ref>.supabase.co`) and the **anon/publishable**
   key (never service_role), tap **Save backend keys**, then **Test
   connection** — it must say ✓ Connected before sign-up can work.
3. **Read the on-screen error.** Every backend failure now shows in the
   Backend card (and a toast). "Backend not connected" = step 2 failed.
4. **Phone online?** The sign-up needs internet once. Airplane mode →
   nothing leaves the phone (by design — local work keeps queueing).
5. **Confirm-email ON?** Then sign-up creates an *unconfirmed* user (visible
   in Authentication → Users) and the app tells you to check your inbox.
   Truly zero users means the request never went out — see 1–4.
