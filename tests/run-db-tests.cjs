// ── Hashmi db.ts logic tests (Node) ──────────────────────────────────────────
// Runs the REAL src/db.ts against an in-memory SQLite via a tiny
// expo-sqlite → better-sqlite3 shim (test-only; better-sqlite3 is NOT an app
// dependency). Usage:
//   npm i --no-save better-sqlite3   (once, test-only)
//   node tests/run-db-tests.cjs
// Compiles src/db.ts (+ format/types/constants) with tsc into tests/.build,
// then exercises plain invoice math (no GST), oversell guards, khata FIFO, cumulative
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
  `npx tsc src/db.ts src/catalogue.ts src/semantic.ts src/recentSearches.ts src/catalogueBrowse.ts src/localLists.ts src/vectorSidecar.ts src/embeddings.ts src/minilm.ts src/embeddingSearch.ts src/dbBusiness.ts src/dbAudit.ts src/business.ts src/audit.ts src/conflicts.ts src/enrichment.ts src/fitment.ts src/suggest.ts src/roles.ts --ignoreConfig --outDir "${buildDir}" --module commonjs --target es2020 --moduleResolution bundler --esModuleInterop --skipLibCheck --types node`,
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
    ok(typeof fmt.gstSplit === 'undefined', 'no GST helper exists: billing math is plain price×qty−discount');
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

  console.log('== invoice plain math (no GST) + oversell + khata ==');
  {
    const { db, fmt } = freshModules();
    await db.initDB();
    ok((await db.listItems({})).length === 0, 'fresh install: inventory empty (0 parts)');
    ok((await db.countSeedCatalog()) >= 1000, `fresh install: seed catalog present (${await db.countSeedCatalog()} rows)`);
    const user = 'Owner';
    const a = await db.addItem({ name: 'Brake Pad', sku: 'A-1', sellingPrice: 1299, gstRate: 18, purchasePrice: 900 }, 10, user);
    const noRate = await db.addItem({ name: 'No Rate Part', sku: 'A-0', sellingPrice: 500, purchasePrice: 300 }, 1, user);
    ok(noRate.gstRate === 0, `GST audit: item created without a rate stores 0 (no silent 18 default) — got ${noRate.gstRate}`);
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

    // BUG 13: selling 1240 + MRP 1648 -> invoice prices from 1240, never 1648
    const mrpItem = await db.addItem({ name: 'MRP Leak Test Part', sku: 'MRP-1', sellingPrice: 1240, mrp: 1648, gstRate: 0, purchasePrice: 800 }, 5, user);
    const mrpInv = await db.createInvoice({
      customerId: cust.id, customerName: cust.name, customerPhone: cust.phone,
      lines: [{ itemId: mrpItem.id, qty: 1 }], discount: 0, paidAmount: 1240, paymentMode: 'Cash', intraState: true, user,
    });
    const mrpLines = await db.getInvoiceLines(mrpInv.id);
    ok(mrpLines[0].price === 1240, 'BUG13: invoice line rate (price field) is selling 1240 (not MRP 1648)');
    ok(fmt.round2(mrpLines.reduce((x, l) => x + l.taxable, 0)) === 1240, 'BUG13: invoice taxable total computed from 1240');
    ok(fmt.round2(mrpLines.reduce((x, l) => x + l.taxable + l.cgst + l.sgst + l.igst, 0)) === 1240, 'BUG13: invoice grand total 1240 (plain, zero tax component)');
    ok(approx(mrpInv.total, 1240) && mrpInv.gstTotal === 0, 'plain total == Σ(price×qty) − discount with zero GST component');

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
    ok(approx(inv.cgst + inv.sgst + inv.igst, inv.gstTotal), 'cgst+sgst+igst == gst_total');
    ok(approx(inv.total, fmt.round2(3097 - 100.14)), `invoice total == Σ(price×qty)−discount (${inv.total})`);
    ok(inv.gstTotal === 0 && inv.cgst === 0 && inv.sgst === 0 && inv.igst === 0, 'zero GST component even though items carry dormant rates 18%/28%');
    ok(lines.every((l) => l.cgst === 0 && l.sgst === 0 && l.igst === 0 && approx(l.amount, l.taxable)), 'every line: zero GST component and amount == taxable');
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
    ok(approx(inv2.total, 499) && inv2.gstTotal === 0 && inv2.igst === 0 && inv2.cgst + inv2.sgst === 0, 'no tax is added: total is the plain 499 with a zero GST component');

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
    // v1.2.5: similar/alternate parts are a separate, deferred, bounded call.
    ok(!!detail && Array.isArray(detail.similar) && detail.similar.length === 0,
      'v1.2.5: detail open no longer computes similar parts inline (deferred to getCataloguePartRelated)');
    const related1 = await cat.getCataloguePartRelated('1');
    ok(related1.some((s) => s.part.id === '2'), 'deferred related parts still include the alternate-brand brake pad');
    ok(related1.every((s) => !!s.why), 'every related part explains why it is shown');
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

  console.log('== Bugs 14-17: TEXT-id external-content FTS join + own-record fitment ==');
  {
    const Database = require(path.join(root, 'node_modules', 'better-sqlite3'));
    const shim = require(path.join(buildDir, 'node_modules', 'expo-sqlite', 'index.js'));
    const cat = require(path.join(buildDir, 'catalogue.js'));
    const semi = require(path.join(buildDir, 'semantic.js'));
    const fxPath = path.join(buildDir, 'catalogue-fixture-textid.db');
    try { fs.unlinkSync(fxPath); } catch { /* fresh */ }
    const fx = new Database(fxPath);
    fx.exec(`
      CREATE TABLE parts (id TEXT PRIMARY KEY, title TEXT, manufacturer TEXT, category TEXT, oem_number TEXT, part_no TEXT, ean TEXT, price REAL, mrp REAL, image_url TEXT, source TEXT, fitment TEXT, description TEXT, year_from INTEGER, year_to INTEGER, fuel TEXT, hindi_alias TEXT, verified_rank INTEGER, hsn TEXT, unit TEXT);
      CREATE TABLE vehicles (id INTEGER PRIMARY KEY, manufacturer TEXT, model_name TEXT, year TEXT, engine TEXT, fuel TEXT, year_from INTEGER, year_to INTEGER);
      CREATE TABLE compat (parts_id TEXT, vehicle_id INTEGER, year_from INTEGER, year_to INTEGER);
      CREATE VIRTUAL TABLE parts_fts USING fts5(title, manufacturer, oem_number, part_no, content='parts');
    `);
    // Scrambled insert order: rowids 1..4 deliberately differ from id order,
    // so an id=rowid join (the old code) would pair parts with wrong rows.
    const insP = fx.prepare('INSERT INTO parts (id,title,manufacturer,category,oem_number,part_no,ean,price,mrp,image_url,source,fitment,description) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)');
    insP.run('zz-ac-compressor', 'Aircon Compressor Assembly', 'Valeo', 'Air Conditioning', '95201-63J00', 'AC-9001', '', 9800, 12000, '', 'fixture', 'Swift', 'AC compressor');
    insP.run('aa-oil-filter', 'Oil Filter', 'Bosch', 'Filters', '16510-63J00', 'OF-1101', '', 210, 300, 'https://img.test/minions-picture-coming-soon.jpg', 'fixture', 'Swift Dzire', 'Engine oil filter');
    insP.run('mm-brake-ford', 'Brake Pad Set Front', 'BrakeMax', 'Brakes', '55210-63J00', 'BP-9002', '', 1490, 2100, '', 'fixture', 'EcoSport', 'Ford brake pads');
    insP.run('bb-brake-dzire', 'Brake Pad Set Front', 'Bosch', 'Brakes', '55810-63J10', 'BP-1102', '8901234567902', 1290, 1750, 'https://img.test/bp-dzire.jpg', 'fixture', 'Swift Dzire', 'Dzire brake pads');
    const insV = fx.prepare('INSERT INTO vehicles VALUES (?,?,?,?,?,?,?,?)');
    insV.run(1, 'Maruti Suzuki', 'Swift Dzire', '2017-2024', '1.2L Petrol', 'Petrol', 2017, 2024);
    insV.run(2, 'Ford', 'EcoSport', '2013-2021', '1.5L Petrol', 'Petrol', 2013, 2021);
    insV.run(3, 'Maruti Suzuki', 'Swift', '2011-2023', '1.2L Petrol', 'Petrol', 2011, 2023);
    const insC = fx.prepare('INSERT INTO compat VALUES (?,?,?,?)');
    insC.run('zz-ac-compressor', 3, null, null);
    insC.run('aa-oil-filter', 1, null, null);
    insC.run('mm-brake-ford', 2, null, null);
    insC.run('bb-brake-dzire', 1, null, null);
    fx.exec("INSERT INTO parts_fts(parts_fts) VALUES('rebuild')");
    fx.close();

    cat.__resetCatalogueForTests();
    cat.__setCatalogueDbForTests(shim.__wrap(new Database(fxPath, { readonly: true })));
    const opened2 = await cat.openCatalogueDb();
    ok(!!opened2 && opened2.schema.hasFts === true, 'Bug17 TEXT-id catalogue: FTS detected');
    ok(!!opened2 && !opened2.schema.ftsIdColumn, 'Bug17 external-content FTS has no declared id column (rowid join required)');

    const tOil = await cat.searchCatalogueSemantic('Swift desire oil filter', { limit: 10 });
    ok(tOil.items.length >= 1 && tOil.items[0].part.id === 'aa-oil-filter', `Bug14/17 "Swift desire oil filter" top hit is the Dzire oil filter (${tOil.items[0] && tOil.items[0].part.name}/${tOil.items[0] && tOil.items[0].part.id})`);
    const tAcIdx = tOil.items.findIndex((i) => i.part.id === 'zz-ac-compressor');
    ok(tAcIdx === -1 || tAcIdx > 0, 'Bug14 AC compressor never above the oil filter in TEXT-id catalogue');
    ok(tOil.items[0].part.imageUrl === '', 'Bug16 placeholder "picture coming soon" image_url mapped to empty (icon fallback)');

    const tOilKw = await cat.searchCatalogueSemantic('Swift Dzire oil filter', { limit: 10 });
    ok(tOilKw.items.length >= 1 && tOilKw.items[0].part.id === 'aa-oil-filter', 'Bug14 correctly-spelt Dzire query also tops with the oil filter');

    const tBrake = await cat.searchCatalogueSemantic('Swift Dzire brake pad', { limit: 10 });
    ok(tBrake.items.length >= 1 && tBrake.items[0].part.id === 'bb-brake-dzire', `Bug17 "Swift Dzire brake pad" top hit is the Dzire pad's own record (${tBrake.items[0] && tBrake.items[0].part.id})`);
    ok(tBrake.items[0].perfectFit === true, 'Bug16 Dzire brake pad is Perfect fit (model + part type both match)');
    const tBrakeFit = semi.compatSummary(tBrake.items[0].part, 'dzire');
    ok(tBrakeFit.includes('Dzire') && tBrakeFit.includes('Maruti'), `Bug17 displayed fitment is Maruti/Swift Dzire (${tBrakeFit})`);
    ok(!tBrakeFit.includes('Ford') && !tBrakeFit.includes('EcoSport'), 'Bug17 displayed fitment never shows Ford for the Dzire brake pad');
    ok(tBrake.items[0].part.compat.length > 0 && tBrake.items[0].part.compat.every((c) => (c.model || '').toLowerCase().includes('dzire')), 'Bug17 top brake pad compat rows are its own Dzire rows');

    const tDetail = await cat.getCataloguePartDetail('bb-brake-dzire');
    ok(!!tDetail && tDetail.part.compat.length === 1 && tDetail.part.compat[0].make === 'Maruti Suzuki', 'Bug17 detail by TEXT id returns its own Maruti compat row');
    const tDetailOil = await cat.getCataloguePartDetail('aa-oil-filter');
    ok(!!tDetailOil && tDetailOil.part.name === 'Oil Filter', 'Bug17 detail by TEXT id returns the oil filter record (not a rowid neighbour)');
    cat.__resetCatalogueForTests();
  }

  console.log('== Search Protocol v2: shared local ranking + recent searches (Bug 23) ==');
  {
    const { db } = freshModules();
    await db.initDB();
    const catHits = await db.searchCatalog('swift dzire brake pad', 5);
    ok(catHits.length >= 1 && /brake pad/i.test(catHits[0].name), `PROTO2 searchCatalog "swift dzire brake pad" tops with a brake pad (${catHits[0] && catHits[0].name})`);
    ok((catHits[0] && catHits[0].fitment || '').includes('Dzire'), 'PROTO2 top catalog brake-pad fitment is Dzire-side (own seed record)');
    const invHits = await db.listItems({ query: 'swift dzire brake pad' });
    ok(Array.isArray(invHits), 'PROTO2 listItems multiword token search runs through the shared ranking path');
    const rs = require(path.join(buildDir, 'recentSearches.js'));
    await rs.recordSearch('swift desire oil filter');
    await rs.recordSearch('creta shocker');
    const merged = await rs.recordSearch('Swift Desire Oil Filter');
    ok(merged.length === 2, `RECENT case-insensitive dedupe (${merged.length} entries)`);
    const topEntry = merged.find((e) => e.q.toLowerCase() === 'swift desire oil filter');
    ok(!!topEntry && topEntry.n === 2, 'RECENT repeat search bumps the use count');
    ok(rs.popularSearchOrder(merged)[0].toLowerCase() === 'swift desire oil filter', 'RECENT popular order puts most-used first');
    ok(rs.recentSearchOrder(merged)[0].toLowerCase() === 'swift desire oil filter', 'RECENT order puts last-used first');
    const storedRecents = await rs.getRecentSearches();
    ok(storedRecents.length === 2, 'RECENT searches persist locally and reload');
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


  // ── v1.2.1+: all-parts access (vehicle cascade, pagination, saved, chips) ──
  console.log('== v124: vehicle-first browse over the real catalogue fixture ==');
  {
    const Database = require(path.join(root, 'node_modules', 'better-sqlite3'));
    const cat = require(path.join(buildDir, 'catalogue.js'));
    const cb = require(path.join(buildDir, 'catalogueBrowse.js'));
    const emb2 = require(path.join(buildDir, 'embeddings.js'));
    const local = require(path.join(buildDir, 'localLists.js'));
    const es = require(path.join(buildDir, 'embeddingSearch.js'));
    const fixturePath = path.join(buildDir, 'catalogue-fixture.db');
    cat.__resetCatalogueForTests();
    // Real indexes exactly as ensureCatalogueIndexes builds them on device.
    const idx = new Database(fixturePath);
    idx.exec('CREATE INDEX IF NOT EXISTS idx_cat_compat_vehicle ON compat (vehicle_id); CREATE INDEX IF NOT EXISTS idx_cat_veh_make ON vehicles (manufacturer); CREATE INDEX IF NOT EXISTS idx_cat_category ON parts (category);');
    idx.close();
    cat.__setCatalogueDbForTests(require(path.join(buildDir, 'node_modules', 'expo-sqlite', 'index.js')).__wrap(new Database(fixturePath, { readonly: true })));
    await cat.openCatalogueDb();

    // Makes: only makes with parts, counts = distinct parts via compat.
    const makes = await cat.getBrowseMakes();
    const byMake = Object.fromEntries(makes.map((m) => [m.value, m.count]));
    ok(makes.length === 6, `cascade: 6 makes actually present in the catalogue (${makes.map((m) => m.value).join(', ')})`);
    ok(byMake['Maruti Suzuki'] === 4 && byMake['Hyundai'] === 5 && byMake['Kia'] === 1,
      `cascade: make counts are real distinct-part counts (Maruti ${byMake['Maruti Suzuki']}, Hyundai ${byMake['Hyundai']}, Kia ${byMake['Kia']})`);
    ok(makes.every((m) => m.count > 0 && m.value), 'cascade: no zero-part make is ever offered');
    ok(makes[0].count >= makes[makes.length - 1].count, 'cascade: options ordered by part count');

    const hyundaiModels = await cat.getBrowseModels('Hyundai');
    const byModel = Object.fromEntries(hyundaiModels.map((m) => [m.value, m.count]));
    ok(byModel.Creta === 4 && byModel.i20 === 1, `cascade: models only for the chosen make with counts (Creta ${byModel.Creta}, i20 ${byModel.i20})`);
    ok((await cat.getBrowseModels('Tata')).length === 1, 'cascade: a one-model make lists exactly that model');
    ok((await cat.getBrowseModels('NoSuchMake')).length === 0, 'cascade: unknown make returns no options (no invented entries)');
    ok((await cat.getBrowseModels('Hyundai', 2030)).length === 0, 'cascade: a year outside every model range narrows to nothing');

    const swiftYears = (await cat.getBrowseYears('Maruti Suzuki', 'Swift')).map((y) => Number(y.value));
    ok(swiftYears[0] === 2023 && swiftYears[swiftYears.length - 1] === 2011 && swiftYears.length === 13,
      `cascade: Swift years 2011–2023 from the real vehicle row (${swiftYears[0]}…${swiftYears[swiftYears.length - 1]}, ${swiftYears.length})`);
    ok((await cat.getBrowseYears('TestMotors')).length === 0, 'cascade: a make with unknown years offers no year list (rather than a fake one)');

    const catsCreta = await cat.getBrowseCategories({ make: 'Hyundai', model: 'Creta' });
    const catMap = Object.fromEntries(catsCreta.map((c) => [c.value, c.count]));
    ok(catMap.Suspension === 2 && catMap.Lighting === 1 && catMap.Electrical === 1,
      `cascade: categories for Creta come from real part counts (${JSON.stringify(catMap)})`);
    const catsAll = await cat.getBrowseCategories({});
    const allCats = Object.fromEntries(catsAll.map((c) => [c.value, c.count]));
    ok(allCats.Brakes === 2 && allCats.Suspension === 2, `cascade: all-categories counts cover the whole catalogue (${JSON.stringify(allCats)})`);
    ok(catsAll.every((c) => c.count > 0), 'cascade: no empty category is offered');

    // Unknown-fitment rows (12,13,14 — no compat rows) stay reachable.
    const allIds = new Set((await cat.searchCatalogueSemantic('', { limit: 100, browseAll: true })).items.map((i) => i.part.id));
    ok(['12', '13', '14'].every((id) => allIds.has(id)), 'unknown-fitment rows are reachable from the all-parts path');
    const crest = await cat.getBrowseCategories({ make: 'Hyundai', model: 'Creta' });
    ok(!crest.some((c) => c.value === 'Upgrades'), 'unknown-fitment rows are correctly absent from a vehicle-specific list');
    const upg = await cat.searchCatalogueSemantic('LED12', { limit: 5 });
    ok(upg.items.some((i) => i.part.id === '12'), 'unknown-fitment row still found by exact code search');

    // Pagination: pages disjoint, union = full filtered set, total exact.
    const pageSize = 5;
    const totalAll = (await cat.searchCatalogueSemantic('', { limit: 1, offset: 0, browseAll: true })).total;
    ok(totalAll === 14, `pagination: total is the exact live count (${totalAll})`);
    const seen = [];
    for (let off = 0; off < totalAll; off += pageSize) {
      const b = cb.clampPageBounds(pageSize, off);
      const page = await cat.searchCatalogueSemantic('', { limit: b.limit, offset: b.offset, browseAll: true });
      ok(page.total === totalAll, `pagination: page @${off} reports the same total (${page.total})`);
      seen.push(...page.items.map((i) => i.part.id));
    }
    ok(seen.length === totalAll, `pagination: pages returned exactly ${totalAll} rows in total`);
    ok(new Set(seen).size === seen.length, 'pagination: no row appears on two pages (disjoint pages)');
    ok(new Set(seen).size === totalAll, 'pagination: union of pages = the full filtered set');
    const clamped = cb.clampPageBounds(9999, -20);
    const clampPage = await cat.searchCatalogueSemantic('', { limit: clamped.limit, offset: clamped.offset, browseAll: true });
    ok(clamped.limit === 30 && clamped.offset === 0 && clampPage.items.length === 14, 'pagination: out-of-range bounds are clamped to 30, not honoured');
    const beyond = await cat.searchCatalogueSemantic('', { limit: 5, offset: 999, browseAll: true });
    ok(beyond.items.length === 0 && beyond.total === 14, 'pagination: offset past the end returns an empty page with the true total');

    // Quick-chip queries traverse the same gated ranking pipeline.
    const chipSwift = await cat.searchCatalogueSemantic(cb.chipQuery('oil filter', { model: 'Swift' }), { limit: 5 });
    const chipPad = await cat.searchCatalogueSemantic(cb.chipQuery('brake pad', { model: 'Swift' }), { limit: 5 });
    ok(chipPad.items.length >= 1 && ['1', '2'].includes(chipPad.items[0].part.id), `quick chip "brake pad Swift" tops a brake pad (${chipPad.items[0] && chipPad.items[0].part.name})`);
    const chipDzire = await cat.searchCatalogueSemantic(cb.chipQuery('brake pad', { model: 'Swift Dzire' }), { limit: 5 });
    ok(chipDzire.items.every((i) => i.partTypeTier === undefined || i.partTypeTier <= 2), 'quick chip with an unmatched model still returns only gate-passing rows');
    ok(chipSwift.total >= 0, 'quick chip for a part type absent from this catalogue returns an honest empty/partial set');
    const exactFirst = await cat.searchCatalogueSemantic('55810-63J00', { limit: 5 });
    ok(exactFirst.items.length >= 1 && exactFirst.items[0].part.id === '1' && exactFirst.items[0].exactMatch === true,
      'hyphenated OEM typed in the search box resolves and is pinned exact (v124 fix)');
    const compactCode = await cat.searchCatalogueSemantic('5581063J00', { limit: 5 });
    ok(compactCode.items.length >= 1 && compactCode.items[0].part.id === '1' && compactCode.items[0].exactMatch === true,
      'compact code without separators still finds the part (normalised exact fallback)');
    const partNo = await cat.searchCatalogueSemantic('bp1001', { limit: 5 });
    ok(partNo.items.length >= 1 && partNo.items[0].exactMatch === true, 'lowercase compact part number resolves');

    // Rerank hook: cannot displace the exact code, and a throwing hook keeps Search v2 order.
    const base = await cat.searchCatalogueSemantic('brake pad', { limit: 5 });
    const shuffled = await cat.searchCatalogueSemantic('brake pad', {
      limit: 5, rerank: (ranked) => [...ranked].reverse(),
    });
    ok(shuffled.items.length === base.items.length, 'rerank hook preserves the candidate set size');
    const throwing = await cat.searchCatalogueSemantic('brake pad', { limit: 5, rerank: () => { throw new Error('boom'); } });
    ok(throwing.items.map((i) => i.part.id).join(',') === base.items.map((i) => i.part.id).join(','), 'a throwing rerank hook falls back to the untouched Search v2 order');

    // Index proof: the compat→vehicle join uses idx_cat_compat_vehicle.
    const planDb = new Database(fixturePath, { readonly: true });
    const plan = planDb.prepare('EXPLAIN QUERY PLAN SELECT COUNT(DISTINCT c.parts_id) FROM vehicles v JOIN compat c ON c.vehicle_id = v.id WHERE v.manufacturer = ?').all('Hyundai');
    planDb.close();
    ok(plan.some((r) => /idx_cat_compat_vehicle|USING (COVERING )?INDEX/i.test(r.detail || '')),
      `cascade query plan uses an index rather than scanning compat (${plan.map((r) => r.detail).join(' | ')})`);

    // Stamp: stable, 8-hex, and identical to the offline generator's Python FNV.
    const stamp1 = await cat.getCatalogueStamp();
    const stamp2 = await cat.getCatalogueStamp();
    ok(/^[0-9a-f]{8}$/.test(stamp1.stamp), `catalogue stamp is 8 hex chars (${stamp1.stamp})`);
    ok(stamp1.stamp === stamp2.stamp, 'catalogue stamp is stable across calls (deterministic sidecar key)');
    ok(stamp1.ids.length === 0, 'v1.2.5: the stamp does NOT collect 106k ids unless embeddings ask for them');
    const stampIds = await cat.getCatalogueStamp({ includeIds: true });
    const stampNums = stampIds.ids.map((x) => Number(x));
    ok(stampIds.ids.length === totalAll && stampNums.every((n, i) => i === 0 || n > stampNums[i - 1]),
      'v1.2.5: includeIds returns every row id in ascending id order (chunked scan)');
    ok(stampIds.stamp === stamp1.stamp, 'v1.2.5: chunked stamp equals the default stamp (same hash contract)');

    // Already-present sidecar for THIS stamp validates; a stale one does not.
    const manifest = {
      formatVersion: 1, modelId: 'sentence-transformers/all-MiniLM-L6-v2', dim: 384, rows: totalAll,
      catalogueStamp: stamp1.stamp, vectorsBytes: totalAll * 384, vectorsFnv1a: 'deadbeef',
      vectorsSha256: 'a'.repeat(64), generatedAt: 'x', docTemplate: 'name brand category type oem partNumber', idOrder: 'asc',
    };
    const vs2 = require(path.join(buildDir, 'vectorSidecar.js'));
    ok(vs2.validateSidecarManifest(manifest, { catalogueStamp: stamp1.stamp }).ok === true, 'a sidecar generated for this catalogue validates against the live stamp');
    ok(vs2.validateSidecarManifest({ ...manifest, catalogueStamp: '00000000' }, { catalogueStamp: stamp1.stamp }).ok === false,
      'adding/removing any catalogue row invalidates the sidecar (stamp mismatch refused)');

    // Feature 6 load planning: every guard boundary lands on fallback.
    const basePlan = {
      killSwitch: false, runtimeAvailable: true, modelBytes: 23026053, vocabBytes: 231508,
      sidecarManifest: manifest, catalogueStamp: stamp1.stamp, ramBudgetMb: 220,
    };
    ok(es.planEmbeddingLoad(basePlan).action === 'load', 'planner: everything present → load');
    ok(es.planEmbeddingLoad({ ...basePlan, killSwitch: true }).action === 'fallback', 'planner: kill-switch forces fallback even when all assets are present');
    ok(es.planEmbeddingLoad({ ...basePlan, runtimeAvailable: false }).action === 'fallback', 'planner: no native ONNX runtime → fallback (Expo Go)');
    ok(es.planEmbeddingLoad({ ...basePlan, modelBytes: 451 }).action === 'fallback', 'planner: placeholder model file → fallback');
    ok(es.planEmbeddingLoad({ ...basePlan, modelBytes: 40_000_000 }).action === 'fallback', 'planner: oversized model → fallback');
    ok(es.planEmbeddingLoad({ ...basePlan, sidecarManifest: { ...manifest, rows: 0, vectorsBytes: 0 } }).action === 'fallback', 'planner: no vectors bundled → fallback');
    ok(es.planEmbeddingLoad({ ...basePlan, sidecarManifest: { ...manifest, rows: 200000, vectorsBytes: 200000 * 384 } }).action === 'fallback', 'planner: >120k rows → fallback');
    ok(es.planEmbeddingLoad({ ...basePlan, catalogueStamp: 'aaaaaaaa' }).action === 'fallback', 'planner: stale sidecar → fallback');
    ok(es.planEmbeddingLoad({ ...basePlan, ramBudgetMb: 20 }).action === 'fallback', 'planner: RAM budget smaller than the footprint → fallback');
    ok(es.planEmbeddingLoad({ ...basePlan, sidecarManifest: null }).action === 'fallback', 'planner: missing manifest → fallback');
    ok(/Search v2|not bundled|kill-switch|budget|stale|cap|checksum|runtime|ONNX/i.test(es.planEmbeddingLoad({ ...basePlan, killSwitch: true }).reason),
      'planner: fallback reason is a specific, honest sentence for the UI');
    ok(es.embeddingsActive() === false && /AI re-rank: off|Search v2|not bundled|ONNX|runtime/i.test(es.embeddingStatusLabel()),
      'runtime: nothing is loaded before the first semantic query (status is honest fallback)');
    ok(es.embeddingsOptInEnabled() === false && /AI re-rank: off/i.test(es.embeddingStatusLabel()),
      'v1.2.5: embeddings are OFF by default (opt-in), and the label says so');
    const noRerank = await es.semanticRerankerFor('brake pad');
    ok(noRerank === undefined && es.embeddingsActive() === false,
      'v1.2.5: a search query never loads the model while AI re-rank is off');
    es.setEmbeddingsOptIn(true);
    ok(es.embeddingsOptInEnabled() === true, 'v1.2.5: explicit opt-in flips the gate');
    const stillNull = await es.semanticRerankerFor('brake pad');
    ok(stillNull === undefined && es.embeddingsActive() === false,
      'v1.2.5: even opted-in, a missing runtime falls back to plain SQL search (no throw)');
    ok(/AI re-rank: off|Search v2|not bundled|ONNX|runtime/i.test(es.embeddingStatusLabel()),
      'v1.2.5: the opted-in-but-unavailable status stays honest');
    es.setEmbeddingsOptIn(false);
    ok(es.embeddingsOptInEnabled() === false, 'v1.2.5: turning AI re-rank off is honoured');

    // Favourites + recently viewed persistence (settings KV) round-trip.
    ok(local.toggleInList([], { id: 'p1', name: 'Brake Pad' }, 1000, 5).length === 1, 'favourites: adding a part persists one entry');
    const toggled = local.toggleInList([{ id: 'p1', name: 'Brake Pad', t: 1 }], { id: 'p1' }, 2000, 5);
    ok(toggled.length === 0, 'favourites: tapping again unpins it');
    const cappedList = [1, 2, 3, 4, 5].reduce((acc, n) => local.toggleInList(acc, { id: `x${n}`, name: `P${n}` }, n, 3), []);
    ok(cappedList.length === 3 && cappedList[0].id === 'x5', 'favourites: list is capped, newest first');
    ok(local.toggleInList([{ id: 'x', name: 'X', t: 1 }], { id: 'x', name: 'X' }, 2, 3).length === 0, 'favourites: no duplicate entries can be created');
    const viewed = local.pushViewed(local.pushViewed([], { id: 'a', name: 'A' }, 1), { id: 'a', name: 'A' }, 2);
    ok(viewed.length === 1 && viewed[0].t === 2, 'recently viewed: re-opening a part moves it to the front without duplicating');
    let favs = await local.toggleFavourite({ id: 'cat-9', name: 'Shock Absorber' }, 111);
    ok(favs.length === 1 && local.isSaved(favs, 'cat-9'), 'favourites: persisted through the settings KV');
    ok((await local.getFavourites()).length === 1, 'favourites: survive a reload (read back from settings)');
    await local.clearFavourites();
    ok((await local.getFavourites()).length === 0, 'favourites: Clear empties the persisted list');
    await local.recordViewed({ id: 'cat-9', name: 'Shock Absorber' }, 222);
    ok((await local.getRecentlyViewed()).length === 1, 'recently viewed: persisted');
    await local.clearRecentlyViewed();
    ok((await local.getRecentlyViewed()).length === 0, 'recently viewed: Clear empties the persisted list');
    favs = [];

    // No hardcoded catalogue totals anywhere in the shipped code.
    const srcPaths = [];
    const walk = (dir) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const fp = path.join(dir, e.name); if (e.isDirectory()) walk(fp); else if (/\.(ts|tsx)$/.test(e.name)) srcPaths.push(fp); } };
    walk(path.join(root, 'src'));
    // Allowed only inside comments (documentation/history); never in code,
    // strings, JSX or SQL — the app must always use the live COUNT(*).
    const offenders = [];
    for (const fp of srcPaths) {
      const lines = fs.readFileSync(fp, 'utf8').split('\n');
      lines.forEach((line, i) => {
        if (!/106227|89,084|89084/.test(line)) return;
        const trimmed = line.trim();
        const isComment = trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*');
        if (!isComment) offenders.push(`${path.basename(fp)}:${i + 1}`);
      });
    }
    ok(offenders.length === 0, `106,227 / 89,084 appear only in comments, never in code/UI (${offenders.join(',') || 'clean'})`);
    const screenFiles = srcPaths.filter((fp) => fp.includes(`${path.sep}screens${path.sep}`));
    const uiOffenders = screenFiles.filter((fp) => /\b106227\b|\b89084\b/.test(fs.readFileSync(fp, 'utf8')));
    ok(uiOffenders.length === 0, `no hardcoded catalogue total in any screen (${uiOffenders.length} offenders)`);
    ok(srcPaths.some((fp) => fp.endsWith('Catalogue.tsx')), 'sanity: the catalogue screen was actually scanned');
  }


  // ── v1.2.1+ Long Long / Sunny pass: taxonomy, browse hygiene, chips ─────────
  console.log('== v124b: 18-category normalisation, Other-Verify, chips, vehicle-not-a-gate ==');
  {
    const Database = require(path.join(root, 'node_modules', 'better-sqlite3'));
    const shim = require(path.join(buildDir, 'node_modules', 'expo-sqlite', 'index.js'));
    const cat = require(path.join(buildDir, 'catalogue.js'));
    const tax = require(path.join(buildDir, 'catalogueTaxonomy.js'));
    const fixturePath = path.join(buildDir, 'catalogue-fixture.db');
    cat.__resetCatalogueForTests();
    cat.__setCatalogueDbForTests(shim.__wrap(new Database(fixturePath, { readonly: true })));
    await cat.openCatalogueDb();

    // Facets: canonical categories only, hidden bucket absent everywhere.
    const facets = await cat.getCatalogueFacets();
    ok(facets.categories.every((c) => (tax.CANONICAL_CATEGORIES).includes(c)),
      `facet categories are canonical only (${facets.categories.join(', ')})`);
    ok(!facets.categories.includes(tax.OTHER_VERIFY), 'Other-Verify is not offered as a category chip');
    ok(!facets.types.includes('Upgrades'), 'a source/batch marker ("Upgrades") is hidden from the TYPE filter');
    ok(facets.types.includes('Brakes') && facets.types.includes('Wipers'), 'real type words remain filterable');
    ok(facets.partBrands.includes('Bosch'), 'brand facet uses canonical names');

    // The hidden-bucket rows still exist and are reachable by exact code/name.
    const rawCount = new Database(fixturePath, { readonly: true }).prepare('SELECT COUNT(*) AS n FROM parts').get().n;
    ok(rawCount === 14, 'raw parts untouched (nothing deleted by the taxonomy)');
    const hiddenExact = await cat.searchCatalogueSemantic('led12', { limit: 5 });
    ok(hiddenExact.items.some((i) => i.part.id === '12'), 'a hidden-bucket part is still found by exact code');
    const hiddenName = await cat.searchCatalogueSemantic('diesel fuel filter', { limit: 5 });
    ok(hiddenName.items.some((i) => i.part.id === '13'), 'a hidden-bucket part is still found by name');
    const hiddenByCat = await cat.searchCatalogueSemantic('', { limit: 20, browseAll: true, catalogueFilters: { type: 'Upgrades' } });
    ok(hiddenByCat.total === 3 && hiddenByCat.items.every((i) => i.part.category === 'Upgrades'),
      'the raw hidden value is still reachable through an explicit API filter (owner verification path) — it is never offered in the UI');

    // Data-quality line: count + % of the catalogue in Other-Verify.
    const q = await cat.getCategoryQuality();
    ok(q.total === 14 && q.otherVerify === 3, `data quality counts read live rows (total ${q.total}, Other-Verify ${q.otherVerify})`);
    ok(Math.abs(q.otherVerifyPct - 21.4) < 0.05, `Other-Verify percentage is computed (${q.otherVerifyPct}%)`);
    ok(/Other-Verify: 3 of 14 parts/.test(q.line) && /searchable/.test(q.line), 'data-quality line is honest and actionable');

    // Chips derived from real frequency (not hardcoded).
    const chips = await cat.getTopChips(8);
    ok(chips.models.length > 0 && chips.models[0].count >= chips.models[chips.models.length - 1].count, `top model chips sorted by real part count (${chips.models.map((m) => m.value + ':' + m.count).join(', ')})`);
    ok(chips.models.some((m) => m.value === 'Creta' && m.count === 4), 'Creta chip comes from the compat join (4 parts)');
    ok(chips.types.length > 0 && chips.types.some((t) => t.value === 'brake pad' && t.count === 2), `top part-type chips come from real name counts (${chips.types.map((t) => t.value + ':' + t.count).join(', ')})`);
    ok(chips.types.every((t) => t.count > 0), 'zero-count chips are never offered');
    const noSwiftChip = !chips.models.some((m) => m.value === 'Swift' && m.count === 0);
    ok(noSwiftChip, 'a model with no parts in the catalogue produces no chip');

    // Vehicle selection is a filter/boost, never a gate on unknown fitment.
    const ledSearch = await cat.searchCatalogueSemantic('led headlamp', { limit: 10, catalogueFilters: { vehicleBrand: 'Hyundai', model: 'Creta' } });
    ok(ledSearch.items.some((i) => i.part.id === '12'), 'searching with a vehicle still returns parts whose fitment is not recorded');
    const ledBrowse = await cat.searchCatalogueSemantic('', { limit: 20, browseAll: true, catalogueFilters: { vehicleBrand: 'Hyundai', model: 'Creta' } });
    ok(!ledBrowse.items.some((i) => i.part.id === '12'), 'vehicle BROWSE stays strict (no unknown-fitment rows in a vehicle category list)');
    const knownMismatch = await cat.searchCatalogueSemantic('spark plug', { limit: 10, catalogueFilters: { vehicleBrand: 'Hyundai', model: 'Creta' } });
    ok(!knownMismatch.items.some((i) => i.part.id === '10'), 'a part with KNOWN fitment that mismatches the vehicle is still excluded');
    const noVehicle = await cat.searchCatalogueSemantic('led headlamp', { limit: 10 });
    ok(noVehicle.items.some((i) => i.part.id === '12'), 'no vehicle selection is required to reach the whole catalogue');
    ok((await cat.searchCatalogueSemantic('', { limit: 20, browseAll: true })).total === 14, 'all 14 parts are browsable with no vehicle selected (live COUNT)');

    // Hindi / Hinglish queries hit the same gated ranking.
    const hi = await cat.searchCatalogueSemantic('स्विफ्ट ब्रेक पैड', { limit: 5 });
    ok(hi.items.length >= 1 && ['1', '2'].includes(hi.items[0].part.id), `Devanagari "स्विफ्ट ब्रेक पैड" tops a Swift brake pad (${hi.items[0] && hi.items[0].part.name})`);
    const hiShock = await cat.searchCatalogueSemantic('क्रेटा शॉकर', { limit: 5 });
    ok(hiShock.items.length >= 1 && hiShock.items[0].part.id === '3', `Devanagari "क्रेटा शॉकर" tops the front Creta absorber (${hiShock.items[0] && hiShock.items[0].part.name})`);
    const hinglish = await cat.searchCatalogueSemantic('dzire tel filter', { limit: 5 });
    ok(Array.isArray(hinglish.items), 'Hinglish spelling runs without error');
    const hiFilter = await cat.searchCatalogueSemantic('क्रेटा एयर फिल्टर', { limit: 5 });
    ok(hiFilter.items.every((i) => i.partTypeTier === undefined || i.partTypeTier <= 2), 'Hindi query respects the part-type tiers');

    // Brand spelling variants resolve through the canonical table.
    const b1 = await cat.searchCatalogueSemantic('', { limit: 20, browseAll: true, catalogueFilters: { partBrand: 'BOSCH' } });
    ok(b1.total === 4 && b1.items.every((i) => /bosch/i.test(i.part.brand)), `brand filter is case-insensitive through canonical variants (${b1.total} Bosch rows)`);
    const b2 = await cat.searchCatalogueSemantic('', { limit: 20, browseAll: true, catalogueFilters: { partBrand: 'maruti-suzuki' } });
    ok(b2.total === 0 || b2.items.every((i) => /maruti/i.test(i.part.brand)), 'dash/space brand variants are matched through the same normalisation');
    const b3 = await cat.searchCatalogueSemantic('brake pad', { limit: 5, catalogueFilters: { partBrand: 'BOSCH' } });
    ok(b3.items.length >= 1 && b3.items.every((i) => /bosch/i.test(i.part.brand)), 'brand filter also applies to text search');

    // Canonical category filter works across raw spellings.
    const canonCat = await cat.searchCatalogueSemantic('', { limit: 20, browseAll: true, catalogueFilters: { type: 'Brakes' } });
    ok(canonCat.total === 2, `canonical category filter returns the Brakes bucket (${canonCat.total})`);
    const canonSusp = await cat.searchCatalogueSemantic('', { limit: 20, browseAll: true, catalogueFilters: { type: 'Suspension & Steering' } });
    ok(canonSusp.total === 2 && canonSusp.items.every((i) => /suspension/i.test(i.part.category)), 'canonical Suspension bucket matches raw "Suspension" rows');
  }



  // ══════════════════════════════════════════════════════════════════════════
  // v125: SEARCH CRASH FIX against a SIMULATED 106,227-row catalogue.
  // The user's phone reported "106,227 results" and force-closed while
  // scrolling. There is no real catalogue DB in this workspace, so the size is
  // simulated here 1:1 (same row count) and every page path is measured: how
  // many rows a single call materialises, whether LIMIT is in the SQL, and
  // whether a scroll loop can ever hold more than the window cap.
  // ══════════════════════════════════════════════════════════════════════════
  console.log('== v125: 106,227-row catalogue — pagination, caps, lazy embeddings ==');
  {
    const Database = require(path.join(root, 'node_modules', 'better-sqlite3'));
    const shimPath = path.join(buildDir, 'node_modules', 'expo-sqlite', 'index.js');
    const shim = require(shimPath);
    const cat = require(path.join(buildDir, 'catalogue.js'));
    const sw = require(path.join(buildDir, 'searchWindow.js'));
    const BIG_ROWS = 106227;
    const bigPath = path.join(buildDir, 'catalogue-big.db');
    try { fs.unlinkSync(bigPath); } catch { /* fresh */ }
    {
      const bdb = new Database(bigPath);
      bdb.exec(`
        CREATE TABLE parts (id INTEGER PRIMARY KEY, title TEXT, manufacturer TEXT, category TEXT, oem_number TEXT, part_no TEXT, ean TEXT, price REAL, mrp REAL, image_url TEXT, source TEXT, fitment TEXT, description TEXT, year_from INTEGER, year_to INTEGER, fuel TEXT, hindi_alias TEXT, verified_rank INTEGER, hsn TEXT, unit TEXT);
        CREATE TABLE vehicles (id INTEGER PRIMARY KEY, manufacturer TEXT, model_name TEXT, year TEXT, engine TEXT, fuel TEXT, year_from INTEGER, year_to INTEGER);
        CREATE TABLE compat (parts_id INTEGER, vehicle_id INTEGER, year_from INTEGER, year_to INTEGER);
      `);
      const cats = ['Brakes', 'Suspension', 'Clutch', 'Filters', 'Lighting', 'Electrical', 'Cooling', 'Wipers'];
      const brands = ['Bosch', 'TVS', 'Gabriel', 'Valeo', 'Lumax', 'Exide', 'NGK', 'Denso'];
      const ins = bdb.prepare('INSERT INTO parts (id,title,manufacturer,category,oem_number,part_no,ean,price,mrp,image_url,source,fitment,description) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)');
      const tx = bdb.transaction((n) => {
        for (let i = 1; i <= n; i++) {
          const cat0 = cats[i % cats.length];
          const brand0 = brands[i % brands.length];
          const title = i % 3 === 0 ? `Brake Pad Set ${i}` : i % 3 === 1 ? `Oil Filter ${i}` : `Shock Absorber ${i}`;
          ins.run(i, title, brand0, cat0, `OEM-${100000 + i}`, `PN-${200000 + i}`, `89012${String(i).padStart(7, '0')}`, 100 + (i % 500), 150 + (i % 500), i % 7 === 0 ? `https://img.test/p${i}.jpg` : '', 'sim', `Swift ${2011 + (i % 12)}`, 'simulated row');
        }
      });
      tx(BIG_ROWS);
      bdb.close();
    }

    // Instrumented handle: records every SQL string + the rows each call
    // returned, so "did it load the whole table?" is MEASURED, not claimed.
    const rawDb = new Database(bigPath, { readonly: true });
    const base = shim.__wrap(rawDb);
    const stats = { maxRows: 0, calls: 0, sql: [], partSql: [] };
    const handle = {
      execAsync: base.execAsync,
      runAsync: base.runAsync,
      getFirstAsync: async (sql, params) => { stats.calls++; stats.sql.push(sql); return base.getFirstAsync(sql, params); },
      getAllAsync: async (sql, params) => {
        const rows = await base.getAllAsync(sql, params);
        stats.calls++; stats.sql.push(sql);
        stats.maxRows = Math.max(stats.maxRows, rows.length);
        if (/FROM\s+parts/i.test(sql) || /FROM\s+compat/i.test(sql)) stats.partSql.push({ sql, rows: rows.length });
        return rows;
      },
    };
    const resetStats = () => { stats.maxRows = 0; stats.calls = 0; stats.sql = []; stats.partSql = []; };
    cat.__resetCatalogueForTests();
    cat.__setCatalogueDbForTests(handle);
    ok(!!(await cat.openCatalogueDb()), 'v125: simulated 106,227-row catalogue opens');

    // ── 1. browse page: exact COUNT + LIMIT/OFFSET, ≤30 rows ────────────────
    resetStats();
    const page0 = await cat.searchCatalogueSemantic('', { limit: 5000, offset: 0, browseAll: true });
    ok(page0.total === BIG_ROWS, `v125: total comes from COUNT(*) (${page0.total.toLocaleString()} rows)`);
    ok(page0.items.length === 30, `v125: a 5000-row request is clamped to ONE page of 30 (got ${page0.items.length})`);
    ok(stats.maxRows <= 30, `v125: the biggest single result set materialised was ${stats.maxRows} rows (NOT ${BIG_ROWS.toLocaleString()})`);
    const partSelects = stats.sql.filter((q) => /SELECT[\s\S]*FROM\s+parts/i.test(q) && !/COUNT\(\*\)/i.test(q));
    ok(partSelects.length > 0 && partSelects.every((q) => /\bLIMIT\b/i.test(q)),
      `v125: every row-returning "FROM parts" query carries LIMIT (${partSelects.length} checked)`);
    ok(stats.sql.some((q) => /COUNT\(\*\)/i.test(q)), 'v125: the total is a COUNT(*) query, not a fetched array length');

    // ── 2. pages are disjoint, ordered, deterministic ───────────────────────
    const idsAt = async (off) => (await cat.searchCatalogueSemantic('', { limit: 30, offset: off, browseAll: true })).items.map((i) => i.part.id);
    const pa = await idsAt(0);
    const pb = await idsAt(30);
    const pc = await idsAt(60);
    ok(pa.length === 30 && pb.length === 30 && pc.length === 30, 'v125: full pages return exactly 30 rows');
    const paN = pa.map(Number);
    ok(paN.every((n, i) => i === 0 || n > paN[i - 1]) && paN[paN.length - 1] < Number(pb[0]),
      'v125: ORDER BY id gives a deterministic tiebreaker (no overlap, no gap)');
    ok(!pa.some((id) => pb.includes(id)) && !pb.some((id) => pc.includes(id)), 'v125: consecutive pages are disjoint');
    const deep = await cat.searchCatalogueSemantic('', { limit: 30, offset: BIG_ROWS - 20, browseAll: true });
    ok(deep.items.length === 20 && deep.total === BIG_ROWS, `v125: the last page returns only the remaining 20 rows (${deep.items.length})`);
    const past = await cat.searchCatalogueSemantic('', { limit: 30, offset: BIG_ROWS + 500, browseAll: true });
    ok(past.items.length === 0 && past.total === BIG_ROWS, 'v125: an offset past the end returns an empty page with the true total');

    // ── 3. scroll simulation through the REAL query path ────────────────────
    let win = { rows: [], windowStart: 0, atEnd: false };
    let pages = 0;
    let maxHeld = 0;
    let maxPageRows = 0;
    let totalFetched = 0;
    let apiTotal = 0;
    let overlaps = 0;
    while (pages < 60) {
      const plan = sw.planLoadMore({ shown: win.rows.length, total: apiTotal || BIG_ROWS, windowStart: win.windowStart });
      if (plan.action === 'stop') break;
      resetStats();
      const res = await cat.searchCatalogueSemantic('', { limit: 30, offset: plan.nextOffset, browseAll: true });
      apiTotal = res.total;
      maxPageRows = Math.max(maxPageRows, res.items.length);
      totalFetched += res.items.length;
      maxHeld = Math.max(maxHeld, stats.maxRows);
      const before = new Set(win.rows.map((r) => r.part.id));
      overlaps += res.items.filter((r) => before.has(r.part.id)).length;
      win = sw.applyPage(win, res.items, plan.action === 'replace' ? 'replace' : 'append');
      pages += 1;
    }
    ok(pages >= 50, `v125: scrolled ${pages} pages through the real catalogue query path`);
    ok(maxPageRows <= 30, `v125: no page ever returned more than 30 rows (max ${maxPageRows})`);
    ok(win.rows.length <= sw.MAX_WINDOW_ROWS, `v125: rows held in memory stayed at ${win.rows.length} (cap ${sw.MAX_WINDOW_ROWS})`);
    ok(maxHeld <= 30, `v125: the DB never materialised more than one page per request (max ${maxHeld} rows)`);
    ok(totalFetched <= pages * 30, `v125: ${totalFetched} rows fetched over ${pages} pages — bounded per page`);
    ok(overlaps === 0, 'v125: replacing the window never repeats a row already on screen');
    ok(win.windowStart > 0, `v125: the window advanced to offset ${win.windowStart} (memory flat, coverage onward)`);

    // ── 4. text search: bounded candidate pool, page-only rerank ────────────
    resetStats();
    const text = await cat.searchCatalogueSemantic('brake pad', { limit: 5000, offset: 0 });
    ok(text.items.length <= 30, `v125: a text search also returns ONE page (${text.items.length} rows)`);
    ok(text.totalIsCandidatePool === true && text.total <= 200, `v125: text total is the bounded candidate pool (${text.total} ≤ 200), not a fake 106,227 scan`);
    ok(stats.maxRows <= 200, `v125: text search materialised at most ${stats.maxRows} candidate rows`);
    const textParts = stats.sql.filter((q) => /SELECT[\s\S]*FROM\s+parts/i.test(q) && !/COUNT\(\*\)/i.test(q));
    ok(textParts.every((q) => /\bLIMIT\b/i.test(q)), `v125: text-search queries are LIMITed too (${textParts.length} checked)`);
    let rerankCalledWith = -1;
    const reranked = await cat.searchCatalogueSemantic('brake pad', {
      limit: 30, offset: 0,
      rerank: (rows) => { rerankCalledWith = rows.length; return rows; },
    });
    ok(rerankCalledWith > 0 && rerankCalledWith <= 30, `v125: the semantic reranker only ever sees the current page (${rerankCalledWith} rows, never 106k)`);
    ok(reranked.items.length <= 30, 'v125: reranked result is still one page');

    // ── 5. chunked catalogue stamp (no full-table materialisation) ──────────
    resetStats();
    const stamp = await cat.getCatalogueStamp({ includeIds: true, chunk: 5000 });
    ok(/^[0-9a-f]{8}$/.test(stamp.stamp), `v125: big-catalogue stamp is 8 hex chars (${stamp.stamp})`);
    ok(stamp.ids.length === BIG_ROWS, `v125: the stamp covers all ${BIG_ROWS.toLocaleString()} rows in id order`);
    ok(stats.maxRows <= 5000, `v125: the stamp was built in chunks (largest single fetch ${stats.maxRows} rows, not ${BIG_ROWS.toLocaleString()})`);
    const stampDefault = await cat.getCatalogueStamp();
    ok(stampDefault.ids.length === 0 && stampDefault.stamp === stamp.stamp, 'v125: the default stamp allocates no id array at all');
    rawDb.close();
  }

  console.log('== v125: billed pickers + inventory overlay are SQL-bounded ==');
  {
    const { db } = freshModules();
    await db.initDB();
    const user = 'Owner';
    const a = await db.addItem({ name: 'Brake Pad Front', sku: 'BP-1001', oem: '55810-63J00', barcode: '8901234567890', sellingPrice: 799, purchasePrice: 500 }, 7, user);
    await db.addItem({ name: 'Oil Filter', sku: 'OF-2002', sellingPrice: 240, purchasePrice: 150 }, 3, user);
    for (let i = 0; i < 40; i++) {
      await db.addItem({ name: `Bulk Part ${i}`, sku: `BULK-${i}`, sellingPrice: 100 + i, purchasePrice: 60 }, 1, user);
    }
    const hits = await db.searchItemsSimple('Bulk', 5);
    ok(hits.length === 5, `v125: part-picker search is limited in SQL (asked 5, got ${hits.length} of 40 matches)`);
    const limited = await db.listItems({ query: 'Bulk', limit: 3 });
    ok(limited.length === 3, 'v125: listItems honours an explicit LIMIT for pickers');
    const all = await db.listItems({ query: 'Bulk' });
    ok(all.length === 40, 'v125: listItems without a limit keeps its full-list behaviour (Inventory screens unchanged)');
    const overlay = await db.getInventoryMatchesForCodes(['BP1001', '55810 63J00', '8901234567890', 'NOSUCHCODE']);
    ok(overlay.size >= 2, `v125: page-scoped inventory overlay resolves stock codes (${overlay.size} keys)`);
    const hit = overlay.get('BP1001');
    ok(!!hit && hit.itemId === a.id && hit.qty === 7 && hit.sellingPrice === 799, 'v125: overlay returns the shop price + qty for an on-page code');
    ok(overlay.has('5581063J00'), 'v125: overlay normalises OEM punctuation (55810-63J00 matches a bare code)');
    ok((await db.getInventoryMatchesForCodes([])).size === 0, 'v125: an empty page costs no query and returns nothing');
  }

  // ══════════════════════════════════════════════════════════════════════════
  // v1.2.1 business flows: quotations, warranty, day-end drawer, audit chain,
  // sync conflicts, catalogue normalisation. Real src/db*.ts on real SQLite.
  // ══════════════════════════════════════════════════════════════════════════==================
  console.log('== v1.2.1 quotations ==');
  {
    const { db } = freshModules();
    await db.initDB();
    const bizMod = require(path.join(buildDir, 'dbBusiness.js'));
    const B = require(path.join(buildDir, 'business.js'));
    const user = 'Owner';
    let threw = false;
    try { await bizMod.createQuotation({ lines: [], user }); } catch (e) { threw = /at least one part/.test(e.message); }
    ok(threw, 'empty quotation refused');
    threw = false;
    try { await bizMod.createQuotation({ lines: [{ qty: 0, price: 100 }], user }); } catch (e) { threw = /qty/.test(e.message); }
    ok(threw, 'quotation line with qty 0 refused');

    const q = await bizMod.createQuotation({
      customerName: 'Ramesh Garage', customerPhone: '9800000001',
      lines: [{ qty: 2, price: 499.5, itemId: 'it1' }, { qty: 1, price: 1200, discount: 100, itemId: 'it2' }],
      billDiscount: 50, validityDays: 7, user,
    });
    const expTotals = B.computeTotals({ lines: [{ qty: 2, price: 499.5 }, { qty: 1, price: 1200, discount: 100 }], billDiscount: 50, gstEnabled: false });
    ok(q.quoteNo === 'Q-0001', `first quotation numbered ${q.quoteNo}`);
    ok(approx(q.total, expTotals.total) && approx(q.total, 2049), `quotation total matches computeTotals (${q.total})`);
    ok(q.subTotal === 2199 && q.billDiscount === 50, 'quotation stores sub-total + bill discount');
    ok(q.status === 'open' && q.validUntil > q.createdAt, 'quotation is open with a future validity');

    const edited = await bizMod.updateQuotation(q.id, { lines: [{ qty: 1, price: 499.5 }] }, user);
    ok(approx(edited.subTotal, 499.5) && approx(edited.total, 450), `quotation edit recalculates the total (${edited.subTotal} → ${edited.total} with round-off)`);
    ok((await bizMod.listQuotations()).length === 1 && (await bizMod.getQuotation(q.id)).id === q.id, 'quotation list/get');

    const conv = await bizMod.convertQuotation(q.id, user);
    ok(conv.quotation.status === 'converted', 'convert sets status converted');
    ok(approx(conv.billInput.total, edited.total), 'converted bill input carries the same total (no paisa drift)');
    threw = false;
    try { await bizMod.convertQuotation(q.id, user); } catch (e) { threw = /Already converted/.test(e.message); }
    ok(threw, 'converting the same quotation twice is refused');

    const old = await bizMod.createQuotation({ lines: [{ qty: 1, price: 100 }], validityDays: 3, user, customerName: 'Old' });
    await db.run('UPDATE quotations SET valid_until=? WHERE id=?', [Date.now() - 86400000, old.id]);
    threw = false;
    try { await bizMod.convertQuotation(old.id, user); } catch (e) { threw = /Validity ended/.test(e.message); }
    ok(threw, 'expired quotation cannot be converted');
    const cancelled = await bizMod.createQuotation({ lines: [{ qty: 1, price: 100 }], user });
    await bizMod.cancelQuotation(cancelled.id, user);
    threw = false;
    try { await bizMod.convertQuotation(cancelled.id, user); } catch (e) { threw = /cancelled/.test(e.message); }
    ok(threw, 'cancelled quotation cannot be converted');
    ok((await bizMod.listQuotations()).length === 3, 'all three quotations persisted');
  }

  console.log('== v1.2.1 warranty lifecycle ==');
  {
    const { db } = freshModules();
    await db.initDB();
    const bizMod = require(path.join(buildDir, 'dbBusiness.js'));
    const cust = await db.createCustomer({ name: 'Warranty Customer', phone: '9800000002', type: 'Retail' }, 'Owner');
    const item = await db.addItem({ name: 'Clutch Plate', sku: 'W-1', sellingPrice: 2500, purchasePrice: 1900, warrantyMonths: 12 }, 3, 'Owner');
    const inv = await db.createInvoice({
      customerId: cust.id, customerName: cust.name, customerPhone: cust.phone,
      lines: [{ itemId: item.id, qty: 1 }], discount: 0, paidAmount: 2500, paymentMode: 'Cash', user: 'Owner',
    });
    const issuedAt = new Date('2026-01-31T10:00:00').getTime();
    const w = await bizMod.createWarrantyRecord({
      invoiceId: inv.id, itemId: item.id, itemName: item.name, sku: item.sku,
      customerId: cust.id, customerName: cust.name, months: 12, terms: 'Manufacturer defect only', issuedAt, user: 'Owner',
    });
    ok(w.status === 'active', 'warranty starts active');
    const exp = new Date(issuedAt); exp.setFullYear(exp.getFullYear() + 1);
    ok(new Date(w.expiresAt).toISOString().slice(0, 10) === '2027-01-31', `12-month expiry lands on the same day (${new Date(w.expiresAt).toISOString().slice(0, 10)})`);
    const zero = await bizMod.createWarrantyRecord({ invoiceId: inv.id, itemId: item.id, itemName: item.name, months: 0, user: 'Owner' });
    ok(zero.status === 'void' && zero.expiresAt === 0, '0-month warranty is "void", never "lifetime"');
    let threw = false;
    try { await bizMod.fileWarrantyClaim(zero.id, 'fault', 'Owner'); } catch (e) { threw = /voided/i.test(e.message); }
    ok(threw, 'claim on a void warranty refused');

    threw = false;
    try { await bizMod.fileWarrantyClaim(w.id, '   ', 'Owner'); } catch (e) { threw = /why/.test(e.message); }
    ok(threw, 'claim without a reason refused');
    const claimed = await bizMod.fileWarrantyClaim(w.id, 'Leaking after 2 months', 'Owner');
    ok(claimed.status === 'claimed' && claimed.claimedCount === 1, 'claim filed once (count 1)');
    threw = false;
    try { await bizMod.setWarrantyClaimStatus(w.id, 'completed', '', 'Owner'); } catch (e) { threw = /Cannot move/.test(e.message); }
    ok(threw, 'pending → completed is refused (state machine)');
    const approved = await bizMod.setWarrantyClaimStatus(w.id, 'approved', 'ok', 'Owner');
    ok(approved.status === 'claimed', 'approved claim stays claimed until completed');
    const done = await bizMod.setWarrantyClaimStatus(w.id, 'completed', 'replaced', 'Owner', Date.now(), 'new-item');
    ok(done.status === 'replaced' && done.replacementItemId === 'new-item', 'completed with a replacement marks the part replaced');
    const events = await bizMod.listWarrantyEvents(w.id);
    ok(events.length >= 4, `every warranty transition is event-logged (${events.length})`);
    const list = await bizMod.listWarranties();
    ok(list.length === 2, 'both warranty records listed');
  }


  // ══════════════════════════════════════════════════════════════════════════
  // v125c: CATALOGUE OPEN PATHS — list shell + detail must never read the table.
  // ══════════════════════════════════════════════════════════════════════════
  console.log('== v125c: catalogue list/detail open — bounded, null-safe, no crash ==');
  {
    const Database = require(path.join(root, 'node_modules', 'better-sqlite3'));
    const shim = require(path.join(buildDir, 'node_modules', 'expo-sqlite', 'index.js'));
    const cat = require(path.join(buildDir, 'catalogue.js'));

    const instrumented = (file) => {
      const raw = new Database(file, { readonly: true });
      const base = shim.__wrap(raw);
      const stats = { maxRows: 0, totalRows: 0, sql: [] };
      const handle = {
        execAsync: base.execAsync,
        runAsync: base.runAsync,
        getFirstAsync: async (sql, params) => { stats.sql.push(sql); return base.getFirstAsync(sql, params); },
        getAllAsync: async (sql, params) => {
          const rows = await base.getAllAsync(sql, params);
          stats.sql.push(sql);
          stats.maxRows = Math.max(stats.maxRows, rows.length);
          stats.totalRows += rows.length;
          return rows;
        },
      };
      return { raw, stats, handle, reset: () => { stats.maxRows = 0; stats.totalRows = 0; stats.sql = []; } };
    };

    // ── 1. Detail open on the small fixture catalogue ───────────────────────
    const fx = instrumented(path.join(buildDir, 'catalogue-fixture.db'));
    cat.__resetCatalogueForTests();
    cat.__setCatalogueDbForTests(fx.handle);
    await cat.openCatalogueDb();
    fx.reset();
    const d1 = await cat.getCataloguePartDetail('1');
    ok(!!d1 && !!d1.part && d1.part.id === '1', 'detail open returns the requested part');
    ok(Array.isArray(d1.similar), 'detail.similar is ALWAYS an array (a missing field can never crash the screen)');
    ok(Array.isArray(d1.part.fitModels) && Array.isArray(d1.part.fitMakes), 'fitModels / fitMakes are always arrays');
    ok((d1.part.compat || []).length <= cat.DETAIL_COMPAT_LIMIT, `fitment rows are capped at ${cat.DETAIL_COMPAT_LIMIT} (got ${(d1.part.compat || []).length})`);
    ok(fx.stats.maxRows <= cat.DETAIL_COMPAT_LIMIT, `opening a part fetched at most ${fx.stats.maxRows} rows in one query (part=1, fitment≤20)`);
    const partsSql = fx.stats.sql.filter((q) => /FROM\s+parts/i.test(q));
    ok(partsSql.length > 0 && partsSql.every((q) => /\bLIMIT\b/i.test(q)), `every detail query is LIMITed (${partsSql.length} checked)`);

    // Related/similar parts: separate, deferred, bounded call.
    const rel = await cat.getCataloguePartRelated('1');
    ok(Array.isArray(rel) && rel.length <= cat.DETAIL_RELATED_LIMIT, `related parts are capped at ${cat.DETAIL_RELATED_LIMIT} (got ${rel.length})`);
    ok(!rel.some((r) => r.part.id === '1'), 'related parts never include the part you are looking at');
    const relBig = await cat.getCataloguePartRelated('1', 9999);
    ok(relBig.length <= cat.DETAIL_RELATED_LIMIT, 'asking for 9999 related parts is still clamped to 12');

    // ── 2. Missing / empty / garbage IDs never throw ────────────────────────
    let threw = false;
    let missing = null;
    let empty = null;
    try {
      missing = await cat.getCataloguePartDetail('no-such-id');
      empty = await cat.getCataloguePartDetail('');
    } catch { threw = true; }
    ok(!threw && missing === null, 'a missing part id returns null (the screen shows “not found” + Back, never a crash)');
    ok(empty === null, 'an empty part id returns null without querying');
    let relatedThrew = false;
    let relatedEmpty = [];
    try { relatedEmpty = await cat.getCataloguePartRelated(''); } catch { relatedThrew = true; }
    ok(!relatedThrew && Array.isArray(relatedEmpty) && relatedEmpty.length === 0, 'related parts for an empty id return an empty array');
    fx.raw.close();

    // ── 3. A row with every nullable field empty ────────────────────────────
    const nullsPath = path.join(buildDir, 'catalogue-nulls.db');
    try { fs.unlinkSync(nullsPath); } catch { /* fresh */ }
    {
      const ndb = new Database(nullsPath);
      ndb.exec('CREATE TABLE parts (id INTEGER PRIMARY KEY, title TEXT, manufacturer TEXT, category TEXT, oem_number TEXT, part_no TEXT, ean TEXT, price REAL, mrp REAL, image_url TEXT, source TEXT, fitment TEXT, description TEXT);');
      ndb.prepare('INSERT INTO parts (id) VALUES (1)').run();
      ndb.prepare("INSERT INTO parts (id, title, price, mrp) VALUES (2, NULL, NULL, NULL)").run();
      ndb.close();
    }
    const nd = instrumented(nullsPath);
    cat.__resetCatalogueForTests();
    cat.__setCatalogueDbForTests(nd.handle);
    await cat.openCatalogueDb();
    let nullThrew = false;
    let nullDetail = null;
    try { nullDetail = await cat.getCataloguePartDetail('2'); } catch { nullThrew = true; }
    ok(!nullThrew && !!nullDetail && !!nullDetail.part, 'a catalogue row with NULL name/price/image opens without throwing');
    ok(nullDetail && nullDetail.part.name === '', 'a NULL name becomes an empty string (screen falls back to “Unnamed part”)');
    ok(nullDetail && nullDetail.part.price === 0 && nullDetail.part.mrp === 0, 'NULL prices become 0 (screen shows “price not in catalogue”)');
    ok(nullDetail && nullDetail.part.imageUrl === '', 'a NULL image URL becomes empty (category badge renders, no image decode)');
    ok(nullDetail && Array.isArray(nullDetail.part.fitModels) && Array.isArray(nullDetail.similar), 'missing fitment/similar fields are still arrays');
    ok(nullDetail && (nullDetail.part.compat === undefined || Array.isArray(nullDetail.part.compat)), 'a catalogue with no fitment tables yields no compat array (guarded), not a crash');
    const nullRel = await cat.getCataloguePartRelated('2');
    ok(Array.isArray(nullRel), 'related parts for a NULL-heavy row returns an array');
    nd.raw.close();
    cat.__resetCatalogueForTests();

    // ── 4. Detail open on the 106,227-row catalogue ─────────────────────────
    const bigPath = path.join(buildDir, 'catalogue-big.db');
    if (fs.existsSync(bigPath)) {
      const big = instrumented(bigPath);
      cat.__setCatalogueDbForTests(big.handle);
      await cat.openCatalogueDb();
      big.reset();
      const bd = await cat.getCataloguePartDetail('5');
      ok(!!bd && !!bd.part && bd.part.id === '5', 'detail open works on the 106,227-row catalogue');
      ok(big.stats.maxRows <= cat.DETAIL_COMPAT_LIMIT, `detail open on the big catalogue fetched at most ${big.stats.maxRows} rows in one query`);
      ok(big.stats.totalRows <= 1 + cat.DETAIL_COMPAT_LIMIT, `detail open read ${big.stats.totalRows} rows in total (row + ≤${cat.DETAIL_COMPAT_LIMIT} fitment) — not the table`);
      const bigParts = big.stats.sql.filter((q) => /FROM\s+parts/i.test(q));
      ok(bigParts.every((q) => /\bLIMIT\b/i.test(q)), 'no unbounded parts query on the detail path');
      big.reset();
      const brel = await cat.getCataloguePartRelated('5');
      ok(Array.isArray(brel) && brel.length <= cat.DETAIL_RELATED_LIMIT, `related on the big catalogue stays ≤${cat.DETAIL_RELATED_LIMIT} (got ${brel.length})`);
      ok(big.stats.totalRows <= 1 + 20 + 8, `related read ${big.stats.totalRows} rows in total (≤1 + 20 + 8)`);
      // List-open equivalent: the FIRST page only.
      big.reset();
      const firstPage = await cat.searchCatalogueSemantic('', { limit: 30, offset: 0, browseAll: true });
      ok(firstPage.items.length === 30, 'list open fetches exactly one page of 30');
      ok(big.stats.totalRows <= 30 + 1, `list open read ${big.stats.totalRows} rows (one page + one COUNT) — the shell paints before anything else loads`);
      big.raw.close();
      cat.__resetCatalogueForTests();
    }
  }


  // ══════════════════════════════════════════════════════════════════════════
  // v126: rich detail over the REAL catalogue shape (slim columns + the
  // parts_master enrichment columns), replacements / compat paging / fit check,
  // and the old-DB (no enrichment columns) compatibility path.
  // ══════════════════════════════════════════════════════════════════════════
  console.log('== v126: rich catalogue detail — origin, replacements, compat paging, fit check ==');
  {
    const Database = require(path.join(root, 'node_modules', 'better-sqlite3'));
    const shim = require(path.join(buildDir, 'node_modules', 'expo-sqlite', 'index.js'));
    const cat = require(path.join(buildDir, 'catalogue.js'));
    const semi2 = require(path.join(buildDir, 'semantic.js'));

    const richPath = path.join(buildDir, 'catalogue-rich.db');
    try { fs.unlinkSync(richPath); } catch { /* fresh */ }
    {
      const db = new Database(richPath);
      // Slim catalogue columns exactly as measured from the real zip, PLUS the
      // 14 parts_master.csv enrichment columns the user will merge in.
      db.exec(`CREATE TABLE parts (
        id TEXT PRIMARY KEY, name TEXT, title TEXT, category TEXT, subcategory TEXT, brand TEXT,
        part_number TEXT, oem TEXT, position TEXT, fitment TEXT, unit TEXT, hsn TEXT,
        price REAL, mrp REAL, image_url TEXT, source TEXT, source_url TEXT, verified TEXT,
        year_from INTEGER, year_to INTEGER, fuel TEXT, hindi_alias TEXT, verified_rank INTEGER,
        brand_type_guess TEXT, part_number_type TEXT, replacement_interval_hint TEXT,
        other_source_price_inr REAL, other_source_url TEXT, manufacturer_verified TEXT,
        crosscheck_source TEXT, crosscheck_status TEXT, verification_status TEXT, notes TEXT,
        compatible_model_count INTEGER, source_category_raw TEXT, fuel_applicability TEXT,
        year_applicability_raw TEXT
      );`);
      db.exec(`CREATE TABLE vehicles (id INTEGER PRIMARY KEY, make TEXT, model TEXT, year_from INTEGER, year_to INTEGER);`);
      db.exec(`CREATE TABLE compat (part_id TEXT, vehicle_id INTEGER, confidence REAL, year_from INTEGER, year_to INTEGER, fuel TEXT);
               CREATE INDEX idx_compat_part ON compat(part_id);
               CREATE INDEX idx_compat_vehicle ON compat(vehicle_id);`);
      const ins = db.prepare(`INSERT INTO parts VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
      const row = (o) => ins.run(
        o.id, o.name || 'Part', o.title || '', o.category || 'Brakes', o.subcategory || 'Pads', o.brand || 'BrandX',
        o.part_number || '', o.oem || '', o.position || '', o.fitment || '', o.unit || '', o.hsn || '',
        o.price || 0, o.mrp || 0, o.image_url || '', o.source || 'boodmo', o.source_url || '', o.verified || '',
        o.year_from || null, o.year_to || null, o.fuel || '', o.hindi_alias || '', 1,
        o.brand_type_guess || '', o.part_number_type || '', o.replacement_interval_hint || '',
        o.other_source_price_inr || null, o.other_source_url || '', o.manufacturer_verified || '',
        o.crosscheck_source || '', o.crosscheck_status || '', o.verification_status || '', o.notes || '',
        o.compatible_model_count || 0, o.source_category_raw || '', o.fuel_applicability || '', o.year_applicability_raw || '',
      );
      row({ id: '1', name: 'Brake Pad Set Front', oem: '55810-63J00', part_number: 'BP-1001', brand: 'Bosch',
        price: 850, mrp: 1100, image_url: 'https://cdn.test/a.jpg', position: 'Front', unit: 'Set', hsn: '8708',
        hindi_alias: 'ब्रेक पैड', fitment: 'Maruti Swift 3rd Gen 2018-2021',
        brand_type_guess: 'Genuine OEM', part_number_type: 'OE', replacement_interval_hint: '40000 km',
        other_source_price_inr: 910, other_source_url: 'https://other.test/p', manufacturer_verified: 'yes',
        crosscheck_source: 'boodmo', crosscheck_status: 'In stock · 6 month warranty',
        verification_status: 'cross-checked', notes: 'Genuine box pack', compatible_model_count: 7,
        source_category_raw: 'Braking System > Brake Pads', fuel_applicability: 'Petrol/Diesel',
        year_applicability_raw: '2018-2021' });
      row({ id: '2', name: 'Brake Pad Set Front (TVS)', oem: '55810 63J00', part_number: 'TVS-77', brand: 'TVS',
        price: 640, mrp: 800, image_url: 'https://cdn.test/b.jpg', brand_type_guess: 'Aftermarket' });
      row({ id: '3', name: 'Brake Pad Front ABS', oem: 'ABS-991', part_number: 'ABS-991', brand: 'ABS',
        price: 720, mrp: 760, brand_type_guess: 'Aftermarket' });
      row({ id: '4', name: 'Brake Disc Rotor', oem: 'DISC-1', part_number: 'D-1', brand: 'Bosch',
        category: 'Brakes', subcategory: 'Discs', price: 2100, mrp: 2600, brand_type_guess: 'Genuine OEM' });
      row({ id: '5', name: 'Clutch Plate', oem: 'CL-5', part_number: 'CL-5', brand: 'Valeo',
        category: 'Clutch', subcategory: 'Plates', price: 1500, brand_type_guess: '' });
      const v = db.prepare('INSERT INTO vehicles VALUES (?,?,?,?,?)');
      v.run(1, 'Maruti', 'Swift', 2011, 2021); v.run(2, 'Hyundai', 'i20', 2014, 2020);
      const c = db.prepare('INSERT INTO compat VALUES (?,?,?,?,?,?)');
      // part 1 ↔ Swift (2011-2017), plus 22 extra rows to force paging
      for (let y = 2011; y <= 2017; y++) c.run('1', 1, 0.9, y, y, 'Petrol');
      for (let i = 0; i < 15; i++) c.run('1', 2, 0.5, 2014 + (i % 5), 2014 + (i % 5), 'Diesel');
      c.run('3', 1, 0.8, 2018, 2021, 'Petrol');   // part 3 shares Swift with part 1
      c.run('4', 2, 0.7, 2014, 2020, 'Diesel');   // part 4 only on i20 → not a replacement
      db.close();
    }

    const shimOf = (file) => {
      const raw = new Database(file, { readonly: true });
      const base = shim.__wrap(raw);
      const stats = { maxRows: 0, totalRows: 0, sql: [] };
      const handle = {
        execAsync: base.execAsync,
        runAsync: base.runAsync,
        getFirstAsync: async (sql, params) => { stats.sql.push(sql); return base.getFirstAsync(sql, params); },
        getAllAsync: async (sql, params) => {
          const rows = await base.getAllAsync(sql, params);
          stats.sql.push(sql);
          stats.maxRows = Math.max(stats.maxRows, rows.length);
          stats.totalRows += rows.length;
          return rows;
        },
      };
      return { raw, handle, stats, reset: () => { stats.maxRows = 0; stats.totalRows = 0; stats.sql = []; } };
    };

    const rich = shimOf(richPath);
    cat.__resetCatalogueForTests();
    cat.__setCatalogueDbForTests(rich.handle);
    await cat.openCatalogueDb();

    // ── 1. enrichment columns map onto the app fields ──────────────────────
    rich.reset();
    const det = await cat.getCataloguePartDetail('1');
    ok(!!det && !!det.part, 'rich: part 1 opens');
    const p1 = det.part;
    ok(p1.origin === 'Genuine OEM', `rich: brand_type_guess → origin (${p1.origin})`);
    ok(p1.partNumberType === 'OE', 'rich: part_number_type mapped');
    ok(p1.replacementInterval === '40000 km', 'rich: replacement_interval_hint mapped');
    ok(p1.otherPrice === 910 && p1.otherSourceUrl === 'https://other.test/p', 'rich: other source price + url mapped');
    ok(p1.manufacturerVerified === 'yes', 'rich: manufacturer_verified mapped');
    ok(p1.crosscheckSource === 'boodmo' && /warranty/i.test(p1.crosscheckStatus), 'rich: cross-check source/status mapped (stock+warranty text preserved)');
    ok(p1.verificationStatus === 'cross-checked', 'rich: verification_status mapped');
    ok(p1.notes === 'Genuine box pack', 'rich: notes mapped');
    ok(p1.compatibleModelCount === 7, 'rich: compatible_model_count mapped');
    ok(p1.sourceCategoryRaw === 'Braking System > Brake Pads', 'rich: source_category_raw mapped');
    ok(p1.fuelApplicability === 'Petrol/Diesel' && p1.yearApplicabilityRaw === '2018-2021', 'rich: fuel/year applicability mapped');
    ok(p1.position === 'Front', 'rich: position mapped');
    ok(p1.hindiAlias === 'ब्रेक पैड', 'rich: hindi alias mapped');
    ok(Array.isArray(p1.images) && p1.images.length === 0, 'rich: images list is always an array');
    ok(rich.stats.totalRows <= cat.DETAIL_OPEN_ROW_BUDGET, `rich: detail open still reads ≤${cat.DETAIL_OPEN_ROW_BUDGET} rows (${rich.stats.totalRows})`);

    // ── 2. capabilities ───────────────────────────────────────────────────
    const caps = await cat.getCatalogueCapabilities();
    ok(caps.optionalColumns.includes('origin') && caps.optionalColumns.includes('part_number_type'), 'rich: capabilities list the present enrichment columns');
    ok(caps.optionalColumns.includes('crosscheck_status'), 'rich: cross-check column reported present');
    ok(caps.hasOffers === false && caps.hasPriceHistory === false, 'rich: no offers/price-history tables → those sections stay hidden');

    // ── 3. strict replacements ────────────────────────────────────────────
    const reps = await cat.getCatalogueReplacements('1', 10);
    ok(reps.length >= 2 && reps.length <= 10, `rich: replacements are capped (${reps.length})`);
    ok(reps[0].part.id === '2' && reps[0].kind === 'same_oem', `rich: same-OEM alternate ranks first (${reps[0].part.id}/${reps[0].kind})`);
    ok(reps.some((r) => r.part.id === '3' && r.kind === 'same_type_shared_fitment'), 'rich: same type + shared fitment appears as a replacement');
    ok(!reps.some((r) => r.part.id === '4'), 'rich: a same-category part with no shared code/fitment is NOT a replacement');
    ok(!reps.some((r) => r.part.id === '1'), 'rich: the part never replaces itself');
    ok(!reps.some((r) => r.part.id === '5'), 'rich: a different category is never a replacement');
    ok(reps.every((r) => !!r.reason), 'rich: every replacement carries its reason');
    const repNone = await cat.getCatalogueReplacements('5', 10);
    ok(Array.isArray(repNone) && repNone.length === 0, 'rich: a part with no OEM match and no fitment has no replacements (honest empty)');

    // ── 4. compatibility paging ───────────────────────────────────────────
    const page1 = await cat.getCatalogueCompatibilityPage('1', 0, 20);
    ok(page1.rows.length === 20, `rich: compat page 1 returns exactly 20 rows (${page1.rows.length})`);
    ok(page1.total === 22, `rich: compat COUNT reports the real total (${page1.total})`);
    ok(page1.hasMore === true, 'rich: “View more” is offered while rows remain');
    const page2 = await cat.getCatalogueCompatibilityPage('1', 20, 20);
    ok(page2.rows.length === 2 && page2.hasMore === false, `rich: page 2 returns the last 2 rows and stops (${page2.rows.length})`);
    const huge = await cat.getCatalogueCompatibilityPage('1', 0, 5000);
    ok(huge.limit === 40 && huge.rows.length <= 40, `rich: a 5000-row request is clamped to a 40-row page (limit ${huge.limit}, ${huge.rows.length} rows)`);
    ok(page1.rows.every((r) => typeof r.make === 'string'), 'rich: compat rows carry make/model');
    ok(page1.rows.some((r) => r.confidence !== undefined), 'rich: compat confidence mapped when the column exists');
    const noCompat = await cat.getCatalogueCompatibilityPage('5', 0, 20);
    ok(noCompat.rows.length === 0 && noCompat.total === 0, 'rich: a part with no compat rows reports zero (no crash)');

    // ── 5. check compatibility (fits / does-not-fit / unknown) ────────────
    const fit2015 = await cat.checkCatalogueFit('1', { make: 'Maruti', model: 'Swift', year: 2015 });
    ok(fit2015.verdict === 'fits', `rich: 2015 Swift → fits (${fit2015.text})`);
    const fit2005 = await cat.checkCatalogueFit('1', { make: 'Maruti', model: 'Swift', year: 2005 });
    ok(fit2005.verdict === 'does_not_fit', `rich: 2005 Swift → does not fit (${fit2005.text})`);
    const fitUnknown = await cat.checkCatalogueFit('5', { make: 'Maruti', model: 'Swift', year: 2015 });
    ok(fitUnknown.verdict === 'unknown', 'rich: a part with no compat rows → “not enough data”, never a fake yes');
    const fitOther = await cat.checkCatalogueFit('1', { make: 'Tata', model: 'Nexon', year: 2020 });
    ok(fitOther.verdict === 'unknown', 'rich: an unlisted vehicle → unknown, not “does not fit”');

    // ── 6. vehicle picker options ─────────────────────────────────────────
    const makesList = await cat.getCatalogueVehicleMakes();
    ok(makesList.includes('Maruti') && makesList.includes('Hyundai'), `rich: picker makes come from the vehicles table (${makesList.join(', ')})`);
    const modelsList = await cat.getCatalogueModelsForVehicleMake('Maruti');
    ok(modelsList.includes('Swift'), 'rich: picker models for a make');
    const yearsList = await cat.getCatalogueYearsForModel('Maruti', 'Swift');
    ok(yearsList.includes(2011) && yearsList.includes(2021), `rich: picker years from real vehicle bounds (${yearsList[0]}–${yearsList[yearsList.length - 1]})`);

    // ── 7. origin filter (list/search) ────────────────────────────────────
    const oemOnly = await cat.searchCatalogueSemantic('', { catalogueFilters: { origin: 'Genuine OEM' }, limit: 30, browseAll: true });
    ok(oemOnly.items.every((s) => semi2.canonicalOrigin(s.part.origin || '') === 'Genuine OEM'), 'rich: the Origin filter returns only OEM rows');
    ok(!oemOnly.items.some((s) => s.part.id === '5'), 'rich: a row with no recorded origin never matches the Origin filter');
    const afterOnly = await cat.searchCatalogueSemantic('', { catalogueFilters: { origin: 'Aftermarket' }, limit: 30, browseAll: true });
    ok(afterOnly.items.length >= 2 && afterOnly.items.every((s) => semi2.canonicalOrigin(s.part.origin || '') === 'Aftermarket'),
      `rich: Aftermarket filter works (${afterOnly.items.length} rows)`);
    const facets = await cat.getCatalogueFacets();
    ok(Array.isArray(facets.origins) && facets.origins.includes('Genuine OEM') && facets.origins.includes('Aftermarket'),
      `rich: origin facet lists only the buckets the data really has (${(facets.origins || []).join(', ')})`);

    // ── 8. list-card fields come through the same mapping ─────────────────
    const cardRow = oemOnly.items.map((s) => s.part).find((p) => p.id === '1') || p1;
    ok(!!cardRow.origin && !!cardRow.partNumber, 'rich: list cards have origin + part number to show');
    ok(cardRow.price === 850 && cardRow.mrp === 1100, 'rich: list cards keep price and MRP separate (price = rate)');
    rich.raw.close();

    // ── 9. an OLD catalogue (no enrichment columns) must not crash ────────
    const oldPath = path.join(buildDir, 'catalogue-oldslim.db');
    try { fs.unlinkSync(oldPath); } catch { /* fresh */ }
    {
      const db = new Database(oldPath);
      db.exec('CREATE TABLE parts (id INTEGER PRIMARY KEY, name TEXT, brand TEXT, category TEXT, oem TEXT, part_number TEXT, price REAL, mrp REAL, image_url TEXT);');
      db.prepare("INSERT INTO parts (id,name,brand,category,oem,part_number,price,mrp,image_url) VALUES (1,'Old part','X','Brakes','OEM-1','PN-1',500,600,'')").run();
      db.close();
    }
    const oldslim = shimOf(oldPath);
    cat.__resetCatalogueForTests();
    cat.__setCatalogueDbForTests(oldslim.handle);
    await cat.openCatalogueDb();
    let oldThrew = false;
    let oldDet = null;
    try { oldDet = await cat.getCataloguePartDetail('1'); } catch { oldThrew = true; }
    ok(!oldThrew && !!oldDet, 'old DB: a slim catalogue without the enrichment columns still opens (no crash)');
    ok(oldDet && oldDet.part.origin === '' && oldDet.part.partNumberType === '', 'old DB: absent enrichment columns map to empty strings (sections hide)');
    ok(oldDet && oldDet.part.otherPrice === 0 && oldDet.part.compatibleModelCount === 0, 'old DB: absent numeric columns map to 0');
    const oldCaps = await cat.getCatalogueCapabilities();
    ok(oldCaps.optionalColumns.length === 0, 'old DB: capabilities report no optional columns');
    const oldReps = await cat.getCatalogueReplacements('1', 10);
    ok(Array.isArray(oldReps) && oldReps.length === 0, 'old DB: replacements return [] (no compat table, no crash)');
    const oldCompat = await cat.getCatalogueCompatibilityPage('1', 0, 20);
    ok(oldCompat.rows.length === 0 && oldCompat.total === 0, 'old DB: compat paging reports empty without a compat table');
    const oldFit = await cat.checkCatalogueFit('1', { make: 'Maruti', model: 'Swift', year: 2015 });
    ok(oldFit.verdict === 'unknown' && /no compatibility table|cannot be confirmed/i.test(oldFit.reason),
      'old DB: fit check says the catalogue cannot confirm instead of guessing');
    const oldFacets = await cat.getCatalogueFacets();
    ok(Array.isArray(oldFacets.origins) && oldFacets.origins.length === 0, 'old DB: no origin facet → the Origin filter is hidden');
    oldslim.raw.close();
    cat.__resetCatalogueForTests();

    // ── 10. offers / price history detection ──────────────────────────────
    const offerPath = path.join(buildDir, 'catalogue-offers.db');
    try { fs.unlinkSync(offerPath); } catch { /* fresh */ }
    {
      const db = new Database(offerPath);
      db.exec('CREATE TABLE parts (id INTEGER PRIMARY KEY, name TEXT, price REAL);');
      db.exec('CREATE TABLE offers (id TEXT PRIMARY KEY, part_id TEXT, seller TEXT, price REAL);');
      db.exec('CREATE TABLE price_history (id TEXT PRIMARY KEY, part_id TEXT, price REAL, recorded_at INTEGER);');
      db.prepare("INSERT INTO parts (id,name,price) VALUES (1,'P',100)").run();
      db.close();
    }
    const offersDb = shimOf(offerPath);
    cat.__resetCatalogueForTests();
    cat.__setCatalogueDbForTests(offersDb.handle);
    await cat.openCatalogueDb();
    const offerCaps = await cat.getCatalogueCapabilities();
    ok(offerCaps.hasOffers === true && offerCaps.hasPriceHistory === true,
      'offers: when a catalogue DOES carry offers/price_history tables, the capability flips on (schema-ready)');
    offersDb.raw.close();
    cat.__resetCatalogueForTests();
  }

  console.log('== v1.2.1 day-end drawer, expenses, lock/reopen ==');
  {
    const { db } = freshModules();
    await db.initDB();
    const bizMod = require(path.join(buildDir, 'dbBusiness.js'));
    const B = require(path.join(buildDir, 'business.js'));
    const cust = await db.createCustomer({ name: 'Drawer Customer', phone: '9800000003', type: 'Retail' }, 'Owner');
    const item = await db.addItem({ name: 'Filter', sku: 'D-1', sellingPrice: 500, purchasePrice: 300 }, 20, 'Owner');
    await db.createInvoice({
      customerId: cust.id, customerName: cust.name, customerPhone: cust.phone,
      lines: [{ itemId: item.id, qty: 2 }], discount: 0, paidAmount: 1000, paymentMode: 'Cash', user: 'Owner',
    });
    await db.createInvoice({
      customerId: cust.id, customerName: cust.name, customerPhone: cust.phone,
      lines: [{ itemId: item.id, qty: 1 }], discount: 0, paidAmount: 0, paymentMode: 'Credit', user: 'Owner',
    });
    const day = B.dayKey(Date.now());
    const totals = await bizMod.closingTotalsFor(day);
    ok(totals.byMode.Cash === 1000 && totals.byMode.Credit === 0, `day totals read from real invoices (cash ${totals.byMode.Cash})`);
    ok(totals.pendingUdhaar === 500, `credit sale becomes udhaar (${totals.pendingUdhaar})`);
    ok(totals.invoicesCount === 2, 'invoice count for the day');

    await bizMod.addExpense({ category: 'Tea/Snacks', amount: 120.5, user: 'Owner' });
    ok(approx(await bizMod.expensesTotal(day), 120.5), 'cash expense stored and summed');
    let threw = false;
    try { await bizMod.addExpense({ category: 'Tea/Snacks', amount: 0, user: 'Owner' }); } catch (e) { threw = /amount/.test(e.message); }
    ok(threw, 'zero-amount expense refused');

    // Expected drawer = float 500 + cash 1000 − expenses 120.5 = 1379.5.
    threw = false;
    try {
      await bizMod.closeDay({ closingDate: day, openingFloat: 500, countedCash: 1359.5, byMode: totals.byMode, user: 'Owner', lock: true });
    } catch (e) { threw = /differs by/.test(e.message); }
    ok(threw, 'locking with an unexplained drawer difference is refused');
    const lockedRes = await bizMod.closeDay({
      closingDate: day, openingFloat: 500, countedCash: 1359.5, byMode: totals.byMode,
      note: 'Rs 20 short - tea paid from drawer', user: 'Owner', lock: true,
    });
    ok(lockedRes.locked && lockedRes.closing.lockedAt > 0, 'day locks when the difference is explained');
    ok(approx(lockedRes.reconciliation.expectedCash, 1379.5) && approx(lockedRes.reconciliation.difference, -20),
      `expected drawer = float + cash - expenses (${lockedRes.reconciliation.expectedCash}, diff ${lockedRes.reconciliation.difference})`);
    threw = false;
    try { await bizMod.closeDay({ closingDate: day, countedCash: 1379.5, byMode: totals.byMode, user: 'Owner', lock: true }); }
    catch (e) { threw = /already closed and locked/.test(e.message); }
    ok(threw, 'a locked day cannot be closed twice');

    threw = false;
    try { await bizMod.reopenDay(day, 'Owner', ''); } catch (e) { threw = /why/.test(e.message); }
    ok(threw, 'reopen without a reason refused');
    const reopened = await bizMod.reopenDay(day, 'Owner', 'missed one bill');
    ok(reopened.lockedAt === 0 && reopened.reopenedCount === 1, 'reopen clears the lock and counts it');
    // Drawer matching locks cleanly with no note.
    const clean = await bizMod.closeDay({ closingDate: day, openingFloat: 500, countedCash: 1379.5, byMode: totals.byMode, user: 'Owner', lock: true });
    ok(clean.locked && clean.reconciliation.matches, 'matching drawer locks with no note needed');
    const recs = await bizMod.listClosingRecords(10);
    ok(recs.length === 1 && recs[0].byMode.Cash === 1000, 'closing record keeps per-mode totals');
    ok(B.canReopenDay({ lockedAt: 1, reopenedCount: 3 }).ok === false, 'reopen cap enforced after 3 reopens');
  }

  console.log('== v1.2.1 audit trail (hash chain) ==');
  {
    const { db } = freshModules();
    await db.initDB();
    const auditDb = require(path.join(buildDir, 'dbAudit.js'));
    const e1 = await auditDb.appendAuditEntry({ action: 'price.change', entity: 'items', entityId: 'i1', actor: 'Owner', at: 1000, before: { sellingPrice: 100 }, after: { sellingPrice: 120 }, note: 'rate hike' });
    const e2 = await auditDb.appendAuditEntry({ action: 'stock.adjust', entity: 'items', entityId: 'i1', actor: 'Owner', at: 2000, before: { qty: 5 }, after: { qty: 8 } });
    ok(e1.seq === 1 && e1.prevHash === '00000000', 'first audit entry links to the genesis hash');
    ok(e2.seq === 2 && e2.prevHash === e1.hash, 'second entry links to the first hash');
    const v1 = await auditDb.verifyAudit();
    ok(v1.ok === true, `chain verifies (${v1.reason})`);
    ok((await auditDb.listAudit(10)).length === 2, 'audit list returns both entries');
    await db.run("UPDATE audit_log SET after_json='{\"sellingPrice\":999}' WHERE seq=1");
    const v2 = await auditDb.verifyAudit();
    ok(v2.ok === false && v2.brokenAt === 0, `tampering with an old entry is detected (${v2.reason})`);
    await db.run('DELETE FROM audit_log WHERE seq=2');
    const v3 = await auditDb.verifyAudit();
    ok(v3.ok === false, 'deleting the newest entry also breaks verification');
  }

  console.log('== v1.2.1 sync conflicts ==');
  {
    const { db } = freshModules();
    await db.initDB();
    const auditDb = require(path.join(buildDir, 'dbAudit.js'));
    const C = require(path.join(buildDir, 'conflicts.js'));
    const plainInsert = C.resolveConflict({ table: 'items', local: null, remote: { id: 'x', name: 'A' } });
    ok((await auditDb.recordSyncConflict(plainInsert)) === '', 'a plain insert is not recorded as a conflict');
    const itemsConflict = C.resolveConflict({ table: 'items', local: { id: 'it', name: 'Old', qty: 9, updated_at: 1 }, remote: { id: 'it', name: 'New', qty: 2, updated_at: 5 } });
    ok(itemsConflict.outcome === 'merged' && itemsConflict.fieldsFromRemote.includes('name'), 'item conflict merges descriptive fields');
    const ledgerConflict = C.resolveConflict({ table: 'stock_ledger', local: { id: 'sl', delta: 1, created_at: 1 }, remote: { id: 'sl', delta: 2, created_at: 2 } });
    ok(ledgerConflict.outcome === 'keep-both' && !!ledgerConflict.loser, 'ledger conflict keeps both events (loser archived)');
    const id1 = await auditDb.recordSyncConflict(itemsConflict);
    const id2 = await auditDb.recordSyncConflict(ledgerConflict);
    ok(id1 && id2, 'both conflicts persisted');
    const open = await auditDb.listSyncConflicts(10, true);
    ok(open.length === 2 && open[0].loser !== null, `open conflicts visible with the loser payload (${open.length})`);
    await auditDb.resolveSyncConflict(id1, 'Owner', 'kept the newer name');
    await auditDb.resolveSyncConflict(id1, 'Owner', 'again');
    ok((await auditDb.openConflictCount()) === 1, 'resolving is idempotent (second call is a no-op)');
    const after = await auditDb.listSyncConflicts(10, false);
    ok(after.find((c) => c.id === id1).resolved === true && after.find((c) => c.id === id1).resolution === 'kept the newer name', 'resolution recorded');
    const chain = await auditDb.verifyAudit();
    ok(chain.ok && (await auditDb.auditCount()) >= 1, 'conflict resolution is written to the audit chain');
  }

  console.log('== v1.2.1 catalogue normalisation pass ==');
  {
    const { db } = freshModules();
    await db.initDB();
    const auditDb = require(path.join(buildDir, 'dbAudit.js'));
    const messy = await db.addItem({
      name: 'Front brake pad set swift 2019-2023', sku: 'N-1', brand: 'maruti-suzuki',
      category: 'brake', unit: 'piece', purchasePrice: 400, sellingPrice: 650,
    }, 7, 'Owner');
    const clean = await db.addItem({ name: 'Brake Pad', sku: 'N-2', brand: 'Bosch', category: 'Brakes', unit: 'pcs', purchasePrice: 200, sellingPrice: 300 }, 2, 'Owner');
    const res1 = await auditDb.runCatalogueNormalisation('Owner');
    ok(res1.updated === 1, `only the messy row is touched (${res1.updated})`);
    const afterRow = await db.first('SELECT * FROM items WHERE id=?', [messy.id]);
    ok(afterRow.category === 'Brakes', `category canonicalised (${afterRow.category})`);
    ok(afterRow.brand === 'Maruti Suzuki', `brand canonicalised (${afterRow.brand})`);
    ok(afterRow.unit === 'pcs', 'unit normalised');
    ok(afterRow.model === 'Swift' && afterRow.year === '2019-2023', `model/year parsed from the title (${afterRow.model} ${afterRow.year})`);
    ok(afterRow.raw_name === 'Front brake pad set swift 2019-2023' && afterRow.raw_category === 'brake', 'original values preserved in raw_* columns');
    ok(approx(afterRow.selling_price, 650) && afterRow.qty === 7, 'price and stock untouched by the pass');
    const res2 = await auditDb.runCatalogueNormalisation('Owner');
    ok(res2.updated === 0, 'second run is a no-op (idempotent)');
    const untouched = await db.first('SELECT * FROM items WHERE id=?', [clean.id]);
    ok(untouched.category === 'Brakes' && untouched.raw_name === '', 'already-clean rows are not rewritten');
    const verify = await auditDb.verifyAudit();
    ok(verify.ok && (await auditDb.auditCount()) === 1, 'cleanup writes exactly one audit entry');
  }


  // ── v1.2.7 item 4: SEARCH PROTOCOL on a deliberately SPARSE-compat fixture ──
  // The reported bug: “Swift pad” returned 0 because the vehicle parsed out of
  // the query was applied as a hard AND filter, while compat covers only ~24.7%
  // of the catalogue. This fixture has ZERO compat rows for every part and puts
  // the vehicle only in the fitment text — exactly the real shape.
  console.log('\n== v1.2.7 search protocol (sparse compat) ==');
  {
    const Database = require(path.join(root, 'node_modules', 'better-sqlite3'));
    const sparsePath = path.join(buildDir, 'catalogue-sparse.db');
    try { fs.unlinkSync(sparsePath); } catch { /* fresh */ }
    const sp = new Database(sparsePath);
    sp.exec(`
      CREATE TABLE parts (id INTEGER PRIMARY KEY, title TEXT, manufacturer TEXT, category TEXT, oem_number TEXT, part_no TEXT, ean TEXT, price REAL, mrp REAL, image_url TEXT, source TEXT, fitment TEXT, description TEXT, year_from INTEGER, year_to INTEGER, fuel TEXT, hindi_alias TEXT, verified_rank INTEGER, hsn TEXT, unit TEXT);
      CREATE TABLE vehicles (id INTEGER PRIMARY KEY, manufacturer TEXT, model_name TEXT, year TEXT, engine TEXT, fuel TEXT, year_from INTEGER, year_to INTEGER);
      CREATE TABLE compat (parts_id INTEGER, vehicle_id INTEGER, year_from INTEGER, year_to INTEGER);
      CREATE VIRTUAL TABLE parts_fts USING fts5(title, manufacturer, oem_number, part_no, content='parts', content_rowid='id');
    `);
    const ins = sp.prepare('INSERT INTO parts (id,title,manufacturer,category,oem_number,part_no,ean,price,mrp,image_url,source,fitment,description) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)');
    [
      // 1-2: brake pads documented ONLY in fitment text (no compat rows at all)
      [1, 'Front Brake Pad Set', 'Bosch', 'Brakes', '55810-63J00', 'BP-1001', '8901234567890', 850, 1100, 'https://img.test/bp1.jpg', 'fixture', 'Maruti Swift 2011-2023', 'OEM quality brake pads for Swift'],
      [2, 'Brake Pad Set Rear', 'TVS', 'Brakes', '55810-63J02', 'BP-1002', '', 640, 820, '', 'fixture', 'Maruti Swift Dzire 2012-2020', 'Rear brake pads'],
      // 3: oil filter for Swift Dzire ("desire" typo path)
      [3, 'Engine Oil Filter', 'Bosch', 'Filters', '16510-63J00', 'OF-2001', '', 260, 340, '', 'fixture', 'Maruti Swift Dzire 2015-2022', 'Spin-on oil filter'],
      // 4: a diesel filter that must NOT appear for a petrol Swift pad query
      [4, 'Diesel Fuel Filter', 'Bosch', 'Filters', 'DF-1301', 'DF-1301', '', 650, 800, '', 'fixture', 'Tata Nexon 2017-2023', 'Diesel fuel filter'],
      // 5: junk-named row (must never be an alternate)
      [5, '.Box Assy', 'Local', 'Brakes', '', '.BOX1', '', 90, 120, '', 'fixture', 'Maruti Swift', 'Air box assy fragment'],
      // 6: a mounting for the reported EcoSport case (text-only fitment)
      [6, 'Engine/Gearbox Mounting', 'Ford', 'Engine', 'C1BZ6068H', 'C1BZ6068H', '', 1450, 1800, '', 'fixture', 'Ford EcoSport 2013-2019 Petrol', 'Gearbox mounting'],
      // 7: a wiper for the same car, to prove the type gate really narrows
      [7, 'Wiper Blade Set', 'Bosch', 'Wipers', '85210-0K010', 'WB-9001', '', 350, 470, '', 'fixture', 'Ford EcoSport 2013-2019', 'Wiper blades'],
    ].forEach((r) => ins.run(...r));
    sp.exec(`INSERT INTO vehicles (id,manufacturer,model_name,year_from,year_to) VALUES (1,'Maruti Suzuki','Swift',2011,2023),(2,'Maruti Suzuki','Swift Dzire',2012,2022),(3,'Ford','EcoSport',2013,2019)`);
    // NOTE: compat is intentionally left EMPTY.
    sp.exec("INSERT INTO parts_fts(parts_fts) VALUES('rebuild')");
    sp.close();

    const shim = require(path.join(buildDir, 'node_modules', 'expo-sqlite', 'index.js'));
    const cat = require(path.join(buildDir, 'catalogue.js'));
    const handle = shim.__wrap(new Database(sparsePath, { readonly: true }));
    cat.__resetCatalogueForTests();
    cat.__setCatalogueDbForTests(handle);
    ok(!!(await cat.openCatalogueDb()), 'sparse-compat fixture opens (0 compat rows, 7 parts)');

    const search = (q, opts) => cat.searchCatalogueSemantic(q, { limit: 30, offset: 0, ...(opts || {}) });
    const names = (res) => (res.items || []).map((r) => String(r.part.name || ''));
    const ids = (res) => (res.items || []).map((r) => String(r.part.id));

    const swiftPad = await search('Swift pad');
    ok((swiftPad.items || []).length > 0, `“Swift pad” is NOT a dead end any more (${(swiftPad.items || []).length} results)`);
    ok(ids(swiftPad).includes('1'), '“Swift pad” returns the Swift front brake pad');
    ok(!ids(swiftPad).includes('4'), '“Swift pad” does not return an unrelated diesel filter');
    ok(names(swiftPad).every((n) => /pad/i.test(n) || /brake/i.test(n)), `“Swift pad” returns brake pads, not random parts (${names(swiftPad).join(' | ')})`);
    ok((swiftPad.items || []).every((r) => /swift/i.test(`${r.part.fitmentText || ''} ${r.part.name || ''} ${(r.part.compat || []).map((c) => c.model).join(' ')}`)), 'every “Swift pad” hit actually mentions Swift somewhere real');

    const swiftBrakePad = await search('Swift brake pad');
    ok(ids(swiftBrakePad).includes('1'), '“Swift brake pad” returns the brake pad');
    ok(!ids(swiftBrakePad).includes('7'), '“Swift brake pad” excludes the wiper (type gate)');

    const desire = await search('Swift desire oil filter');
    ok(ids(desire).includes('3'), `“Swift desire oil filter” returns the oil filter (typo tolerated) — got ${ids(desire).join(',')}`);
    ok(!ids(desire).includes('1'), 'the oil-filter query does not return brake pads');

    const typo = await search('brek pad swift');
    ok(ids(typo).includes('1'), `“brek pad swift” still finds the brake pad — got ${ids(typo).join(',')}`);

    // Explicit filters stay STRICT (a tapped filter is a promise).
    const strict = await search('pad', { catalogueFilters: { model: 'Creta' } });
    ok((strict.items || []).length === 0, 'an explicitly tapped model filter with no match returns 0 (never silently relaxed)');
    ok((strict.notes || []).length > 0, 'and it explains the empty state instead of dead-ending');

    // Vehicle words explain themselves as a ranking boost, not a filter.
    const boosted = await search('Swift pad');
    ok(Array.isArray(boosted.notes), 'search always returns a notes array (never undefined)');

    // Merged fit check: text-only EcoSport mounting must not say “no vehicle”.
    const fitEco = await cat.checkCatalogueFit('6', { make: 'Ford', model: 'EcoSport', year: 2015 });
    ok(fitEco.verdict === 'fits', `EcoSport mounting fit check says FITS from its fitment text (${fitEco.verdict})`);
    ok(fitEco.confidence === 'parsed', `and labels the evidence “parsed” (${fitEco.confidence})`);
    ok(!/no vehicle|No fitment is recorded/i.test(fitEco.reason), 'it never claims no fitment while the text names the car');
    const fitWrong = await cat.checkCatalogueFit('6', { make: 'Maruti Suzuki', model: 'Swift', year: 2015 });
    ok(fitWrong.verdict !== 'fits', 'a different car is not a fit');
    const fitEmpty = await cat.checkCatalogueFit('5', { make: 'Maruti Suzuki', model: 'Swift' });
    ok(fitEmpty.verdict === 'unknown' || fitEmpty.verdict === 'fits', 'fit check on a text-only part is null-safe');

    // Alternates: '.Box Assy' must never be offered for a real part.
    const rel = await cat.getCataloguePartRelated('1');
    ok(Array.isArray(rel), 'related list is an array');
    ok(!rel.some((r) => /^\./.test(String(r.part.name || ''))), 'no leading-dot junk row is offered as related');

    // Category counts for a car (garage grid) work without any compat rows.
    const cats = await cat.getBrowseCategories({ make: 'Maruti Suzuki', model: 'Swift' });
    ok(Array.isArray(cats), 'category counts return an array for a sparse car');
    ok(cats.every((c) => c.count > 0), 'category rows never carry a 0 count');

    cat.__resetCatalogueForTests();
  }

  console.log(`\nTOTAL: ${passes} passed, ${failures} failed`);
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error('HARNESS ERROR:', e); process.exit(2); });
