// ── Hashmi db.ts logic tests (Node) ──────────────────────────────────────────
// Runs the REAL src/db.ts against an in-memory SQLite via a tiny
// expo-sqlite → better-sqlite3 shim (test-only; better-sqlite3 is NOT an app
// dependency). Usage:
//   npm i --no-save better-sqlite3   (once, test-only)
//   node tests/run-db-tests.cjs
// Compiles src/db.ts (+ format/types/constants) with tsc into tests/.build,
// then exercises invoice GST math, oversell guards, khata FIFO, cumulative
// returns, PO guards, transfers, catalog dedupe, CSV import, and a full
// backup export → wipe → import round-trip. Exits non-zero on any failure.

const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const here = __dirname;
const root = path.join(here, '..');
const buildDir = path.join(here, '.build');

let failures = 0;
let passes = 0;
function ok(cond, msg) {
  if (cond) { passes++; console.log('  ok:', msg); }
  else { failures++; console.log('  FAIL:', msg); }
}
function approx(a, b, eps = 0.005) { return Math.abs(a - b) <= eps; }

// ── compile + shim ────────────────────────────────────────────────────────────
fs.rmSync(buildDir, { recursive: true, force: true });
fs.mkdirSync(path.join(buildDir, 'node_modules', 'expo-sqlite'), { recursive: true });
execSync(
  `npx tsc src/db.ts src/catalogue.ts src/semantic.ts --ignoreConfig --outDir "${buildDir}" --module commonjs --target es2020 --moduleResolution bundler --esModuleInterop --skipLibCheck`,
  { cwd: root, stdio: 'pipe' },
);
fs.writeFileSync(path.join(buildDir, 'node_modules', 'expo-sqlite', 'package.json'),
  JSON.stringify({ name: 'expo-sqlite', version: '0.0.0-test-shim', main: 'index.js' }));
fs.writeFileSync(path.join(buildDir, 'node_modules', 'expo-sqlite', 'index.js'), `
const Database = require('better-sqlite3');
const registry = globalThis.__HASHMI_TEST_DBS || (globalThis.__HASHMI_TEST_DBS = new Map());
function wrap(db) {
  return {
    execAsync: async (sql) => { db.exec(sql); },
    getAllAsync: async (sql, params = []) => db.prepare(sql).all(...params),
    getFirstAsync: async (sql, params = []) => db.prepare(sql).get(...params) ?? null,
    runAsync: async (sql, params = []) => {
      const info = db.prepare(sql).run(...params);
      return { changes: info.changes, lastInsertRowId: Number(info.lastInsertRowid) };
    },
  };
}
exports.openDatabaseAsync = async (name, options, directory) => {
  const key = directory ? directory + '/' + name : name;
  if (!registry.has(key)) registry.set(key, wrap(key.includes('/') ? new Database(key) : new Database(':memory:')));
  return registry.get(key);
};
exports.__wrap = wrap;
`);
// better-sqlite3 lives in the app's node_modules (installed --no-save for tests)
if (!fs.existsSync(path.join(buildDir, 'node_modules', 'better-sqlite3'))) {
  fs.symlinkSync(path.join(root, 'node_modules', 'better-sqlite3'), path.join(buildDir, 'node_modules', 'better-sqlite3'), 'dir');
}

function freshModules() {
  for (const k of Object.keys(require.cache)) {
    if (k.startsWith(buildDir)) delete require.cache[k];
  }
  if (globalThis.__HASHMI_TEST_DBS) globalThis.__HASHMI_TEST_DBS.clear();
  const db = require(path.join(buildDir, 'db.js'));
  const fmt = require(path.join(buildDir, 'format.js'));
  return { db, fmt };
}

