#!/usr/bin/env node
// ── EVERY BUTTON, ON EVERY SCREEN (v1.2.7 A–Z audit) ────────────────────────
// Renders each screen, enumerates every interactive control, then presses them
// ONE BY ONE (fresh state per press) and records what came back: a navigation,
// a toast, an external intent (WhatsApp/SMS/UPI/print/share), a DB write, or a
// thrown error. Nothing here is claimed to be device-verified — it proves the
// press path runs in the headless mock without crashing and does what the code
// says it does.
//
// Writes tests/mock-controls.json (the checklist artefact) and prints a summary.
//
// Run: node tests/mock-buttons.cjs

'use strict';

const fs = require('fs');
const path = require('path');
const H = require('./mock/harness.cjs');

const SCREENS = [
  ['Dashboard', {}], ['Inventory', {}], ['ItemDetail', null], ['AddPart', {}], ['Billing', {}],
  ['Invoices', {}], ['InvoiceView', null], ['LowStock', {}], ['Khata', {}], ['Suppliers', {}],
  ['SupplierOcr', {}], ['Returns', {}], ['Locations', {}], ['Transfer', {}], ['Labels', {}],
  ['BulkScan', {}], ['CodeLookup', {}], ['Catalogue', { params: { source: 'Catalogue' } }],
  ['CatalogueDetail', { params: { partId: '1' } }], ['PhotoSearch', {}], ['Garage', {}],
  ['DailyClosing', {}], ['Business', {}], ['DeadStock', {}], ['BulkImport', {}], ['Movements', {}],
  ['Earnings', {}], ['Staff', {}], ['Settings', {}], ['SupabaseSetup', {}], ['More', {}],
  ['Onboarding', {}],
  // Not routes, but real UI surfaces the user can press: the camera scanner
  // (mounted by App when store.scanner is set) and the four catalogue browse
  // panels used inside the Search screen.
  ['ScannerScreen', { scanner: { title: 'Stock IN', mode: 'single', defaultDirection: 'IN' } }],
  ['CatalogueBrowsePanel:VehicleBrowser', { props: { selection: {}, onSelect() {}, onClear() {}, onOpenCategory() {} } }],
  ['CatalogueBrowsePanel:QuickChipsRow', { props: { vehicle: {}, onPick() {}, topModels: [{ value: 'Swift', count: 5 }], topTypes: [{ value: 'Brake', count: 2 }] } }],
  ['CatalogueBrowsePanel:SavedPartsPanel', { props: { favourites: [{ id: '1', name: 'Brake Pad Set Front' }], recentlyViewed: [{ id: '2', name: 'Air Filter' }], onOpen() {}, onClearFavourites() {}, onClearViewed() {} } }],
  ['CatalogueBrowsePanel:BrowseEntryRow', { props: { favourites: 0, onVehicle() {}, onSaved() {}, onPopular() {}, activeTab: '' } }],
  ['SmartOcr:SmartOcrScriptChips', { props: { script: 'Auto', onChange() {} } }],
  ['SmartOcr:SmartOcrCaptureButtons', { props: { onCapture() {}, disabled: false } }],
];

