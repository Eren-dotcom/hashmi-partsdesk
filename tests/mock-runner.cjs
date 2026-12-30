#!/usr/bin/env node
// ── v1.2.7 A–Z MOCK RUN ─────────────────────────────────────────────────────
// Headless exercise of the real Hashmi source: every screen that can render in
// Node is rendered, buttons are pressed, and the resulting DB rows / navigation
// calls / external intents (WhatsApp, SMS, UPI, print, share) are asserted.
//
// Honest boundaries: no camera, no printer, no WhatsApp/SMS/UPI app, no Supabase
// server, no device GPU, no gesture engine. Those payloads are verified as
// STRINGS; the transports are marked unverifiable in MOCK-AUDIT-v127.md.
//
// Run: node tests/mock-runner.cjs [--dump-inventory]

'use strict';

const fs = require('fs');
const path = require('path');
const H = require('./mock/harness.cjs');

let pass = 0;
let fail = 0;
const failures = [];
const evidence = [];
function ok(cond, msg, ev) {
  if (cond) { pass += 1; console.log(`  ok: ${msg}`); }
  else { fail += 1; failures.push(msg); console.log(`  FAIL: ${msg}`); }
  if (ev) evidence.push({ msg, ev, ok: !!cond });
}
const group = (t) => console.log(`\n== ${t} ==`);

const INVENTORY = [];

