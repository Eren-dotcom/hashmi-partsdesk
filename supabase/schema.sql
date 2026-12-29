-- ════════════════════════════════════════════════════════════════════════════
-- HASHMI · Supabase schema (run once in Supabase → SQL Editor)
-- Mirrors the phone's SQLite tables column-for-column so the offline-first
-- sync engine can upsert/pull rows 1:1.
--
-- Conventions that the app depends on (do not rename):
--   * Every business row carries shop_id = the OWNER's auth.users.id (uuid).
--     Row Level Security below makes each shop see only its own rows. A staff
--     user's profiles row maps their login to the owner's shop_id, and the
--     policies let any shop member (owner or linked staff) read/write those
--     rows — outsiders (other shops, anon) get nothing.
--   * IDs are client-generated TEXT (the phone creates them offline).
--   * created_at / updated_at are epoch MILLISECONDS (bigint), same as local.
--   * items.qty exists for shape compatibility but the app NEVER trusts it
--     from the server: quantity is always re-derived from stock_ledger rows.
-- ════════════════════════════════════════════════════════════════════════════

-- NOTE: the phone's real settings stay ON-DEVICE (local SQLite). This remote
-- table is only a connectivity probe for the app's "Test connection" button.
create table if not exists public.settings (
  shop_id    uuid not null default auth.uid(),
  key        text not null,
  value      text not null default '',
  updated_at bigint not null default 0,
  primary key (shop_id, key)
);

create table if not exists public.items (
  id              text primary key,
  name            text, sku text, oem text, barcode text, brand text, category text,
  car_fitment     text,
  purchase_price  numeric default 0, selling_price numeric default 0,
  gst_rate        numeric default 18, hsn text, warranty_months int default 0,
  warehouse       text, rack text, shelf text, bin text,
  qty             int default 0,
  min_stock_level int default 5,
  photo_uri       text, supplier_id text, notes text,
  sub_category    text default '', unit text default 'pcs', mrp numeric default 0,
  make            text default '', model text default '', year text default '', variant_engine text default '',
  shop_id         uuid not null default auth.uid(),
  created_at      bigint, updated_at bigint, deleted_at bigint default 0
);

create table if not exists public.stock_ledger (
  id         text primary key,
  item_id    text, delta int, qty_after int, reason text,
  ref_type   text, ref_id text, note text, created_by text,
  shop_id    uuid not null default auth.uid(),
  created_at bigint
);

create table if not exists public.customers (
  id           text primary key,
  name         text, phone text, address text, type text, gstin text,
  opening_due  numeric default 0, due_balance numeric default 0,
  shop_id      uuid not null default auth.uid(),
  created_at   bigint, updated_at bigint, deleted_at bigint default 0
);

create table if not exists public.khata_entries (
  id          text primary key,
  customer_id text, invoice_id text, type text, amount numeric,
  mode        text, note text, created_by text,
  shop_id     uuid not null default auth.uid(),
  created_at  bigint
);

create table if not exists public.invoices (
  id             text primary key,
  invoice_no     text, customer_id text, customer_name text, customer_phone text, customer_gstin text,
  subtotal       numeric, discount numeric, taxable numeric,
  cgst           numeric, sgst numeric, igst numeric, gst_total numeric,
  total          numeric, paid_amount numeric, paid_at_sale numeric,
  payment_mode   text, status text, intra_state int default 1,
  photo_uri      text, notes text, created_by text,
  shop_id        uuid not null default auth.uid(),
  created_at     bigint, updated_at bigint
);

create table if not exists public.invoice_lines (
  id             text primary key,
  invoice_id     text, item_id text, name text, sku text, qty int,
  price          numeric, purchase_price numeric, gst_rate numeric,
  discount_share numeric, taxable numeric,
  cgst           numeric, sgst numeric, igst numeric, amount numeric,
  shop_id        uuid not null default auth.uid(),
  created_at     bigint
);

create table if not exists public.suppliers (
  id         text primary key,
  name       text, phone text, email text, address text, gstin text,
  shop_id    uuid not null default auth.uid(),
  created_at bigint, updated_at bigint, deleted_at bigint default 0
);

