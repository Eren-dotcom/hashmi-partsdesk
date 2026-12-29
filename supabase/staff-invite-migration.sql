-- ════════════════════════════════════════════════════════════════════════════
-- Hashmi v1.2.5 — simple staff linking (invite codes)
-- Run AFTER schema.sql (and after business-audit-roles-migration.sql if used).
-- Safe to re-run: everything is `if not exists` / `create or replace`.
--
-- What it gives the app:
--   * the OWNER creates a short code in the app (Settings → Set up cloud
--     backup → step 3) and shares it on WhatsApp;
--   * the STAFF member signs in on their phone, taps “Join a shop”, confirms the
--     SHOP NAME, and pastes the code — no SQL, no dashboard, no copy-pasting
--     UUIDs;
--   * the code is matched on the server, so a phone never needs another shop's
--     id, and a bad/revoked code cannot link anyone;
--   * the owner can list and remove linked staff from the app;
--   * an existing OWNER account can never be converted into somebody else's
--     staff, and a staff member can never create invites or remove people.
--
-- Row Level Security stays ON everywhere; the only privileged operations are
-- two SECURITY DEFINER functions with an explicit search_path and EXECUTE
-- granted to `authenticated` only.
-- ════════════════════════════════════════════════════════════════════════════

create table if not exists public.shop_invites (
  code       text primary key,
  shop_id    uuid not null,
  shop_name  text not null default '',
  role       text not null default 'staff' check (role in ('staff', 'manager')),
  created_at bigint not null default 0,
  created_by uuid,
  revoked    boolean not null default false
);

create index if not exists idx_shop_invites_shop on public.shop_invites (shop_id);

alter table public.shop_invites enable row level security;

-- Only the shop itself (shop_id = the owner's auth uid) may see/manage codes.
drop policy if exists shop_invites_owner_all on public.shop_invites;
create policy shop_invites_owner_all on public.shop_invites
  for all to authenticated
  using (shop_id = auth.uid())
  with check (shop_id = auth.uid());

grant select, insert, update, delete on public.shop_invites to authenticated;

-- ── Look up a code (used by the "confirm before joining" dialog) ─────────────
-- Returns ONLY the shop name + role so the joining phone can show
-- “Join <shop name>?” without learning or needing the shop id.
create or replace function public.lookup_shop_invite(p_code text)
returns table (shop_name text, role text)
language sql
stable
security definer
set search_path = public
as $$
  select i.shop_name, i.role
  from public.shop_invites i
  where upper(i.code) = upper(coalesce(p_code, '')) and i.revoked = false
  limit 1
$$;

-- ── Redeem a code: link the CALLER's profile to the invite's shop ───────────
create or replace function public.redeem_shop_invite(p_code text)
returns table (shop_id uuid, shop_name text, role text)
language plpgsql
security definer
set search_path = public
as $$
declare
  inv public.shop_invites;
  me  uuid := auth.uid();
  my_shop uuid;
begin
  if me is null then
    raise exception 'not_signed_in';
  end if;

  select * into inv
  from public.shop_invites i
  where upper(i.code) = upper(coalesce(p_code, '')) and i.revoked = false
  limit 1;

  if inv.code is null then
    raise exception 'invite_not_found';
  end if;

  -- An owner account (its own shop) may not be turned into staff of another shop.
  select p.shop_id into my_shop from public.profiles p where p.id = me;
  if my_shop is not null and my_shop = me then
    raise exception 'already_an_owner';
  end if;

  -- Idempotent: re-entering the same code keeps ONE profile row (never a
  -- duplicate), and re-linking to the same shop changes nothing.
  insert into public.profiles (id, shop_id, role, display_name, created_at)
  values (me, inv.shop_id, inv.role, '', (extract(epoch from now()) * 1000)::bigint)
  on conflict (id) do update
    set shop_id = excluded.shop_id,
        role    = excluded.role
    where public.profiles.shop_id <> public.profiles.id;

  return query select inv.shop_id, inv.shop_name, inv.role;
end
$$;

-- ── Owner: list the people linked to the caller's shop ─────────────────────
create or replace function public.list_shop_staff()
returns table (id uuid, display_name text, role text, created_at bigint)
language sql
stable
security definer
set search_path = public
as $$
  select p.id, coalesce(p.display_name, ''), p.role, coalesce(p.created_at, 0)
  from public.profiles p
  where p.shop_id = auth.uid() and p.id <> auth.uid()
  order by p.created_at asc
$$;

-- ── Owner: remove a linked staff member from the shop ─────────────────────
create or replace function public.remove_shop_staff(p_user uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  me uuid := auth.uid();
  removed int;
begin
  if me is null then
    raise exception 'not_signed_in';
  end if;
  if p_user = me then
    raise exception 'cannot_remove_owner';
  end if;
  -- Only the shop owner (shop_id = own uid) can remove people from their shop.
  if not exists (select 1 from public.profiles p where p.id = me and p.shop_id = me) then
    raise exception 'not_shop_owner';
  end if;
  delete from public.profiles p where p.id = p_user and p.shop_id = me;
  get diagnostics removed = row_count;
  return removed > 0;
end
$$;

grant execute on function public.lookup_shop_invite(text) to authenticated;
grant execute on function public.redeem_shop_invite(text) to authenticated;
grant execute on function public.list_shop_staff() to authenticated;
grant execute on function public.remove_shop_staff(uuid) to authenticated;
