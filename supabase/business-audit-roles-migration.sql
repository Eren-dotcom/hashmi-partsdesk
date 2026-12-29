-- ════════════════════════════════════════════════════════════════════════════
-- HASHMI · business flows + roles + audit trail  (v1.2.1 — run AFTER schema.sql)
-- Supabase → SQL Editor. Safe to re-run (IF NOT EXISTS / DROP POLICY IF EXISTS).
--
-- Adds, mirroring the phone's SQLite tables column-for-column:
--   quotations, warranty_records, warranty_events, vehicle_records, expenses,
--   audit_log (hash-chained), sync_conflicts
-- plus the daily_closings reconciliation columns and a SERVER-SIDE role matrix
-- (public.role_can) that must agree with src/roles.ts — pg-verify asserts it.
-- ════════════════════════════════════════════════════════════════════════════

-- ── Quotations ──────────────────────────────────────────────────────────────
create table if not exists public.quotations (
  id                    text primary key,
  quote_no              text default '',
  customer_id           text default '', customer_name text default '', customer_phone text default '',
  vehicle_id            text default '', vehicle_label text default '',
  lines_json            text default '[]',
  bill_discount         numeric default 0, sub_total numeric default 0, tax_total numeric default 0,
  round_off             numeric default 0, total numeric default 0,
  gst_enabled           boolean default false, intra_state boolean default true,
  validity_days         integer default 7,
  valid_until           bigint default 0,
  status                text default 'open',      -- open | converted | expired | cancelled
  converted_invoice_id  text default '',
  note                  text default '', created_by text default '',
  shop_id               uuid not null, created_at bigint default 0, updated_at bigint default 0,
  deleted_at            bigint default 0
);

-- ── Warranty (terms + claims + expiry, linked to bill / part / vehicle) ──────
create table if not exists public.warranty_records (
  id                   text primary key,
  invoice_id           text default '', invoice_line_id text default '',
  item_id              text default '', item_name text default '', sku text default '',
  customer_id          text default '', customer_name text default '', vehicle_id text default '',
  months               integer default 0, terms text default '',
  issued_at            bigint default 0, expires_at bigint default 0,
  status               text default 'active',     -- active | claimed | replaced | expired | void
  claim_status         text default '',           -- '' | pending | approved | rejected | completed
  replacement_item_id  text default '', claimed_count integer default 0,
  note                 text default '', created_by text default '',
  shop_id              uuid not null, created_at bigint default 0, updated_at bigint default 0,
  deleted_at           bigint default 0
);

create table if not exists public.warranty_events (
  id          text primary key,
  warranty_id text not null,
  status      text default '', from_status text default '', reason text default '',
  actor       text default '', shop_id uuid not null, created_at bigint default 0
);
create index if not exists idx_warranty_events_w on public.warranty_events(warranty_id, created_at);

-- ── Vehicle records (garage vehicles linked to a customer) ──────────────────
create table if not exists public.vehicle_records (
  id            text primary key,
  reg_no        text default '', make text default '', model text default '',
  year          text default '', fuel text default '', variant text default '',
  customer_id   text default '', customer_name text default '',
  source        text default '', notes text default '',
  shop_id       uuid not null, created_at bigint default 0, updated_at bigint default 0,
  deleted_at    bigint default 0
);
create index if not exists idx_vehicle_customer on public.vehicle_records(customer_id);

-- ── Expenses (day-end cash out) ─────────────────────────────────────────────
create table if not exists public.expenses (
  id         text primary key,
  day        text not null,                  -- YYYY-MM-DD (local shop day)
  category   text default 'Other',
  amount     numeric default 0,
  mode       text default 'Cash',
  note       text default '', created_by text default '',
  shop_id    uuid not null, created_at bigint default 0
);

-- ── Audit trail (append-only, hash-chained) ────────────────────────────────
create table if not exists public.audit_log (
  seq         integer not null,
  id          text primary key,
  action      text not null,
  entity      text default '', entity_id text default '',
  actor       text default '', at bigint not null,
  before_json text, after_json text, note text default '',
  prev_hash   text default '', hash text default '',
  shop_id     uuid not null, created_at bigint default 0
);
create index if not exists idx_audit_shop_seq on public.audit_log(shop_id, seq);

-- ── Sync conflicts (loser payloads, visibly resolvable) ────────────────────
create table if not exists public.sync_conflicts (
  id                 text primary key,
  table_name         text not null, row_id text default '',
  outcome            text default '', rule text default '',
  loser_json         text, fields_from_remote text default '[]',
  resolved           boolean default false, resolution text default '', actor text default '',
  shop_id            uuid not null, created_at bigint default 0, resolved_at bigint default 0
);

-- ── daily_closings gains reconciliation / lock columns (existing installs) ──
alter table public.daily_closings add column if not exists opening_float   numeric default 0;
alter table public.daily_closings add column if not exists counted_cash    numeric default 0;
alter table public.daily_closings add column if not exists cash_difference numeric default 0;
alter table public.daily_closings add column if not exists expenses_total  numeric default 0;
alter table public.daily_closings add column if not exists refunds_total   numeric default 0;
alter table public.daily_closings add column if not exists by_mode_json    text default '';
alter table public.daily_closings add column if not exists locked_at       bigint default 0;
alter table public.daily_closings add column if not exists locked_by       text default '';
alter table public.daily_closings add column if not exists reopened_count  integer default 0;
alter table public.daily_closings add column if not exists close_note      text default '';

-- ── Table privileges ───────────────────────────────────────────────────────
-- schema.sql's grants were issued before these tables existed, and a live
-- project does not re-grant automatically — so they are granted here, least
-- privilege first: audit_log gets INSERT+SELECT only (history is immutable in
-- BOTH layers: no grant and no policy for update/delete).
grant select, insert, update, delete on public.quotations, public.warranty_records,
  public.warranty_events, public.vehicle_records, public.expenses,
  public.sync_conflicts to authenticated;