create table if not exists public.purchase_orders (
  id            text primary key,
  po_no         text, supplier_id text, supplier_name text, status text,
  total         numeric, notes text,
  shop_id       uuid not null default auth.uid(),
  created_at    bigint, updated_at bigint
);

create table if not exists public.po_lines (
  id             text primary key,
  po_id          text, item_id text, name text, sku text,
  qty_ordered    int, qty_received int default 0,
  purchase_price numeric, selling_price numeric, gst_rate numeric,
  shop_id        uuid not null default auth.uid(),
  created_at     bigint, updated_at bigint
);

create table if not exists public.supplier_invoices (
  id            text primary key,
  supplier_id   text, supplier_name text, invoice_no text,
  photo_uri     text, total numeric, notes text,
  shop_id       uuid not null default auth.uid(),
  created_at    bigint
);

create table if not exists public.supplier_payments (
  id            text primary key,
  supplier_id   text, amount numeric default 0, mode text, note text,
  created_by    text,
  shop_id       uuid not null default auth.uid(),
  created_at    bigint
);

-- Idempotent upgrades for shops that ran an earlier schema version.
alter table public.items add column if not exists sub_category text default '';
alter table public.items add column if not exists unit text default 'pcs';
alter table public.items add column if not exists mrp numeric default 0;
alter table public.items add column if not exists make text default '';
alter table public.items add column if not exists model text default '';
alter table public.items add column if not exists year text default '';
alter table public.items add column if not exists variant_engine text default '';
alter table public.invoices add column if not exists customer_gstin text;

create table if not exists public.returns (
  id                  text primary key,
  invoice_id          text, item_id text, item_name text, sku text,
  customer_id         text, customer_name text, qty int, type text, reason text,
  refund_amount       numeric, purchase_price numeric, restocked int default 0,
  replacement_item_id text, warranty_expiry bigint default 0, created_by text,
  shop_id             uuid not null default auth.uid(),
  created_at          bigint
);

create table if not exists public.locations (
  id         text primary key,
  type       text, name text, path text,
  shop_id    uuid not null default auth.uid(),
  created_at bigint, updated_at bigint default 0, deleted_at bigint default 0
);

create table if not exists public.stock_transfers (
  id        text primary key,
  item_id   text, item_name text, qty int, from_path text, to_path text, note text,
  shop_id   uuid not null default auth.uid(),
  created_at bigint
);

create table if not exists public.daily_closings (
  id             text primary key,
  closing_date   text, sales_total numeric, collected numeric,
  invoices_count int, returns_total numeric, pending_udhaar numeric,
  created_by     text,
  shop_id        uuid not null default auth.uid(),
  created_at     bigint
);

-- Staff directory: one row per Supabase Auth user; shop_id = owner's uuid.
-- The app reads ONLY its own row (id = auth.uid()) to resolve which shop
-- partition to sync to; the owner needs a row too (role 'owner').
-- The app AUTO-CREATES the owner's row at first sign-in (id = shop_id =
-- auth.uid()); profiles_insert_owner below allows exactly that insert.
-- Existing installs with RLS off on profiles: run profiles-rls-fix.sql.
create table if not exists public.profiles (
  id           uuid primary key references auth.users (id) on delete cascade,
  shop_id      uuid not null,
  role         text not null default 'staff',   -- 'owner' | 'staff'
  display_name text,
  created_at   bigint
);

-- Part catalog (Addendum 5): shared knowledge cache, separate from items.
-- See catalog-migration.sql for the standalone version for existing installs.
-- LEGACY (v1.2.1): the app no longer syncs this table — catalogue reference
-- data is device-local only. Kept so older projects upgrade without errors.
create table if not exists public.part_catalog (
  id          text primary key,
  code        text default '', oem text default '', sku text default '',
  norm_code   text default '', norm_oem text default '', norm_sku text default '',
  name        text default '', brand text default '', category text default '',
  fitment     text default '', image_url text default '', image_local text default '',
  price       numeric default 0, currency text default '', description text default '',
  source      text default '', source_url text default '',
  fetched_at  bigint default 0, updated_at bigint default 0,
  shop_id     uuid not null default auth.uid(),
  created_at  bigint, created_by text default '', deleted_at bigint default 0
);
create index if not exists idx_part_catalog_norm_code   on public.part_catalog (norm_code);
create index if not exists idx_part_catalog_norm_oem    on public.part_catalog (norm_oem);
create index if not exists idx_part_catalog_norm_sku    on public.part_catalog (norm_sku);
create index if not exists idx_part_catalog_updated_at  on public.part_catalog (updated_at);
create index if not exists idx_part_catalog_shop_id     on public.part_catalog (shop_id);