(async () => {
  const boot = await H.boot();
  const { db, catalogue } = boot.mods;
  const io = boot.io;

  // catalogue fixture (same rows as the shipped DB suite)
  const Database = require(path.join(H.root, 'node_modules', 'better-sqlite3'));
  const catPath = path.join(H.buildDir, 'buttons-catalogue.db');
  try { fs.unlinkSync(catPath); } catch { /* fresh */ }
  require('./mock/catalogue-fixture.cjs').build(catPath);
  const shim = require(path.join(H.buildDir, 'node_modules', 'expo-sqlite', 'index.js'));
  catalogue.__resetCatalogueForTests();
  catalogue.__setCatalogueDbForTests(shim.__wrap(new Database(catPath, { readonly: true })));

  // A realistic shop so screens have data (real DB writes, real ledger).
  const pad = await db.addItem({ name: 'Brake Pad Set Front', sku: 'BP-1001', brand: 'Bosch', category: 'Brakes', oem: '55810-63J00', purchasePrice: 600, sellingPrice: 850, mrp: 1100, rack: 'R2', unit: 'set' }, 6, 'Owner');
  const oil = await db.addItem({ name: 'Engine Oil 5W-30', sku: 'OIL-1', brand: 'Castrol', category: 'Oils', purchasePrice: 350, sellingPrice: 480, mrp: 560, unit: 'litre' }, 2, 'Owner');
  const cust = await db.createCustomer({ name: 'Ramesh Patil', phone: '9876500001', type: 'Retail' }, 'Owner');
  await db.addKhataEntry(cust.id, 500, 'pads on credit', 'Owner');
  const sup = await db.createSupplier({ name: 'Pune Parts Depot', phone: '9876511111' }, 'Owner');
  await db.createPO(sup.id, sup.name, [{ itemId: pad.id, name: 'Brake Pad Set Front', qty: 5, purchasePrice: 600 }], 'weekly', 'Owner');
  const inv = await db.createInvoice({
    customerId: '', customerName: 'Walk-in Customer', customerPhone: '',
    lines: [{ itemId: pad.id, qty: 1, price: 850 }], discount: 0, paidAmount: 850, paymentMode: 'Cash', user: 'Owner',
  });
  await db.createStaff('Suresh', '1234');
  await db.createLocation('Rack', 'Rack A1', 'Warehouse');

  const out = [];
  let pressed = 0;
  let withEffect = 0;
  const pressErrors = [];

  for (const [screen, spec] of SCREENS) {
    let params = (spec && spec.params) || {};
    if (screen === 'ItemDetail') params = { itemId: pad.id };
    if (screen === 'InvoiceView') params = { invoiceId: inv.id };
    if (spec && spec.scanner) boot.store.openScanner(spec.scanner);
    // Panels take plain props instead of route params.
    const panelProps = (spec && spec.props) ? spec.props : {};
    const first = await H.render(screen, { params, ...panelProps });
    const controls = first.controls();
    const rows = [];
    for (let i = 0; i < controls.length; i++) {
      const c = controls[i];
      const label = `${c.text || ''}`.slice(0, 90) || c.label || c.testID || `control#${i}`;
      // fresh instance per press so one press cannot mask the next
      const inst = await H.render(screen, { params, ...panelProps });
      const list = inst.controls();
      if (!list[i]) { rows.push({ label, result: 'control disappeared on re-render' }); continue; }
      io.navigations.length = 0; io.toasts.length = 0; io.links.length = 0;
      io.prints.length = 0; io.shares.length = 0; io.alerts.length = 0;
      const r = inst.pressNode(list[i].node);
      await inst.settle(12);
      pressed += 1;
      // If that press opened a sheet/modal, press the controls INSIDE it too:
      // modal-only buttons are real buttons and must be covered, not skipped.
      let nested = 0;
      const seenLabels = new Set(list.map((c) => `${c.text}|${c.label}`));
      for (let depth = 0; depth < 4; depth++) {
        // A press can open a sheet or an inline panel (ModalSheet is a plain
        // View overlay, not RN Modal), so look for controls that did NOT exist
        // before the press and press those — they are the sheet's buttons.
        const fresh = inst.controls().filter((c) => !seenLabels.has(`${c.text}|${c.label}`));
        if (!fresh.length) break;
        const target = fresh[0];
        seenLabels.add(`${target.text}|${target.label}`);
        inst.pressNode(target.node);
        await inst.settle(10);
        pressed += 1;
        nested += 1;
      }
      const effects = [];
      if (io.navigations.length) effects.push(`nav:${io.navigations.map((n) => n.route).join('>')}`);
      if (io.toasts.length) effects.push(`toast:${io.toasts.join('|').slice(0, 60)}`);
      if (io.links.length) effects.push(`link:${io.links[0].slice(0, 46)}`);
      if (io.prints.length) effects.push(`print:${io.prints[0].kind}`);
      if (io.shares.length) effects.push('share');
      if (io.alerts.length) effects.push(`alert:${String(io.alerts[0]).slice(0, 40)}`);
      if (inst.errors.length) effects.push(`ERROR:${String(inst.errors[0].error && inst.errors[0].error.message).slice(0, 70)}`);
      if (effects.length) withEffect += 1;
      if (inst.errors.length) pressErrors.push({ screen, label, error: String(inst.errors[0].error && inst.errors[0].error.message).slice(0, 120) });
      rows.push({ label, touched: r.pressed, nested, effects });
    }
    out.push({ screen, controlCount: controls.length, controls: rows });
    console.log(`${screen.split(':')[1] || screen}`.padEnd(28) + ` controls=${String(controls.length).padStart(3)} pressed, errors=${rows.filter((r) => (r.effects || []).some((e) => e.startsWith('ERROR'))).length}`);
  }

  fs.writeFileSync(path.join(__dirname, 'mock-controls.json'), JSON.stringify(out, null, 2));
  console.log(`\nscreens=${out.length} controls=${pressed} withEffect=${withEffect} errors=${pressErrors.length}`);
  if (pressErrors.length) {
    console.log('press errors:');
    pressErrors.slice(0, 20).forEach((e) => console.log(` - ${e.screen} :: ${e.label} :: ${e.error}`));
  }
  console.log(`inventory written: tests/mock-controls.json`);
  process.exit(pressErrors.length ? 1 : 0);
})().catch((e) => { console.error('BUTTONS ERROR:', e && e.stack ? e.stack : e); process.exit(2); });
