-- ════════════════════════════════════════════════════════════════════════════
-- HASHMI · Catalog migration (Addendum 5) — run ONCE in Supabase → SQL Editor
-- Creates public.part_catalog: the shared part-knowledge cache (product facts
-- fetched from links/lookups/bulk lists), SEPARATE from inventory `items`.
-- Idempotent: safe to re-run. Existing installs only need this file; fresh
-- installs get the same table from the updated schema.sql.
--
-- Conventions match schema.sql exactly (the app depends on them):
--   * shop_id = the OWNER's auth.users.id; RLS (shared-shop form below) lets
--     the owner and any profile-linked staff user of that shop read/write,
--     and nobody else. Re-run this file after updating the app.
--   * IDs are client-generated TEXT (phones create rows offline).
--   * created_at / updated_at / fetched_at are epoch MILLISECONDS (bigint).
--   * norm_* are the dedupe keys: UPPER(trimmed, spaces+hyphens stripped).
-- ════════════════════════════════════════════════════════════════════════════

create table if not exists public.part_catalog (
  id          text primary key,
  code        text default '',
  oem         text default '',
  sku         text default '',
  norm_code   text default '',
  norm_oem    text default '',
  norm_sku    text default '',
  name        text default '',
  brand       text default '',
  category    text default '',
  fitment     text default '',
  image_url   text default '',
  image_local text default '',
  price       numeric default 0,
  currency    text default '',
  description text default '',
  source      text default '',
  source_url  text default '',
  fetched_at  bigint default 0,
  updated_at  bigint default 0,
  shop_id     uuid not null default auth.uid(),
  created_at  bigint,
  created_by  text default '',
  deleted_at  bigint default 0
);

-- Existing installs from the first catalog version: deleted_at holds epoch ms.
alter table public.part_catalog alter column deleted_at type bigint;

create index if not exists idx_part_catalog_norm_code   on public.part_catalog (norm_code);
create index if not exists idx_part_catalog_norm_oem    on public.part_catalog (norm_oem);
create index if not exists idx_part_catalog_norm_sku    on public.part_catalog (norm_sku);
create index if not exists idx_part_catalog_updated_at  on public.part_catalog (updated_at);
create index if not exists idx_part_catalog_shop_id     on public.part_catalog (shop_id);

-- ── Row Level Security: same per-shop pattern as every other Hashmi table ──
alter table public.part_catalog enable row level security;
drop policy if exists part_catalog_select_own on public.part_catalog;
create policy part_catalog_select_own on public.part_catalog
  for select to authenticated using (shop_id = auth.uid() or shop_id in (select shop_id from public.profiles where id = auth.uid()));
drop policy if exists part_catalog_insert_own on public.part_catalog;
create policy part_catalog_insert_own on public.part_catalog
  for insert to authenticated with check (shop_id = auth.uid() or shop_id in (select shop_id from public.profiles where id = auth.uid()));
drop policy if exists part_catalog_update_own on public.part_catalog;
create policy part_catalog_update_own on public.part_catalog
  for update to authenticated using (shop_id = auth.uid() or shop_id in (select shop_id from public.profiles where id = auth.uid())) with check (shop_id = auth.uid() or shop_id in (select shop_id from public.profiles where id = auth.uid()));
drop policy if exists part_catalog_delete_own on public.part_catalog;
create policy part_catalog_delete_own on public.part_catalog
  for delete to authenticated using (shop_id = auth.uid() or shop_id in (select shop_id from public.profiles where id = auth.uid()));