-- Audit upgrades for installs that ran an older schema (idempotent, no data loss):
-- deleted_at carries epoch MILLISECONDS, which overflow Postgres int4.
alter table public.items         alter column deleted_at type bigint;
alter table public.customers     alter column deleted_at type bigint;
alter table public.suppliers     alter column deleted_at type bigint;
alter table public.part_catalog  alter column deleted_at type bigint;
-- Locations gained soft-delete tombstones + an updated_at pull watermark.
alter table public.locations add column if not exists updated_at bigint default 0;
alter table public.locations add column if not exists deleted_at bigint default 0;
update public.locations set updated_at = created_at
  where (updated_at is null or updated_at = 0) and created_at is not null;
create index if not exists idx_locations_shop_updated on public.locations (shop_id, updated_at);

-- Indexes for the sync pull query (shop + updated_at watermark).
do $$
declare
  t text;
  ts text;
  tables constant text[] := array[
    'items','stock_ledger','customers','khata_entries','invoices','invoice_lines',
    'suppliers','purchase_orders','po_lines','supplier_invoices','supplier_payments','returns',
    'locations','stock_transfers','daily_closings','part_catalog'
  ];
begin
  foreach t in array tables loop
    if t in ('stock_ledger','khata_entries','invoice_lines','supplier_invoices','supplier_payments','returns','stock_transfers','daily_closings') then
      ts := 'created_at';
    else
      ts := 'updated_at';
    end if;
    execute format('create index if not exists %I_shop_ts_idx on public.%I (shop_id, %I)', t, t, ts);
  end loop;
end $$;


-- ── Row Level Security: a shop only ever touches its own rows ─────────────────
do $$
declare
  t text;
  tables constant text[] := array[
    'settings','items','stock_ledger','customers','khata_entries','invoices',
    'invoice_lines','suppliers','purchase_orders','po_lines','supplier_invoices','supplier_payments',
    'returns','locations','stock_transfers','daily_closings','part_catalog'
  ];
begin
  foreach t in array tables loop
    execute format('alter table public.%I enable row level security', t);
    execute format($q$drop policy if exists %I on public.%I$q$, t || '_select_own', t);
    execute format($q$create policy %I on public.%I for select to authenticated using (shop_id = auth.uid() or shop_id in (select shop_id from public.profiles where id = auth.uid()))$q$, t || '_select_own', t);
    execute format($q$drop policy if exists %I on public.%I$q$, t || '_insert_own', t);
    execute format($q$create policy %I on public.%I for insert to authenticated with check (shop_id = auth.uid() or shop_id in (select shop_id from public.profiles where id = auth.uid()))$q$, t || '_insert_own', t);
    execute format($q$drop policy if exists %I on public.%I$q$, t || '_update_own', t);
    execute format($q$create policy %I on public.%I for update to authenticated using (shop_id = auth.uid() or shop_id in (select shop_id from public.profiles where id = auth.uid())) with check (shop_id = auth.uid() or shop_id in (select shop_id from public.profiles where id = auth.uid()))$q$, t || '_update_own', t);
    execute format($q$drop policy if exists %I on public.%I$q$, t || '_delete_own', t);
    execute format($q$create policy %I on public.%I for delete to authenticated using (shop_id = auth.uid() or shop_id in (select shop_id from public.profiles where id = auth.uid()))$q$, t || '_delete_own', t);
  end loop;
end $$;

alter table public.profiles enable row level security;
drop policy if exists profiles_select_own on public.profiles;
create policy profiles_select_own on public.profiles
  for select to authenticated using (id = auth.uid() or shop_id = auth.uid());
drop policy if exists profiles_insert_owner on public.profiles;
create policy profiles_insert_owner on public.profiles
  for insert to authenticated with check (shop_id = auth.uid());