(async () => {
  console.log('== format pure math ==');
  {
    const { fmt } = freshModules();
    const g = fmt.gstSplit(1000, 18, true);
    ok(approx(g.cgst + g.sgst, g.gst), `gstSplit intra cgst+sgst == gst (${g.cgst}+${g.sgst}=${g.gst})`);
    ok(approx(fmt.gstSplit(999.99, 28, false).igst, 280.0), 'gstSplit inter 28% of 999.99');
    const shares = fmt.discountShares([100.01, 200.02, 33.33], 10.01);
    ok(approx(shares.reduce((a, b) => a + b, 0), 10.01), `discountShares sum exact (${shares.join(',')})`);
    const taxableSum = [100.01, 200.02, 33.33].reduce((s, x, i) => s + fmt.round2(x - shares[i]), 0);
    ok(approx(taxableSum, 333.36 - 10.01), `Σ line taxable == subtotal-discount (${taxableSum})`);
    ok(fmt.discountShares([100, 100], -50).every((s) => s === 0), 'negative discount clamped to 0');
    ok(approx(fmt.discountShares([100, 100], 500).reduce((a, b) => a + b, 0), 200), 'oversized discount clamped to subtotal');
    ok(fmt.inr(12345678) === '₹1,23,45,678', 'inr indian grouping');
    ok(approx(fmt.parseMoney('\u0967\u0968\u096f\u096f.\u096b\u0966'), 1299.5), 'parseMoney Devanagari digits');
    ok(approx(fmt.parseMoney('\u0661\u0662\u0663'), 123), 'parseMoney Arabic-Indic digits');
    ok(fmt.parseQty('\u096a\u0968') === 42, 'parseQty Devanagari digits');
    ok(approx(fmt.parseMoney('1,299.50'), 1299.5), 'parseMoney comma grouping');
    ok(fmt.amountInWordsEn(123456) === 'Rupees One Lakh Twenty Three Thousand Four Hundred Fifty Six Only', 'words en');
  }

  console.log('== invoice GST math + oversell + khata ==');
  {
    const { db, fmt } = freshModules();
    await db.initDB();
    ok((await db.listItems({})).length === 0, 'fresh install: inventory empty (0 parts)');
    ok((await db.countSeedCatalog()) >= 1000, `fresh install: seed catalog present (${await db.countSeedCatalog()} rows)`);
    const user = 'Owner';
    const a = await db.addItem({ name: 'Brake Pad', sku: 'A-1', sellingPrice: 1299, gstRate: 18, purchasePrice: 900 }, 10, user);
    const b = await db.addItem({ name: 'Oil Filter', sku: 'B-1', sellingPrice: 499, gstRate: 28, purchasePrice: 300 }, 5, user);
    const cust = await db.createCustomer({ name: 'Garage X', phone: '9812345678' }, user);

    // oversell must throw and leave no trace
    let threw = false;
    try {
      await db.createInvoice({
        customerId: cust.id, customerName: cust.name, customerPhone: cust.phone,
        lines: [{ itemId: a.id, qty: 11 }], discount: 0, paidAmount: 0, paymentMode: 'Credit', intraState: true, user,
      });
    } catch (e) { threw = /OVERSELL/.test(e.message); }
    ok(threw, 'oversell invoice rejected');
    ok((await db.listInvoices()).length === 0, 'no invoice row after oversell rollback');
    ok((await db.getItem(a.id)).qty === 10, 'stock unchanged after oversell');

    // NaN qty rejected
    threw = false;
    try {
      await db.createInvoice({
        customerId: '', customerName: 'W', customerPhone: '',
        lines: [{ itemId: a.id, qty: NaN }], discount: 0, paidAmount: 0, paymentMode: 'Cash', intraState: true, user,
      });
    } catch { threw = true; }
    ok(threw, 'NaN qty invoice rejected');

    // mixed-rate invoice with awkward discount
    const inv = await db.createInvoice({
      customerId: cust.id, customerName: cust.name, customerPhone: cust.phone,
      lines: [{ itemId: a.id, qty: 2 }, { itemId: b.id, qty: 1 }],
      discount: 100.14, paidAmount: 1000, paymentMode: 'UPI', intraState: true, user,
    });
    const lines = await db.getInvoiceLines(inv.id);
    const sumTaxable = fmt.round2(lines.reduce((s, l) => s + l.taxable, 0));
    const sumGst = fmt.round2(lines.reduce((s, l) => s + l.cgst + l.sgst + l.igst, 0));
    const sumAmount = fmt.round2(lines.reduce((s, l) => s + l.amount, 0));
    ok(approx(inv.subtotal, 3097), `subtotal 2*1299+499 (${inv.subtotal})`);
    ok(approx(sumTaxable, inv.taxable), `Σ line taxable == invoice taxable (${sumTaxable} vs ${inv.taxable})`);
    ok(approx(sumGst, inv.gstTotal), `Σ line gst == invoice gst_total (${sumGst} vs ${inv.gstTotal})`);
    ok(approx(sumAmount, inv.total), `Σ line amount == invoice total (${sumAmount} vs ${inv.total})`);
    ok(approx(inv.cgst + inv.sgst, inv.gstTotal), 'cgst+sgst == gst_total (intra)');
    ok(inv.status === 'Partial', `status Partial (paid 1000 of ${inv.total})`);
    ok((await db.getItem(a.id)).qty === 8, 'stock A decremented to 8');
    const hisab0 = await db.getCustomerHisab(cust.id);
    ok(approx(hisab0.due, fmt.round2(inv.total - 1000)), `customer due == total-paid (${hisab0.due})`);

    // negative discount must not inflate the bill
    const inv2 = await db.createInvoice({
      customerId: '', customerName: 'W', customerPhone: '',
      lines: [{ itemId: b.id, qty: 1 }], discount: -500, paidAmount: 0, paymentMode: 'Cash', intraState: false, user,
    });
    ok(approx(inv2.discount, 0) && approx(inv2.taxable, 499), `negative discount clamped (${inv2.discount}/${inv2.taxable})`);
    ok(inv2.igst > 0 && approx(inv2.cgst + inv2.sgst, 0), 'inter-state goes fully to IGST');

    // khata FIFO: pay first invoice fully + part of second (walk-in has no khata; use first)
    const dueBefore = (await db.getCustomerHisab(cust.id)).due;
    await db.recordKhataPayment(cust.id, fmt.round2(inv.total - 1000), 'Cash', 'test pay', user);
    const invAfter = await db.getInvoice(inv.id);
    ok(invAfter.status === 'Paid', 'FIFO allocation marks oldest invoice Paid');
    ok(approx((await db.getCustomerHisab(cust.id)).due, 0), 'due cleared after payment');
    threw = false;
    try { await db.recordKhataPayment(cust.id, 10, 'Cash', 'overpay', user); } catch (e) { threw = /exceed/i.test(e.message); }
    ok(threw, 'khata overpay rejected');

    // applyInvoicePayment guards
    threw = false;
    try { await db.applyInvoicePayment(inv2.id, 99999, 'UPI', user); } catch { threw = true; }
    ok(threw, 'applyInvoicePayment overpay rejected');
    void dueBefore;
    globalThis.__testCtx = { db, fmt, a, b, cust, inv, inv2 };
  }

  console.log('== returns cumulative guard + restock ==');
  {
    const { db, cust, inv2, a } = globalThis.__testCtx;
    // inv2 is walk-in (no customer) for item B qty 1 — create a dedicated sale for return tests
    const sale = await db.createInvoice({
      customerId: cust.id, customerName: cust.name, customerPhone: cust.phone,
      lines: [{ itemId: a.id, qty: 5 }], discount: 0, paidAmount: 0, paymentMode: 'Credit', intraState: true, user: 'Owner',
    });
    const stockBefore = (await db.getItem(a.id)).qty;
    await db.createReturn({ invoiceId: sale.id, itemId: a.id, qty: 3, type: 'Return', reason: 'wrong fitment', refundAmount: 100, restock: true, user: 'Owner' });
    ok((await db.getItem(a.id)).qty === stockBefore + 3, 'restock returns units to stock');
    let threw = false;
    try {
      await db.createReturn({ invoiceId: sale.id, itemId: a.id, qty: 3, type: 'Return', reason: 'again', refundAmount: 100, restock: true, user: 'Owner' });
    } catch (e) { threw = /remain returnable/.test(e.message); }
    ok(threw, 'cumulative return beyond sold qty rejected (debug fix)');
    const due = (await db.getCustomerHisab(cust.id)).due;
    ok(approx(due, Math.round((sale.total - 100) * 100) / 100), `khata refund applied once (due ${due} vs ${sale.total}-100)`);
  }

  console.log('== PO receive guards + transfer conservation ==');
  {
    const { db, a } = globalThis.__testCtx;
    const sup = await db.createSupplier({ name: 'Distributor', phone: '98 exchange' }, 'Owner');
    const po = await db.createPO(sup.id, 'Distributor', [{ name: 'Filter X', sku: 'FX-1', qty: 10, purchasePrice: 300 }], '', 'Owner');
    const line = (await db.getPOLines(po.id))[0];
    await db.receivePOLine(line.id, 4, 'Owner');
    let threw = false;
    try { await db.receivePOLine(line.id, 7, 'Owner'); } catch { threw = true; }
    ok(threw, 'PO over-receive rejected');
    await db.cancelPO(po.id);
    threw = false;
    try { await db.receivePOLine(line.id, 1, 'Owner'); } catch (e) { threw = /cancelled/i.test(e.message); }
    ok(threw, 'receive against cancelled PO rejected (debug fix)');

    const item = await db.getItem(a.id);
    const totalBefore = item.qty;
    const res = await db.transferStock(a.id, 2, { warehouse: 'Godown', rack: 'R1', shelf: '', bin: '' }, 'test split', 'Owner');
    const srcAfter = await db.getItem(a.id);
    const dstAfter = await db.getItem(res.movedItemId);
    ok(srcAfter.qty + dstAfter.qty === totalBefore, `transfer conserves units (${srcAfter.qty}+${dstAfter.qty} == ${totalBefore})`);
    ok(dstAfter.qty === 2, 'split lot received 2 at target');
  }

  console.log('== catalog dedupe + CSV warehouse preservation ==');
  {
    const { db } = globalThis.__testCtx;
    const first = await db.upsertCatalogEntry({ code: '8901', oem: '55810-63J00', sku: 'BP-1', name: 'Brake Pad' }, 'Owner');
    ok(first.created === true, 'catalog first insert creates');
    const second = await db.upsertCatalogEntry({ oem: '55810 63J00', brand: 'StopWell' }, 'Owner');
    ok(second.created === false && second.entry.id === first.entry.id, 'catalog dedupe by normalized OEM (space variant)');
    ok(second.entry.brand === 'StopWell' && second.entry.name === 'Brake Pad', 'catalog merge fills blanks, keeps facts');
    ok((await db.countCatalog()) === (await db.countSeedCatalog()) + 1, 'catalog still one entry (+seed reference rows)');

    const item = await db.addItem({ name: 'Clutch', sku: 'CSV-1', warehouse: 'Godown', rack: 'R9', sellingPrice: 500 }, 3, 'Owner');
    await db.importCsvRows('items', [{ name: 'Clutch', sku: 'CSV-1', selling_price: '550', qty: '3' }], 'Owner');
    const after = await db.getItem(item.id);
    ok(after.warehouse === 'Godown' && after.rack === 'R9', `CSV re-import preserves location (got ${after.warehouse}/${after.rack})`);
    ok(approx(after.sellingPrice, 550), 'CSV price updated');
  }

  console.log('== backup round-trip (export → wipe → replace-import) ==');
  {
    const { db } = globalThis.__testCtx;
    const exported = await db.exportAllData();
    const invCountBefore = exported.tables.invoices.length;
    const itemCountBefore = exported.tables.items.length;
    // plant a stale outbox row referencing a soon-to-not-exist record
    const { execSync: _e } = require('child_process');
    void _e;
    await db.clearBusinessData();
    ok((await db.listInvoices()).length === 0, 'wiped before import');
    const res = await db.importAllData(exported, 'replace');
    ok(res.counts.invoices === invCountBefore, `invoice count restored (${res.counts.invoices})`);
    ok(res.counts.items === itemCountBefore, `item count restored (${res.counts.items})`);
    const invs = await db.listInvoices();
    const orig = exported.tables.invoices.find((i) => i.id === invs[0].id);
    ok(invs.length === invCountBefore && approx(invs[0].total, orig.total), 'invoice total faithful after round-trip');
    const item = await db.getItem(exported.tables.items[0].id);
    const ledgerSum = exported.tables.stock_ledger.filter((l) => l.item_id === item.id).reduce((s, l) => s + l.delta, 0);
    ok(item.qty === ledgerSum, `qty == ledger sum after restore (${item.qty} vs ${ledgerSum})`);
    // corrupt backup rejected, data intact
    let threw = false;
    try { await db.importAllData({ format: 'nope' }, 'replace'); } catch { threw = true; }
    ok(threw && (await db.listInvoices()).length === invCountBefore, 'corrupt backup rejected without data loss');
  }

  console.log('== supabase audit: tombstone deletes + local dues recompute ==');
  {
    const { db } = globalThis.__testCtx;
    const exported2 = await db.exportAllData();
    const tomb = async (table, id) => {
      const e = (await db.listOutbox(100000)).filter((x) => x.tableName === table && x.recordId === id).pop();
      if (!e) return null;
      try { return { op: e.op, payload: JSON.parse(e.payload || '{}') }; } catch { return { op: e.op, payload: {} }; }
    };
    // item soft-delete enqueues an UPSERT tombstone (not a hard remote delete)
    const victim = exported2.tables.items[0];
    await db.deleteItem(victim.id, 'Owner');
    const tv = await tomb('items', victim.id);
    ok(tv && tv.op === 'upsert' && +tv.payload.deleted_at > 0, 'item delete enqueues upsert tombstone');
    ok((await db.getItem(victim.id)) === null, 'deleted item hidden locally');
    await db.restoreItem(victim.id, 'Owner');
    ok((await db.getItem(victim.id)) !== null, 'item restore works after tombstone change');
    // location soft-delete
    const loc = await db.createLocation('Rack', 'AuditRack', 'Main Shop');
    ok((await db.listLocations()).some((l) => l.id === loc.id), 'location created+listed');
    await db.deleteLocation(loc.id);
    ok(!(await db.listLocations()).some((l) => l.id === loc.id), 'deleted location hidden from list');
    const tl = await tomb('locations', loc.id);
    ok(tl && tl.op === 'upsert' && +tl.payload.deleted_at > 0 && +tl.payload.updated_at > 0, 'location tombstone carries deleted_at+updated_at');
    // catalog soft-delete
    const found = await db.searchCatalog('8901');
    if (found.length) {
      await db.deleteCatalogEntry(found[0].id);
      ok((await db.searchCatalog('8901')).length === 0, 'deleted catalog entry hidden from search');
      const tc = await tomb('part_catalog', found[0].id);
      ok(!tc, 'catalog delete stays LOCAL (v1.2.1 separation: catalogue never enters outbox)');
    } else {
      ok(false, 'catalog fixture missing for tombstone test');
    }
    // post-pull dues recompute: corrupt due via remote apply, recompute restores Σ, no outbox churn
    const custRow = exported2.tables.customers.find((c) => c.id === exported2.tables.khata_entries[0].customer_id);
    const outboxBefore = (await db.listOutbox(100000)).filter((e) => e.tableName === 'customers').length;
    await db.applyRemoteRow('customers', { ...custRow, due_balance: 99999, updated_at: Date.now() + 60000 });
    ok(approx((await db.getCustomerHisab(custRow.id)).due, 99999), 'remote due applied verbatim before recompute');
    await db.recalcAllCustomerDues();
    const dueAfter = (await db.getCustomerHisab(custRow.id)).due;
    ok(!approx(dueAfter, 99999), `post-pull dues re-derived from khata ledger (${dueAfter})`);
    const outboxAfter = (await db.listOutbox(100000)).filter((e) => e.tableName === 'customers').length;
    ok(outboxAfter === outboxBefore, 'dues recompute is local-only (no outbox churn)');
  }


  console.log('== seed catalog + search order + cross-refs + price history ==');
  {
    const { db } = globalThis.__testCtx;
    // fresh-install invariants were checked at init (see top); here: integrity of seed data
    const all = await db.exportAllData();
    const seedRows = all.tables.part_catalog.filter((r) => r.source === 'seed');
    ok(seedRows.length >= 1000, `seed rows installed (${seedRows.length})`);
    ok(new Set(seedRows.map((r) => r.category)).size === 18, 'seed covers all 18 categories');
    ok(seedRows.every((r) => !r.oem && !r.code && !r.sku && (+r.price || 0) === 0), 'no seed row fabricates OEM/code/price');
    // search: Hindi alias, fitment token, brand, partial name — catalog before internet
    ok((await db.searchCatalog('ब्रेक पैड', 5)).length > 0, 'Hindi alias search hits seed (ब्रेक पैड)');
    ok((await db.searchCatalog('Creta', 5)).some((e) => /Creta/.test(e.fitment || '')), 'fitment-token search hits seed (Creta)');
    ok((await db.searchCatalog('Bosch', 5)).every((e) => (e.brand || '').toLowerCase().includes('bosch') || (e.name || '').toLowerCase().includes('bosch')), 'brand search returns Bosch rows');
    // normalized OEM punctuation/case + partial name on a user entry
    await db.upsertCatalogEntry({ oem: 'TEST-123-ABC', name: 'Widgetset Pro', brand: 'Acme' }, 'Owner');
    ok((await db.searchCatalog('test123abc', 5)).length > 0, 'OEM search ignores case/punctuation');
    ok((await db.searchCatalog('WIDG', 5)).some((e) => /Widgetset/.test(e.name || '')), 'partial name search hits');
    // cross-references: alternate brands for a seed brake-pad entry
    const bpBosch = seedRows.find((r) => r.name.startsWith('Brake Pad Set') && r.brand === 'Bosch');
    ok(!!bpBosch, 'seed Brake Pad Set (Bosch) present');
    if (bpBosch) {
      const refs = await db.getCrossReferencesForEntry(bpBosch.id);
      ok(refs.length >= 1 && refs.every((r) => r.brand !== 'Bosch'), `cross-refs are other brands (${refs.map((r) => r.brand).join(',')})`);
    }
    // supplier prices from PO history (Filter X / FX-1 @ 300 created earlier)
    const sps = await db.getSupplierPricesForPart('FX-1', 'Filter X');
    ok(sps.length >= 1 && approx(sps[0].purchasePrice, 300), `supplier PO price history (${sps.length} row(s))`);
    // price history tracking on re-import price change
    const ph1 = await db.upsertCatalogEntry({ code: 'PH-1', name: 'History Widget', price: 100 }, 'Owner');
    await db.upsertCatalogEntry({ code: 'PH-1', price: 150 }, 'Owner');
    const hist = await db.getCatalogPriceHistory(ph1.entry.id);
    ok(hist.length >= 1 && approx(hist[0].price, 150), `price history recorded latest-first (${hist.map((h) => h.price).join('→')})`);
    // clear-seed: removes only seed rows, never resurrects on restart, explicit re-seed restores
    const cleared = await db.clearSeedCatalog();
    ok(cleared >= 1000, `clearSeedCatalog removed seed rows (${cleared})`);
    ok((await db.countSeedCatalog()) === 0, 'seed count 0 after clear');
    await db.initDB(); // simulated restart
    ok((await db.countSeedCatalog()) === 0, 'seeds do NOT resurrect on restart');
    ok((await db.searchCatalog('Widgetset', 3)).length > 0, 'user catalog entries survive clear-seed');
    await db.installSeedCatalog(true);
    ok((await db.countSeedCatalog()) >= 1000, 'explicit re-seed restores reference rows');
    // v1.1.3: seed rows are local-only reference — never pending user changes
    const seedPending = (await db.listOutbox(100000)).filter((r) => r.tableName === 'part_catalog' && String(r.recordId).startsWith('seed-'));
    ok(seedPending.length === 0, `re-seeded rows are NOT queued as pending sync (${seedPending.length})`);
  }

  console.log('== offline catalogue (v1.2.0 + v1.2.1 filters): schema aliases, FTS, semantic, filters, invalid handling ==');
  {
    const Database = require(path.join(root, 'node_modules', 'better-sqlite3'));
    const shim = require(path.join(buildDir, 'node_modules', 'expo-sqlite', 'index.js'));
    const cat = require(path.join(buildDir, 'catalogue.js'));
    const semi = require(path.join(buildDir, 'semantic.js'));
    const fixturePath = path.join(buildDir, 'catalogue-fixture.db');
    try { fs.unlinkSync(fixturePath); } catch { /* fresh */ }
    const fx = new Database(fixturePath);
    fx.exec(`
      CREATE TABLE parts (id INTEGER PRIMARY KEY, title TEXT, manufacturer TEXT, category TEXT, oem_number TEXT, part_no TEXT, ean TEXT, price REAL, mrp REAL, image_url TEXT, source TEXT, fitment TEXT, description TEXT, year_from INTEGER, year_to INTEGER, fuel TEXT, hindi_alias TEXT, verified_rank INTEGER, hsn TEXT, unit TEXT);
      CREATE TABLE vehicles (id INTEGER PRIMARY KEY, manufacturer TEXT, model_name TEXT, year TEXT, engine TEXT, fuel TEXT, year_from INTEGER, year_to INTEGER);
      CREATE TABLE compat (parts_id INTEGER, vehicle_id INTEGER, year_from INTEGER, year_to INTEGER);
      CREATE VIRTUAL TABLE parts_fts USING fts5(title, manufacturer, oem_number, part_no, content='parts', content_rowid='id');
    `);
    const insP = fx.prepare('INSERT INTO parts (id,title,manufacturer,category,oem_number,part_no,ean,price,mrp,image_url,source,fitment,description) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)');
    [
      [1, 'Brake Pad Set Front', 'Bosch', 'Brakes', '55810-63J00', 'BP-1001', '8901234567890', 850, 1100, 'https://img.test/bp1.jpg', 'fixture', 'Swift 2011-2023', 'OEM quality brake pads'],
      [2, 'Brake Pad Set Front', 'TVS', 'Brakes', '55810-63J01', 'BP-1002', '8901234567891', 720, 999, '', 'fixture', 'Swift', 'Alternate brand brake pads'],
      [3, 'Shock Absorber Front', 'Gabriel', 'Suspension', '54660-1R000', 'SH-3001', '8901234567892', 2400, 3100, '', 'fixture', 'Creta', 'Front gas shock absorber'],
      [4, 'Shock Absorber Rear', 'Gabriel', 'Suspension', '54660-1R100', 'SH-3002', '', 2300, 2950, '', 'fixture', 'Creta', 'Rear shock absorber'],
      [5, 'Clutch Plate Set', 'Valeo', 'Clutch', '31250-63J21', 'CL-5001', '', 4500, 5600, '', 'fixture', 'i20 Swift Dzire', 'Clutch plate kit'],
      [6, 'Air Filter', 'Bosch', 'Filters', '17801-63J00', 'AF-7001', '', 420, 550, '', 'fixture', 'Baleno Swift', 'Engine air filter'],
      [7, 'Headlight Assy Left', 'Lumax', 'Lighting', '35170-4L000', 'HL-9001', '', 1800, 2400, '', 'fixture', 'Creta', 'Left headlight'],
      [8, 'Battery 12V 65Ah', 'Exide', 'Electrical', '56500-1R000', 'BT-8001', '', 6200, 8100, '', 'fixture', 'Creta Innova Nexon', 'Sealed battery'],
      [9, 'Wiper Blade', 'Bosch', 'Wipers', '85210-0K010', 'WB-9001', '', 350, 470, '', 'fixture', 'Zest', 'Wiper blade'],
      [10, 'Spark Plug', 'NGK', 'Ignition', '98079-56855', 'SP-1101', '', 280, 360, '', 'fixture', 'Sonet', 'Iridium spark plug'],
      [11, 'Radiator', 'Valeo', 'Cooling', '16400-63J01', 'RAD-1201', '', 5200, 6400, '', 'fixture', 'Swift 2011-2023', 'Engine radiator'],
    ].forEach((r) => insP.run(...r));
    // Catalogue-upgrade rows: direct years only (NO compat), fuel, hindi alias, verified rank, hsn/unit.
    fx.prepare('INSERT INTO parts (id,title,manufacturer,category,oem_number,part_no,ean,price,mrp,image_url,source,fitment,description,year_from,year_to,fuel,hindi_alias,verified_rank,hsn,unit) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(
      12, 'LED Headlamp Bulb', 'Philips', 'Upgrades', 'LED-LED12', 'LED12', '8801234567812', 900, 1200, '', 'fixture', '', 'LED headlamp bulb', 2020, 2024, 'Petrol', 'हेडलाइट बल्ब', 2, '8512', 'pcs');
    fx.prepare('INSERT INTO parts (id,title,manufacturer,category,oem_number,part_no,ean,price,mrp,image_url,source,fitment,description,year_from,year_to,fuel,hindi_alias,verified_rank,hsn,unit) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(
      13, 'Diesel Fuel Filter', 'Bosch', 'Upgrades', 'DF-1301', 'DF1301', '', 650, 800, '', 'fixture', '', 'Diesel fuel filter', 2015, 2020, 'Diesel', 'डीजल फिल्टर', 0, '8421', 'pcs');
    fx.prepare('INSERT INTO parts (id,title,manufacturer,category,oem_number,part_no,ean,price,mrp,image_url,source,fitment,description,year_from,year_to,fuel,hindi_alias,verified_rank,hsn,unit) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(
      14, 'Verified Brake Disc', 'Brembo', 'Upgrades', 'VB-1401', 'VB1401', '', 2100, 2600, '', 'fixture', '', 'Verified brake disc', 2016, 2023, '', '', 3, '', 'pcs');
    const insV = fx.prepare('INSERT INTO vehicles VALUES (?,?,?,?,?,?,?,?)');
    [
      [1, 'Maruti Suzuki', 'Swift', '2011-2023', '1.2L Petrol', 'Petrol', 2011, 2023],
      [2, 'Hyundai', 'Creta', '2015-2024', '1.5L Petrol', 'Petrol', 2015, 2024],
      [3, 'Hyundai', 'i20', '2014-2023', '1.2L Petrol', 'Petrol', 2014, 2023],
      [4, 'Maruti Suzuki', 'Baleno', '2015-2024', '1.2L Petrol', 'Petrol', 2015, 2024],
      [5, 'Toyota', 'Innova', '2016-2024', '2.4L Diesel', 'Diesel', 2016, 2024],
      [6, 'Tata', 'Nexon', '2017-2024', '1.2L Petrol', 'Petrol', 2017, 2024],
      [7, 'TestMotors', 'Zest', '', '1.0L Petrol', 'Petrol', null, null],
      [8, 'Kia', 'Sonet', '', '1.0L Turbo', 'Petrol', 2016, 2019],
    ].forEach((r) => insV.run(...r));
    const insC = fx.prepare('INSERT INTO compat VALUES (?,?,?,?)');
    [[1, 1, null, null], [2, 1, null, null], [3, 2, null, null], [4, 2, null, null], [5, 3, null, null], [5, 1, null, null], [6, 4, null, null], [6, 1, null, null], [7, 2, null, null], [8, 2, null, null], [8, 5, null, null], [8, 6, null, null], [9, 7, 2018, 2020], [10, 8, null, null]].forEach((r) => insC.run(...r));
    fx.exec("INSERT INTO parts_fts(parts_fts) VALUES('rebuild')");
    fx.close();

    cat.__resetCatalogueForTests();
    cat.__setCatalogueDbForTests(shim.__wrap(new Database(fixturePath, { readonly: true })));
    const opened = await cat.openCatalogueDb();
    ok(!!opened, 'catalogue DB opens via injected handle');
    ok(opened && opened.schema.col.name === 'title' && opened.schema.col.oem === 'oem_number' && opened.schema.col.partNumber === 'part_no' && opened.schema.col.barcode === 'ean', 'alias mapping: title/oem_number/part_no/ean');
    ok(!!opened && opened.schema.hasFts === true, 'FTS5 parts_fts detected');
    ok((await cat.getCatalogueCount()) === 14, 'live COUNT(*) over fixture parts (11 original + 3 upgrade rows)');
    const exact = await cat.exactLookupCatalogue('5581063J00');
    ok(exact.length >= 1 && exact[0].matchedOn === 'oem' && exact[0].part.id === '1', 'exact OEM lookup ignores punctuation/case');
    const tok = await cat.lookupCatalogueToken('bp1002');
    ok(!!tok && tok.hit.part.id === '2' && tok.count === 14, 'scanner token lookup: catalogue part-number hit with live count');
    const s1 = await cat.searchCatalogueSemantic('Swift ke brake pad', { limit: 5 });
    ok(s1.items.length >= 1 && (s1.items[0].part.id === '1' || s1.items[0].part.id === '2'), `Hinglish "Swift ke brake pad" top hit is a brake pad (${s1.items[0] && s1.items[0].part.name})`);
    ok(s1.items[0].reasons.some((r) => r.startsWith('Fits Swift')), 'why: Fits Swift (compat)');
    const s2 = await cat.searchCatalogueSemantic('Creta ka aage wala shocker', { limit: 5 });
    ok(s2.items[0] && s2.items[0].part.id === '3', `aage wala shocker -> front absorber first (${s2.items[0] && s2.items[0].part.name})`);
    ok(s2.items[0].reasons.some((r) => r.includes('Synonym')), 'why: synonym chip (shocker)');
    ok(s2.items[0].reasons.some((r) => r.startsWith('Position')), 'why: position chip (front)');
    const s3 = await cat.searchCatalogueSemantic('brek pad swift', { limit: 5 });
    ok(s3.items.slice(0, 3).some((i) => i.part.id === '1' || i.part.id === '2'), 'typo query "brek pad swift" finds brake pad in top 3 (fuzzy pool)');
    const s4 = await cat.searchCatalogueSemantic('shock', { make: 'Hyundai', model: 'Creta', limit: 5 });
    ok(s4.items.length >= 2 && s4.items.every((i) => i.part.fitModels.includes('Creta')), 'make+model compat filter narrows to Creta parts');
    const s5 = await cat.searchCatalogueSemantic('', { category: 'Brakes', limit: 5 });
    ok(s5.items.length === 2, 'category-only browse returns the 2 brake rows');
    const detail = await cat.getCataloguePartDetail('1');
    ok(!!detail && detail.part.compat.length === 1 && detail.part.compat[0].model === 'Swift', 'detail compat list via vehicles join');
    ok(!!detail && detail.similar.some((s) => s.part.id === '2'), 'similar parts include alternate-brand brake pad');
    const draft = semi.cataloguePartToDraft(detail.part);
    ok(draft.sku === 'BP-1001' && draft.oem === '55810-63J00' && draft.price === 850 && draft.mrp === 1100, 'Add-to-Inventory prefill mapping (sku/oem/price/mrp)');
    ok(draft.fitment.includes('Swift'), 'prefill fitment carries compat summary');
    // ── v1.2.1 filters: Year / Type / Model / Part brand / Vehicle brand ──
    const facets121 = await cat.getCatalogueFacets();
    ok(facets121.types.includes('Brakes') && facets121.types.includes('Wipers'), 'facets: types from actual catalogue values');
    ok(facets121.partBrands.includes('Bosch') && facets121.vehicleBrands.includes('Hyundai'), 'facets: part brands and vehicle brands are separate lists');
    ok(facets121.models.includes('Swift') && facets121.years.includes(2018) && facets121.years.includes(2019), 'facets: models + years derived from vehicles/compat/fitment');
    const y1 = await cat.searchCatalogueSemantic('brake pad', { year: 2018, limit: 5 });
    ok(y1.items.length >= 1 && y1.items.some((i) => i.part.id === '1' || i.part.id === '2'), 'year filter via vehicle year text (2011-2023 covers 2018)');
    const y0 = await cat.searchCatalogueSemantic('brake pad', { year: 2025, limit: 5 });
    ok(y0.total === 0, 'year 2025 excludes the 2011-2023 brake pads');
    const ySpark = await cat.searchCatalogueSemantic('spark plug', { year: 2018, limit: 5 });
    ok(ySpark.items.some((i) => i.part.id === '10'), 'year via vehicles.year_from/year_to (2016-2019)');
    const yWiper = await cat.searchCatalogueSemantic('wiper', { year: 2019, limit: 5 });
    ok(yWiper.items.some((i) => i.part.id === '9'), 'year via compat year_from/year_to (2018-2020)');
    const yWiperNo = await cat.searchCatalogueSemantic('wiper', { year: 2023, limit: 5 });
    ok(yWiperNo.total === 0, 'compat years exclude 2023 wiper');
    const yRad = await cat.searchCatalogueSemantic('radiator', { year: 2018, limit: 5 });
    ok(yRad.items.some((i) => i.part.id === '11'), 'year via fitment-text range (rescue fetch + JS match)');
    // Catalogue upgrade: DIRECT parts.year_from/year_to (row 12 has NO compat path at all).
    const dy1 = await cat.searchCatalogueSemantic('led12', { year: 2022, limit: 5 });
    ok(dy1.items.some((i) => i.part.id === '12'), 'year filter reads parts.year_from/year_to directly (2022 within 2020-2024)');
    const dy0 = await cat.searchCatalogueSemantic('led12', { year: 2019, limit: 5 });
    ok(dy0.total === 0, 'direct years exclude 2019 (before year_from)');
    const detailL = await cat.getCataloguePartDetail('12');
    ok(!!detailL && detailL.part.yearFrom === 2020 && detailL.part.yearTo === 2024 && detailL.part.fuel === 'Petrol' && detailL.part.hsn === '8512', 'detail carries direct years/fuel/hsn from upgrade columns');
    const fDiesel = await cat.searchCatalogueSemantic('', { fuel: 'Diesel', limit: 10 });
    ok(fDiesel.items.some((i) => i.part.id === '13') && !fDiesel.items.some((i) => i.part.id === '12'), 'fuel filter keeps diesel part, drops petrol part');
    const facetsUp = await cat.getCatalogueFacets();
    ok((facetsUp.fuels || []).includes('Diesel') && (facetsUp.fuels || []).includes('Petrol'), 'facets expose recorded fuel values');
    const h1 = await cat.searchCatalogueSemantic('हेडलाइट', { limit: 5 });
    ok(h1.items.some((i) => i.part.id === '12'), 'hindi_alias finds the part from a Devanagari query');
    const draftUp = semi.cataloguePartToDraft(detailL.part);
    ok(draftUp.hsn === '8512' && draftUp.unit === 'pcs' && draftUp.year === '2020-2024' && draftUp.sku === 'LED12', 'scan draft carries hsn/unit/direct-year/SKU from catalogue');
    const t1 = await cat.searchCatalogueSemantic('', { type: 'Brakes', limit: 5 });
    ok(t1.items.length === 2, 'type filter browse returns the 2 brake rows');
    const pb1 = await cat.searchCatalogueSemantic('brake pad', { partBrand: 'Bosch', limit: 5 });
    ok(pb1.items.length >= 1 && pb1.items.every((i) => i.part.brand === 'Bosch'), 'part-brand filter keeps only Bosch');
    const pb0 = await cat.searchCatalogueSemantic('brake pad', { vehicleBrand: 'Bosch', limit: 5 });
    ok(pb0.total === 0, 'vehicle-brand=Bosch matches nothing (brands not conflated)');
    const pb2 = await cat.searchCatalogueSemantic('brake pad', { partBrand: 'Hyundai', limit: 5 });
    ok(pb2.total === 0, 'part-brand=Hyundai matches nothing (brands not conflated)');
    const vb1 = await cat.searchCatalogueSemantic('shock', { vehicleBrand: 'Hyundai', model: 'Creta', year: 2020, limit: 5 });
    ok(vb1.items.length >= 2 && vb1.items.every((i) => i.part.fitModels.includes('Creta')), 'vehicle-brand + model + year combined');
    const comb0 = await cat.searchCatalogueSemantic('shock', { model: 'Creta', year: 2030, limit: 5 });
    ok(comb0.total === 0 && comb0.chips.some((c) => c.key === 'model') && comb0.chips.some((c) => c.key === 'year'), 'contradictory year+model -> 0 results with both chips reported');
    const tp1 = await cat.searchCatalogueSemantic('2018 Swift brake pad Bosch', { limit: 5 });
    ok(tp1.items.length >= 1 && tp1.items[0].part.id === '1', 'text query "2018 Swift brake pad Bosch" top hit is the Bosch Swift pad');
    ok(tp1.appliedFilters.partBrand === 'Bosch' && tp1.appliedFilters.yearFrom === 2018 && tp1.appliedFilters.model === 'Swift', 'text query applies year/model/part-brand filters');
    ok(tp1.parsed.partTokens.join(' ') === 'brake pad' && tp1.chips.some((c) => c.key === 'partBrand' && c.source === 'text'), 'text query leaves "brake pad" + removable text chips');
    const tp2 = await cat.searchCatalogueSemantic('2018 Swift brake pad Bosch', { partBrand: 'TVS', limit: 5 });
    ok(tp2.items.length >= 1 && tp2.items.every((i) => i.part.brand === 'TVS') && tp2.chips.find((c) => c.key === 'partBrand').source === 'explicit', 'explicit part brand wins over parsed Bosch');
    const tp3 = await cat.searchCatalogueSemantic('2018 Swift brake pad Bosch', { dismissedParsedFilters: ['year', 'partBrand'], limit: 5 });
    ok(tp3.appliedFilters.yearFrom === undefined && tp3.appliedFilters.partBrand === undefined && tp3.items.length >= 1, 'dismissed parsed chips (year, partBrand) no longer filter');
    const shared = await cat.searchCatalogueSemantic('brake pad', { catalogueFilters: { year: 2018, model: 'Swift', partBrand: 'Bosch' }, limit: 5 });
    ok(shared.items.length >= 1 && shared.items[0].part.id === '1', 'shared catalogueFilters state (Inventory/scanner shape) filters correctly');
    const stokBad = await cat.lookupCatalogueToken('BP-1001', { partBrand: 'TVS' });
    ok(!!stokBad && !!stokBad.excludedByFilters && stokBad.excludedByFilters.part.id === '1', 'scanner catalogue hit excluded by active part-brand filter');
    const stokOk = await cat.lookupCatalogueToken('BP-1001', { partBrand: 'Bosch' });
    ok(!!stokOk && !stokOk.excludedByFilters && stokOk.hit.part.id === '1', 'scanner catalogue hit passes matching filter');
    const emptyLines = semi.describeCatalogueEmptySearch(comb0.chips, 'shock');
    ok(emptyLines.some((l) => l.includes('Model')) && emptyLines.some((l) => l.includes('Year')), 'empty-state explanation names model+year culprits');

    // Invalid / placeholder catalogue must degrade honestly, never crash.
    const badDb = new Database(':memory:');
    badDb.exec('CREATE TABLE something_else (x TEXT)');
    cat.__setCatalogueDbForTests(shim.__wrap(badDb));
    ok((await cat.getCatalogueCount()) === 0, 'invalid catalogue: count 0, no crash');
    const sBad = await cat.searchCatalogueSemantic('brake pad', { limit: 5 });
    ok(sBad.total === 0, 'invalid catalogue: empty search result, no crash');
    ok((await cat.getCataloguePartDetail('1')) === null, 'invalid catalogue: null detail, no crash');
    const zlib = require('zlib');
    const gz = zlib.gzipSync(Buffer.from('SQLite format 3\0-fake-payload'));
    const chunks = [];
    cat.gunzipToChunks(new Uint8Array(gz), (c) => chunks.push(Buffer.from(c)));
    ok(Buffer.concat(chunks).toString().startsWith('SQLite format 3'), 'chunked gunzip roundtrip (placeholder mechanics)');
    cat.__resetCatalogueForTests();
  }


  console.log('== dead stock: 90-day no-movement rule (db.listDeadStock) ==');
  {
    const { db } = freshModules();
    await db.initDB();
    const user = 'Owner';
    const deadItem = await db.addItem({ name: 'Dead Gate', sku: 'DS-1', category: 'Brakes', purchasePrice: 100, sellingPrice: 180, gstRate: 18, minStockLevel: 1 }, 3, user);
    const freshItem = await db.addItem({ name: 'Fresh Item', sku: 'DS-2', category: 'Brakes', purchasePrice: 100, sellingPrice: 180, gstRate: 18, minStockLevel: 1 }, 2, user);
    const zeroItem = await db.addItem({ name: 'Zero Dead', sku: 'DS-3', category: 'Brakes', purchasePrice: 100, sellingPrice: 180, gstRate: 18, minStockLevel: 1 }, 0, user);
    // Backdate the dead item 120 days — its OPENING ledger row moves with it
    // so "last movement" is genuinely 120 days ago (mirrors a shelf-sitter).
    const past = Date.now() - 120 * 86400000;
    const shim = require(path.join(buildDir, 'node_modules', 'expo-sqlite'));
    const raw = globalThis.__HASHMI_TEST_DBS.get('hashmi.db');
    ok(!!raw, 'test db handle reachable for backdating');
    if (raw) {
      const better = new (require('better-sqlite3'))(':memory:'); // dummy to prove module loads
      better.close();
      // The wrapped db only exposes async helpers; use them through db internals
      // instead: getSetting/setSetting cannot touch items, so we go via the
      // registry wrapper's underlying better-sqlite3 by reopening the same
      // in-memory instance is impossible — instead assert via a fresh item
      // whose ledger is backdated through the public adjust path is not
      // available. Fallback: the shim registry stores the wrapper; the real
      // better-sqlite3 handle is closed over inside wrap(). We therefore
      // verify the rule on rows we CAN control: create the items, then use
      // the wrapper execAsync on raw SQL.
      await raw.execAsync(`UPDATE items SET created_at=${past} WHERE id='${deadItem.id}'`);
      await raw.execAsync(`UPDATE stock_ledger SET created_at=${past} WHERE item_id='${deadItem.id}'`);
    }
    const dead = await db.listDeadStock(90);
    const hit = dead.find((d) => d.itemId === deadItem.id);
    ok(!!hit, 'dead-stock list includes the 120-day unsold item');
    ok(hit && hit.ageDays >= 119, `dead-stock age computed: ${hit && hit.ageDays}`);
    ok(hit && hit.costValue === 300, `dead-stock locked value: ${hit && hit.costValue}`);
    ok(!dead.some((d) => d.itemId === freshItem.id), 'fresh item is not dead stock');
    ok(!dead.some((d) => d.itemId === zeroItem.id), 'zero-qty item is not dead stock');
    const earn = await db.getEarnings(Date.now() - 86400000, Date.now());
    ok(Array.isArray(earn.deadStock), 'earnings deadStock slice still present');
  }


  console.log('== catalogue/inventory separation + outbox poison health ==');
  {
    const { db } = freshModules();
    await db.initDB();
    const user = 'Owner';
    // Catalogue reference entry (scan/import path) — must NEVER enqueue.
    const ref = await db.upsertCatalogEntry({ name: 'Ref Pad', code: 'REF-1', sku: 'REF-1', brand: 'Bosch', category: 'Brakes', price: 250 }, user);
    ok(!!ref.entry, 'catalogue reference entry saved locally');
    let box = await db.listOutbox(200);
    ok(!box.some((e) => e.tableName === 'part_catalog'), 'catalogue entry produced NO outbox rows');
    // Inventory copy (the AddPart confirm path) — MUST enqueue items.
    const inv = await db.addItem({ name: 'Ref Pad', sku: 'REF-1', brand: 'Bosch', category: 'Brakes', purchasePrice: 180, sellingPrice: 250, gstRate: 18, minStockLevel: 1 }, 4, user);
    box = await db.listOutbox(200);
    ok(box.some((e) => e.tableName === 'items' && e.recordId === inv.id), 'inventory copy queued for sync (items row)');
    ok(box.some((e) => e.tableName === 'stock_ledger'), 'opening stock queued for sync (stock_ledger row)');
    ok(!box.some((e) => e.tableName === 'part_catalog'), 'still zero catalogue rows in outbox after inventory add');
    // Legacy catalogue rows from older builds are purged on demand/init.
    const raw = globalThis.__HASHMI_TEST_DBS.get('hashmi.db');
    ok(!!raw, 'test db handle reachable for legacy-row simulation');
    if (raw) {
      await raw.execAsync(`INSERT INTO outbox(id,table_name,record_id,op,payload,attempts,last_error,created_at) VALUES('legacy-cat-1','part_catalog','seed-99','upsert','{}',0,'',1)`);
      const purged = await db.purgeCatalogOutbox();
      ok(purged >= 1, `legacy catalogue outbox rows purged (${purged})`);
      box = await db.listOutbox(200);
      ok(!box.some((e) => e.tableName === 'part_catalog'), 'outbox clean of catalogue rows after purge');
      // Poison-row health: attempts>=8 reads as stuck with its error visible.
      await raw.execAsync(`INSERT INTO outbox(id,table_name,record_id,op,payload,attempts,last_error,created_at) VALUES('poison-1','items','bad-1','upsert','{}',8,'RLS violation: forged shop',9999999999999)`);
      const health = await db.getOutboxHealth();
      ok(health.stuck >= 1, `stuck poison row counted (${health.stuck})`);
      ok(health.lastError.includes('RLS violation'), `last error surfaced for backend card (${health.lastError.slice(0, 40)})`);
      ok(health.pending >= 1, `pending count sane (${health.pending})`);
      await raw.execAsync(`DELETE FROM outbox WHERE id='poison-1'`);
    }
    // Full-backup enqueue must skip catalogue tables entirely.
    const n = await db.enqueueAllForPush();
    box = await db.listOutbox(1000);
    ok(n > 0 && !box.some((e) => e.tableName === 'part_catalog'), 'enqueueAllForPush never queues part_catalog');
  }


  console.log('== scan flow: location suggestion + shop price map + catalogue never enqueues (v1.2.1 scan-flow pass) ==');
  {
    const { db } = freshModules();
    await db.initDB();
    const user = 'Owner';
    const stocked = await db.addItem({ name: 'Location Pad', sku: 'LOC-1', barcode: '890LOC1', oem: 'LOC-OEM-1', brand: 'Bosch', category: 'Brakes', purchasePrice: 100, sellingPrice: 150, gstRate: 18, minStockLevel: 1, warehouse: 'Main Shop', rack: 'Rack A', shelf: 'Shelf 1', bin: 'Bin 1' }, 3, user);
    // Same-part suggestion: matched by barcode and by OEM, editable, labelled.
    const s1 = await db.getLocationSuggestion(['890LOC1'], 'Other Name');
    ok(s1.bin === 'Bin 1' && s1.reason.includes('already stocked'), 'location suggestion: same part (barcode) spot reused with reason');
    const s2 = await db.getLocationSuggestion(['LOC-OEM-1'], '');
    ok(s2.warehouse === 'Main Shop' && s2.shelf === 'Shelf 1', 'location suggestion: same part (OEM) spot reused');
    // Unknown part: falls back to the shop's last-used location, honestly labelled.
    const s3 = await db.getLocationSuggestion(['UNKNOWN-404'], 'Nope');
    ok(!s3.reason || s3.reason.includes('Last used') || s3.reason.includes('stocked'), 'unknown part gets last-used suggestion or honest empty (never a fake spot)');
    // Shop price override map: inventory price keyed by normalised identifiers.
    const pm = await db.getInventoryPriceMap();
    ok(pm.get('LOC1') && pm.get('LOC1').sellingPrice === 150 && pm.get('LOC1').itemId === stocked.id, 'inventory price map keys sku/barcode/oem → shop price');
    ok(pm.get('890LOC1') && pm.get('890LOC1').qty === 3, 'price map carries live qty for the override label');
    // Scan-flow end-to-end (DB level): catalogue hit → inventory save enqueues ONLY the inventory copy.
    const boxBefore = await db.listOutbox(200);
    ok(!boxBefore.some((e) => e.tableName === 'part_catalog'), 'zero catalogue rows in outbox before scan save');
    const created = await db.addItem({ name: 'LED Headlamp Bulb', sku: 'LED12', oem: 'LED-LED12', barcode: '8801234567812', brand: 'Philips', category: 'Upgrades', hsn: '8512', unit: 'pcs', year: '2020-2024', purchasePrice: 700, sellingPrice: 900, gstRate: 18, minStockLevel: 1, warehouse: s1.warehouse, rack: s1.rack, shelf: s1.shelf, bin: s1.bin }, 2, user);
    const boxAfter = await db.listOutbox(200);
    ok(boxAfter.some((e) => e.tableName === 'items' && e.recordId === created.id), 'scan save enqueued the INVENTORY copy for sync');
    ok(!boxAfter.some((e) => e.tableName === 'part_catalog'), 'catalogue itself still never enqueues after scan save');
    const got = await db.getItem(created.id);
    ok(!!got && got.hsn === '8512' && got.unit === 'pcs' && got.bin === 'Bin 1' && got.sku === 'LED12', 'saved inventory row carries catalogue hsn/unit + suggested location + SKU');
  }

  
  // ── Stage-2 audit-fix regressions (A1 helpers, A3, A8, A10, A12, A13, A15) ──
  console.log('== Stage-2 audit-fix regressions ==');
  {
    const db = require(path.join(buildDir, 'db.js'));
    const user = 'Stage2 Tester';
    const now = 1700000000000;
    ok(db.cappedWatermark(now + 1000000000, now) === now, 'A1 future watermark capped at local now');
    ok(db.cappedWatermark(0, now) === 0, 'A1 zero watermark stays zero (first sync pulls all)');
    ok(db.cappedWatermark(now - 5000, now) === now - 5000, 'A1 honest past watermark unchanged');
    ok(db.pullWindowStart(now + 1000000000, now) === now - db.PULL_OVERLAP_MS, 'A1 pull window = capped watermark minus overlap');
    ok(db.pullWindowStart(1000, now) === 0, 'A1 pull window never goes negative');

    const neg = await db.addItem({ name: 'Negative Price Probe', sku: 'NEG-1', purchasePrice: -100, sellingPrice: -50, mrp: -5, gstRate: 18, unit: 'pcs' }, 3, user);
    ok(neg.purchasePrice === 0 && neg.sellingPrice === 0 && neg.mrp === 0, `A10 addItem clamps negative prices to 0 (got ${neg.purchasePrice}/${neg.sellingPrice}/${neg.mrp})`);
    const negUpd = await db.updateItem(neg.id, { sellingPrice: -9, purchasePrice: -1 }, user);
    ok(negUpd.sellingPrice === 0 && negUpd.purchasePrice === 0, 'A10 updateItem clamps negative prices to 0');
    const pos = await db.updateItem(neg.id, { sellingPrice: 250, purchasePrice: 100, mrp: 300 }, user);
    ok(pos.sellingPrice === 250 && pos.purchasePrice === 100 && pos.mrp === 300, 'A10 positive prices unaffected by the clamp');

    const t1 = await db.addItem({ name: 'Twin A', sku: 'DUP-9', sellingPrice: 10, gstRate: 18, unit: 'pcs' }, 1, user);
    const t2 = await db.addItem({ name: 'Twin B', sku: 'dup-9', sellingPrice: 20, gstRate: 18, unit: 'pcs' }, 1, user);
    ok((await db.findItemsByCodeAll('DUP-9')).length === 2, 'A12 findItemsByCodeAll finds both SKU twins (case-insensitive)');
    const excl = await db.findItemsByCodeAll('DUP-9', t1.id);
    ok(excl.length === 1 && excl[0].id === t2.id, 'A12 excludeId drops self (edit-save warning)');
    ok((await db.findItemsByCodeAll('')).length === 0, 'A12 empty code -> no twins');

    await db.addItem({ name: '100% Gasket', sku: 'G1', sellingPrice: 10, gstRate: 18, unit: 'pcs' }, 1, user);
    await db.addItem({ name: '100X Gasket', sku: 'GX', sellingPrice: 10, gstRate: 18, unit: 'pcs' }, 1, user);
    const pct = await db.listItems({ query: '100% Gasket' });
    ok(pct.length === 1 && pct[0].sku === 'G1', `A13 % in search text matches literally (got ${pct.map((x) => x.sku).join(',') || 'none'})`);
    await db.addItem({ name: 'Underscore Part', sku: 'A_B-1', sellingPrice: 10, gstRate: 18, unit: 'pcs' }, 1, user);
    await db.addItem({ name: 'Plain Part', sku: 'AXB-1', sellingPrice: 10, gstRate: 18, unit: 'pcs' }, 1, user);
    const und = await db.listItems({ query: 'A_B-1' });
    ok(und.length === 1 && und[0].sku === 'A_B-1', 'A13 _ in search text matches literally');
    const back = await db.listItems({ query: '\\' });
    ok(back.length === 0, 'A13 lone backslash search matches nothing (escape char itself escaped)');

    const photoItem = await db.addItem({ name: 'Photo Part', sku: 'PH-1', sellingPrice: 10, gstRate: 18, unit: 'pcs', photoUri: 'file:///data/local/photo.jpg' }, 1, user);
    const dump = await db.exportAllData();
    const remoteRow = dump.tables.items.find((r) => r.id === photoItem.id);
    ok(!!remoteRow && remoteRow.photo_uri === 'file:///data/local/photo.jpg', 'A3 baseline: local export carries the file:// photo');
    remoteRow.photo_uri = null; remoteRow.name = 'Photo Part Renamed'; remoteRow.updated_at = Date.now() + 60000;
    const applied = await db.applyRemoteRow('items', remoteRow);
    const afterPhoto = await db.getItem(photoItem.id);
    ok(applied === 'applied' && afterPhoto.name === 'Photo Part Renamed' && afterPhoto.photoUri === 'file:///data/local/photo.jpg', 'A3 null remote photo preserves local photo while other fields apply');

    const stale = { ...remoteRow, name: 'Stale Name', updated_at: 1, photo_uri: null };
    const skipped = await db.applyRemoteRow('items', stale);
    const afterStale = await db.getItem(photoItem.id);
    ok(skipped === 'skipped' && afterStale.name === 'Photo Part Renamed', 'A15 older remote row skipped (single updated_at||created_at LWW)');

    let a8msg = '';
    try {
      await db.importAllData({ format: 'hashmi-backup-v1', tables: { items: [{ id: 'x', name: 'y'.repeat(33 * 1024 * 1024) }] } }, 'merge');
    } catch (e) { a8msg = String(e && e.message || e); }
    ok(/too large/i.test(a8msg), `A8 oversized backup rejected before any write (${a8msg.slice(0, 60)})`);
  }

  console.log(`\nTOTAL: ${passes} passed, ${failures} failed`);
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error('HARNESS ERROR:', e); process.exit(2); });
