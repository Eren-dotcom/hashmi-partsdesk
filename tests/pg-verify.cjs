// ── Postgres verification for supabase/schema.sql + catalog-migration.sql ──
// Executes BOTH SQL files against a real Postgres engine (PGlite/WASM),
// then exercises the shared-shop RLS with owner/staff/outsider/anon roles.
// Run from the project root (test-only dependency, NOT in package.json):
//   npm install --no-save @electric-sql/pglite
//   NODE_PATH=$PWD/node_modules node tests/pg-verify.cjs
//   npm prune   # remove the test-only dep afterwards
const fs = require('fs');
const { PGlite } = require('@electric-sql/pglite');
let pass = 0, fail = 0;
const ok = (c, m) => { console.log((c ? '  ok: ' : '  FAIL: ') + m); c ? pass++ : fail++; };
(async () => {
  const db = new PGlite();
  // ── Supabase stubs ──
  await db.exec(`
    create schema if not exists auth;
    create schema if not exists storage;
    create table auth.users (id uuid primary key, email text);
    create or replace function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
    create table storage.buckets (id text primary key, name text, public boolean default false);
    create table storage.objects (bucket_id text, name text);
    create or replace function storage.foldername(n text) returns text[]
      language sql immutable as $$ select string_to_array(n, '/') $$;
    do $$ begin create role authenticated; exception when duplicate_object then null; end $$;
    grant usage on schema public to authenticated;
  `);
  console.log('== run supabase/schema.sql ==');
  await db.exec(fs.readFileSync('supabase/schema.sql', 'utf8'));
  ok(true, 'schema.sql executed without error');
  console.log('== run supabase/catalog-migration.sql (re-run safety) ==');
  await db.exec(fs.readFileSync('supabase/catalog-migration.sql', 'utf8'));
  ok(true, 'catalog-migration.sql executed without error');
  await db.exec(fs.readFileSync('supabase/schema.sql', 'utf8')); // full idempotency
  ok(true, 'schema.sql re-run (existing-install upgrade path) clean');

  const tables = (await db.query(`select tablename from pg_tables where schemaname='public' order by 1`)).rows.map(r=>r.tablename);
  for (const t of ['items','stock_ledger','customers','khata_entries','invoices','invoice_lines','suppliers','purchase_orders','po_lines','supplier_invoices','supplier_payments','returns','locations','stock_transfers','daily_closings','part_catalog','profiles','settings'])
    ok(tables.includes(t), `table ${t} exists`);
  const rls = (await db.query(`select c.relname, c.relrowsecurity from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='r'`)).rows;
  const noRls = rls.filter(r=>!r.relrowsecurity).map(r=>r.relname);
  ok(noRls.length===0, `RLS enabled on every table (off: ${noRls.join(',')||'none'})`);
  const types = (await db.query(`select table_name, data_type from information_schema.columns where column_name='deleted_at' and table_schema='public' order by 1`)).rows;
  ok(types.length===5 && types.every(r=>r.data_type==='bigint'), `deleted_at bigint everywhere (${types.map(r=>r.table_name+':'+r.data_type).join(', ')})`);
  const locCols = (await db.query(`select column_name from information_schema.columns where table_name='locations'`)).rows.map(r=>r.column_name);
  ok(locCols.includes('updated_at') && locCols.includes('deleted_at'), 'locations has updated_at+deleted_at');
  const buckets = (await db.query(`select id from storage.buckets order by 1`)).rows.map(r=>r.id);
  ok(buckets.includes('part-photos') && buckets.includes('invoice-photos'), 'storage buckets created');

  // ── identities: owner O, staff S (linked), outsider X ──
  const O='11111111-1111-1111-1111-111111111111', S='22222222-2222-2222-2222-222222222222', X='33333333-3333-3333-3333-333333333333';
  await db.exec(`
    insert into auth.users values ('${O}','owner@shop.in'),('${S}','staff@shop.in'),('${X}','other@else.in');
    insert into public.profiles values ('${O}','${O}','owner','Owner',1700000000000);
    insert into public.profiles values ('${S}','${O}','staff','Staff',1700000000000);
    grant select,insert,update,delete on all tables in schema public to authenticated;
  `);
  const asUser = async (uid, sql) => { await db.exec(`set role authenticated`); await db.exec(`select set_config('test.uid','${uid}',false)`); try { return await db.query(sql); } finally { await db.exec(`reset role`); } };
  // staff writes into OWNER shop (shared-shop) — the 2-phone flow
  let threw=false;
  try { await asUser(S, `insert into public.items(id,name,shop_id,deleted_at) values('i1','Pad','${O}',1735689600000)`); } catch(e){ threw=true; console.log('   staff insert err:', e.message); }
  ok(!threw, 'staff can insert into owner shop partition (epoch-ms deleted_at fits bigint)');
  // staff reads owner shop rows
  const seen = await asUser(S, `select count(*)::int c from public.items where shop_id='${O}'`);
  ok(seen.rows?.[0]?.c===1, 'staff can read owner shop rows');
  // outsider cannot touch owner shop
  threw=false;
  try { await asUser(X, `insert into public.items(id,name,shop_id) values('i2','Forged','${O}')`); } catch(e){ threw=true; }
  ok(threw, 'outsider INSERT into owner shop rejected by RLS');
  const seenX = await asUser(X, `select count(*)::int c from public.items`);
  ok(seenX.rows?.[0]?.c===0, 'outsider SELECT sees nothing');
  // owner writes + staff sees after sync
  await asUser(O, `insert into public.invoices(id,invoice_no,shop_id,total) values('v1','HSH-0001','${O}',499.50)`);
  const invSeen = await asUser(S, `select count(*)::int c from public.invoices`);
  ok(invSeen.rows?.[0]?.c===1, 'staff sees owner invoice (shared partition)');
  // tombstone upsert semantics: staff soft-deletes item (deleted_at ms), owner pulls it
  await asUser(S, `update public.items set deleted_at=1735700000000, updated_at=1735700000000 where id='i1'`);
  const tomb = await asUser(O, `select deleted_at::text d from public.items where id='i1'`);
  ok(tomb.rows?.[0]?.d==='1735700000000', 'tombstone (epoch-ms) stored + visible to owner');
  // anon role: no policies for anon at all
  await db.exec(`do $$ begin create role anon; exception when duplicate_object then null; end $$; grant usage on schema public to anon; grant select on public.items to anon;`);
  await db.exec(`set role anon`);
  const anonSeen = await db.query(`select count(*)::int c from public.items`);
  await db.exec(`reset role`);
  ok(anonSeen.rows?.[0].c===0, 'anon role sees nothing (no permissive policies)');
  // ── signup → profiles bootstrap (v1.2.1 root-cause fix proof) ──────────
  // Brand-new user B has NO profile row. The app's bootstrap inserts
  // (id=B, shop_id=B, role='owner') right after sign-up — proven here under
  // real RLS with the authenticated role, plus the negative cases.
  const B='44444444-4444-4444-4444-444444444444';
  await db.exec(`insert into auth.users values ('${B}','newowner@shop.in')`);
  threw=false;
  try { await asUser(B, `insert into public.profiles(id,shop_id,role,display_name,created_at) values('${B}','${B}','owner','New Owner',1700000000000)`); } catch(e){ threw=true; console.log('   bootstrap insert err:', e.message); }
  ok(!threw, 'first-signup bootstrap: new user CAN insert own owner profile (shop_id = auth.uid())');
  const bSeen = await asUser(B, `select count(*)::int c from public.profiles where id='${B}'`);
  ok(bSeen.rows?.[0]?.c===1, 'bootstrap profile row is visible to its owner');
  threw=false;
  try { await asUser(B, `insert into public.profiles(id,shop_id,role) values('${X}','${O}','staff')`); } catch(e){ threw=true; }
  ok(threw, 'bootstrap guard: user cannot forge a profile into someone elses shop');
  const xProf = await asUser(X, `select count(*)::int c from public.profiles`);
  ok(xProf.rows?.[0]?.c===0, 'outsider SELECT on profiles sees nothing');
  const sProf = await asUser(S, `select count(*)::int c from public.profiles where shop_id='${O}'`);
  ok(sProf.rows?.[0]?.c>=1, 'staff can read profiles of own shop partition');
  await db.exec(`grant select on public.profiles to anon; set role anon`);
  const anonProf = await db.query(`select count(*)::int c from public.profiles`);
  await db.exec(`reset role`);
  ok(anonProf.rows?.[0].c===0, 'anon role sees no profiles (RLS on, no anon policies)');

  
  // ── A2: shop-aware storage policies. Real Supabase enables RLS on
  // storage.objects by default; mirror that in the stub, then exercise the
  // policies created by schema.sql against the seeded O/S/X identities.
  console.log('== storage shop-folder policies (A2) ==');
  await db.exec(`alter table storage.objects enable row level security`);
  await db.exec(`grant usage on schema storage to authenticated`);
  await db.exec(`grant select, insert, update, delete on storage.objects to authenticated`);
  const objCount = async (uid, name) => { const r = await asUser(uid, `select count(*)::int c from storage.objects where name='${name}'`); return r.rows?.[0]?.c ?? -1; };
  let insThrew = false;
  try { await asUser(S, `insert into storage.objects(bucket_id, name) values('part-photos','${O}/items/p1.jpg')`); } catch(e){ insThrew = true; console.log('   staff shop-folder insert err:', e.message); }
  ok(!insThrew, 'A2 staff CAN insert under the shared shop folder (shop_id)');
  ok((await objCount(O, `${O}/items/p1.jpg`)) === 1, 'A2 owner can SELECT shop-folder photo');
  ok((await objCount(S, `${O}/items/p1.jpg`)) === 1, 'A2 staff can SELECT shop-folder photo');
  ok((await objCount(X, `${O}/items/p1.jpg`)) === 0, 'A2 outsider cannot SELECT shop-folder photo');
  let legacyThrew = false;
  try { await asUser(S, `insert into storage.objects(bucket_id, name) values('part-photos','${S}/items/old.jpg')`); } catch(e){ legacyThrew = true; }
  ok(!legacyThrew && (await objCount(S, `${S}/items/old.jpg`)) === 1, 'A2 legacy own-uid folder still readable by its uploader');
  ok((await objCount(O, `${S}/items/old.jpg`)) === 0, 'A2 staff-uid legacy folder stays private to that staff user (documented migration residual)');
  ok((await objCount(X, `${S}/items/old.jpg`)) === 0, 'A2 outsider cannot SELECT anyones legacy folder');

  console.log(`\nPGVERIFY TOTAL: ${pass} passed, ${fail} failed`);
  process.exit(fail?1:0);
})().catch(e=>{ console.error('PGVERIFY HARNESS ERROR:', e.message); process.exit(2); });