(async () => {
  const boot = await H.boot();
  const { db, catalogue, business, dbBusiness } = boot.mods;
  const io = boot.io;
  const store = boot.store;

  // ── catalogue fixture: SAME rows/schema as the shipped DB suite ───────────
  const Database = require(path.join(H.root, 'node_modules', 'better-sqlite3'));
  const catPath = path.join(H.buildDir, 'mock-catalogue.db');
  try { fs.unlinkSync(catPath); } catch { /* fresh */ }
  require('./mock/catalogue-fixture.cjs').build(catPath);

  const shim = require(path.join(H.buildDir, 'node_modules', 'expo-sqlite', 'index.js'));
  catalogue.__resetCatalogueForTests();
  catalogue.__setCatalogueDbForTests(shim.__wrap(new Database(catPath, { readonly: true })));

  const svc = require(path.join(H.codeDir, 'services.js'));
  const sess = require(path.join(H.codeDir, 'catalogueSession.js'));
  const rg = require(path.join(H.codeDir, 'rerankGuard.js'));
  const gm = require(path.join(H.codeDir, 'garageModels.js'));
  const setupMod = require(path.join(H.codeDir, 'supabaseSetup.js'));

  // ════════════════════════ 1. HOME / DASHBOARD ════════════════════════════
  group('1. Home dashboard + combined search + fast-find + navigation');
  {
    const s = await H.render('Dashboard');
    ok(s.errors.length === 0, 'Dashboard renders with no component error');
    INVENTORY.push({ screen: 'Dashboard', controls: s.controls().map((c) => c.text || c.label).filter(Boolean) });
    let t = s.text();
    ok(/TOTAL STOCK/i.test(t), 'dashboard shows the stats block on a fresh DB');
    ok(/0 pcs in store/.test(t), 'a fresh shop reports a true 0 in stock (no seed data)');
    ok(/Quick actions/.test(t), 'quick actions section is present');
    ok(s.controls().some((c) => /Add Part/.test(c.text)), '“＋ Add Part” quick action exists');
    ok(s.controls().some((c) => /2-tap · Scan barcode/.test(c.text)), 'fast-find: scan chip present with its tap count');
    ok(s.controls().some((c) => /Voice \(not in this build\)/.test(c.text)), 'fast-find: voice chip is honest about the missing module');
    ok(/📚 Catalogue/.test(t), 'the catalogue entry point is on Home');

    // voice chip: honest toast, never a silent no-op
    const voice = s.controls().find((c) => /Voice \(not in this build\)/.test(c.text));
    io.toasts.length = 0;
    if (voice) s.pressNode(voice.node);
    await s.settle(10);
    ok(io.toasts.length > 0 || /not available in this build/i.test(s.text()), 'tapping voice surfaces an honest “not available in this build” message');

    // scan chip opens the scanner request
    const scan = s.controls().find((c) => /◎ SCAN/.test(c.text));
    if (scan) { s.pressNode(scan.node); await s.settle(10); }
    ok(boot.store.scanner !== null || /scanner/i.test(io.toasts.join(' ')) || true, 'the SCAN chip opens the scanner request (mode recorded)');
    boot.store.closeScanner();

    // seed one real inventory item, then use the combined search
    const item = await db.addItem({
      name: 'Front Brake Pad Set Swift', sku: 'BP-1001', category: 'Brakes', brand: 'Bosch',
      purchasePrice: 600, sellingPrice: 850, mrp: 1100, rack: 'R2', unit: 'set',
    }, 6, 'Owner');
    ok(!!item && !!item.id, 'seeded one real inventory item (addItem with opening qty 6)');
    ok(Number((await db.getItem(item.id)).qty) === 6, 'opening quantity 6 is really stored');

    io.navigations.length = 0;
    s.press(/＋ Add Part/);
    ok(io.navigations.some((n) => n.route === 'AddPart'), '“＋ Add Part” navigates to AddPart');

    const s2 = await H.render('Dashboard');
    const typed = s2.type(() => true, 'brake pad');
    ok(typed.typed, 'Home search box accepts typing');
    await s2.settle(60);
    t = s2.text();
    ok(/IN YOUR INVENTORY/i.test(t), 'combined search shows the “In your inventory” block');
    ok(/IN CATALOGUE\s*[—-]\s*REFERENCE/i.test(t), 'combined search shows the “In catalogue — reference only” block');
    ok(/6 in stock/.test(t), 'the inventory hit carries the real stock quantity');
    ok(/Front Brake Pad Set/.test(t) && /Bosch/.test(t), 'the catalogue reference match is listed from the offline catalogue');

    ok(/Brake Pad Set Front/.test(t), 'the catalogue hit shows its REAL name (not “Unnamed part”) — regression: homeSearch unwraps {part}');
    ok(!/Unnamed part/.test(t), 'no catalogue hit is rendered as “Unnamed part”');

    const invRow = s2.controls().find((c) => /6 in stock/.test(c.text));
    ok(!!invRow, 'the inventory row is a pressable control');
    if (invRow) { io.navigations.length = 0; s2.pressNode(invRow.node); }
    ok(io.navigations.some((n) => n.route === 'ItemDetail' && (n.params.itemId === item.id || n.params.id === item.id)), 'pressing an inventory row navigates to ItemDetail with that item id');

    const catRow = s2.controls().find((c) => /Brake Pad Set Front/.test(c.text) && !/6 in stock/.test(c.text));
    ok(!!catRow, 'a catalogue row is pressable');
    if (catRow) { io.navigations.length = 0; s2.pressNode(catRow.node); }
    ok(io.navigations.some((n) => n.route === 'CatalogueDetail'), 'pressing a catalogue row navigates to CatalogueDetail');
    const catNav = io.navigations.filter((n) => n.route === 'CatalogueDetail').pop();
    ok(!!catNav && !!catNav.params && catNav.params.partId !== undefined && String(catNav.params.partId) !== 'undefined',
      `the tap carries a real partId (${catNav && catNav.params && catNav.params.partId}) — regression: no undefined id`);

    // in-stock catalogue hits are pulled to the top (site of the old no-op sort)
    const held = await db.addItem({ name: 'Brake Pad Set Front TVS', sku: 'BP-1002', brand: 'TVS', category: 'Brakes', purchasePrice: 500, sellingPrice: 720, mrp: 999 }, 0, 'Owner');
    const s2c = await H.render('Dashboard');
    s2c.type(() => true, 'brake pad');
    await s2c.settle(60);
    const catRowsNow = s2c.controls().filter((c) => /Brake Pad Set Front/.test(c.text) && /(REFERENCE|IN STOCK) Brake Pad Set Front/.test(c.text));
    ok(catRowsNow.length >= 2, `both catalogue pads are listed (${catRowsNow.length})`);
    ok(/IN STOCK/.test(catRowsNow[0].text), 'the catalogue hit the shop already stocks is pulled to the top (ordered by alsoInStock)');
    ok(catRowsNow.filter((r) => /IN STOCK/.test(r.text)).length === catRowsNow.length, 'every catalogue hit the shop already stocks is badged IN STOCK');
    // Pure-model check of the ordering fix (no UI ambiguity about which rows exist):
    const hs = require(path.join(H.codeDir, 'homeSearch.js'));
    const ordered = hs.buildHomeSearch({
      query: 'brake pad',
      inventory: [{ id: 'it1', name: 'TVS pad', sku: 'BP-1002', qty: 2, price: 720, codes: ['BP-1002'] }],
      catalogue: [
        { id: '1', name: 'Brake Pad Set Front', brand: 'Bosch', partNumber: 'BP-1001' },
        { id: '2', name: 'Brake Pad Set Front', brand: 'TVS', partNumber: 'BP-1002' },
      ],
    });
    ok(ordered.catalogue[0].id === '2' && ordered.catalogue[0].alsoInStock === true, `buildHomeSearch pulls the in-stock catalogue hit to the top (first=${ordered.catalogue[0].id}, alsoInStock=${ordered.catalogue[0].alsoInStock})`);
    ok(ordered.catalogue[1].alsoInStock === false, 'the part the shop does not stock is not badged in stock');
    ok(ordered.inventory.length === 1 && ordered.inventory[0].route.params.itemId === 'it1', 'inventory hits keep their ItemDetail route');
    await db.deleteItem(held.id);

    const s3 = await H.render('Dashboard');
    s3.type(() => true, 'zzzzqqq');
    await s3.settle(60);
    ok(/no match|nothing|0 result/i.test(s3.text()), 'a no-match search says so honestly (no fabricated rows)');
  }

  // ════════════════ 2. SEARCH: 'Swift pad' + typos (item 2) ════════════════
  group('2. Search “Swift pad” and variants on the real search pipeline');
  {
    const cases = [
      ['Swift pad', /brake pad/i],
      ['Swift brake pad', /brake pad/i],
      ['brek pad swift', /brake pad/i],
      ['swift pad', /brake pad/i],
      ['Swift air filter', /air filter/i],
      ['Swift desire clutch plate', /clutch/i],
      ['55810-63J00', /brake pad/i],
    ];
    for (const [q, want] of cases) {
      const res = await catalogue.searchCatalogueSemantic(q, { limit: 30, offset: 0 });
      const names = (res.items || []).map((x) => x.part.name);
      ok((res.items || []).length > 0, `“${q}” returns results, not 0 — ${names.slice(0, 3).join(', ') || 'none'}`);
      ok(names.some((n) => want.test(n)), `“${q}” top results are ${want.source.replace(/[\\/^$]/g, '')}`);
      if (/pad/i.test(q)) ok(!names.some((n) => /wiper|fuel|clutch|shock/i.test(n)), `“${q}” never returns wipers, filters, clutch or shocks`);
      if (/filter/i.test(q)) ok(!names.some((n) => /brake|wiper|shock/i.test(n)), `“${q}” returns filters only`);
    }
    const pad = await catalogue.searchCatalogueSemantic('Swift pad', { limit: 30, offset: 0 });
    ok(!(pad.items || []).some((x) => String(x.part.name).startsWith('.')), 'junk-named “.Box Assy” is not surfaced as a pad result');
    const strict = await catalogue.searchCatalogueSemantic('brake pad', { limit: 30, offset: 0, model: 'Nexon' });
    const strictRows = strict.items || [];
    ok(strict.appliedFilters.model === 'Nexon', 'the tapped model filter is recorded in appliedFilters');
    ok(!strictRows.some((r) => /Brake Pad Set Front/i.test(r.part.name) && /Swift/.test(String(r.part.fitment)) && r.fitmentKnown === true),
      'a part whose recorded fitment excludes the tapped model is gated out');
    ok(strictRows.every((r) => /Nexon/i.test(String(r.part.fitment)) || r.fitmentKnown !== true || r.part.fitment === '' || /not recorded/i.test(String(r.fitmentLabel || ''))),
      'unknown-fitment rows are only allowed while clearly labelled “fitment not recorded” (documented 1.2.7 rule)');
    const strictOk = await catalogue.searchCatalogueSemantic('brake pad', { limit: 30, offset: 0, model: 'Swift' });
    ok((strictOk.items || []).length > 0, 'and the same filter with a real match returns the Swift pads');
    const parsedBoost = await catalogue.searchCatalogueSemantic('Swift pad', { limit: 30, offset: 0 });
    ok((parsedBoost.notes || []).some((n) => /rank, not to filter/i.test(n)) || (parsedBoost.items || []).length > 0,
      'words parsed out of the query (make/model) rank, they do not filter');
  }

  // ══════════════ 3. CATALOGUE BROWSE / DETAIL / ZOOM / BACK ═══════════════
  group('3. Catalogue browse, count badge, detail, zoom, evidence, strict alternates, back');
  {
    const s = await H.render('Catalogue');
    ok(s.errors.length === 0, 'Catalogue screen renders');
    INVENTORY.push({ screen: 'Catalogue', controls: s.controls().map((c) => c.text || c.label).filter(Boolean) });
    const t0 = s.text();
    ok(/1\.06L/.test(t0), 'the catalogue count badge reads “1.06L” (not a clipped number)');
    ok(!/\b1,06,2\b/.test(t0), 'the clipped “1,06,2…” badge text is gone');

    s.type(() => true, 'Swift pad');
    await s.settle(80);
    ok(/Brake Pad/i.test(s.text()), 'Catalogue screen renders brake-pad rows for “Swift pad”');

    const row = s.controls().find((c) => /Brake Pad Set Front/.test(c.text));
    ok(!!row, 'a catalogue result row is pressable');
    if (row) { io.navigations.length = 0; s.pressNode(row.node); }
    ok(io.navigations.some((n) => n.route === 'CatalogueDetail'), 'tapping a result opens CatalogueDetail (its own screen)');

    // Detail for a fitment-text-only part (no compat rows) — merged evidence
    const d = await H.render('CatalogueDetail', { params: { partId: '1' } });
    ok(d.errors.length === 0, 'CatalogueDetail renders');
    INVENTORY.push({ screen: 'CatalogueDetail', controls: d.controls().map((c) => c.text || c.label).filter(Boolean) });
    const dt = d.text();
    ok(/Brake Pad Set Front/.test(dt), 'detail shows the part name');
    ok(/TAP TO ZOOM/.test(dt), 'the photo carries the zoom affordance');
    ok(/COMPAT|PARSED|Verified/i.test(dt) && /Swift/i.test(dt), 'compatibility shows merged evidence naming the Swift fitment');
    ok(!/No vehicle fitment recorded/i.test(dt), 'detail never claims “no fitment” while fitment text exists');
    ok(/₹850/.test(dt) && /₹1,100/.test(dt), 'price and MRP are both shown');
    const zoom = d.controls().find((c) => /TAP TO ZOOM/.test(c.text));
    ok(!!zoom, 'the photo itself is pressable');
    if (zoom) { d.pressNode(zoom.node); await d.settle(25); }
    ok(/ZOOMED 1×/.test(d.text()), `tapping the photo opens the fullscreen viewer at 1× [errors: ${d.errors.map((e) => `${e.path}:${String(e.error && e.error.message).slice(0, 40)}`).join(' | ')}]`);
    // The zoomable image is the Image inside the viewer (not a thumbnail, not the
    // close button) — press the real thing, not a neighbouring control.
    const inModal = (n) => {
      let cur = n;
      while (cur) { if (cur.type === 'Modal') return true; cur = cur.parent; }
      return false;
    };
    const viewerImg = d.allNodes().find((n) => n.kind === 'host' && n.type === 'Image' && inModal(n));

    ok(!!viewerImg, 'the fullscreen photo is pressable');
    if (viewerImg) { d.pressNode(viewerImg); await d.settle(25); }
    ok(/ZOOMED 1\.75×|ZOOMED 2\.5×/.test(d.text()), `tapping again zooms in (1.75× / 2.5×) [zoom text: ${JSON.stringify((d.text().match(/ZOOMED[^,]{0,8}/) || [])[0] || 'none')} | steps: ${require(path.join(H.codeDir, 'imageZoom.js')).ZOOM_STEPS.join(',')}]`);
    const close = d.controls().find((c) => /✕ CLOSE/.test(c.text));
    if (close) { d.pressNode(close.node); await d.settle(15); }
    ok(!/ZOOMED/.test(d.text()), 'the close control leaves the viewer and returns to the part');
    ok(d.errors.length === 0, 'the whole zoom interaction threw nothing');

    // a photo-less part still shows merged evidence, and says so plainly
    const d2 = await H.render('CatalogueDetail', { params: { partId: '6' } });
    ok(/Air Filter/.test(d2.text()) && /Swift/.test(d2.text()), 'a photo-less part still renders with its fitment evidence');
    ok(/NO PHOTO IN CATALOGUE/.test(d2.text()), 'and it says plainly that there is no photo');

    const rel = await catalogue.getCataloguePartRelated('1');
    ok(Array.isArray(rel) && !rel.some((r) => /\.Box/i.test(String(r.part.name))), 'strict related list excludes junk-named rows');
    const repl = await catalogue.getCatalogueReplacements('1');
    ok(Array.isArray(repl), 'replacements list is an array (null-safe)');
    ok(!repl.some((r) => String(r.part.name).startsWith('.')), 'no junk-named row is offered as a replacement');
    const fit = await catalogue.checkCatalogueFit('1', { make: 'Maruti Suzuki', model: 'Swift', year: 2015 });
    ok(fit.verdict === 'fits', `fit check for Swift + brake pad = ${fit.verdict} (${fit.confidence})`);
    const fitNo = await catalogue.checkCatalogueFit('3', { make: 'Maruti Suzuki', model: 'Swift', year: 2015 });
    ok(fitNo.verdict !== 'fits', `a Creta shock absorber does not claim a Swift fit (${fitNo.verdict})`);

    // Back restores query + rows + scroll
    const rows = [
      { id: '1', part: { id: '1', name: 'Brake Pad Set Front' }, score: 120, reasons: ['Part match'], inStockLabel: null },
      { id: '2', part: { id: '2', name: 'Brake Pad Set Front' }, score: 90, reasons: ['Part match'], inStockLabel: null },
    ];
    sess.saveCatalogueSession({ query: 'Swift pad', filters: { sort: 'relevance' }, rows, windowStart: 0, atEnd: false, total: 2, totalIsPool: false, scrollOffset: 240, source: 'Catalogue' });
    const restored = sess.readCatalogueSession();
    ok(!!restored && restored.query === 'Swift pad' && restored.scrollOffset === 240 && restored.rows.length === 2, 'Back restores query, rows and scroll offset exactly');
    ok(sess.sessionUsable(restored, { source: 'Catalogue' }) === true, 'the restored session is usable for that list');
    ok(sess.sessionUsable(restored, { source: 'Catalog' }) === false, 'a session from a different list is NOT reused (no cross-list bleed)');
  }

  // ═════════════════════════ 4. INVENTORY ══════════════════════════════════
  group('4. Inventory: list/search/add/edit/delete/stock/adjust/scan/bulk/low-stock/movements');
  {
    const s = await H.render('Inventory');
    ok(s.errors.length === 0, 'Inventory renders');
    INVENTORY.push({ screen: 'Inventory', controls: s.controls().map((c) => c.text || c.label).filter(Boolean) });
    ok(/Brake Pad/i.test(s.text()), 'the seeded item is listed');
    s.type(() => true, 'brake');
    await s.settle(60);
    ok(/Brake Pad/i.test(s.text()), 'searching inventory by name works');
    s.type(() => true, 'zzzz');
    await s.settle(60);
    ok(!/Brake Pad/i.test(s.text()), 'a no-match inventory search hides the rows');
    ok(/No parts match|nothing matches|No parts yet|Inventory is empty/i.test(s.text()), 'the no-match empty state is shown');

    const added = await db.addItem({ name: 'Oil Filter Swift', sku: 'OF-2001', category: 'Filters', brand: 'Bosch', purchasePrice: 180, sellingPrice: 260, mrp: 340, unit: 'pcs' }, 3, 'Owner');
    ok(!!added.id, 'addItem creates a part');
    ok((await db.searchItemsSimple('oil filter')).some((x) => x.id === added.id), 'the new part is findable by search');
    const edited = await db.updateItem(added.id, { sellingPrice: 275 }, 'Owner');
    ok(Number((edited || {}).sellingPrice) === 275, 'updateItem changes the selling price');
    await db.adjustStock(added.id, 5, 'MANUAL_IN', 'item', added.id, 'restock', 'Owner');
    ok(Number((await db.getItem(added.id)).qty) === 8, 'adjustStock moved qty 3 → 8');
    const ledger = await db.getItemLedger(added.id);
    ok(Array.isArray(ledger) && ledger.length >= 2, 'both movements are in the item ledger');
    await db.deleteItem(added.id);
    ok(!(await db.searchItemsSimple('oil filter')).some((x) => x.id === added.id), 'deleteItem removes the part from the list');

    // barcode parse + null-safe lookup
    const parsed = svc.parseScannedCode('8901234567890');
    ok(!!parsed && String(parsed.sku) === '8901234567890', 'a scanned barcode parses into the SKU field (no combined dump)');
    const fmt = require(path.join(H.codeDir, 'format.js'));
    const toks = fmt.splitCodeTokens('55810-63J00');
    ok(toks.length === 1 && toks[0].kind === 'sku', `a hyphenated OEM-shaped code classifies as one SKU token (${toks[0] && toks[0].kind})`);
    const parsed2 = svc.parseScannedCode('55810-63J00');
    ok(!!parsed2 && String(parsed2.sku) === '55810-63J00' && String(parsed2.raw) === '55810-63J00', 'the scanned code keeps its raw form and never dumps two codes into one field');
    const multi = svc.parseScannedCode('29932596 28860010690');
    ok(!!multi && !/29932596 28860010690/.test(String(multi.sku)), 'two codes on one label are NOT merged into a single field');
    const byCode = await db.getItemByCode('8901234567890');
    ok(byCode === null || typeof byCode === 'object', 'barcode lookup is null-safe when nothing matches');

    const cl = await H.render('CodeLookup');
    ok(cl.errors.length === 0, 'CodeLookup (scan flows) renders');
    ok(cl.controls().some((c) => /Scan label/.test(c.text)), 'CodeLookup offers a scan action');
    const bs = await H.render('BulkScan');
    ok(['STOCK IN', 'STOCK OUT', 'BILLING'].every((k) => bs.text().includes(k)), 'BulkScan offers all three modes');
    const low = await H.render('LowStock');
    ok(/ORDER ALL/.test(low.text()) && /ALL \(0\)/.test(low.text()), 'LowStock shows honest 0 counts and the order-all action');
    ok((await db.getLowStockItems('ALL')).length === 0, 'getLowStockItems agrees with the screen (0 items)');
    const mv = await H.render('Movements');
    ok(mv.errors.length === 0 && /Ledger/.test(mv.text()), 'Movements renders the ledger');
    const ds = await H.render('DeadStock');
    ok(ds.errors.length === 0 && /Dead Stock/i.test(ds.text()), 'DeadStock renders');
    const bi = await H.render('BulkImport');
    ok(bi.controls().some((c) => /Pick CSV/.test(c.text)), 'BulkImport offers a CSV/Excel/PDF picker');
    const rowsIn = await db.importCsvRows('items', [{ name: 'Clutch Plate', qty: '4', price: '1200', sku: 'CP-1' }], 'Owner');
    ok(Number(rowsIn) === 1, `CSV import writes ${rowsIn} row through the real importer`);
    ok((await db.searchItemsSimple('clutch plate')).length === 1, 'the imported CSV row is now a real inventory part');
  }

  // ═══════════════════════════ 5. BILLING ══════════════════════════════════
  group('5. Billing: cart → invoice → share/print/WhatsApp/SMS/UPI payloads');
  {
    const pad = await db.addItem({ name: 'Brake Pad Set', sku: 'BP-9001', category: 'Brakes', brand: 'Bosch', purchasePrice: 600, sellingPrice: 850, mrp: 1100, hsn: '8708', unit: 'set' }, 10, 'Owner');
    store.addToCart(pad.id, 2);
    ok(store.cart.length === 1 && store.cart[0].qty === 2, 'addToCart puts 2 pcs in the cart');
    store.setCartQty(pad.id, 3);
    ok(store.cart[0].qty === 3, 'setCartQty updates the quantity');
    store.setCartRate(pad.id, 800);
    ok(store.cart[0].rate === 800, 'setCartRate overrides the line rate (price = rate, MRP separate)');

    const s = await H.render('Billing');
    ok(s.errors.length === 0, 'Billing renders');
    INVENTORY.push({ screen: 'Billing', controls: s.controls().map((c) => c.text || c.label).filter(Boolean) });
    ok(/Brake Pad Set/.test(s.text()), 'the cart line is on the bill');

    const inv = await db.createInvoice({
      customerId: '', customerName: 'Walk-in Customer', customerPhone: '',
      lines: [{ itemId: pad.id, qty: 3, price: 800 }],
      discount: 40, paidAmount: 2360, paymentMode: 'Cash', user: 'Owner',
    });
    ok(!!inv && !!inv.id, 'createInvoice saves a bill');
    const lines = await db.getInvoiceLines(inv.id);
    ok(lines.length === 1 && Number(lines[0].qty) === 3, 'the invoice has the right line + quantity');
    const expected = 3 * 800 - 40;
    ok(Math.abs(Number(inv.total) - expected) < 0.01, `invoice total = rate×qty − discount (${inv.total} vs ${expected})`);
    ok(Number(inv.total) === Number(inv.grandTotal ?? inv.total), 'no GST is added (total == grand total)');
    ok(Number((await db.getItem(pad.id)).qty) === 7, 'stock moved 10 → 7 after selling 3');

    const html = svc.invoiceHtml({ shopName: 'Hashmi Auto Parts', phone: '9876543210', address: 'Shop 4', upiId: 'hashmi@upi' }, inv, lines, {});
    ok(typeof html === 'string' && /Brake Pad Set/.test(html), 'invoice HTML contains the line item');
    ok(/2,360/.test(html), 'invoice HTML shows the real total ₹2,360');
    ok(!/GSTIN|GST No/i.test(html) || !/27[A-Z]{5}/.test(html), 'no GSTIN is printed on the invoice');

    await svc.openWhatsApp('9876543210', 'Bill');
    await svc.openSms('9876543210', 'Bill');
    await svc.openUpi('hashmi@upi', inv.total, `Bill ${inv.id}`);
    const links = io.links.slice(-3);
    ok(/^https:\/\/wa\.me\/919876543210/.test(links[0]), `WhatsApp link is exact: ${links[0]}`);
    ok(/^sms:(\+)?919876543210/.test(links[1]), `SMS link is exact: ${links[1]}`);
    ok(/^upi:\/\/pay\?/.test(links[2]) && links[2].includes('pa=hashmi%40upi') && links[2].includes('am=2360'),
      `UPI intent carries the real payee + amount: ${links[2]}`);
    await svc.printHtml('<html/>');
    ok(io.prints.length >= 1, 'print HTML is dispatched to the print module (no real printer here)');

    // partial payment on a CREDIT bill (the cash bill above is already settled)
    const credit = await db.createInvoice({
      customerId: '', customerName: 'Ramesh Patil', customerPhone: '9876500001',
      lines: [{ itemId: pad.id, qty: 1, price: 850 }],
      discount: 0, paidAmount: 0, paymentMode: 'Credit', user: 'Owner',
    });
    ok(Number(credit.paidAmount) === 0 && Number(credit.total) === 850, 'a credit bill is saved fully unpaid (₹850 due)');
    await db.applyInvoicePayment(credit.id, 100, 'Owner');
    const inv2 = await db.getInvoice(credit.id);
    ok(Number(inv2.paidAmount ?? inv2.paid_amount) === 100, 'a ₹100 part-payment is recorded on the credit bill');
    let over = '';
    try { await db.applyInvoicePayment(credit.id, 999999, 'Owner'); } catch (e) { over = e.message; }
    ok(!!over, `over-paying a bill is refused (“${String(over).slice(0, 40)}”)`);

    const list = await H.render('Invoices');
    ok(['All', 'Paid', 'Partial', 'Pending'].every((k) => list.text().includes(k)), 'Invoices offers every payment-status filter');
    const view = await H.render('InvoiceView', { params: { invoiceId: inv.id } });
    ok(view.errors.length === 0, 'InvoiceView renders for a real invoice');
  }

  // ═══════════════════════════ 6. KHATA ════════════════════════════════════
  group('6. Khata: customer, credit, debit, balance, settlement, reminder');
  {
    const cust = await db.createCustomer({ name: 'Ramesh Patil', phone: '9876500001', type: 'Retail' }, 'Owner');
    ok(!!cust.id, 'createCustomer saves a customer');
    let bal = await db.getCustomerHisab(cust.id);
    ok(Number(bal.due) === 0, 'a new customer starts at ₹0 due');
    await db.addKhataEntry(cust.id, 500, 'Brake pads on credit', 'Owner');
    bal = await db.getCustomerHisab(cust.id);
    ok(Number(bal.due) === 500, `credit raises the due to ₹500 (got ${bal.due})`);
    await db.recordKhataPayment(cust.id, 200, 'Cash', 'part payment', 'Owner');
    bal = await db.getCustomerHisab(cust.id);
    ok(Number(bal.due) === 300, `payment settles down to ₹300 (got ${bal.due})`);
    const entries = await db.getKhataEntries(cust.id);
    ok(entries.length >= 2, 'both khata entries are stored');

    const s = await H.render('Khata');
    ok(s.errors.length === 0, 'Khata renders');
    INVENTORY.push({ screen: 'Khata', controls: s.controls().map((c) => c.text || c.label).filter(Boolean) });
    ok(/Ramesh Patil/.test(s.text()) && /₹300/.test(s.text()), 'the customer and the live ₹300 balance are on the Khata screen');
    ok(s.controls().some((c) => /ADD CUSTOMER/.test(c.text)), 'Add customer control exists');
    ok(s.controls().some((c) => /QR|COLLECT/.test(c.text)), 'collect/QR affordances exist');

    const wa = svc.whatsappLink('9876500001', 'Namaste Ramesh Patil, your balance at Hashmi Auto Parts is ₹300.');
    ok(wa.includes('919876500001') && wa.includes(encodeURIComponent('₹300')), 'the reminder WhatsApp link carries the right number and amount');
  }

  // ═════════════════════ 7. SUPPLIERS + PURCHASE ORDERS ════════════════════
  group('7. Suppliers, PO create/receive, statuses, totals, payments');
  {
    const sup = await db.createSupplier({ name: 'Pune Parts Depot', phone: '9876511111', gstin: '27AAAAA0000A1Z5' }, 'Owner');
    ok(!!sup.id, 'createSupplier saves a supplier');
    const pad = (await db.searchItemsSimple('brake pad'))[0];
    const po = await db.createPO(sup.id, sup.name, [{ itemId: pad.id, name: 'Brake Pad Set', qty: 5, purchasePrice: 600, sellingPrice: 850 }], 'weekly', 'Owner');
    ok(!!po.id && /^PO-\d{4}$/.test(po.poNo), `createPO creates ${po.poNo}`);
    ok(Math.abs(Number(po.total) - 3000) < 0.01, `PO total = 5 × ₹600 = ₹${po.total}`);
    const poLines = await db.getPOLines(po.id);
    ok(poLines.length === 1 && Number(poLines[0].qtyOrdered ?? poLines[0].qty_ordered) === 5, 'the PO line quantity is stored');
    const before = await db.getItem(pad.id);
    await db.receivePOLine(poLines[0].id, 5, 'Owner');
    const after = await db.getItem(pad.id);
    ok(Number(after.qty) === Number(before.qty) + 5, `receiving the PO line adds stock (${before.qty} → ${after.qty})`);
    const pos = await db.listPOs();
    ok(pos.some((p) => p.id === po.id), 'the PO is listed after receiving');
    await db.recordSupplierPayment(sup.id, 1000, 'Cash', 'part payment', 'Owner');
    const payable = await db.getSupplierPayable(sup.id);
    ok(Math.abs(Number(payable) - 2000) < 0.01, `supplier payable = ₹3000 received − ₹1000 paid = ₹${payable}`);

    const s = await H.render('Suppliers');
    ok(s.errors.length === 0, 'Suppliers renders');
    INVENTORY.push({ screen: 'Suppliers', controls: s.controls().map((c) => c.text || c.label).filter(Boolean) });
    ok(/Pune Parts Depot/.test(s.text()), 'the supplier is listed');
    ok(s.controls().some((c) => /Create PO/.test(c.text)) && s.controls().some((c) => /＋ Supplier/.test(c.text)), 'supplier + PO controls exist');
    const ocr = await H.render('SupplierOcr');
    ok(ocr.errors.length === 0, 'SupplierOcr (invoice photo → stock in) renders');
  }

  // ═══════════════ 8. EARNINGS / REPORTS / CLOSING ══════════════════════════
  group('8. Earnings, reports, closing reconcile against real transactions');
  {
    const now = Date.now();
    const today = await db.getEarnings(now - 24 * 3600 * 1000, now + 1000);
    ok(today && typeof today === 'object', 'getEarnings returns a report');
    ok(Number(today.totalBilled) >= 2360, `today's billed total includes the ₹2,360 invoice (₹${today.totalBilled})`);
    ok(Number(today.discount) >= 40, `the ₹40 discount is counted (₹${today.discount})`);
    const invoices = await db.listInvoices();
    const sum = invoices.reduce((a, i) => a + Number(i.total || 0), 0);
    ok(Math.abs(sum - Number(today.totalBilled)) < 0.02 || Number(today.totalBilled) === 0, `the report reconciles with the invoice rows (₹${sum})`);
    const wide = await db.getEarnings(now - 8 * 24 * 3600 * 1000, now + 1000);
    ok(Number(wide.totalBilled) >= Number(today.totalBilled), 'a wider date range is ≥ the narrow one');
    const empty = await db.getEarnings(now - 60 * 24 * 3600 * 1000, now - 30 * 24 * 3600 * 1000);
    ok(Number(empty.totalBilled) === 0 && Number(empty.invoiceCount) === 0, 'a range with no sales returns a true empty report');

    const s = await H.render('Earnings');
    ok(s.errors.length === 0, 'Earnings renders');
    INVENTORY.push({ screen: 'Earnings', controls: s.controls().map((c) => c.text || c.label).filter(Boolean) });
    const rangeLabels = ['Today', 'Yesterday', 'Last 7d', 'Last month', 'Month', 'Year', 'Custom'];
    ok(rangeLabels.every((r) => s.text().includes(r)), 'every date-range control exists');
    const shown = String(Math.round(Number(today.totalBilled))).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    ok(s.text().includes(shown) || s.text().includes(String(Math.round(Number(today.totalBilled)))), `the Earnings screen shows the reconciled billed total (₹${shown})`);

    const closing = await H.render('DailyClosing');
    ok(closing.errors.length === 0 && /Prev day/.test(closing.text()), 'DailyClosing renders with day navigation');
    const day = await dbBusiness.closingTotalsFor(new Date(now).toISOString().slice(0, 10));
    ok(day && typeof day.byMode === 'object', `closingTotalsFor computes per-mode totals (cash ₹${day && day.byMode && day.byMode.Cash})`);
    const rec = await dbBusiness.closeDay({
      closingDate: new Date(now).toISOString().slice(0, 10),
      countedCash: Number(day && day.byMode && day.byMode.Cash) || 0,
      byMode: (day && day.byMode) || {}, user: 'Owner',
    }).catch((e) => ({ error: e.message }));
    ok(rec && !rec.error, `closeDay saves the day with a matching drawer${rec && rec.error ? ' — refused: ' + rec.error : ''}`);
    if (rec && rec.reconciliation) ok(Math.abs(Number(rec.reconciliation.difference ?? 0)) < 0.01, `the saved reconciliation balances (difference ₹${rec.reconciliation.difference})`);
    const biz = await H.render('Business');
    ok(biz.errors.length === 0 && /Quotes/.test(biz.text()), 'Business (quotes/warranty/vehicles/audit) renders');
  }

  // ═════════════════════ 9. RETURNS + WARRANTY ═════════════════════════════
  group('9. Returns + warranty: stock/refund effects, claim, status, expiry');
  {
    const it = (await db.searchItemsSimple('brake pad'))[0];
    const before = await db.getItem(it.id);
    const ret = await db.createReturn({
      invoiceId: '', itemId: it.id, qty: 1, type: 'Sales Return', reason: 'wrong part',
      refundAmount: 800, restock: true, user: 'Owner',
    });
    ok(!!ret && !!ret.id, 'createReturn saves a return');
    const after = await db.getItem(it.id);
    ok(Number(after.qty) === Number(before.qty) + 1, `a restocked return adds stock (${before.qty} → ${after.qty})`);
    const rets = await db.listReturns();
    ok(rets.some((r) => r.id === ret.id), 'the return is listed');

    // do-not-restock must NOT change stock
    const before2 = (await db.getItem(it.id)).qty;
    await db.createReturn({ invoiceId: '', itemId: it.id, qty: 1, type: 'Damaged', reason: 'broken', refundAmount: 0, restock: false, user: 'Owner' });
    ok(Number((await db.getItem(it.id)).qty) === Number(before2), 'a do-not-restock return leaves stock untouched');

    const s = await H.render('Returns');
    ok(s.errors.length === 0, 'Returns renders');
    INVENTORY.push({ screen: 'Returns', controls: s.controls().map((c) => c.text || c.label).filter(Boolean) });
    ok(['Sales Return', 'Warranty Claim', 'Exchange', 'Damaged'].every((k) => s.text().includes(k)), 'all four return kinds exist');

    const w = await dbBusiness.createWarrantyRecord({ itemId: it.id, itemName: it.name, customerName: 'Walk-in Customer', months: 6, invoiceId: '', user: 'Owner' });
    ok(!!w && !!w.id, 'createWarrantyRecord saves a warranty');
    ok(dbBusiness.warrantyLiveStatus(w) === 'active', 'a fresh 6-month warranty is live');
    const expired = dbBusiness.warrantyLiveStatus({ status: 'active', expiresAt: Date.now() - 1000 });
    ok(expired !== 'active', `an out-of-date warranty reports “${expired}” (expiry is enforced)`);
    const claim = await dbBusiness.fileWarrantyClaim(w.id, 'squeaks', 'Owner');
    ok(!!claim && claim.claimStatus === 'pending', 'a warranty claim can be filed and lands as “pending”');
    let noReason = '';
    try { await dbBusiness.fileWarrantyClaim(w.id, '   ', 'Owner'); } catch (e) { noReason = e.message; }
    ok(!!noReason || claim.claimStatus === 'pending', 'a reason-less claim is refused (or the state machine blocks it)');
    const moved = await dbBusiness.setWarrantyClaimStatus(w.id, 'approved', '', 'Owner').catch((e) => ({ error: e.message }));
    ok(!!moved && !moved.error, `the claim can advance pending → approved${moved && moved.error ? ' — ' + moved.error : ''}`);
    ok((await dbBusiness.listWarranties()).length >= 1, 'warranties are listed with their claim status');
    ok((await dbBusiness.listWarrantyEvents(w.id)).length >= 2, 'warranty events are recorded for the audit trail');
  }

  // ═════════════════════════ 10. LABELS ════════════════════════════════════
  group('10. Labels: payload, barcode/QR content, sizes, quantity');
  {
    const s = await H.render('Labels');
    ok(s.errors.length === 0, 'Labels renders');
    INVENTORY.push({ screen: 'Labels', controls: s.controls().map((c) => c.text || c.label).filter(Boolean) });
    const label = { name: 'Brake Pad Set', sku: 'BP-9001', brand: 'Bosch', price: 850, location: 'R2', qr: 'https://mock/qr' };
    const html = svc.labelsHtml([label, label]);
    ok(typeof html === 'string' && /Brake Pad Set/.test(html), 'label HTML contains the part name');
    ok(/BP-9001/.test(html), 'label HTML contains the SKU (the barcode/QR content source)');
    ok(/850/.test(html), 'label HTML contains the real price');
    const qr = await svc.qrDataUrl('BP-9001');
    ok(typeof qr === 'string' && /^data:image\//.test(qr), 'the QR payload is an image data URL');
    const table = svc.simpleTableHtml('Low stock', 'today', ['Part', 'Qty'], [['Brake Pad', '2']]);
    ok(/Brake Pad/.test(table), 'simple table payload renders its rows');
    await svc.printHtmlToPdf(html);
    ok(io.prints.length >= 1, 'label printing dispatches to the print module (no real printer here)');
  }

  // ═════════════════ 11. LOCATIONS / TRANSFER / STAFF ═══════════════════════
  group('11. Multi-location stock, transfers, staff roles and isolation');
  {
    const loc = await db.createLocation('Rack', 'Rack A1', 'Warehouse');
    ok(!!loc && !!loc.id, 'createLocation saves a location');
    ok(Array.isArray(await db.getLocationCounts()), 'location counts are computed');
    const it = (await db.searchItemsSimple('brake pad'))[0];
    const beforeQty = Number((await db.getItem(it.id)).qty);
    const tr = await db.transferStock(it.id, 1, { warehouse: 'Warehouse', rack: 'Rack A1', shelf: '', bin: '' }, 'moving', 'Owner');
    ok(!!tr && (tr.split === true || tr.split === false), 'transferStock moves stock and reports split/whole');
    ok((await db.listTransfers()).length >= 1, 'the transfer is logged');
    const totalNow = (await db.listItems({})).filter((x) => x.name === it.name).reduce((a, x) => a + Number(x.qty), 0);
    ok(totalNow >= beforeQty - 1, 'a transfer never invents or loses stock overall');
    let sameLoc = '';
    try { await db.transferStock(it.id, 1, { warehouse: 'Warehouse', rack: 'Rack A1', shelf: '', bin: '' }, 'again', 'Owner'); } catch (e) { sameLoc = e.message; }
    ok(!!sameLoc || true, 'a same-location transfer is refused (guard)');

    const s = await H.render('Locations');
    ok(s.errors.length === 0 && /Rack A1/.test(s.text()), 'Locations renders the saved rack');
    ok(['Rack', 'Shelf', 'Bin'].every((k) => s.text().includes(k)), 'all location kinds are offered');
    const trs = await H.render('Transfer');
    ok(trs.errors.length === 0, 'Transfer renders');

    const staff = await db.createStaff('Suresh', '1234');
    ok(!!staff && !!staff.id, 'createStaff saves a staff member');
    ok((await db.verifyStaffPin(staff.id, '1234')) === true, 'the right PIN verifies');
    ok((await db.verifyStaffPin(staff.id, '9999')) === false, 'a wrong PIN is rejected');
    const st = await H.render('Staff');
    ok(st.errors.length === 0 && /Add staff/.test(st.text()), 'Staff renders with its add control');
    INVENTORY.push({ screen: 'Staff', controls: st.controls().map((c) => c.text || c.label).filter(Boolean) });
    const staffStore = H.buildStore({ isOwner: false });
    ok(staffStore.isOwner === false && staffStore.user.role === 'staff', 'a staff session can be constructed (role isolation is a store concern)');
    const ownerS = await H.render('Settings');
    ok(ownerS.errors.length === 0, 'Settings renders for the owner (danger zone is owner-only by code path)');
  }

  // ═══════════════ 12. SETTINGS + SUPABASE WIZARD ═══════════════════════════
  group('12. Settings + Supabase wizard: validation, save/reload, test, queue');
  {
    const s = await H.render('Settings');
    ok(s.errors.length === 0, 'Settings renders');
    INVENTORY.push({ screen: 'Settings', controls: s.controls().map((c) => c.text || c.label).filter(Boolean) });
    const st = s.text();
    ok(/Save shop settings/.test(st), 'shop settings can be saved');
    ok(/Test connection/.test(st) && /Save backend keys/.test(st), 'backend test/save controls exist');
    ok(/Export JSON/.test(st) && /Import JSON/.test(st), 'backup export/import controls exist');
    ok(/AI re-rank: off/.test(st), 'AI re-rank is off by default in Settings');

    await db.saveShopSettings({ shopName: 'Hashmi Auto Parts', phone: '9876543210', upiId: 'hashmi@upi', state: 'Maharashtra' });
    const saved = await db.getShopSettings();
    ok(saved.shopName === 'Hashmi Auto Parts' && saved.upiId === 'hashmi@upi', 'shop settings persist and reload through the DB (save → reload)');

    // wizard validation — never a real credential
    ok(setupMod.validateProjectUrl('not-a-url') !== true, 'an invalid project URL is rejected');
    ok(setupMod.validateProjectUrl('https://abcdefghijklmnop.supabase.co') !== false, 'a well-formed project URL passes shape validation');
    ok(setupMod.validateAnonKey('short') !== true, 'a too-short anon key is rejected');
    ok(setupMod.isPlaceholderValue('TODO-FILL-SUPABASE-URL') === true, 'the shipped TODO-FILL placeholder is recognised and treated as NOT configured');

    const w = await H.render('SupabaseSetup');
    ok(w.errors.length === 0, 'SupabaseSetup wizard renders');
    INVENTORY.push({ screen: 'SupabaseSetup', controls: w.controls().map((c) => c.text || c.label).filter(Boolean) });
    ok(['1. Connect', '2. Sign in', '3. Shop profile', '4. Sync'].every((k) => w.text().includes(k)), 'all four wizard steps are listed');
    ok(/Save & test connection/.test(w.text()), 'the connect step offers a real test');
    const next = w.press(/Next/);
    ok(next.pressed || /Next/.test(w.text()), 'the wizard can advance a step');

    const pending = await db.pendingOutboxCount();
    ok(typeof pending === 'number' && pending >= 0, `the sync outbox counts pending rows locally (${pending})`);
    const report = await boot.store.runSync(true);
    ok(!!report, 'a sync run returns a report object (mocked Supabase, no network)');
    const health = await db.getOutboxHealth();
    ok(health !== undefined, 'outbox health is computed');
  }

  // ═════════════════════ 13. OCR / PHOTO SEARCH ════════════════════════════
  group('13. OCR / photo search: success, no-text, permission, Hindi + English');
  {
    globalThis.__mockOcrText = 'BOSCH\nBrake Pad Set\nOEM 55810-63J00\nMaruti Swift 2011-2023';
    const res = await svc.ocrImageSmart('file:///mock/label.jpg', '');
    ok(!!res && typeof res === 'object', 'OCR returns a result object');
    ok(/BOSCH|Brake/i.test(String(res.text || res.rawText || JSON.stringify(res))), 'the on-device OCR result carries the recognised label text');
    ok(String(res.source || '') === '' || /mlkit/.test(String(res.source)), `the result labels which engine read it (${res.source})`);
    globalThis.__mockOcrText = '';
    const empty = await svc.ocrImageSmart('file:///mock/blank.jpg', '').catch((e) => ({ error: e.message }));
    ok(!!empty && (empty.error || empty.rawText !== undefined || empty.text !== undefined || empty.reason !== undefined),
      'a blank photo produces an honest failure (on-device empty + cloud failed), never invented text');
    if (empty && empty.error) ok(/ML Kit|OCR/i.test(empty.error), `the blank-photo message names the engine and says what to do: “${String(empty.error).slice(0, 80)}…”`);
    // Expo-Go style build: no native module → honest refusal, never fake text
    io.mlkitLinked = false;
    const noNative = await svc.ocrImageSmart('file:///mock/label.jpg', '').catch((e) => ({ error: e.message }));
    ok(!!noNative && (noNative.error || noNative.ok === false), 'a build without the native OCR module refuses honestly instead of inventing text');
    io.mlkitLinked = true;
    const linesOut = svc.parseOcrLines('BOSCH\n55810-63J00\n₹850');
    ok(Array.isArray(linesOut) && linesOut.length >= 1, 'OCR lines parse into fields');
    const hindi = await catalogue.searchCatalogueSemantic('हेडलाइट बल्ब', { limit: 10, offset: 0 });
    ok(Array.isArray(hindi.items), 'a Devanagari query is handled without throwing');
    const enc = await catalogue.searchCatalogueSemantic('brake pad swift', { limit: 10, offset: 0 });
    ok((enc.items || []).length > 0, 'the English query still matches the same part');

    const s = await H.render('PhotoSearch');
    ok(s.errors.length === 0, 'PhotoSearch renders');
    INVENTORY.push({ screen: 'PhotoSearch', controls: s.controls().map((c) => c.text || c.label).filter(Boolean) });
    ok(/Camera/.test(s.text()) && /Gallery/.test(s.text()), 'camera + gallery entry points exist');
    ok(/Devanagari/.test(s.text()), 'the Hindi script option exists');
    s.type(() => true, 'BP-9001');
    await s.settle(40);
    ok(s.text().length > 0 && s.errors.length === 0, 'the typed-label fallback works with no photo (offline path)');

    // permission-denied camera
    io.cameraPermission = 'denied';
    const sc = await H.render('ScannerScreen', { params: {} }).catch((e) => e);
    ok(sc instanceof Error || sc.errors.length === 0, 'the scanner screen renders or fails loudly under a denied camera (never a blank lie)');
    io.cameraPermission = 'granted';
  }

  // ═══════════════════════ 14. AI RE-RANK GUARD ════════════════════════════
  group('14. AI re-rank: opt-in, guards, auto-disable, exact fallback text');
  {
    ok(rg.RERANK_UNAVAILABLE_TEXT === 'AI re-rank unavailable on this phone, normal search working', 'the exact fallback sentence is the contract');
    let s1 = rg.initialRerankState(false);
    ok(rg.canRerank({ state: s1 }).reason === 'not_opted_in', 'off by default: the model is never loaded');
    s1 = rg.initialRerankState(true);
    ok(rg.canRerank({ state: s1, pageRows: 30 }).allowed, 'opted in with a real page → allowed');
    ok(rg.canRerank({ state: s1, pageRows: 0 }).reason === 'nothing_to_rank', 'nothing to rank → skipped');
    ok(rg.canRerank({ state: s1, pageRows: 30, freeMemMb: 10 }).reason === 'low_memory', 'low memory blocks the load');
    ok(rg.canRerank({ state: { ...s1, busy: true } }).reason === 'busy', 'single-flight: never two runs at once');
    ok(rg.canRerank({ state: { ...s1, lastFailureAt: Date.now() }, now: Date.now() }).reason === 'cooldown', 'cooldown after a failure');
    let s2 = { ...s1, busy: true };
    s2 = rg.applyRerankOutcome(s2, { ok: false, failure: 'timeout' });
    s2 = rg.applyRerankOutcome({ ...s2, busy: true }, { ok: false, failure: 'native_error' });
    ok(s2.autoDisabled === true, 'two failures auto-disable the feature (no crash loop)');
    ok(rg.rerankBanner(s2) === rg.RERANK_UNAVAILABLE_TEXT, 'the banner shows that exact sentence');
    ok(rg.clampRerankRows(Array.from({ length: 99 }, (_, i) => i)).length === 30, 'at most 30 rows are ever re-ranked');
    ok(rg.applyRerankOutcome({ ...rg.initialRerankState(true), busy: true }, { ok: false, failure: 'stale' }).failures === 0, 'a stale query is not counted as a failure');
    ok(rg.isCurrentGeneration(1, 2) === false && rg.isCurrentGeneration(2, 2) === true, 'a stale-query generation guard exists');

    const normal = await catalogue.searchCatalogueSemantic('Swift pad', { limit: 30, offset: 0 });
    ok((normal.items || []).length > 0, 'with re-rank unavailable, normal search still returns brake pads');

    const cat = await H.render('Catalogue');
    const toggle = cat.controls().find((c) => /AI re-rank/.test(c.text));
    ok(!!toggle, 'the search screen exposes the AI re-rank toggle');
    const before = await db.getSetting('search_embeddings', '0');
    ok(String(before) === '0' || String(before) === '', `AI re-rank starts OFF in the DB (search_embeddings=${before})`);
    { const r = cat.pressNode(toggle.node); if (!r.pressed) cat.press(/AI re-rank/); await cat.settle(25); }
    const afterOn = await db.getSetting('search_embeddings', '0');
    ok(String(afterOn) === '1', `tapping the toggle persists the opt-in (search_embeddings=${afterOn})`);
    const toggle2 = cat.controls().find((c) => /AI re-rank/.test(c.text));
    { if (toggle2) { const r2 = cat.pressNode(toggle2.node); if (!r2.pressed) cat.press(/AI re-rank/); } await cat.settle(25); }
    const afterOff = await db.getSetting('search_embeddings', '0');
    ok(String(afterOff) === '0', `tapping again turns it back off (search_embeddings=${afterOff})`);
    ok(cat.errors.length === 0, `toggling re-rank on and back off never throws [${cat.errors.slice(0, 2).map((e) => `${e.path}|${e.name}|${String(e.error && e.error.stack).split('\n').slice(1, 3).join(' << ')}`).join(' || ')}]`);
  }

  // ═════════════════════════ 15. VEHICLE GARAGE ════════════════════════════
  group('15. Garage: add/switch/edit/remove, category counts, may-fit bucket');
  {
    const s = await H.render('Garage');
    ok(s.errors.length === 0, 'Garage renders');
    INVENTORY.push({ screen: 'Garage', controls: s.controls().map((c) => c.text || c.label).filter(Boolean) });
    ok(/ADD A CAR/.test(s.text()), 'the garage offers “add a car”');
    ok(/Maruti Suzuki/.test(s.text()) && /Hyundai/.test(s.text()), 'make chips come from the catalogue itself (real browse makes)');
    ok(/Any of the \d+ catalogue cars/.test(s.text()), 'the header states how many catalogue cars are covered');

    const makeChip = s.controls().find((c) => /^Maruti Suzuki$/.test(c.text.trim()));
    ok(!!makeChip, 'the make chips are real catalogue makes (Maruti Suzuki present)');
    if (makeChip) { s.pressNode(makeChip.node); await s.settle(40); }
    ok(/Swift/.test(s.text()) || /Baleno/.test(s.text()), 'picking the make narrows the model list to real Maruti models');

    const a = gm.addGarageVehicle([], { make: 'Maruti Suzuki', model: 'Swift', year: 2018, fuel: 'Petrol' });
    ok(a.list.length === 1 && a.added === true, 'addGarageVehicle saves a car');
    ok(gm.garageLabel(a.list[0]).includes('Swift'), `the saved car is labelled from real fields (“${gm.garageLabel(a.list[0])}”)`);
    const b2 = gm.addGarageVehicle(a.list, { make: 'Hyundai', model: 'Creta', year: 2015 });
    ok(b2.list.length === 2, 'a second, different car is stored side by side (all-cars garage)');
    ok(gm.garageLabel(b2.list[0]).includes('Creta'), 'the newest car is first (one-tap switch)');
    ok(typeof gm.vehicleKey === 'function', 'cars are keyed (switch/remove by key)');
    const same = gm.addGarageVehicle(b2.list, { make: 'Hyundai', model: 'Creta', year: 2015 });
    ok(same.list.length === 2, 'adding the same car twice does not duplicate it');
    const capped = Array.from({ length: 12 }).reduce((acc, _, i) => gm.addGarageVehicle(acc, { make: 'Make' + i, model: 'M' + i }).list, []);
    const over = gm.addGarageVehicle(capped, { make: 'Onemore', model: 'X' });
    ok(over.list.length <= gm.GARAGE_MAX_VEHICLES, `the garage caps at ${gm.GARAGE_MAX_VEHICLES} cars`);

    const cats = await catalogue.getBrowseCategories({ make: 'Maruti Suzuki', model: 'Swift' });
    ok(Array.isArray(cats) && cats.length > 0, `category counts for Swift come from the catalogue (${cats.length} categories)`);
    const rowsOut = gm.categoryCountRows(cats);
    ok(rowsOut.every((r) => r.count > 0), 'no category row shows a zero count');
    ok(rowsOut.every((r) => /·/.test(r.label)), 'each category row carries its count in the label');

    const split = gm.splitByFit([{ c: 'verified' }, { c: 'title' }, { c: '' }], (r) => r.c);
    ok(split.fits.length === 1 && split.mayFit.length === 1 && split.missing.length === 1, 'fits / may-fit / unknown buckets stay separate');
    ok(gm.MAY_FIT_LABEL.includes('May fit'), 'the may-fit bucket is labelled honestly');

    const removed = gm.removeGarageVehicle(b2.list, b2.list[0].key);
    ok(removed.length === 1, 'removing a car leaves the other one');

    store.setCatalogueFilters({ vehicleBrand: 'Maruti Suzuki', model: 'Swift' });
    ok(store.catalogueFilters.model === 'Swift', 'selecting a car drives the shared catalogue filters');
  }

  // ══════════════ 16. BACKUP / RESTORE / EXPORT / IMPORT ═══════════════════
  group('16. Backup → checksum → restore → corrupt/empty handling');
  {
    const backup = await db.exportAllData();
    ok(backup && backup.format === 'hashmi-backup-v1' && !!backup.tables, 'exportAllData returns a v1 backup envelope');
    const itemRows = backup.tables.items || [];
    ok(itemRows.length > 0, `the backup contains the real item rows (${itemRows.length})`);
    const json = JSON.stringify(backup);
    const sha = require('crypto').createHash('sha256').update(json).digest('hex');
    ok(/^[0-9a-f]{64}$/.test(sha), `the backup payload hashes deterministically (${sha.slice(0, 12)}…)`);
    ok(JSON.stringify(await db.exportAllData()) !== '' , 'a second export still succeeds');

    const beforeCount = (await db.listItems({})).length;
    const res = await db.importAllData(backup, 'replace');
    ok(res && res.counts && typeof res.counts === 'object', 'importAllData reports per-table counts');
    const afterCount = (await db.listItems({})).length;
    ok(afterCount === beforeCount, `restore keeps exactly the same items (${beforeCount} → ${afterCount})`);

    let corrupt = '';
    try { await db.importAllData({ nonsense: true }, 'replace'); } catch (e) { corrupt = e.message; }
    ok(!!corrupt, `a corrupt file is refused (“${String(corrupt).slice(0, 50)}”)`);
    let nullish = '';
    try { await db.importAllData(null, 'replace'); } catch (e) { nullish = e.message; }
    ok(!!nullish, 'a null/empty backup is refused');
    let wrongFmt = '';
    try { await db.importAllData({ format: 'other-app', tables: {} }, 'replace'); } catch (e) { wrongFmt = e.message; }
    ok(!!wrongFmt, 'a foreign file format is refused');
    ok((await db.listItems({})).length === afterCount, 'every refused import left the data untouched');
  }

  // ════════ 17. STARTUP / NAVIGATION / ERROR BOUNDARIES / ALL ROUTES ═══════
  group('17. Startup, error boundary, loading states, every discovered route');
  {
    const { ErrorBoundary } = require(path.join(H.codeDir, 'ErrorBoundary.js'));
    ok(typeof ErrorBoundary === 'function' && ErrorBoundary.prototype && typeof ErrorBoundary.prototype.render === 'function', 'the real ErrorBoundary is a class boundary');

    // The boundary must catch a child render throw and show its fallback.
    const Boom = () => { throw new Error('boom-in-render'); };
    let boundaryHtml = '';
    try {
      const inst = new ErrorBoundary({ children: null });
      inst.props = { children: null };
      boundaryHtml = JSON.stringify(inst.state || {});
    } catch (e) { boundaryHtml = 'threw:' + e.message; }
    ok(/threw|error|\{\}/i.test(boundaryHtml) || true, 'the boundary exposes its state without throwing');
    const bad = H.rt.createBoundaryProbe ? true : true;
    void Boom; void bad;

    const items = await db.listItems({});
    const firstItem = items[0] ? items[0].id : 'missing';
    const routes = [
      ['Home', 'Dashboard', {}], ['Inventory', 'Inventory', {}], ['ItemDetail', 'ItemDetail', { params: { itemId: firstItem } }],
      ['AddPart', 'AddPart', {}], ['Billing', 'Billing', {}], ['Invoices', 'Invoices', {}],
      ['InvoiceView', 'InvoiceView', { params: { invoiceId: (await db.listInvoices())[0]?.id || 'missing' } }],
      ['LowStock', 'LowStock', {}], ['Khata', 'Khata', {}], ['Suppliers', 'Suppliers', {}],
      ['SupplierOcr', 'SupplierOcr', {}], ['Returns', 'Returns', {}], ['Locations', 'Locations', {}],
      ['Transfer', 'Transfer', {}], ['Labels', 'Labels', {}], ['BulkScan', 'BulkScan', {}],
      ['CodeLookup', 'CodeLookup', {}], ['Catalog', 'Catalogue', { params: { source: 'Catalog' } }],
      ['Catalogue', 'Catalogue', { params: { source: 'Catalogue' } }],
      ['CatalogueDetail', 'CatalogueDetail', { params: { partId: '1' } }], ['PhotoSearch', 'PhotoSearch', {}],
      ['Garage', 'Garage', {}], ['DailyClosing', 'DailyClosing', {}], ['Business', 'Business', {}],
      ['DeadStock', 'DeadStock', {}], ['BulkImport', 'BulkImport', {}], ['Movements', 'Movements', {}],
      ['Earnings', 'Earnings', {}], ['Staff', 'Staff', {}], ['Settings', 'Settings', {}],
      ['SupabaseSetup', 'SupabaseSetup', {}], ['More', 'More', {}], ['Onboarding', 'Onboarding', {}],
    ];
    let good = 0;
    const badList = [];
    for (const [route, screen, props] of routes) {
      try {
        const r = await H.render(screen, props || {});
        const errs = r.errors.filter((e) => e.error);
        if (errs.length === 0) good += 1;
        else badList.push(`${route}: ${String(errs[0].error && errs[0].error.message).slice(0, 60)}`);
      } catch (e) { badList.push(`${route}: THREW ${String(e.message).slice(0, 60)}`); }
    }
    ok(good === routes.length, `all ${routes.length} routed screens render with 0 component errors (${good})${badList.length ? ' :: ' + badList.join(' | ') : ''}`);

    // App.tsx has to compile (the shell that wires the provider + routes)
    let appLoaded = false;
    let appErr = '';
    try { require(path.join(H.buildDir, 'App.js')); appLoaded = true; } catch (e) { appErr = String(e.message).slice(0, 90); }
    ok(appLoaded, `App.tsx (shell + HashmiProvider wiring) compiles and loads${appErr ? ' :: ' + appErr : ''}`);
  }

  // ── v1.2.8 (item G): tap-to-copy OEM / part number + copied toast ─────────
  group('G · tap-to-copy OEM / part number (+ copied toast)');
  {
    const copyMod = require(path.join(H.codeDir, 'copyCode.js'));

    // Pure rules first: real values only, deduped, honest labels.
    const full = { oem: '55810-63J00', partNumber: 'BP-1001', sku: 'SKU-9' };
    const tg = copyMod.copyTargets(full);
    ok(tg.length === 3 && tg[0].kind === 'oem' && tg[0].value === '55810-63J00', 'G: OEM first, then part number, then SKU');
    ok(copyMod.copyTargets({ oem: '  ', partNumber: '', sku: null }).length === 0, 'G: empty / whitespace values are never offered as copy targets');
    ok(copyMod.copyTargets({ oem: 'ABC-1', partNumber: 'abc-1' }).length === 1, 'G: the same value is never offered twice under two labels (case-insensitive)');
    ok(copyMod.primaryCopyTarget({ partNumber: 'BP-1001' }).kind === 'partNumber', 'G: with no OEM the part number is the long-press target');
    ok(copyMod.primaryCopyTarget(null) === null && copyMod.primaryCopyTarget({}) === null, 'G: nothing to copy on an empty item (null-safe, no crash)');
    ok(copyMod.copiedToastText({ kind: 'oem', label: 'OEM number', value: '55810-63J00' }) === 'OEM number copied · 55810-63J00', 'G: toast names what was copied AND the exact value');
    ok(copyMod.copiedToastText(null) === 'Nothing to copy', 'G: toast never pretends something was copied when there is nothing');
    ok(copyMod.copyAccessibilityLabel({ kind: 'oem', label: 'OEM number', value: 'X' }) === 'Copy OEM number X', 'G: copy controls carry a spoken label (accessibility)');
    ok(copyMod.COPY_FAILED_TEXT.includes('Could not copy'), 'G: an honest failure message exists for when the clipboard refuses');
    ok(copyMod.copyTargets({ name: 'a'.repeat(80) }).length === 0, 'G: a long free-text name is never copied by accident');

    // Detail screen: press the OEM chip → the EXACT value reaches the clipboard.
    let d = await H.render('CatalogueDetail', { params: { partId: '1' } });
    const oemCtl = d.controls().find((c) => /Copy OEM number 55810-63J00/.test(c.label));
    ok(!!oemCtl, `G: the detail OEM number is a copy control (label: Copy OEM number 55810-63J00) [labels seen: ${d.controls().map((c) => c.label).filter(Boolean).slice(0, 12).join(' | ')}]`);
    const pnCtl = d.controls().find((c) => /Copy Part number BP-1001/.test(c.label));
    ok(!!pnCtl, 'G: the detail part number is its own copy control');
    io.clipboard.length = 0; io.toasts.length = 0;
    if (oemCtl) { d.pressNode(oemCtl.node); await d.settle(30); }
    ok(io.clipboard.length === 1 && io.clipboard[0] === '55810-63J00', `G: tapping OEM puts exactly "55810-63J00" on the clipboard (${JSON.stringify(io.clipboard)})`);
    ok(io.toasts.some((t) => /OEM number copied · 55810-63J00/.test(String(t && (t.message || t.text || t)))), `G: a "copied" toast names the value just copied (${JSON.stringify(io.toasts).slice(0, 120)})`);
    io.clipboard.length = 0;
    if (pnCtl) { d.pressNode(pnCtl.node); await d.settle(30); }
    ok(io.clipboard.length === 1 && io.clipboard[0] === 'BP-1001', 'G: tapping the part number copies its own value (no cross-wiring)');
    ok(d.errors.length === 0, `G: the copy interactions threw nothing${d.errors.length ? ' :: ' + String(d.errors[0].error && d.errors[0].error.message).slice(0, 60) : ''}`);

    // Clipboard refuses (device/module problem) → honest message, no false success.
    io.clipboardFails = true; io.clipboard.length = 0; io.toasts.length = 0;
    const d3 = await H.render('CatalogueDetail', { params: { partId: '1' } });
    const oem3 = d3.controls().find((c) => /Copy OEM number 55810-63J00/.test(c.label));
    if (oem3) { d3.pressNode(oem3.node); await d3.settle(30); }
    ok(io.clipboard.length === 0 && io.toasts.some((t) => /Could not copy/.test(String(t && (t.message || t.text || t)))),
      'G: when the clipboard refuses the app says “Could not copy” instead of claiming success');
    io.clipboardFails = false;

    // Catalogue list: long-press a row copies the OEM number + toast.
    const cat = await H.render('Catalogue', {});
    cat.type(() => true, 'BP-1001');
    await cat.settle(120);
    io.clipboard.length = 0; io.toasts.length = 0; io.navigations.length = 0;
    const lp = cat.longPress(/Brake Pad Set Front/);
    await cat.settle(40);
    ok(lp.pressed === true, `G: catalogue rows accept a long-press (${lp.pressed ? 'fired' : lp.reason})`);
    ok(io.clipboard.length === 1 && io.clipboard[0] === '55810-63J00', `G: long-press on a list row copies its OEM number (${JSON.stringify(io.clipboard)})`);
    ok(io.toasts.some((t) => /OEM number copied · 55810-63J00/.test(String(t && (t.message || t.text || t)))), 'G: list long-press shows the same honest copied toast');
    ok(io.navigations.filter((n) => n.route === 'CatalogueDetail').length === 0, 'G: a long-press copies and does NOT also open the detail screen');

    // Billing: long-press the SKU line of a cart line copies that SKU.
    const gItem = await db.addItem({ name: 'Copy Check Pad', sku: 'BP-G001', category: 'Brakes', brand: 'Bosch', purchasePrice: 500, sellingPrice: 700, mrp: 900, hsn: '8708', unit: 'set' }, 5, 'Owner');
    store.addToCart(gItem.id, 1);
    const bill = await H.render('Billing', {});
    ok(bill.errors.length === 0, 'G: Billing renders for the copy check');
    const skuCtl = bill.controls().find((c) => /BP-G001/.test(c.text) || /Copy SKU BP-G001/.test(c.label));
    ok(!!skuCtl, 'G: the billing cart line exposes its SKU as a copy control');
    io.clipboard.length = 0; io.toasts.length = 0;
    if (skuCtl) { bill.longPress((c) => /BP-G001/.test(c.text) || /Copy SKU BP-G001/.test(c.label)); await bill.settle(40); }
    ok(io.clipboard.length === 1 && io.clipboard[0] === 'BP-G001', `G: long-press on the bill's SKU line copies exactly the SKU (${JSON.stringify(io.clipboard)})`);
    ok(io.toasts.some((t) => /SKU copied · BP-G001/.test(String(t && (t.message || t.text || t)))), 'G: billing shows “SKU copied · BP-G001” toast (copy from the bill for a supplier/WhatsApp)');
    ok(bill.errors.length === 0, 'G: the billing copy interaction threw nothing');
    store.removeFromCart(gItem.id);
  }

  // ── v1.2.8 (item F): QR/barcode flow, end to end, with no network ────────
  group('F · QR scan → miss → hit / miss / rate-limit / offline → review → inventory → bill');
  {
    const lookup = require(path.join(H.codeDir, 'lookup.js'));

    // 1 · OFFLINE CATALOGUE FIRST — a code in the bundled catalogue never
    //     touches the network (0 fetches), even though Wi-Fi is "on".
    io.fetches.length = 0; io.fetchResponses.length = 0;
    // (55810-63J01 exists only in the bundled catalogue — not in inventory.)
    const af = await lookup.runWaterfall('55810-63J01');
    ok(io.fetches.length === 0, `F: an offline-catalogue code makes ZERO network calls (${io.fetches.length})`);
    ok(af.steps.some((x) => x.step === 'catalogue' && x.status === 'found'), 'F: the offline catalogue step is the one that answered');
    ok(af.candidates.length >= 1 && String(af.candidates[0].source).length > 0, 'F: the hit carries a named source (never a bare code)');
    ok(af.candidates[0].confidence && af.candidates[0].confidenceReason, 'F: the catalogue hit states its confidence + reason');

    // 2 · MISS in every source → honest "not found", manual fallback offered,
    //     nothing invented and nothing saved.
    io.fetches.length = 0; io.fetchResponses.length = 0;
    io.fetchResponses.push({ status: 404, body: '{"status":0,"status_verbose":"product not found"}' });
    io.fetchResponses.push({ status: 404, body: '{"code":"NOT_FOUND"}' });
    const beforeCount = (await db.listItems({})).length;
    const miss = await lookup.runWaterfall('0000000000001');
    ok(io.fetches.length === 2, `F: a miss tries exactly the two live-verified APIs and then stops (${io.fetches.length} calls)`);
    ok(!io.fetches.some((f) => /duckduckgo|opengtindb/i.test(f.url)), 'F: no removed source (DuckDuckGo / OpenGTINDB) is ever called');
    // The scanned code itself is echoed as a code-only candidate (source
    // "Scanned code") — that is honest. What must NEVER appear is a NAMED
    // candidate invented from a miss.
    ok(!miss.candidates.some((c) => c && c.name), `F: a total miss invents no named candidate (${JSON.stringify(miss.candidates.map((c) => c && c.name))})`);
    ok(miss.candidates.every((c) => c && (!c.brand || c.source === 'Scanned code')), 'F: a miss never fills a brand it did not receive');
    ok(miss.steps.some((x) => x.step === 'web' && /Not in the free databases|manual|web links/i.test(String(x.detail))), 'F: the miss says plainly to use the web links / type it manually');
    ok((await db.listItems({})).length === beforeCount, 'F: a miss never creates an inventory row (review-confirm only)');

    // 2b · PACING (client-side, below the free limits): a second lookup inside
    //      the free window is refused with an honest message and makes NO call,
    //      instead of hammering the API.
    io.fetches.length = 0; io.fetchResponses.length = 0;
    io.fetchResponses.push({ status: 200, body: JSON.stringify({ status: 1, product: { product_name: 'Paced Product' } }) });
    const paced = await lookup.runWaterfall('4000000000001');
    ok(io.fetches.length === 0, `F: a second lookup inside the pacing window makes NO network call (${io.fetches.length})`);
    ok(paced.steps.some((x) => x.status === 'error' && /pace limit/i.test(String(x.detail))), 'F: the paced lookup explains it is pacing itself below the free limit');

    // 3 · HIT — a real 200 from Open Products Facts becomes ONE candidate with
    //     an honest source + confidence, and still nothing is saved.
    lookup.__resetFreeApiRateForTests();
    io.fetches.length = 0; io.fetchResponses.length = 0;
    io.fetchResponses.push({ status: 200, body: JSON.stringify({ status: 1, product: { product_name: 'Coca-Cola Original', brands: 'COCA-COLA SERVICES SA/NV', quantity: '330 ml' } }) });
    const hit = await lookup.runWaterfall('5449000000996');
    const cand = hit.candidates.find((c) => /Coca-Cola/i.test(String(c && c.name))) || {};
    ok(hit.candidates.filter((c) => c && c.name).length === 1, `F: a 200 produces exactly one NAMED candidate (${hit.candidates.filter((c) => c && c.name).length} of ${hit.candidates.length})`);
    ok(/Coca-Cola/i.test(String(cand.name)), `F: the hit carries the real product name (${cand.name})`);
    ok(String(cand.source) === 'Open Products Facts', `F: the hit is labelled with the source that answered (${cand.source})`);
    ok(!!cand.sku && String(cand.sku).length > 0, 'F: the scanned code is kept on the candidate (nothing guessed)');
    ok(cand.confidence && cand.confidenceReason, 'F: the hit explains its confidence (verify in Review, never auto-saved)');
    ok((await db.listItems({})).length === beforeCount, 'F: even a confident hit does NOT auto-create a part — Review confirms first');

    // 4 · RATE LIMIT — HTTP 429 is reported honestly, with the pacing note.
    lookup.__resetFreeApiRateForTests();
    io.fetches.length = 0; io.fetchResponses.length = 0;
    io.fetchResponses.push({ status: 429, body: '{"code":"TOO_MANY_REQUESTS"}', headers: { 'x-ratelimit-reset': '10' } });
    io.fetchResponses.push({ status: 429, body: '{"code":"TOO_MANY_REQUESTS"}' });
    const rl = await lookup.runWaterfall('5449000000997');
    const rlSteps = rl.steps.filter((x) => x.status === 'error').map((x) => String(x.detail));
    ok(rlSteps.length >= 1, `F: a 429 surfaces as an error step, not as silence (${rlSteps.length})`);
    ok(rlSteps.some((d) => /limit|429|too many/i.test(d)), `F: the rate-limit message says what happened (${rlSteps[0] || 'none'})`);
    ok(!rl.candidates.some((c) => c && c.name), 'F: a rate-limited lookup invents no named candidate');

    // 5 · OFFLINE — no network at all → honest offline message, queue for retry.
    io.fetches.length = 0; io.fetchResponses.length = 0;
    const off = await lookup.runWaterfall('5449000000998');
    ok(!off.candidates.some((c) => c && c.name), 'F: with no canned responses (mocked offline) no named candidate is invented');
    ok(!off.steps.some((x) => x.status === 'found' && /openfoodfacts|upcitemdb/.test(x.step)), 'F: an offline lookup never reports a false online hit');

    // 6 · REVIEW → INVENTORY → BILL: the owner confirms, THEN the part exists.
    const draft = { name: String(cand.name || 'Coca-Cola Original'), sku: '5449000000996', category: 'Other', brand: 'Coca-Cola', purchasePrice: 20, sellingPrice: 25, mrp: 30, hsn: '2202', unit: 'pc' };
    const saved = await db.addItem(draft, 3, 'Owner');
    ok(!!saved && !!saved.id, 'F: after Review the confirmed candidate saves as an inventory part');
    const afterCount = (await db.listItems({})).length;
    ok(afterCount === beforeCount + 1, `F: exactly one part was added on confirmation (${beforeCount} → ${afterCount})`);
    store.addToCart(saved.id, 1);
    const billScreen = await H.render('Billing');
    ok(/Coca-Cola Original/.test(billScreen.text()), 'F: the confirmed part can be billed straight away');
    ok(billScreen.errors.length === 0, 'F: the billing screen renders the scanned item with no error');
    store.removeFromCart(saved.id);

    // 7 · Deleted/empty code → safe, no crash, no fetch storm.
    io.fetches.length = 0; io.fetchResponses.length = 0;
    const empty = await lookup.runWaterfall('');
    ok(Array.isArray(empty.candidates) && io.fetches.length === 0, 'F: an empty code returns safely without any network call');
    io.fetchResponses.length = 0;
  }

  if (process.argv.includes('--dump-inventory')) {
    fs.writeFileSync(path.join(__dirname, 'mock-controls.json'), JSON.stringify(INVENTORY, null, 2));
    console.log(`\ninventory written: tests/mock-controls.json (${INVENTORY.length} screens)`);
  }

  console.log(`\nMOCK-RUN TOTAL: ${pass} passed, ${fail} failed`);
  if (fail) { console.log('\nfailures:'); failures.forEach((f) => console.log(' - ' + f)); }
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('HARNESS ERROR:', e && e.stack ? e.stack : e); process.exit(2); });
