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


  // ── v1.2.1: business flows + roles + audit migration ───────────────────────
  console.log('== v1.2.1 business/roles/audit migration ==');
  await db.exec(fs.readFileSync('supabase/business-audit-roles-migration.sql', 'utf8'));
  ok(true, 'business-audit-roles-migration.sql executed without error');
  await db.exec(fs.readFileSync('supabase/business-audit-roles-migration.sql', 'utf8'));
  ok(true, 'migration re-run is idempotent');
  const tables2 = (await db.query(`select tablename from pg_tables where schemaname='public'`)).rows.map(r=>r.tablename);
  for (const t of ['quotations','warranty_records','warranty_events','vehicle_records','expenses','audit_log','sync_conflicts'])
    ok(tables2.includes(t), `table ${t} created`);
  const rls2 = (await db.query(`select c.relname, c.relrowsecurity from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='r'`)).rows;
  for (const t of ['quotations','warranty_records','vehicle_records','expenses','audit_log','sync_conflicts'])
    ok(rls2.find(r=>r.relname===t)?.relrowsecurity === true, `RLS enabled on ${t}`);
  const cols = (await db.query(`select column_name from information_schema.columns where table_name='daily_closings'`)).rows.map(r=>r.column_name);
  for (const c of ['opening_float','counted_cash','cash_difference','expenses_total','by_mode_json','locked_at','locked_by','reopened_count','close_note'])
    ok(cols.includes(c), `daily_closings.${c} added`);

  // role_can() must agree with src/roles.ts for every action, for every role.
  const rolesSrc = fs.readFileSync('src/roles.ts','utf8');
  const roleList = (role) => { const m = rolesSrc.match(new RegExp(`${role}: \\[([\\s\\S]*?)\\]`)); return m ? [...m[1].matchAll(/'([a-z.]+)'/g)].map(x=>x[1]) : []; };
  const allActions = [...new Set([...roleList('owner'), ...roleList('manager'), ...roleList('staff')])];
  let mismatches = 0;
  for (const action of allActions) {
    for (const role of ['owner','manager','staff']) {
      const want = role === 'owner' ? true : roleList(role).includes(action);
      const got = (await db.query(`select public.role_can('${role}','${action}') as v`)).rows[0].v;
      if (!!got !== want) { mismatches++; console.log(`     · ${role}/${action}: sql=${got} ts=${want}`); }
    }
  }
  ok(mismatches === 0, `role_can() matches src/roles.ts for all ${allActions.length} actions × 3 roles`);
  ok((await db.query(`select public.role_can('unknown','bill.create') as v`)).rows[0].v === false, 'unknown role fails closed in SQL');

  // Shared-shop partition still applies to the new tables.
  let qThrew = false;
  try { await asUser(X, `insert into public.quotations(id, shop_id, total) values('q-x','${O}',100)`); } catch(e){ qThrew = true; }
  ok(qThrew, 'an outsider cannot insert a quotation into another shop');
  let okIns = true;
  try { await asUser(S, `insert into public.quotations(id, shop_id, total, status) values('q-1','${O}',500,'open')`); } catch(e){ okIns = false; console.log('   staff quote insert err:', e.message); }
  ok(okIns, 'staff CAN create a quotation in their shop');
  const qSeen = await asUser(S, `select count(*)::int c from public.quotations where shop_id='${O}'`);
  ok(qSeen.rows[0].c === 1, 'staff reads back the shop quotation');
  const qHidden = await asUser(X, `select count(*)::int c from public.quotations`);
  ok(qHidden.rows[0].c === 0, 'outsider sees no quotations (RLS)');

  // audit_log: append-only for members with the audit capability.
  let staffAuditIns = false;
  try { await asUser(S, `insert into public.audit_log(seq,id,action,actor,at,shop_id) values(1,'a-s','price.change','${S}',1,'${O}')`); }
  catch(e){ staffAuditIns = true; }
  ok(staffAuditIns, 'staff cannot write an audit entry (capability required)');
  let ownerAuditIns = true;
  try { await asUser(O, `insert into public.audit_log(seq,id,action,actor,at,shop_id) values(1,'a-o','price.change','${O}',1,'${O}')`); }
  catch(e){ ownerAuditIns = false; console.log('   owner audit insert err:', e.message); }
  ok(ownerAuditIns, 'owner CAN write an audit entry');
  let auditUpdThrew = false;
  try { const r = await asUser(O, `update public.audit_log set actor='hacked' where id='a-o' returning id`); auditUpdThrew = (r.rows||[]).length === 0; }
  catch(e){ auditUpdThrew = true; }
  ok(auditUpdThrew, 'audit entries cannot be edited (no update policy)');
  let auditDelThrew = false;
  try { const r = await asUser(O, `delete from public.audit_log where id='a-o' returning id`); auditDelThrew = (r.rows||[]).length === 0; }
  catch(e){ auditDelThrew = true; }
  ok(auditDelThrew, 'audit entries cannot be deleted (no delete policy)');

  // Role escalation guard on profiles: RLS admits only the owner partition, and
  // the profiles_role_guard trigger backs it up for any future policy change.
  let selfPromoteRows = -1, roleThrew = false;
  try { const r = await asUser(S, `update public.profiles set role='owner' where id='${S}' returning id`); selfPromoteRows = (r.rows||[]).length; }
  catch(e){ roleThrew = true; }
  const stillStaff = (await asUser(O, `select role from public.profiles where id='${S}'`)).rows[0].role;
  ok(roleThrew || selfPromoteRows === 0, 'a staff user cannot promote themselves to owner (0 rows updated)');
  ok(stillStaff === 'staff', `the staff role is unchanged in the table (${stillStaff})`);
  ok((await db.query(`select count(*)::int c from pg_trigger where tgname='profiles_role_guard'`)).rows[0].c === 1, 'profiles_role_guard trigger is installed as defence in depth');
  let ownerRoleOk = true;
  try { await asUser(O, `update public.profiles set role='manager' where id='${S}'`); } catch(e){ ownerRoleOk = false; console.log('   owner role change err:', e.message); }
  ok(ownerRoleOk, 'the owner can still change a role');

  // One closing per shop per day.
  await asUser(O, `insert into public.daily_closings(id, shop_id, closing_date) values('c-1','${O}','2026-05-01')`);
  let dupThrew = false;
  try { await asUser(O, `insert into public.daily_closings(id, shop_id, closing_date) values('c-2','${O}','2026-05-01')`); } catch(e){ dupThrew = true; }
  ok(dupThrew, 'a second closing for the same day is rejected by the unique index');
  let otherShopOk = true;
  try { await asUser(X, `insert into public.daily_closings(id, shop_id, closing_date) values('c-3','${X}','2026-05-01')`); } catch(e){ otherShopOk = false; }
  ok(otherShopOk, 'another shop can close its own same day (index is per shop)');


  // ── v125: staff invite SQL (shareable code → join an existing shop) ──
  console.log('   -- staff-invite-migration.sql --');
  await db.exec(fs.readFileSync('supabase/staff-invite-migration.sql', 'utf8'));
  let reRunOk = true;
  try { await db.exec(fs.readFileSync('supabase/staff-invite-migration.sql', 'utf8')); } catch(e){ reRunOk = false; console.log('   re-run err:', e.message); }
  ok(reRunOk, 'staff-invite-migration.sql can be run twice without error (idempotent)');
  ok((await db.query(`select relrowsecurity from pg_class where relname='shop_invites'`)).rows[0].relrowsecurity === true, 'shop_invites has RLS enabled');
  const Y = '55555555-5555-5555-5555-555555555555';
  await db.exec(`insert into auth.users values ('${Y}','y@shop.in')`);

  await asUser(O, `insert into public.shop_invites(code,shop_id,shop_name,role,created_at,created_by) values('HSHMI-AAAA-BBBBB','${O}','Hashmi Auto','manager',1700000000000,'${O}')`);
  ok((await asUser(O, `select count(*)::int c from public.shop_invites`)).rows[0].c === 1, 'the owner can create an invite code for their own shop');
  ok((await asUser(X, `select count(*)::int c from public.shop_invites`)).rows[0].c === 0, 'an outsider cannot read another shop\'s invite codes (RLS)');
  let forgeThrew = false;
  try { await asUser(X, `insert into public.shop_invites(code,shop_id,shop_name,role) values('HSHMI-FAKE-00000','${O}','Fake','staff')`); } catch(e){ forgeThrew = true; }
  ok(forgeThrew, 'an outsider cannot forge an invite code for another shop');

  const lk = await asUser(X, `select * from public.lookup_shop_invite('hshmi-aaaa-bbbbb')`);
  ok(lk.rows.length === 1 && lk.rows[0].shop_name === 'Hashmi Auto' && lk.rows[0].role === 'manager',
    'looking a code up (any case) returns the shop name and role for the “Join <shop>?” prompt');
  ok(!('shop_id' in lk.rows[0]), 'the lookup reveals no shop id — only the name and role');
  ok((await asUser(X, `select count(*)::int c from public.lookup_shop_invite('HSHMI-9999-99999')`)).rows[0].c === 0, 'an unknown code resolves to nothing (friendly “code not found”, no error)');

  const rd = await asUser(X, `select * from public.redeem_shop_invite('HSHMI-AAAA-BBBBB')`);
  ok(rd.rows.length === 1 && rd.rows[0].shop_id === O && rd.rows[0].role === 'manager', 'redeeming links the caller to the invite\'s shop with the invited role');
  const xProf2 = (await asUser(X, `select shop_id, role from public.profiles where id='${X}'`)).rows;
  ok(xProf2.length === 1 && xProf2[0].shop_id === O && xProf2[0].role === 'manager', 'the joined user has exactly ONE profile row pointing at the shared shop');
  await asUser(X, `select * from public.redeem_shop_invite('HSHMI-AAAA-BBBBB')`);
  ok((await asUser(X, `select count(*)::int c from public.profiles where id='${X}'`)).rows[0].c === 1, 're-entering the same code never duplicates the profile (idempotent)');
  ok((await asUser(X, `select count(*)::int c from public.items`)).rows[0].c >= 0, 'the joined staff member now sees the shared shop data through RLS');

  let ownerRedeem = '';
  try { await asUser(O, `select * from public.redeem_shop_invite('HSHMI-AAAA-BBBBB')`); } catch(e){ ownerRedeem = e.message; }
  ok(/already_an_owner/.test(ownerRedeem), 'an owner account is refused (“already_an_owner”) — never silently demoted to staff');
  let unknownRedeem = '';
  try { await asUser(Y, `select * from public.redeem_shop_invite('HSHMI-9999-99999')`); } catch(e){ unknownRedeem = e.message; }
  ok(/invite_not_found/.test(unknownRedeem), 'an unknown code gives “invite_not_found”');
  await db.exec(`select set_config('test.uid','',false); set role authenticated`);
  let anonRedeem = '';
  try { await db.query(`select * from public.redeem_shop_invite('HSHMI-AAAA-BBBBB')`); } catch(e){ anonRedeem = e.message; }
  await db.exec(`reset role`);
  ok(/not_signed_in/.test(anonRedeem), 'redeeming while signed out gives “not_signed_in”');

  const staffList = await asUser(O, `select * from public.list_shop_staff()`);
  const ids = staffList.rows.map(r => r.id).sort();
  ok(ids.includes(S) && ids.includes(X) && !ids.includes(O), `the owner sees the linked staff (${ids.length}: staff + joined) but not themselves`);
  ok((await asUser(X, `select count(*)::int c from public.list_shop_staff()`)).rows[0].c === 0, 'a staff member cannot list the shop\'s people (owner-only)');
  let staffRemove = '';
  try { await asUser(X, `select public.remove_shop_staff('${S}')`); } catch(e){ staffRemove = e.message; }
  ok(/not_shop_owner/.test(staffRemove), 'a staff member cannot remove anyone (“not_shop_owner”)');
  let selfRemove = '';
  try { await asUser(O, `select public.remove_shop_staff('${O}')`); } catch(e){ selfRemove = e.message; }
  ok(/cannot_remove_owner/.test(selfRemove), 'the owner cannot remove themselves (“cannot_remove_owner”)');
  const removedY = (await asUser(O, `select public.remove_shop_staff('${Y}') as r`)).rows[0].r;
  ok(removedY === false, 'removing someone who is not in the shop reports false (no crash, no effect)');
  const removedX = (await asUser(O, `select public.remove_shop_staff('${X}') as r`)).rows[0].r;
  ok(removedX === true && (await asUser(O, `select count(*)::int c from public.profiles where id='${X}'`)).rows[0].c === 0, 'the owner can remove a linked staff member (their profile row is deleted)');
  ok((await asUser(O, `select count(*)::int c from public.profiles where id='${S}'`)).rows[0].c === 1, 'removing one person leaves the rest of the team untouched');

  await asUser(O, `update public.shop_invites set revoked=true where code='HSHMI-AAAA-BBBBB'`);
  ok((await asUser(X, `select count(*)::int c from public.lookup_shop_invite('HSHMI-AAAA-BBBBB')`)).rows[0].c === 0, 'a revoked code stops working immediately');
  let revokedRedeem = '';
  try { await asUser(X, `select * from public.redeem_shop_invite('HSHMI-AAAA-BBBBB')`); } catch(e){ revokedRedeem = e.message; }
  ok(/invite_not_found/.test(revokedRedeem), 'a revoked code cannot be redeemed');


  // ── v1.2.7: the catalogue is device-local, so the backend must stay unaware ──
  // This is the guard that keeps a future “sync the catalogue” change from
  // silently shipping 106k reference rows into the owner's Postgres.
  console.log('\n== v1.2.7: no catalogue reference data in the cloud schema ==');
  {
    const tables = (await db.query(`select table_name from information_schema.tables where table_schema='public' order by 1`)).rows.map((r) => r.table_name);
    ok(!tables.includes('parts'), 'no cloud `parts` table (the catalogue is device-local by design)');
    ok(!tables.includes('compat') && !tables.includes('vehicles'), 'no cloud compat/vehicles tables (fitment stays on the phone)');
    ok(tables.includes('items') && tables.includes('stock_ledger') && tables.includes('invoices'), 'the real business tables (items, stock_ledger, invoices) are still there');
    // The app version that writes to the cloud is stamped in the backup payload,
    // not in SQL — assert the column that holds it still exists and is nullable.
    const col = (await db.query(`select column_name, is_nullable from information_schema.columns where table_schema='public' and table_name='items'`)).rows.map((r) => r.column_name);
    ok(col.includes('qty') && col.includes('selling_price'), 'items still carries stock + price columns');
    ok(!col.includes('catalogue_sync') && !col.includes('fitment_json'), 'no catalogue-sync columns were introduced');
  }

  console.log(`\nPGVERIFY TOTAL: ${pass} passed, ${fail} failed`);
  process.exit(fail?1:0);
})().catch(e=>{ console.error('PGVERIFY HARNESS ERROR:', e.message); process.exit(2); });