drop policy if exists profiles_update_own on public.profiles;
create policy profiles_update_own on public.profiles
  for update to authenticated using (shop_id = auth.uid()) with check (shop_id = auth.uid());

-- ── Storage buckets for part photos + invoice photos ──────────────────────────
insert into storage.buckets (id, name, public)
values ('part-photos', 'part-photos', false), ('invoice-photos', 'invoice-photos', false)
on conflict (id) do nothing;

-- A2 (v1.2.1 audit fix): photos upload under the SHOP folder (${shop_id}/…)
-- because they are shared shop data. Access = legacy own-uid folder (kept so
-- pre-fix objects stay reachable by their uploader) OR any folder named by
-- the caller's own shop_id (owner + linked staff). Migration note: photos
-- uploaded before this fix sit in the OWNER's uid folder (= shop_id), so the
-- shop clause already lets shop staff read them; folders named by a STAFF
-- uid (staff uploads before this fix) remain visible only to that staff
-- user until re-uploaded.
drop policy if exists part_photos_select on storage.objects;
create policy part_photos_select on storage.objects for select to authenticated
  using (bucket_id = 'part-photos' and ((storage.foldername(name))[1] = auth.uid()::text or exists (select 1 from public.profiles p where p.id = auth.uid() and p.shop_id::text = (storage.foldername(name))[1])));
drop policy if exists part_photos_insert on storage.objects;
create policy part_photos_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'part-photos' and ((storage.foldername(name))[1] = auth.uid()::text or exists (select 1 from public.profiles p where p.id = auth.uid() and p.shop_id::text = (storage.foldername(name))[1])));
drop policy if exists part_photos_update on storage.objects;
create policy part_photos_update on storage.objects for update to authenticated
  using (bucket_id = 'part-photos' and ((storage.foldername(name))[1] = auth.uid()::text or exists (select 1 from public.profiles p where p.id = auth.uid() and p.shop_id::text = (storage.foldername(name))[1])))
  with check (bucket_id = 'part-photos' and ((storage.foldername(name))[1] = auth.uid()::text or exists (select 1 from public.profiles p where p.id = auth.uid() and p.shop_id::text = (storage.foldername(name))[1])));
drop policy if exists part_photos_delete on storage.objects;
create policy part_photos_delete on storage.objects for delete to authenticated
  using (bucket_id = 'part-photos' and ((storage.foldername(name))[1] = auth.uid()::text or exists (select 1 from public.profiles p where p.id = auth.uid() and p.shop_id::text = (storage.foldername(name))[1])));

drop policy if exists invoice_photos_select on storage.objects;
create policy invoice_photos_select on storage.objects for select to authenticated
  using (bucket_id = 'invoice-photos' and ((storage.foldername(name))[1] = auth.uid()::text
    or exists (select 1 from public.profiles p where p.id = auth.uid() and p.shop_id::text = (storage.foldername(name))[1])));
drop policy if exists invoice_photos_insert on storage.objects;
create policy invoice_photos_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'invoice-photos' and ((storage.foldername(name))[1] = auth.uid()::text
    or exists (select 1 from public.profiles p where p.id = auth.uid() and p.shop_id::text = (storage.foldername(name))[1])));
drop policy if exists invoice_photos_update on storage.objects;
create policy invoice_photos_update on storage.objects for update to authenticated
  using (bucket_id = 'invoice-photos' and ((storage.foldername(name))[1] = auth.uid()::text
    or exists (select 1 from public.profiles p where p.id = auth.uid() and p.shop_id::text = (storage.foldername(name))[1])))
  with check (bucket_id = 'invoice-photos' and ((storage.foldername(name))[1] = auth.uid()::text
    or exists (select 1 from public.profiles p where p.id = auth.uid() and p.shop_id::text = (storage.foldername(name))[1])));
drop policy if exists invoice_photos_delete on storage.objects;
create policy invoice_photos_delete on storage.objects for delete to authenticated
  using (bucket_id = 'invoice-photos' and ((storage.foldername(name))[1] = auth.uid()::text
    or exists (select 1 from public.profiles p where p.id = auth.uid() and p.shop_id::text = (storage.foldername(name))[1])));
