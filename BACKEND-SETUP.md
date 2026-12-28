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
  **Create shop account**. You're signed in immediately (confirmation OFF).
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

Owner row (makes the owner the shop):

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
  restarts), flush in order when you're back online. Retries back off
  automatically; if a sync keeps failing, tapping **Sync Now** forces a
  retry. Failed rows are never silently dropped.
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
| “Sync paused after repeated failures” | Auto-retry backed off after 4 failures. Fix the cause above, then tap **Sync Now** to force. |
| Project paused errors | Free-tier pause. Resume the project in the dashboard, Sync Now. |

## What syncs, what doesn't

| Synced (both phones, via outbox) | Stays on device only |
|---|---|
| items, stock_ledger, invoices + lines, customers, khata_entries, suppliers, purchase_orders + lines, supplier_invoices, supplier_payments, returns, locations (incl. tombstones), stock_transfers, daily_closings, part_catalog | shop settings, PINs/hashes, cart, sync watermarks, OCR key, staff PIN directory, original photo files (best-effort copies in Storage) |

`profiles` is not synced as data — it is the linking table the app reads once
per sync to find your shop. `settings` (remote) is only a connectivity probe;
real settings never leave the phone.

## Part catalog note

The shared **part catalog** (`public.part_catalog`) is included in
`supabase/schema.sql` for fresh installs; existing installs can run
`supabase/catalog-migration.sql` instead (same table, indexes on
`norm_code`/`norm_oem`/`norm_sku`, same shared-shop RLS). Catalog images are
URLs — they are not uploaded to Storage — and the catalog sync can be paused
per-device from Settings → PART CATALOG. If Supabase is unconfigured, the
catalog is simply local-only on each phone.
