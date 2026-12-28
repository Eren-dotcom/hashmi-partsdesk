# Hashmi — Supabase backend setup (10 minutes, free tier)

The app is **offline-first**: SQLite on the phone is the source of truth and the
app is fully functional with no backend at all. Supabase adds multi-phone sync,
cloud backup/restore and photo storage. Until you finish these steps the app
honestly shows **“Backend not connected”** and keeps everything local — it never
pretends to sync.

## 1. Create the project

1. Sign up at <https://supabase.com> → **New project** (free tier is fine).
2. Wait for provisioning, then open **SQL Editor**.

## 2. Create tables + RLS + storage buckets

1. Open `supabase/schema.sql` from this repo, copy the whole file.
2. Paste it into the Supabase **SQL Editor** and click **Run**.
   It creates all tables (`items`, `stock_ledger`, `invoices`, `khata_entries`,
   `customers`, `suppliers`, `purchase_orders`, `po_lines`, `returns`,
   `locations`, `stock_transfers`, `supplier_invoices`, `daily_closings`,
   `settings`, `profiles`), enables Row Level Security with per-shop policies
   (`shop_id = auth.uid()`), and creates the `part-photos` + `invoice-photos`
   storage buckets with owner-folder policies.

## 3. Create the owner login

1. Go to **Authentication → Users → Add user**: your shop email + a strong
   password (this is the account you sign in with inside Hashmi → Settings).
2. Link the profile row (run in SQL Editor, replacing the email):

```sql
insert into public.profiles (id, shop_id, role, display_name, created_at)
select id, id, 'owner', 'Shop Owner', (extract(epoch from now()) * 1000)::bigint
from auth.users where email = 'you@yourshop.in';
```

   The owner's `shop_id` **is** their own user id — the app fills this in
   automatically on every push, so your rows land in your shop partition.

## 4. (Optional) Staff phones / accounts

Staff who should sync to the same shop need their own Supabase Auth user, with
a profile row pointing at the **owner's** shop id:

1. **Authentication → Users → Add user** per staff member.
2. Run in SQL Editor (replace both emails):

```sql
insert into public.profiles (id, shop_id, role, display_name, created_at)
select u.id, o.id, 'staff', 'Staff Name', (extract(epoch from now()) * 1000)::bigint
from auth.users u, auth.users o
where u.email = 'staff@yourshop.in' and o.email = 'you@yourshop.in';
```

   Notes for the sync rules the app enforces:
   - Every quantity change travels as a **`stock_ledger`** row. The server
     copy of `items.qty` is *never* trusted on pull — quantities are recomputed
     from the ledger sum. Two phones selling offline can therefore never
     silently overwrite each other's stock counts; ledger deltas merge and the
     oversell guard re-checks against the merged quantity.
   - All other records are **last-write-wins** by `updated_at` (epoch ms).
   - The phone keeps an **outbox** of unsynced changes. Conflicts surface as
     honest sync errors in Settings with the pending count — nothing is ever
     marked “synced” without a server acknowledgement.
   - Auth sessions persist in the phone's SecureStore.

## 5. Connect the app

In Hashmi → **Settings → Backend · Supabase**:

1. Paste **Project URL** (`https://<ref>.supabase.co`, from Project Settings → API)
   and the **anon public key**.
2. Tap **Test connection** — it runs a real query and tells you the truth.
3. Sign in with the owner (or staff) email + password from step 3/4.
4. Tap **Sync Now**. The badge flips to **✓ SYNCED** only after the server
   confirms. **Full cloud backup** re-queues every table; **Restore / pull
   from cloud** resets the pull watermark and downloads newer cloud records.

Alternative config (useful for EAS builds): set environment secrets
`EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_ANON_KEY`. The app reads
Settings values first, then env, then the `TODO-FILL-…` placeholders shipped in
`app.json` (which it treats as “not configured”).

## 6. Free-tier notes

- Tables + RLS above fit comfortably in the free tier for a single shop.
- Storage buckets are private; photos upload under `<shop-owner-uuid>/…`
  folders during sync (best-effort: rows sync even if a photo upload fails,
  and the local photo always stays on the phone).
- If the free project pauses after inactivity, the app shows the honest sync
  error with your pending count intact — resume the project in the dashboard
  and tap Sync Now again. Local data is never at risk.

## What syncs, what doesn't

| Synced | Stays on device only |
|---|---|
| items, stock_ledger, invoices + lines, customers, khata_entries, suppliers, purchase_orders + lines, supplier_invoices, returns, locations, stock_transfers, daily_closings, part_catalog (Addendum 5) | shop settings, PINs/hashes, cart, sync watermarks, OCR key, photo files (uploaded copies live in Storage; originals stay local) |


## Addendum 5 — part catalog sync (one-time setup)

The app now has a shared **part catalog** (`public.part_catalog`): product facts
fetched from links/lookups/bulk lists, kept on each phone and synced like other
tables (push via outbox, pull by `updated_at` watermark, last-write-wins,
deduped by normalized code/OEM/SKU).

**Existing installs:** run `supabase/catalog-migration.sql` once in
Supabase → SQL Editor (idempotent — creates the table, indexes on
`norm_code`/`norm_oem`/`norm_sku`, and the same per-shop RLS policies as the
other tables). **Fresh installs:** the updated `supabase/schema.sql` already
includes the table and its policies.

Nothing else changes: no new Auth setup, no storage buckets. Catalog images are
URLs (plus an optional on-device downloaded copy) — they are NOT uploaded to
Storage. If Supabase is not configured, the catalog is simply local-only; the
Settings → PART CATALOG section shows the status, and the sync can be paused
per-device with its toggle.
