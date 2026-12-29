-- ── profiles RLS fix (idempotent) ────────────────────────────────────────────
-- For installs where `public.profiles` exists but Row Level Security is OFF
-- (or policies are missing/stale). Safe to run any number of times; never
-- deletes data. Run this in the Supabase SQL Editor ONCE per project when:
--   * Table Editor shows profiles with "RLS disabled", or
--   * you upgraded from a schema.sql older than the profiles policies, or
--   * the app reports "Signed in, but your shop profile could not be created".
--
-- Why: the app creates the owner's profiles row automatically at first
-- sign-in (id = shop_id = auth uid, role 'owner'). That INSERT is allowed by
-- profiles_insert_owner below (shop_id = auth.uid()). Staff linking (step 6
-- of BACKEND-SETUP.md) still needs the dashboard snippet — RLS here is what
-- makes both the automatic owner row and the staff rows safe.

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

-- ── Verify (optional; run after the above and check the results) ─────────────
-- RLS must be ON:
--   select relname, relrowsecurity from pg_class
--     where relname = 'profiles' and relnamespace = 'public'::regnamespace;
--   -- expect: profiles | t
-- Policies must list the three above:
--   select policyname, cmd from pg_policies
--     where schemaname = 'public' and tablename = 'profiles';
--   -- expect: profiles_select_own (SELECT), profiles_insert_owner (INSERT),
--   --         profiles_update_own (UPDATE)
--
-- NOTE (v1.2.1): the part catalogue no longer syncs. `public.part_catalog`
-- may still exist from older installs — the app simply never reads or writes
-- it now (catalogue reference data is device-local). You may drop the table
-- later if you wish; nothing depends on it.
