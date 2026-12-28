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
  `npx tsc src/db.ts --ignoreConfig --outDir "${buildDir}" --module commonjs --target es2020 --moduleResolution bundler --esModuleInterop --skipLibCheck`,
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
exports.openDatabaseAsync = async (name) => {
  if (!registry.has(name)) registry.set(name, wrap(new Database(':memory:')));
  return registry.get(name);
};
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
      ok(tc && tc.op === 'upsert' && +tc.payload.deleted_at > 0, 'catalog delete enqueues upsert tombstone');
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

  console.log(`\nTOTAL: ${passes} passed, ${failures} failed`);
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error('HARNESS ERROR:', e); process.exit(2); });