grant select, insert on public.audit_log to authenticated;

-- ════════════════════════════════════════════════════════════════════════════
-- ROLE MATRIX — mirrors src/roles.ts exactly (pg-verify compares both).
--   owner   : everything
--   manager : operations; no staff/role/settings/void/delete
--   staff   : billing + quotations only
-- ════════════════════════════════════════════════════════════════════════════
create or replace function public.role_can(p_role text, p_action text)
returns boolean
language sql immutable
as $$
  select case coalesce(lower(p_role), 'staff')
    when 'owner' then true
    when 'manager' then p_action in (
      'bill.create','bill.discount','quote.manage','stock.adjust','supplier.manage',
      'closing.lock','audit.view','warranty.manage')
    when 'staff' then p_action in ('bill.create','quote.manage')
    else false
  end
$$;

-- The caller's role inside their shop ('' when not a member).
-- security definer: role resolution must not recurse through the profiles RLS
-- policies, and it must read the caller's own row only (id = auth.uid()).
create or replace function public.shop_role(p_shop uuid)
returns text
language sql stable security definer set search_path = public
as $$
  select case
    when p_shop = auth.uid() then 'owner'
    else coalesce((select role from public.profiles where id = auth.uid() and shop_id = p_shop), '')
  end
$$;

create or replace function public.can_do(p_action text)
returns boolean
language sql stable security definer set search_path = public
as $$
  select public.role_can(
    coalesce((select case when shop_id = id then 'owner' else role end
              from public.profiles where id = auth.uid()), 'staff'),
    p_action)
$$;

grant execute on function public.role_can(text, text) to authenticated;
grant execute on function public.can_do(text) to authenticated;
grant execute on function public.shop_role(uuid) to authenticated;

-- ════════════════════════════════════════════════════════════════════════════
-- RLS for the new tables.
--   * read/write: any member of the shop (same predicate as schema.sql)
--   * audit_log:  APPEND ONLY — no update/delete policy at all, and inserts
--                 need the 'audit' capability (owner/manager) plus a matching
--                 shop partition. A tampering client cannot rewrite history.
--   * sync_conflicts: insert by any member (the resolving device), update only
--                 by owner/manager.
-- ════════════════════════════════════════════════════════════════════════════
do $$
declare
  t text;
  tables constant text[] := array[
    'quotations','warranty_records','warranty_events','vehicle_records','expenses'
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

alter table public.audit_log enable row level security;
drop policy if exists audit_log_select_own on public.audit_log;
create policy audit_log_select_own on public.audit_log
  for select to authenticated using (shop_id = auth.uid() or shop_id in (select shop_id from public.profiles where id = auth.uid()));
drop policy if exists audit_log_insert_own on public.audit_log;
create policy audit_log_insert_own on public.audit_log
  for insert to authenticated with check (
    (shop_id = auth.uid() or shop_id in (select shop_id from public.profiles where id = auth.uid()))
    and public.can_do('audit.view')
  );
-- Deliberately NO update/delete policies on audit_log: history is immutable.

alter table public.sync_conflicts enable row level security;
drop policy if exists sync_conflicts_select_own on public.sync_conflicts;
create policy sync_conflicts_select_own on public.sync_conflicts
  for select to authenticated using (shop_id = auth.uid() or shop_id in (select shop_id from public.profiles where id = auth.uid()));
drop policy if exists sync_conflicts_insert_own on public.sync_conflicts;
create policy sync_conflicts_insert_own on public.sync_conflicts
  for insert to authenticated with check (shop_id = auth.uid() or shop_id in (select shop_id from public.profiles where id = auth.uid()));
drop policy if exists sync_conflicts_update_own on public.sync_conflicts;
create policy sync_conflicts_update_own on public.sync_conflicts
  for update to authenticated using (
    (shop_id = auth.uid() or shop_id in (select shop_id from public.profiles where id = auth.uid()))
    and public.can_do('audit.view')
  ) with check (
    (shop_id = auth.uid() or shop_id in (select shop_id from public.profiles where id = auth.uid()))
    and public.can_do('audit.view')
  );

-- ── Role checks for role changes (so a staff token cannot promote itself) ───
create or replace function public.enforce_role_change()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.role is distinct from old.role and not public.can_do('role.change') then
    raise exception 'Only the owner can change roles';
  end if;
  return new;
end $$;

drop trigger if exists profiles_role_guard on public.profiles;
create trigger profiles_role_guard
  before update on public.profiles
  for each row execute function public.enforce_role_change();

-- ── Concurrency guard for the day-end close (one closing per day per shop) ──
-- If a live project already holds duplicate (shop_id, closing_date) rows this
-- index cannot be built. The DO block catches that, keeps the app working and
-- prints what to clean up — it never deletes business rows by itself.
do $$
begin
  create unique index if not exists uq_closing_day
    on public.daily_closings (shop_id, closing_date);
exception when unique_violation or others then
  raise notice 'uq_closing_day not created: duplicate daily_closings rows exist for (shop_id, closing_date). Remove duplicates, then re-run this file.';
end $$;

-- ── What the app still needs from a live project (documented, not assumed) ──
-- 1. Run schema.sql, then this file, in the SQL Editor of the live project.
-- 2. Owner profile row with role 'owner' (the app creates it at first sign-in).
-- 3. Optionally seed staff: insert into profiles(id, shop_id, role) values
--    ('<staff-auth-uid>', '<owner-uid>', 'manager').
-- 4. Nothing here changes existing rows; re-running is a no-op.
