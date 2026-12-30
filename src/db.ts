// ── Hashmi local database (expo-sqlite) ───────────────────────────────────────
// SQLite on the phone is the SOURCE OF TRUTH. The app is fully working offline.
//
// Quantity rule (sync contract): items.qty is a cache of SUM(stock_ledger.delta).
// Quantity NEVER changes except by inserting a ledger row in the same
// transaction. Sync therefore never overwrites qty from the server — it pulls
// ledger rows and recomputes. See sync.ts.
//
// Every mutation writes an outbox row in the same transaction; sync.ts pushes
// those rows to Supabase when online. No outbox row = nothing to fake-sync.

import * as SQLite from 'expo-sqlite';
import {
  CartLine,
  Customer,
  DailyClosing,
  Invoice,
  InvoiceLine,
  Item,
  InvoiceStatus,
  KhataEntry,
  LedgerEntry,
  LedgerReason,
  LocationNode,
  POStatus,
  POLine,
  PurchaseOrder,
  ReturnRecord,
  ShopSettings,
  StaffMember,
  StockTransfer,
  Supplier,
  SupplierInvoice,
  SupplierPayment,
  fitmentList,
  locationPath,
  stockLevel,
} from './types';
import { DEFAULT_BRANDS, DEFAULT_CATEGORIES, LOCAL_SHOP_ID } from './constants';
import { dayStart, discountShares, hashPin, rangeFor, round2, todayKey, toKey, uid } from './format';
import { analysePartTypeMatch, parseCatalogueQuery, textMatchesVehicleModel, tokenizeText } from './semantic';

import { buildSeedCatalog, SEED_CATALOG_FLAG } from './seedcatalog';
export { hashPin };

export type Row = Record<string, any>;

let db: SQLite.SQLiteDatabase | null = null;

async function open(): Promise<SQLite.SQLiteDatabase> {
  if (!db) db = await SQLite.openDatabaseAsync('hashmi.db');
  return db;
}

export async function all<T = Row>(sql: string, params: any[] = []): Promise<T[]> {
  const d = await open();
  return d.getAllAsync<T>(sql, params as any);
}
export async function first<T = Row>(sql: string, params: any[] = []): Promise<T | null> {
  const d = await open();
  return d.getFirstAsync<T>(sql, params as any);
}
export async function run(sql: string, params: any[] = []): Promise<void> {
  const d = await open();
  await d.runAsync(sql, params as any);
}

export async function withTx<T>(fn: () => Promise<T>): Promise<T> {
  const d = await open();
  await d.execAsync('BEGIN IMMEDIATE;');
  try {
    const out = await fn();
    await d.execAsync('COMMIT;');
    return out;
  } catch (e) {
    try { await d.execAsync('ROLLBACK;'); } catch { /* already rolled back */ }
    throw e;
  }
}

// ── Row mappers (snake_case columns ↔ camelCase TS) ────────────────────────────
const itemFrom = (r: Row): Item => ({
  id: r.id, name: r.name || '', sku: r.sku || '', oem: r.oem || '', barcode: r.barcode || '',
  brand: r.brand || '', category: r.category || '', carFitment: r.car_fitment || '',
  purchasePrice: +r.purchase_price || 0, sellingPrice: +r.selling_price || 0,
  gstRate: r.gst_rate == null ? 0 : +r.gst_rate, hsn: r.hsn || '',
  warrantyMonths: +r.warranty_months || 0,
  subCategory: r.sub_category || '', unit: r.unit || 'pcs', mrp: +r.mrp || 0,
  make: r.make || '', model: r.model || '', year: r.year || '', variantEngine: r.variant_engine || '',
  warehouse: r.warehouse || '', rack: r.rack || '',
  shelf: r.shelf || '', bin: r.bin || '', qty: +r.qty || 0,
  minStockLevel: +r.min_stock_level || 5, photoUri: r.photo_uri || '',
  supplierId: r.supplier_id || '', notes: r.notes || '', shopId: r.shop_id || LOCAL_SHOP_ID,
  createdAt: +r.created_at || 0, updatedAt: +r.updated_at || 0, deletedAt: +r.deleted_at || 0,
});
const customerFrom = (r: Row): Customer => ({
  id: r.id, name: r.name || '', phone: r.phone || '', address: r.address || '',
  type: r.type || 'Retail', gstin: r.gstin || '', openingDue: +r.opening_due || 0,
  dueBalance: +r.due_balance || 0, shopId: r.shop_id || LOCAL_SHOP_ID,
  createdAt: +r.created_at || 0, updatedAt: +r.updated_at || 0, deletedAt: +r.deleted_at || 0,
});
const invoiceFrom = (r: Row): Invoice => ({
  id: r.id, invoiceNo: r.invoice_no || '', customerId: r.customer_id || '',
  customerName: r.customer_name || '', customerPhone: r.customer_phone || '', customerGstin: r.customer_gstin || '',
  subtotal: +r.subtotal || 0, discount: +r.discount || 0, taxable: +r.taxable || 0,
  cgst: +r.cgst || 0, sgst: +r.sgst || 0, igst: +r.igst || 0, gstTotal: +r.gst_total || 0,
  total: +r.total || 0, paidAmount: +r.paid_amount || 0, paidAtSale: +r.paid_at_sale || 0,
  paymentMode: r.payment_mode || '', status: (r.status || 'Pending') as Invoice['status'],
  intraState: +r.intra_state || 0, photoUri: r.photo_uri || '', notes: r.notes || '',
  createdBy: r.created_by || '', shopId: r.shop_id || LOCAL_SHOP_ID,
  createdAt: +r.created_at || 0, updatedAt: +r.updated_at || 0,
});
const lineFrom = (r: Row): InvoiceLine => ({
  id: r.id, invoiceId: r.invoice_id || '', itemId: r.item_id || '', name: r.name || '',
  sku: r.sku || '', qty: +r.qty || 0, price: +r.price || 0, purchasePrice: +r.purchase_price || 0,
  gstRate: +r.gst_rate || 0, discountShare: +r.discount_share || 0, taxable: +r.taxable || 0,
  cgst: +r.cgst || 0, sgst: +r.sgst || 0, igst: +r.igst || 0, amount: +r.amount || 0,
  shopId: r.shop_id || LOCAL_SHOP_ID, createdAt: +r.created_at || 0,
});
const supplierFrom = (r: Row): Supplier => ({
  id: r.id, name: r.name || '', phone: r.phone || '', email: r.email || '',
  address: r.address || '', gstin: r.gstin || '', shopId: r.shop_id || LOCAL_SHOP_ID,
  createdAt: +r.created_at || 0, updatedAt: +r.updated_at || 0, deletedAt: +r.deleted_at || 0,
});
const poFrom = (r: Row): PurchaseOrder => ({
  id: r.id, poNo: r.po_no || '', supplierId: r.supplier_id || '', supplierName: r.supplier_name || '',
  status: (r.status || 'Open') as PurchaseOrder['status'], total: +r.total || 0,
  notes: r.notes || '', shopId: r.shop_id || LOCAL_SHOP_ID,
  createdAt: +r.created_at || 0, updatedAt: +r.updated_at || 0,
});
const poLineFrom = (r: Row): POLine => ({
  id: r.id, poId: r.po_id || '', itemId: r.item_id || '', name: r.name || '', sku: r.sku || '',
  qtyOrdered: +r.qty_ordered || 0, qtyReceived: +r.qty_received || 0,
  purchasePrice: +r.purchase_price || 0, sellingPrice: +r.selling_price || 0,
  gstRate: +r.gst_rate == null ? 0 : +r.gst_rate, shopId: r.shop_id || LOCAL_SHOP_ID,
  createdAt: +r.created_at || 0, updatedAt: +r.updated_at || 0,
});
const ledgerFrom = (r: Row): LedgerEntry => ({
  id: r.id, itemId: r.item_id || '', delta: +r.delta || 0, qtyAfter: +r.qty_after || 0,
  reason: r.reason as LedgerReason, refType: r.ref_type || '', refId: r.ref_id || '',
  note: r.note || '', createdBy: r.created_by || '',
  shopId: r.shop_id || LOCAL_SHOP_ID, createdAt: +r.created_at || 0,
});
const khataFrom = (r: Row): KhataEntry => ({
  id: r.id, customerId: r.customer_id || '', invoiceId: r.invoice_id || '',
  type: r.type || '', amount: +r.amount || 0, mode: r.mode || '', note: r.note || '',
  createdBy: r.created_by || '', shopId: r.shop_id || LOCAL_SHOP_ID,
  createdAt: +r.created_at || 0,
});
const returnFrom = (r: Row): ReturnRecord => ({
  id: r.id, invoiceId: r.invoice_id || '', itemId: r.item_id || '', itemName: r.item_name || '',
  sku: r.sku || '', customerId: r.customer_id || '', customerName: r.customer_name || '',
  qty: +r.qty || 0, type: r.type || '', reason: r.reason || '', refundAmount: +r.refund_amount || 0,
  purchasePrice: +r.purchase_price || 0, restocked: +r.restocked || 0,
  replacementItemId: r.replacement_item_id || '', warrantyExpiry: +r.warranty_expiry || 0,
  createdBy: r.created_by || '', shopId: r.shop_id || LOCAL_SHOP_ID,
  createdAt: +r.created_at || 0,
});

// ── Schema ─────────────────────────────────────────────────────────────────────
export async function initDB(): Promise<void> {
  const d = await open();
  await d.execAsync(`
    PRAGMA journal_mode=WAL;
    PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS items (
      id TEXT PRIMARY KEY, name TEXT, sku TEXT, oem TEXT, barcode TEXT, brand TEXT,
      category TEXT, car_fitment TEXT, purchase_price REAL DEFAULT 0, selling_price REAL DEFAULT 0,
      gst_rate REAL DEFAULT 0, hsn TEXT, warranty_months INTEGER DEFAULT 0,
      sub_category TEXT DEFAULT '', unit TEXT DEFAULT 'pcs', mrp REAL DEFAULT 0,
      make TEXT DEFAULT '', model TEXT DEFAULT '', year TEXT DEFAULT '', variant_engine TEXT DEFAULT '',
      warehouse TEXT, rack TEXT, shelf TEXT, bin TEXT, qty INTEGER DEFAULT 0,
      min_stock_level INTEGER DEFAULT 5, photo_uri TEXT, supplier_id TEXT, notes TEXT,
      shop_id TEXT, created_at INTEGER, updated_at INTEGER, deleted_at INTEGER DEFAULT 0);
    CREATE TABLE IF NOT EXISTS stock_ledger (
      id TEXT PRIMARY KEY, item_id TEXT, delta INTEGER, qty_after INTEGER, reason TEXT,
      ref_type TEXT, ref_id TEXT, note TEXT, created_by TEXT, shop_id TEXT, created_at INTEGER);
    CREATE TABLE IF NOT EXISTS customers (
      id TEXT PRIMARY KEY, name TEXT, phone TEXT, address TEXT, type TEXT, gstin TEXT,
      opening_due REAL DEFAULT 0, due_balance REAL DEFAULT 0, shop_id TEXT,
      created_at INTEGER, updated_at INTEGER, deleted_at INTEGER DEFAULT 0);
    CREATE TABLE IF NOT EXISTS khata_entries (
      id TEXT PRIMARY KEY, customer_id TEXT, invoice_id TEXT, type TEXT, amount REAL,
      mode TEXT, note TEXT, created_by TEXT, shop_id TEXT, created_at INTEGER);
    CREATE TABLE IF NOT EXISTS invoices (
      id TEXT PRIMARY KEY, invoice_no TEXT, customer_id TEXT, customer_name TEXT, customer_phone TEXT,
      customer_gstin TEXT,
      subtotal REAL, discount REAL, taxable REAL, cgst REAL, sgst REAL, igst REAL, gst_total REAL,
      total REAL, paid_amount REAL, paid_at_sale REAL, payment_mode TEXT, status TEXT,
      intra_state INTEGER DEFAULT 1, photo_uri TEXT, notes TEXT, created_by TEXT, shop_id TEXT,
      created_at INTEGER, updated_at INTEGER);
    CREATE TABLE IF NOT EXISTS invoice_lines (
      id TEXT PRIMARY KEY, invoice_id TEXT, item_id TEXT, name TEXT, sku TEXT, qty INTEGER,
      price REAL, purchase_price REAL, gst_rate REAL, discount_share REAL, taxable REAL,
      cgst REAL, sgst REAL, igst REAL, amount REAL, shop_id TEXT, created_at INTEGER);
    CREATE TABLE IF NOT EXISTS suppliers (
      id TEXT PRIMARY KEY, name TEXT, phone TEXT, email TEXT, address TEXT, gstin TEXT,
      shop_id TEXT, created_at INTEGER, updated_at INTEGER, deleted_at INTEGER DEFAULT 0);
    CREATE TABLE IF NOT EXISTS purchase_orders (
      id TEXT PRIMARY KEY, po_no TEXT, supplier_id TEXT, supplier_name TEXT, status TEXT,
      total REAL, notes TEXT, shop_id TEXT, created_at INTEGER, updated_at INTEGER);
    CREATE TABLE IF NOT EXISTS po_lines (
      id TEXT PRIMARY KEY, po_id TEXT, item_id TEXT, name TEXT, sku TEXT, qty_ordered INTEGER,
      qty_received INTEGER DEFAULT 0, purchase_price REAL, selling_price REAL, gst_rate REAL,
      shop_id TEXT, created_at INTEGER, updated_at INTEGER);
    CREATE TABLE IF NOT EXISTS supplier_invoices (
      id TEXT PRIMARY KEY, supplier_id TEXT, supplier_name TEXT, invoice_no TEXT,
      photo_uri TEXT, total REAL, notes TEXT, shop_id TEXT, created_at INTEGER);
    CREATE TABLE IF NOT EXISTS supplier_payments (
      id TEXT PRIMARY KEY, supplier_id TEXT, amount REAL, mode TEXT, note TEXT,
      created_by TEXT, shop_id TEXT, created_at INTEGER);
    CREATE TABLE IF NOT EXISTS returns (
      id TEXT PRIMARY KEY, invoice_id TEXT, item_id TEXT, item_name TEXT, sku TEXT,
      customer_id TEXT, customer_name TEXT, qty INTEGER, type TEXT, reason TEXT,
      refund_amount REAL, purchase_price REAL, restocked INTEGER DEFAULT 0,
      replacement_item_id TEXT, warranty_expiry INTEGER DEFAULT 0, created_by TEXT,
      shop_id TEXT, created_at INTEGER);
    CREATE TABLE IF NOT EXISTS locations (
      id TEXT PRIMARY KEY, type TEXT, name TEXT, path TEXT, shop_id TEXT,
      created_at INTEGER, updated_at INTEGER, deleted_at INTEGER DEFAULT 0);
    CREATE TABLE IF NOT EXISTS stock_transfers (
      id TEXT PRIMARY KEY, item_id TEXT, item_name TEXT, qty INTEGER, from_path TEXT,
      to_path TEXT, note TEXT, shop_id TEXT, created_at INTEGER);
    CREATE TABLE IF NOT EXISTS daily_closings (
      id TEXT PRIMARY KEY, closing_date TEXT, sales_total REAL, collected REAL,
      invoices_count INTEGER, returns_total REAL, pending_udhaar REAL, created_by TEXT,
      created_at INTEGER);
    CREATE TABLE IF NOT EXISTS staff (
      id TEXT PRIMARY KEY, name TEXT, pin_hash TEXT, role TEXT, active INTEGER DEFAULT 1,
      created_at INTEGER);
    CREATE TABLE IF NOT EXISTS outbox (
      id TEXT PRIMARY KEY, table_name TEXT, record_id TEXT, op TEXT, payload TEXT,
      attempts INTEGER DEFAULT 0, last_error TEXT, created_at INTEGER);
    CREATE INDEX IF NOT EXISTS idx_items_sku ON items(sku);
    CREATE INDEX IF NOT EXISTS idx_items_name ON items(name);
    CREATE INDEX IF NOT EXISTS idx_ledger_item ON stock_ledger(item_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_invoices_created ON invoices(created_at);
    CREATE INDEX IF NOT EXISTS idx_khata_customer ON khata_entries(customer_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_outbox_created ON outbox(created_at);
    CREATE TABLE IF NOT EXISTS part_catalog (
      id TEXT PRIMARY KEY, code TEXT DEFAULT '', oem TEXT DEFAULT '', sku TEXT DEFAULT '',
      norm_code TEXT DEFAULT '', norm_oem TEXT DEFAULT '', norm_sku TEXT DEFAULT '',
      name TEXT DEFAULT '', brand TEXT DEFAULT '', category TEXT DEFAULT '', fitment TEXT DEFAULT '',
      image_url TEXT DEFAULT '', image_local TEXT DEFAULT '', price REAL DEFAULT 0,
      currency TEXT DEFAULT '', description TEXT DEFAULT '', source TEXT DEFAULT '',
      source_url TEXT DEFAULT '', fetched_at INTEGER DEFAULT 0, updated_at INTEGER DEFAULT 0,
      shop_id TEXT, created_at INTEGER, created_by TEXT, deleted_at INTEGER DEFAULT 0);
    CREATE INDEX IF NOT EXISTS idx_catalog_norm_code ON part_catalog(norm_code);
    CREATE INDEX IF NOT EXISTS idx_catalog_norm_oem ON part_catalog(norm_oem);
    CREATE INDEX IF NOT EXISTS idx_catalog_norm_sku ON part_catalog(norm_sku);
    CREATE INDEX IF NOT EXISTS idx_catalog_updated ON part_catalog(updated_at);
    CREATE TABLE IF NOT EXISTS catalog_price_history (
      id TEXT PRIMARY KEY, catalog_id TEXT, source_url TEXT, price REAL, fetched_at INTEGER);
    CREATE INDEX IF NOT EXISTS idx_cph_catalog ON catalog_price_history(catalog_id, fetched_at);
  `);
  // Additive migrations for installs created by earlier builds.
  const itemCols = await all<Row>("PRAGMA table_info(items)");
  const itemColNames = new Set(itemCols.map((c) => String(c.name)));
  const itemAdds: Array<[string, string]> = [
    ['sub_category', "TEXT DEFAULT ''"], ['unit', "TEXT DEFAULT 'pcs'"], ['mrp', 'REAL DEFAULT 0'],
    ['make', "TEXT DEFAULT ''"], ['model', "TEXT DEFAULT ''"], ['year', "TEXT DEFAULT ''"],
    ['variant_engine', "TEXT DEFAULT ''"],
  ];
  for (const [col, def] of itemAdds) {
    if (!itemColNames.has(col)) await run(`ALTER TABLE items ADD COLUMN ${col} ${def}`);
  }
  const invCols = await all<Row>("PRAGMA table_info(invoices)");
  if (!invCols.some((c) => String(c.name) === 'customer_gstin')) {
    await run("ALTER TABLE invoices ADD COLUMN customer_gstin TEXT DEFAULT ''");
  }
  // Locations gained updated_at/deleted_at (Supabase audit): soft-delete
  // tombstones must propagate, and pull watermarks need updated_at.
  const locCols = await all<Row>("PRAGMA table_info(locations)");
  const locColNames = new Set(locCols.map((c) => String(c.name)));
  if (!locColNames.has('updated_at')) await run("ALTER TABLE locations ADD COLUMN updated_at INTEGER");
  if (!locColNames.has('deleted_at')) await run("ALTER TABLE locations ADD COLUMN deleted_at INTEGER DEFAULT 0");
  await run("UPDATE locations SET updated_at=created_at WHERE updated_at IS NULL");
  // Business-flow tables (quotations, warranty, vehicles, expenses, audit,
  // sync conflicts) live in dbBusiness.ts; a dynamic import keeps the module
  // graph acyclic (dbBusiness depends on this file's helpers).
  const { initBusinessSchema } = await import('./dbBusiness');
  await initBusinessSchema();
  await ensureDefaults();
}

const DEFAULT_LOCATION_NODES: Array<{ type: string; name: string; path: string }> = [
  { type: 'Warehouse', name: 'Main Shop', path: 'Main Shop' },
  { type: 'Rack', name: 'Rack A', path: 'Main Shop › Rack A' },
  { type: 'Rack', name: 'Rack B', path: 'Main Shop › Rack B' },
  { type: 'Shelf', name: 'Shelf 1', path: 'Main Shop › Rack A › Shelf 1' },
  { type: 'Shelf', name: 'Shelf 2', path: 'Main Shop › Rack A › Shelf 2' },
  { type: 'Bin', name: 'Bin 1', path: 'Main Shop › Rack A › Shelf 1 › Bin 1' },
];

async function ensureDefaults(): Promise<void> {
  const defaults: Record<string, string> = {
    invoice_counter: '0',
    po_counter: '0',
    language: 'en',
    intra_state: '1',
    shop_name: '',
    owner_name: '',
    shop_phone: '',
    shop_address: '',
    shop_city: '',
    shop_state: '',
    shop_gstin: '',
    shop_upi_id: '',
    ocr_api_key: '',
    supabase_url: '',
    supabase_anon_key: '',
    custom_categories: '[]',
    custom_brands: '[]',
    cart_json: '[]',
    default_warehouse: 'Main Shop',
    sync_last_pull: '{}',
    last_sync_at: '',
    catalog_sync_enabled: '1',
    catalog_last_sync_at: '',
    link_fetch_state_v1: '{}',
  };
  for (const [k, v] of Object.entries(defaults)) {
    await run('INSERT OR IGNORE INTO settings(key,value) VALUES(?,?)', [k, v]);
  }
  // Catalogue/inventory separation upgrade: drop any legacy catalogue sync
  // rows older builds queued (the catalogue is reference-only from now on).
  await purgeCatalogOutbox().catch(() => 0);
  try { await installSeedCatalog(false); } catch (e:any) { await run('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)', ['seed_catalog_error', String(e?.message || e)]).catch(() => undefined); }
  const locCount = await first<{ c: number }>("SELECT COUNT(*) AS c FROM locations WHERE COALESCE(deleted_at,0)=0");
  if (!locCount || locCount.c === 0) {
    for (const n of DEFAULT_LOCATION_NODES) {
      await run('INSERT INTO locations(id,type,name,path,shop_id,created_at) VALUES(?,?,?,?,?,?)', [
        uid(), n.type, n.name, n.path, LOCAL_SHOP_ID, Date.now(),
      ]);
    }
  }
}

// ── Settings ───────────────────────────────────────────────────────────────────
export async function getAllSettings(): Promise<Record<string, string>> {
  const rows = await all<Row>('SELECT key,value FROM settings');
  const out: Record<string, string> = {};
  for (const r of rows) out[r.key] = r.value;
  return out;
}
export async function getSetting(key: string, fallback = ''): Promise<string> {
  const r = await first<Row>('SELECT value FROM settings WHERE key=?', [key]);
  return r ? String(r.value) : fallback;
}
export async function setSetting(key: string, value: string): Promise<void> {
  await run('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', [key, value]);
}

export async function getShopSettings(): Promise<ShopSettings> {
  const s = await getAllSettings();
  return {
    shopName: s.shop_name || '',
    ownerName: s.owner_name || '',
    phone: s.shop_phone || '',
    address: s.shop_address || '',
    city: s.shop_city || '',
    state: s.shop_state || '',
    gstin: s.shop_gstin || '',
    upiId: s.shop_upi_id || '',
    intraState: s.intra_state !== '0',
    language: s.language === 'hi' ? 'hi' : 'en',
    ocrApiKey: s.ocr_api_key || '',
    supabaseUrl: s.supabase_url || '',
    supabaseAnonKey: s.supabase_anon_key || '',
  };
}

export async function saveShopSettings(p: Partial<ShopSettings>): Promise<void> {
  const map: Record<string, string | undefined> = {
    shop_name: p.shopName, owner_name: p.ownerName, shop_phone: p.phone,
    shop_address: p.address, shop_city: p.city, shop_state: p.state,
    shop_gstin: p.gstin, shop_upi_id: p.upiId,
    intra_state: p.intraState === undefined ? undefined : p.intraState ? '1' : '0',
    language: p.language, ocr_api_key: p.ocrApiKey,
    supabase_url: p.supabaseUrl, supabase_anon_key: p.supabaseAnonKey,
  };
  for (const [k, v] of Object.entries(map)) {
    if (v !== undefined) await setSetting(k, v);
  }
}

export async function listCategories(): Promise<string[]> {
  const raw = await getSetting('custom_categories', '[]');
  let custom: string[] = [];
  try { custom = JSON.parse(raw); } catch { custom = []; }
  return [...DEFAULT_CATEGORIES, ...custom.filter((c) => !DEFAULT_CATEGORIES.includes(c))];
}
export async function addCustomCategory(name: string): Promise<string[]> {
  const clean = name.trim();
  const allCats = await listCategories();
  if (clean && !allCats.includes(clean)) {
    const raw = await getSetting('custom_categories', '[]');
    let custom: string[] = [];
    try { custom = JSON.parse(raw); } catch { custom = []; }
    custom.push(clean);
    await setSetting('custom_categories', JSON.stringify(custom));
    return [...allCats, clean];
  }
  return allCats;
}
export async function listBrandOptions(): Promise<string[]> {
  const raw = await getSetting('custom_brands', '[]');
  let custom: string[] = [];
  try { custom = JSON.parse(raw); } catch { custom = []; }
  const itemBrands = await all<Row>(
    "SELECT DISTINCT brand FROM items WHERE deleted_at=0 AND brand<>'' ORDER BY brand",
  );
  const seen = new Set<string>();
  const out: string[] = [];
  for (const b of [...DEFAULT_BRANDS, ...custom, ...itemBrands.map((r) => String(r.brand))]) {
    if (b && !seen.has(b)) { seen.add(b); out.push(b); }
  }
  return out;
}
export async function addCustomBrand(name: string): Promise<string[]> {
  const clean = name.trim();
  const opts = await listBrandOptions();
  if (clean && !opts.includes(clean)) {
    const raw = await getSetting('custom_brands', '[]');
    let custom: string[] = [];
    try { custom = JSON.parse(raw); } catch { custom = []; }
    custom.push(clean);
    await setSetting('custom_brands', JSON.stringify(custom));
    return [...opts, clean];
  }
  return opts;
}

// ── Outbox (must be called inside a transaction) ───────────────────────────────
export async function enqueueInTx(tableName: string, recordId: string, op: string, payload: Row): Promise<void> {
  // HARD SEPARATION (v1.2.1): the catalogue (part_catalog seed/import/reference
  // rows) is offline reference data on this phone ONLY. It must never enter
  // the sync outbox — only inventory-originated copies (items/stock_ledger/
  // invoices/…) sync to Supabase. Defence-in-depth: even if a future call
  // site tries, catalogue rows are refused here.
  if (tableName === 'part_catalog') return;
  await run(
    'INSERT INTO outbox(id,table_name,record_id,op,payload,attempts,last_error,created_at) VALUES(?,?,?,?,?,0,\'\',?)',
    [uid(), tableName, recordId, op, JSON.stringify(payload), Date.now()],
  );
}

async function itemRowInTx(id: string): Promise<Row | null> {
  return first<Row>('SELECT * FROM items WHERE id=?', [id]);
}

// ── Items ──────────────────────────────────────────────────────────────────────
export const ITEM_COLUMNS = [
  'id', 'name', 'sku', 'oem', 'barcode', 'brand', 'category', 'car_fitment',
  'purchase_price', 'selling_price', 'gst_rate', 'hsn', 'warranty_months',
  'warehouse', 'rack', 'shelf', 'bin', 'qty', 'min_stock_level', 'photo_uri',
  'supplier_id', 'notes', 'sub_category', 'unit', 'mrp', 'make', 'model', 'year', 'variant_engine',
  'shop_id', 'created_at', 'updated_at', 'deleted_at',
];

export interface ItemInput {
  name: string; sku: string; oem?: string; barcode?: string; brand?: string;
  category?: string; carFitment?: string; purchasePrice: number; sellingPrice: number;
  gstRate?: number; hsn?: string; warrantyMonths?: number;
  subCategory?: string; unit?: string; mrp?: number;
  make?: string; model?: string; year?: string; variantEngine?: string;
  warehouse?: string; rack?: string; shelf?: string; bin?: string;
  minStockLevel?: number; photoUri?: string; supplierId?: string; notes?: string;
}

/** Money at the write boundary: negative prices are clamped to 0, exactly
 *  like quantities (qty is Math.max(0, …) in addItem). parseMoney itself is
 *  unchanged — negative input can still be parsed for display/editing. */
function nzPrice(n: number): number {
  const v = round2(n || 0);
  return v < 0 ? 0 : v;
}

export async function addItem(input: ItemInput, openingQty: number, user: string): Promise<Item> {
  const now = Date.now();
  const id = uid();
  const item: Item = {
    id, name: input.name.trim(), sku: input.sku.trim(), oem: (input.oem || '').trim(),
    barcode: (input.barcode || input.sku || '').trim(), brand: input.brand || '',
    category: input.category || '', carFitment: input.carFitment || '',
    purchasePrice: nzPrice(input.purchasePrice || 0), sellingPrice: nzPrice(input.sellingPrice || 0),
    gstRate: input.gstRate ?? 0, hsn: input.hsn || '', warrantyMonths: input.warrantyMonths || 0,
    subCategory: input.subCategory || '', unit: input.unit || 'pcs', mrp: nzPrice(input.mrp || 0),
    make: input.make || '', model: input.model || '', year: input.year || '', variantEngine: input.variantEngine || '',
    warehouse: input.warehouse || '', rack: input.rack || '', shelf: input.shelf || '',
    bin: input.bin || '', qty: Math.max(0, Math.floor(openingQty || 0)),
    minStockLevel: Math.max(0, Math.floor(input.minStockLevel ?? 5)),
    photoUri: input.photoUri || '', supplierId: input.supplierId || '',
    notes: input.notes || '', shopId: LOCAL_SHOP_ID,
    createdAt: now, updatedAt: now, deletedAt: 0,
  };
  await withTx(async () => {
    await run(
      `INSERT INTO items(id,name,sku,oem,barcode,brand,category,car_fitment,purchase_price,selling_price,
        gst_rate,hsn,warranty_months,warehouse,rack,shelf,bin,qty,min_stock_level,photo_uri,
        supplier_id,notes,shop_id,created_at,updated_at,deleted_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0)`,
      [item.id, item.name, item.sku, item.oem, item.barcode, item.brand, item.category, item.carFitment,
        item.purchasePrice, item.sellingPrice, item.gstRate, item.hsn, item.warrantyMonths,
        item.warehouse, item.rack, item.shelf, item.bin, item.qty, item.minStockLevel, item.photoUri,
        item.supplierId, item.notes, item.shopId, now, now],
    );
    await run(
      'UPDATE items SET sub_category=?,unit=?,mrp=?,make=?,model=?,year=?,variant_engine=? WHERE id=?',
      [item.subCategory, item.unit, item.mrp, item.make, item.model, item.year, item.variantEngine, id],
    );
    await run(
      'INSERT INTO stock_ledger(id,item_id,delta,qty_after,reason,ref_type,ref_id,note,created_by,shop_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
      [uid(), id, item.qty, item.qty, 'OPENING', 'item', id, 'Opening stock', user, LOCAL_SHOP_ID, now],
    );
    const row = await itemRowInTx(id);
    if (row) await enqueueInTx('items', id, 'upsert', row);
    const led = await first<Row>('SELECT * FROM stock_ledger WHERE item_id=? ORDER BY created_at DESC LIMIT 1', [id]);
    if (led) await enqueueInTx('stock_ledger', led.id, 'upsert', led);
  });
  return item;
}

export async function updateItem(id: string, patch: Partial<Item>, user: string): Promise<Item> {
  const cur = await getItem(id);
  if (!cur) throw new Error('Part not found');
  const next: Item = { ...cur, ...patch, id: cur.id, qty: cur.qty, createdAt: cur.createdAt };
  next.updatedAt = Date.now();
  // A10: same write-boundary clamp as addItem (also heals any legacy
  // negative price the next time the part is edited).
  next.purchasePrice = nzPrice(next.purchasePrice);
  next.sellingPrice = nzPrice(next.sellingPrice);
  next.mrp = nzPrice(next.mrp);
  if (patch.name !== undefined) next.name = patch.name.trim();
  if (patch.sku !== undefined) next.sku = patch.sku.trim();
  await withTx(async () => {
    await run(
      `UPDATE items SET name=?,sku=?,oem=?,barcode=?,brand=?,category=?,car_fitment=?,
        purchase_price=?,selling_price=?,gst_rate=?,hsn=?,warranty_months=?,warehouse=?,rack=?,
        shelf=?,bin=?,min_stock_level=?,photo_uri=?,supplier_id=?,notes=?,
        sub_category=?,unit=?,mrp=?,make=?,model=?,year=?,variant_engine=?,updated_at=?
       WHERE id=?`,
      [next.name, next.sku, next.oem, next.barcode, next.brand, next.category, next.carFitment,
        next.purchasePrice, next.sellingPrice, next.gstRate, next.hsn, next.warrantyMonths,
        next.warehouse, next.rack, next.shelf, next.bin, next.minStockLevel, next.photoUri,
        next.supplierId, next.notes, next.subCategory, next.unit, next.mrp, next.make, next.model,
        next.year, next.variantEngine, next.updatedAt, id],
    );
    const row = await itemRowInTx(id);
    if (row) await enqueueInTx('items', id, 'upsert', row);
  });
  void user;
  const updated = await getItem(id);
  return updated || next;
}

export async function deleteItem(id: string, user: string): Promise<void> {
  await withTx(async () => {
    await run('UPDATE items SET deleted_at=?, updated_at=? WHERE id=?', [Date.now(), Date.now(), id]);
    const row = await itemRowInTx(id);
    if (row) await enqueueInTx('items', id, 'upsert', row); // tombstone: deleted_at propagates on pull
  });
  void user;
}

export async function restoreItem(id: string, user: string): Promise<void> {
  await withTx(async () => {
    await run('UPDATE items SET deleted_at=0, updated_at=? WHERE id=?', [Date.now(), id]);
    const row = await itemRowInTx(id);
    if (row) await enqueueInTx('items', id, 'upsert', row);
  });
  void user;
}

export async function getItem(id: string): Promise<Item | null> {
  const r = await first<Row>('SELECT * FROM items WHERE id=? AND deleted_at=0', [id]);
  return r ? itemFrom(r) : null;
}

export async function getItemByCode(code: string): Promise<Item | null> {
  const c = (code || '').trim();
  if (!c) return null;
  const r = await first<Row>(
    `SELECT * FROM items WHERE deleted_at=0 AND (sku=? OR barcode=? OR oem=?)
     ORDER BY CASE WHEN sku=? THEN 0 WHEN barcode=? THEN 1 ELSE 2 END LIMIT 1`,
    [c, c, c, c, c],
  );
  return r ? itemFrom(r) : null;
}

/** Every live item whose sku/barcode/oem equals the code (trimmed,
 *  case-insensitive) — getItemByCode returns only the first twin, this
 *  returns them all. Used for the duplicate-SKU warning at save time and
 *  for surfacing scan ambiguity instead of silently opening one twin. */
export async function findItemsByCodeAll(code: string, excludeId?: string): Promise<Item[]> {
  const c = (code || '').trim();
  if (!c) return [];
  const up = c.toUpperCase();
  const rows = await all<Row>(
    `SELECT * FROM items WHERE deleted_at=0
       AND (upper(trim(sku))=? OR upper(trim(barcode))=? OR upper(trim(oem))=?)
     ORDER BY created_at ASC`,
    [up, up, up],
  );
  const items = rows.map(itemFrom);
  return excludeId ? items.filter((i) => i.id !== excludeId) : items;
}

export interface LocationSuggestion {
  warehouse: string; rack: string; shelf: string; bin: string;
  /** Why this spot was suggested (shown verbatim in the form): the same
   *  part is already stocked there / the shop's last used location. */
  reason: string;
}

/**
 * Suggest (never force) where a newly scanned/catalogue part should live:
 *  1. the location of an existing inventory item matching any identifier
 *     (sku/barcode/oem/part-number/name) — "same part already in Bin 1";
 *  2. else the last-used location (most recently updated item that has one);
 *  3. else '' fields + reason '' (honest empty — the form keeps its own
 *     default and the user picks).
 * The suggestion is always editable in the review form.
 */
export async function getLocationSuggestion(codes: string[] = [], name = ''): Promise<LocationSuggestion> {
  const clean = Array.from(new Set((codes || []).map((c) => (c || '').trim()).filter(Boolean)));
  const norm = (v: string) => (v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  for (const code of clean) {
    const hit = await getItemByCode(code);
    if (hit && (hit.warehouse || hit.rack || hit.shelf || hit.bin)) {
      return {
        warehouse: hit.warehouse || '', rack: hit.rack || '', shelf: hit.shelf || '', bin: hit.bin || '',
        reason: `Same part already stocked at ${[hit.warehouse, hit.rack, hit.shelf, hit.bin].filter(Boolean).join(' › ')}`,
      };
    }
  }
  if (name && name.trim()) {
    const rows = await all<Row>(
      'SELECT * FROM items WHERE deleted_at=0 AND lower(name)=lower(?) LIMIT 5',
      [name.trim()],
    );
    for (const r of rows) {
      const it = itemFrom(r);
      if (it.warehouse || it.rack || it.shelf || it.bin) {
        return {
          warehouse: it.warehouse || '', rack: it.rack || '', shelf: it.shelf || '', bin: it.bin || '',
          reason: `Item with this name is at ${[it.warehouse, it.rack, it.shelf, it.bin].filter(Boolean).join(' › ')}`,
        };
      }
    }
  }
  void norm;
  const last = await first<Row>(
    `SELECT * FROM items WHERE deleted_at=0 AND (warehouse<>'' OR rack<>'' OR shelf<>'' OR bin<>'')
     ORDER BY updated_at DESC LIMIT 1`,
  );
  if (last) {
    const it = itemFrom(last);
    return {
      warehouse: it.warehouse || '', rack: it.rack || '', shelf: it.shelf || '', bin: it.bin || '',
      reason: 'Last used location — you can change it',
    };
  }
  return { warehouse: '', rack: '', shelf: '', bin: '', reason: '' };
}

/** Shop-price-override map for catalogue display: normalised sku/barcode/oem
 *  → the shop's own selling price + live qty for that inventory item. */
export async function getInventoryPriceMap(): Promise<Map<string, { sellingPrice: number; qty: number; itemId: string }>> {
  const map = new Map<string, { sellingPrice: number; qty: number; itemId: string }>();
  const rows = await all<Row>('SELECT sku, barcode, oem, selling_price, qty, id FROM items WHERE deleted_at=0');
  const norm = (v: string) => (v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  for (const r of rows) {
    const hit = { sellingPrice: +r.selling_price || 0, qty: +r.qty || 0, itemId: String(r.id || '') };
    for (const key of [r.sku, r.barcode, r.oem]) {
      const n = norm(String(key || ''));
      if (n) map.set(n, hit);
    }
  }
  return map;
}

export async function findItemBySkuOrName(sku: string, name: string): Promise<Item | null> {
  if (sku) {
    const bySku = await getItemByCode(sku);
    if (bySku) return bySku;
  }
  if (name) {
    const r = await first<Row>(
      'SELECT * FROM items WHERE deleted_at=0 AND lower(name)=lower(?) LIMIT 1',
      [name.trim()],
    );
    if (r) return itemFrom(r);
  }
  return null;
}

export interface ItemQuery {
  query?: string;
  category?: string;
  brand?: string;
  onlyLow?: boolean;
  locationPathPrefix?: string;
  sort?: 'name' | 'qtyAsc' | 'priceAsc' | 'priceDesc' | 'newest';
  /** v1.2.5: SQL LIMIT — pickers must never materialise the whole inventory. */
  limit?: number;
  offset?: number;
}

/** Escape LIKE wildcards (% _ and the escape char itself) so user search
 *  text matches literally; every LIKE in listItems pairs with ESCAPE '\'. */
function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (c) => '\\' + c);
}

/** Bug 14: shared local-search relevance (inventory items + part catalog).
 *  Explicit part-type phrases are mandatory for top ranking; vehicle model
 *  beats make; exact codes beat everything; name is only a tie-break. */
function localSearchTokens(parsed: ReturnType<typeof parseCatalogueQuery>): string[] {
  return Array.from(new Set([
    ...parsed.partTokens,
    ...(parsed.position ? [parsed.position] : []),
    ...tokenizeText(parsed.vehicleModel),
    ...tokenizeText(parsed.vehicleMake),
  ])).filter(Boolean);
}

function rankLocalRows<T>(
  rows: T[],
  query: string,
  fields: (row: T) => { partText: string; vehicleText: string; codes: string[] },
  tie: (a: T, b: T) => number,
): T[] {
  const parsed = parseCatalogueQuery(query);
  const exactNorm = normalizeCatalogKey(query);
  return rows
    .map((row) => {
      const f = fields(row);
      const info = analysePartTypeMatch(parsed, f.partText);
      const modelMatch = textMatchesVehicleModel(f.vehicleText, parsed.vehicleModel);
      const makeMatch = parsed.vehicleMake ? textMatchesVehicleModel(f.vehicleText, parsed.vehicleMake) : false;
      const exact = !!exactNorm && f.codes.some((c) => normalizeCatalogKey(c) === exactNorm);
      const hay = `${f.partText} ${f.vehicleText}`.toLowerCase();
      let score = (exact ? 1000 : 0) + (modelMatch ? 300 : 0) + (makeMatch && !modelMatch ? 120 : 0)
        + (info.tier === 0 ? 250 : info.tier === 1 ? 75 : 0)
        + parsed.partTokens.filter((t) => hay.includes(t)).length * 40;
      if (query.trim() && hay.includes(query.trim().toLowerCase())) score += 400;
      return { row, info, modelMatch, exact, score };
    })
    .sort((a, b) =>
      Number(b.exact || false) - Number(a.exact || false)
      || a.info.tier - b.info.tier
      || Number(b.modelMatch || false) - Number(a.modelMatch || false)
      || b.score - a.score
      || b.info.coverage - a.info.coverage
      || tie(a.row, b.row))
    .map((x) => x.row);
}

export async function listItems(q: ItemQuery = {}): Promise<Item[]> {
  const where: string[] = ['deleted_at=0'];
  const params: any[] = [];
  const needle = (q.query || '').trim();
  // Bug 14: natural multiword searches retrieve by token and rank by
  // part-type/model relevance (never A-Z over everything). Literal
  // wildcard-bearing text and explicit non-name sorts keep the old paths.
  const relevanceQuery = needle && !/[\\%_]/.test(needle) && /\s/.test(needle) && (!q.sort || q.sort === 'name') ? needle : '';
  const parsed = relevanceQuery ? parseCatalogueQuery(needle) : null;
  const searchTokens = parsed ? localSearchTokens(parsed) : [];
  const useTokenSearch = !!relevanceQuery && searchTokens.length > 1;
  if (needle && !useTokenSearch) {
    const like = `%${escapeLike(needle)}%`;
    where.push(`(name LIKE ? ESCAPE '\\' OR sku LIKE ? ESCAPE '\\' OR oem LIKE ? ESCAPE '\\' OR barcode LIKE ? ESCAPE '\\' OR brand LIKE ? ESCAPE '\\' OR
      car_fitment LIKE ? ESCAPE '\\' OR rack LIKE ? ESCAPE '\\' OR shelf LIKE ? ESCAPE '\\' OR bin LIKE ? ESCAPE '\\' OR warehouse LIKE ? ESCAPE '\\' OR category LIKE ? ESCAPE '\\'
      OR sub_category LIKE ? ESCAPE '\\' OR make LIKE ? ESCAPE '\\' OR model LIKE ? ESCAPE '\\' OR year LIKE ? ESCAPE '\\' OR variant_engine LIKE ? ESCAPE '\\' OR unit LIKE ? ESCAPE '\\')`);
    params.push(like, like, like, like, like, like, like, like, like, like, like, like, like, like, like, like, like);
  } else if (useTokenSearch) {
    const cols = ['name', 'sku', 'oem', 'barcode', 'brand', 'car_fitment', 'rack', 'shelf', 'bin', 'warehouse', 'category', 'sub_category', 'make', 'model', 'year', 'variant_engine', 'unit'];
    const clauses = searchTokens.map((t) => {
      const like = `%${escapeLike(t)}%`;
      cols.forEach(() => params.push(like));
      return `(${cols.map((c) => `${c} LIKE ? ESCAPE '\\'`).join(' OR ')})`;
    });
    where.push(`(${clauses.join(' OR ')})`);
  }
  if (q.category && q.category !== 'All') { where.push('category=?'); params.push(q.category); }
  if (q.brand && q.brand !== 'All') { where.push('brand=?'); params.push(q.brand); }
  if (q.onlyLow) where.push('qty<=min_stock_level');
  if (q.locationPathPrefix) {
    const p = q.locationPathPrefix;
    where.push(
      `(warehouse || ' › ' || rack || ' › ' || shelf || ' › ' || bin) LIKE ? ESCAPE '\\' OR warehouse LIKE ? ESCAPE '\\'`,
    );
    params.push(`${escapeLike(p)}%`, escapeLike(p));
  }
  const order =
    q.sort === 'qtyAsc' ? 'qty ASC, name ASC'
    : q.sort === 'priceAsc' ? 'selling_price ASC, name ASC'
    : q.sort === 'priceDesc' ? 'selling_price DESC, name ASC'
    : q.sort === 'newest' ? 'created_at DESC'
    : 'name ASC';
  // v1.2.5: optional bounded page (LIMIT/OFFSET pushed into SQL). Callers that
  // render a picker pass a limit so the JS array can never be the whole shop.
  const lim = Number.isFinite(Number(q.limit)) && Number(q.limit) > 0 ? Math.floor(Number(q.limit)) : 0;
  const off = Number.isFinite(Number(q.offset)) && Number(q.offset) > 0 ? Math.floor(Number(q.offset)) : 0;
  const pageSql = lim ? ` LIMIT ${lim}${off ? ` OFFSET ${off}` : ''}` : '';
  const rows = await all<Row>(`SELECT * FROM items WHERE ${where.join(' AND ')} ORDER BY ${order}${pageSql}`, params);
  const items = rows.map(itemFrom);
  if (!useTokenSearch) return items;
  return rankLocalRows(items, needle, (item) => ({
    partText: [item.name, item.category, item.subCategory, item.brand, item.notes].filter(Boolean).join(' '),
    vehicleText: [item.make, item.model, item.carFitment, item.variantEngine, item.year].filter(Boolean).join(' '),
    codes: [item.sku, item.oem, item.barcode],
  }), (a, b) => a.name.localeCompare(b.name));
}

/**
 * Bounded item picker search. v1.2.5: the limit is applied IN SQL (LIMIT), so
 * a picker on a phone with a big inventory no longer loads every matching row
 * into JS and slices afterwards. The JS slice stays as a belt-and-braces cap.
 */
export async function searchItemsSimple(query: string, limit = 30): Promise<Item[]> {
  const cap = Math.max(1, Math.min(100, Math.floor(Number(limit) || 30)));
  const items = await listItems({ query, sort: 'name', limit: cap });
  return items.slice(0, cap);
}

/**
 * Page-scoped inventory overlay for the catalogue Search screen (v1.2.5).
 *
 * Search used to call listItems({}) + getInventoryPriceMap() at open, i.e. it
 * materialised EVERY inventory row (twice) just to know which of 106,227
 * catalogue rows are in stock. This looks up only the codes on the current
 * page (≤30 parts → ≤90 codes) and returns the same key shape the catalogue
 * painter expects (`normalizePartCode`).
 */
export async function getInventoryMatchesForCodes(
  codes: string[],
): Promise<Map<string, { sellingPrice: number; qty: number; itemId: string }>> {
  const out = new Map<string, { sellingPrice: number; qty: number; itemId: string }>();
  const wanted = Array.from(new Set((codes || []).map((c) => (c || '').toUpperCase().replace(/[^A-Z0-9]/g, '')).filter(Boolean)));
  if (!wanted.length) return out;
  // Keep the SQL statement small: 30 codes per chunk, 3 columns each.
  const chunkSize = 30;
  for (let i = 0; i < wanted.length; i += chunkSize) {
    const chunk = wanted.slice(i, i + chunkSize);
    const marks = chunk.map(() => '?').join(',');
    const norm = (col: string) => `UPPER(REPLACE(REPLACE(REPLACE(REPLACE(COALESCE(${col},''),' ',''),'-',''),'.',''),'/',''))`;
    try {
      const rows = await all<Row>(
        `SELECT id, sku, oem, barcode, selling_price, qty FROM items WHERE deleted_at=0 AND (`
        + `${norm('sku')} IN (${marks}) OR ${norm('oem')} IN (${marks}) OR ${norm('barcode')} IN (${marks}))`,
        [...chunk, ...chunk, ...chunk],
      );
      for (const r of rows) {
        const hit = { sellingPrice: +r.selling_price || 0, qty: +r.qty || 0, itemId: String(r.id || '') };
        for (const key of [r.sku, r.barcode, r.oem]) {
          const n = String(key || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
          if (n && !out.has(n)) out.set(n, hit);
        }
      }
    } catch {
      // Overlay is cosmetic (price/qty badge) — never fail a search over it.
    }
  }
  return out;
}

// ── Stock adjustments (ledger-only quantity changes) ───────────────────────────
async function adjustInTx(
  itemId: string, delta: number, reason: LedgerReason, refType: string, refId: string,
  note: string, user: string,
): Promise<number> {
  const row = await itemRowInTx(itemId);
  if (!row || +row.deleted_at !== 0) throw new Error('Part not found');
  const before = +row.qty || 0;
  const after = before + Math.floor(delta);
  if (!isFinite(after)) throw new Error('Invalid quantity');
  if (after < 0) {
    throw new Error(`OVERSELL: only ${before} pcs available for ${row.name || 'this part'}`);
  }
  const now = Date.now();
  await run('UPDATE items SET qty=?, updated_at=? WHERE id=?', [after, now, itemId]);
  const lid = uid();
  await run(
    'INSERT INTO stock_ledger(id,item_id,delta,qty_after,reason,ref_type,ref_id,note,created_by,shop_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
    [lid, itemId, Math.floor(delta), after, reason, refType, refId, note, user, LOCAL_SHOP_ID, now],
  );
  const itemRow = await itemRowInTx(itemId);
  if (itemRow) await enqueueInTx('items', itemId, 'upsert', itemRow);
  const led = await first<Row>('SELECT * FROM stock_ledger WHERE id=?', [lid]);
  if (led) await enqueueInTx('stock_ledger', lid, 'upsert', led);
  return after;
}

export async function adjustStock(
  itemId: string, delta: number, reason: LedgerReason, refType: string, refId: string,
  note: string, user: string,
): Promise<number> {
  return withTx(() => adjustInTx(itemId, delta, reason, refType, refId, note, user));
}

export interface BatchOp { itemId: string; delta: number; reason: LedgerReason; note: string }
/** All-or-nothing batch (bulk scan Confirm All). Throws on oversell — nothing applies. */
export async function applyStockBatch(ops: BatchOp[], refType: string, refId: string, user: string): Promise<void> {
  await withTx(async () => {
    for (const op of ops) {
      await adjustInTx(op.itemId, op.delta, op.reason, refType, refId, op.note, user);
    }
  });
}

export async function getItemLedger(itemId: string, limit = 100): Promise<LedgerEntry[]> {
  const rows = await all<Row>(
    'SELECT * FROM stock_ledger WHERE item_id=? ORDER BY created_at DESC LIMIT ?',
    [itemId, limit],
  );
  return rows.map(ledgerFrom);
}

export async function listRecentLedger(limit = 50, query = ''): Promise<Array<LedgerEntry & { itemName: string; sku: string }>> {
  const like = `%${escapeLike(query)}%`;
  const rows = await all<Row>(
    `SELECT l.*, i.name AS item_name, i.sku AS item_sku FROM stock_ledger l
     LEFT JOIN items i ON i.id=l.item_id
     WHERE (?='' OR i.name LIKE ? ESCAPE '\\' OR i.sku LIKE ? ESCAPE '\\' OR l.reason LIKE ? ESCAPE '\\')
     ORDER BY l.created_at DESC LIMIT ?`,
    [query, like, like, like, limit],
  );
  return rows.map((r) => ({ ...ledgerFrom(r), itemName: r.item_name || 'Part', sku: r.item_sku || '' }));
}

export async function getLowStockItems(filter: 'ALL' | 'CRITICAL' | 'LOW' | 'OUT' = 'ALL'): Promise<Item[]> {
  const rows = await all<Row>(
    'SELECT * FROM items WHERE deleted_at=0 AND qty<=min_stock_level ORDER BY qty ASC, name ASC',
  );
  const items = rows.map(itemFrom);
  if (filter === 'ALL') return items;
  return items.filter((i) => stockLevel(i) === filter);
}

export async function recomputeQtyInTx(itemId: string): Promise<void> {
  const r = await first<{ s: number }>('SELECT COALESCE(SUM(delta),0) AS s FROM stock_ledger WHERE item_id=?', [itemId]);
  await run('UPDATE items SET qty=? WHERE id=?', [Math.floor(r?.s || 0), itemId]);
}

/**
 * Re-derive every customer's due_balance from the khata ledger after a pull.
 * LOCAL-ONLY update: no updated_at bump and no outbox entry — the ledger sum
 * is the converged truth on every phone, so there is nothing to push.
 */
export async function recalcAllCustomerDues(): Promise<void> {
  const rows = await all<Row>('SELECT id, opening_due FROM customers');
  if (!rows.length) return;
  await withTx(async () => {
    for (const r of rows) {
      const sum = await first<{ s: number }>(
        'SELECT COALESCE(SUM(amount),0) AS s FROM khata_entries WHERE customer_id=?', [String(r.id)],
      );
      const due = round2((+r.opening_due || 0) + (sum ? (+sum.s || 0) : 0));
      await run('UPDATE customers SET due_balance=? WHERE id=?', [due, String(r.id)]);
    }
  });
}

export async function recomputeAllQty(): Promise<void> {
  const rows = await all<Row>('SELECT id FROM items');
  await withTx(async () => {
    for (const r of rows) await recomputeQtyInTx(String(r.id));
  });
}

// ── Dashboard / counts ─────────────────────────────────────────────────────────
export interface DashboardStats {
  partCount: number;
  totalUnits: number;
  todaySales: number;
  todayOrders: number;
  weekSales: number;
  lowCount: number;
  outCount: number;
  totalUdhaar: number;
  dueCustomers: number;
  inventoryValue: number;
  topMoving: Array<{ itemId: string; name: string; sku: string; photoUri: string; soldQty: number; revenue: number; price: number }>;
  recentMovements: Array<LedgerEntry & { itemName: string; sku: string }>;
  lowItems: Item[];
  categoryCounts: Array<{ name: string; count: number }>;
}

export async function getDashboardStats(): Promise<DashboardStats> {
  const now = Date.now();
  const tStart = dayStart(now);
  const wStart = tStart - 6 * 86400000;
  const agg = await first<Row>(
    `SELECT COUNT(*) AS parts, COALESCE(SUM(qty),0) AS units,
       COALESCE(SUM(qty*COALESCE(purchase_price,0)),0) AS inv_value FROM items WHERE deleted_at=0`,
  );
  const today = await first<Row>(
    `SELECT COALESCE(SUM(total),0) AS sales, COUNT(*) AS orders FROM invoices WHERE created_at>=?`,
    [tStart],
  );
  const week = await first<Row>(
    'SELECT COALESCE(SUM(total),0) AS sales FROM invoices WHERE created_at>=?',
    [wStart],
  );
  const lowRows = await all<Row>(
    'SELECT * FROM items WHERE deleted_at=0 AND qty<=min_stock_level ORDER BY qty ASC LIMIT 5',
  );
  const lowAll = await all<Row>('SELECT qty,min_stock_level FROM items WHERE deleted_at=0 AND qty<=min_stock_level');
  const udhaar = await first<Row>(
    'SELECT COALESCE(SUM(due_balance),0) AS total FROM customers WHERE deleted_at=0 AND due_balance>0',
  );
  const dueCust = await first<Row>('SELECT COUNT(*) AS c FROM customers WHERE deleted_at=0 AND due_balance>0');
  const topRows = await all<Row>(
    `SELECT item_id, name, sku, SUM(qty) AS sold, SUM(amount) AS rev, price
     FROM invoice_lines WHERE created_at>=? GROUP BY item_id ORDER BY sold DESC LIMIT 5`,
    [wStart],
  );
  const photoOf = new Map<string, string>();
  for (const tr of topRows) {
    const it = await getItem(String(tr.item_id));
    if (it) photoOf.set(it.id, it.photoUri);
  }
  const movements = await listRecentLedger(8);
  const catRows = await all<Row>(
    'SELECT category, COUNT(*) AS c FROM items WHERE deleted_at=0 GROUP BY category',
  );
  const catMap = new Map<string, number>();
  for (const r of catRows) catMap.set(String(r.category || ''), +r.c || 0);
  const cats = await listCategories();
  return {
    partCount: +(agg?.parts || 0),
    totalUnits: +(agg?.units || 0),
    todaySales: +(today?.sales || 0),
    todayOrders: +(today?.orders || 0),
    weekSales: +(week?.sales || 0),
    lowCount: lowAll.length,
    outCount: lowAll.filter((r) => (+r.qty || 0) <= 0).length,
    totalUdhaar: +(udhaar?.total || 0),
    dueCustomers: +(dueCust?.c || 0),
    inventoryValue: +(agg?.inv_value || 0),
    topMoving: topRows.map((r) => ({
      itemId: String(r.item_id), name: String(r.name || ''), sku: String(r.sku || ''),
      photoUri: photoOf.get(String(r.item_id)) || '', soldQty: +r.sold || 0,
      revenue: +r.rev || 0, price: +r.price || 0,
    })),
    recentMovements: movements,
    lowItems: lowRows.map(itemFrom),
    categoryCounts: cats.map((c) => ({ name: c, count: catMap.get(c) || 0 })),
  };
}

export async function getBrandCounts(): Promise<Array<{ name: string; count: number }>> {
  const rows = await all<Row>(
    'SELECT brand, COUNT(*) AS c FROM items WHERE deleted_at=0 GROUP BY brand',
  );
  const map = new Map<string, number>();
  for (const r of rows) map.set(String(r.brand || ''), +r.c || 0);
  const opts = await listBrandOptions();
  return opts.map((name) => ({ name, count: map.get(name) || 0 }));
}

// ── Customers & Khata (Udhaar) ─────────────────────────────────────────────────
async function recalcCustomerDueInTx(customerId: string): Promise<number> {
  const c = await first<Row>('SELECT opening_due FROM customers WHERE id=?', [customerId]);
  if (!c) return 0;
  const s = await first<{ s: number }>(
    'SELECT COALESCE(SUM(amount),0) AS s FROM khata_entries WHERE customer_id=?',
    [customerId],
  );
  const due = round2((+c.opening_due || 0) + (s ? (+s.s || 0) : 0));
  await run('UPDATE customers SET due_balance=?, updated_at=? WHERE id=?', [due, Date.now(), customerId]);
  const row = await first<Row>('SELECT * FROM customers WHERE id=?', [customerId]);
  if (row) await enqueueInTx('customers', customerId, 'upsert', row);
  return due;
}

export async function listCustomers(search = ''): Promise<Customer[]> {
  const like = `%${escapeLike(search.trim())}%`;
  const rows = await all<Row>(
    `SELECT * FROM customers WHERE deleted_at=0 AND (?='' OR name LIKE ? ESCAPE '\\' OR phone LIKE ? ESCAPE '\\')
     ORDER BY due_balance DESC, name ASC`,
    [search.trim(), like, like],
  );
  return rows.map(customerFrom);
}

export async function getCustomer(id: string): Promise<Customer | null> {
  const r = await first<Row>('SELECT * FROM customers WHERE id=? AND deleted_at=0', [id]);
  return r ? customerFrom(r) : null;
}

export async function createCustomer(input: {
  name: string; phone?: string; address?: string; type?: string; gstin?: string; openingDue?: number;
}, user: string): Promise<Customer> {
  const now = Date.now();
  const id = uid();
  const cust: Customer = {
    id, name: input.name.trim(), phone: (input.phone || '').trim(), address: input.address || '',
    type: input.type || 'Retail', gstin: input.gstin || '',
    openingDue: round2(input.openingDue || 0), dueBalance: round2(input.openingDue || 0),
    shopId: LOCAL_SHOP_ID, createdAt: now, updatedAt: now, deletedAt: 0,
  };
  await withTx(async () => {
    await run(
      'INSERT INTO customers(id,name,phone,address,type,gstin,opening_due,due_balance,shop_id,created_at,updated_at,deleted_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,0)',
      [id, cust.name, cust.phone, cust.address, cust.type, cust.gstin, cust.openingDue, cust.dueBalance, cust.shopId, now, now],
    );
    if (cust.openingDue !== 0) {
      const kid = uid();
      await run(
        'INSERT INTO khata_entries(id,customer_id,invoice_id,type,amount,mode,note,created_by,shop_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)',
        [kid, id, '', 'OPENING', cust.openingDue, 'Credit', 'Opening udhaar balance', user, LOCAL_SHOP_ID, now],
      );
      const krow = await first<Row>('SELECT * FROM khata_entries WHERE id=?', [kid]);
      if (krow) await enqueueInTx('khata_entries', kid, 'upsert', krow);
      await recalcCustomerDueInTx(id);
    }
    const row = await first<Row>('SELECT * FROM customers WHERE id=?', [id]);
    if (row) await enqueueInTx('customers', id, 'upsert', row);
  });
  void user;
  const saved = await getCustomer(id);
  return saved || cust;
}

export async function updateCustomer(id: string, patch: Partial<Customer>): Promise<Customer> {
  const cur = await getCustomer(id);
  if (!cur) throw new Error('Customer not found');
  const next: Customer = { ...cur, ...patch, id: cur.id };
  await withTx(async () => {
    await run(
      'UPDATE customers SET name=?,phone=?,address=?,type=?,gstin=?,opening_due=?,updated_at=? WHERE id=?',
      [next.name, next.phone, next.address, next.type, next.gstin, next.openingDue, Date.now(), id],
    );
    await recalcCustomerDueInTx(id);
    const row = await first<Row>('SELECT * FROM customers WHERE id=?', [id]);
    if (row) await enqueueInTx('customers', id, 'upsert', row);
  });
  const saved = await getCustomer(id);
  return saved || next;
}

export async function deleteCustomer(id: string): Promise<void> {
  const c = await getCustomer(id);
  if (!c) return;
  if (c.dueBalance > 0) throw new Error('Customer has outstanding udhaar — record payment first');
  await withTx(async () => {
    await run('UPDATE customers SET deleted_at=?, updated_at=? WHERE id=?', [Date.now(), Date.now(), id]);
    const row = await first<Row>('SELECT * FROM customers WHERE id=?', [id]);
    if (row) await enqueueInTx('customers', id, 'upsert', row); // tombstone propagates
  });
}

export async function getKhataEntries(customerId: string): Promise<KhataEntry[]> {
  const rows = await all<Row>(
    'SELECT * FROM khata_entries WHERE customer_id=? ORDER BY created_at DESC',
    [customerId],
  );
  return rows.map(khataFrom);
}

export async function getCustomerHisab(customerId: string): Promise<{ due: number; paidTotal: number; billedTotal: number }> {
  const c = await getCustomer(customerId);
  const entries = await getKhataEntries(customerId);
  const paidTotal = round2(-entries.filter((e) => e.amount < 0).reduce((s, e) => s + e.amount, 0));
  const billedTotal = round2(entries.filter((e) => e.amount > 0).reduce((s, e) => s + e.amount, 0));
  return { due: c ? c.dueBalance : 0, paidTotal, billedTotal };
}

/** Adds a due-side or payment-side khata entry and reallocates invoice payments FIFO. */
export async function recordKhataPayment(
  customerId: string, amount: number, mode: string, note: string, user: string,
): Promise<number> {
  const amt = round2(amount);
  if (!(amt > 0)) throw new Error('Enter a payment amount greater than 0');
  const cust0 = await getCustomer(customerId);
  if (!cust0) throw new Error('Customer not found');
  let invoiceIdUsed = '';
  await withTx(async () => {
    // Re-check inside the transaction: a concurrent payment must not let the
    // total paid exceed the due (the read above may already be stale).
    const cust = await getCustomer(customerId);
    if (!cust) throw new Error('Customer not found');
    if (amt > cust.dueBalance + 0.001 && cust.dueBalance >= 0) {
      throw new Error(`Payment cannot exceed due balance of ₹${cust.dueBalance}`);
    }
    const kid = uid();
    await run(
      'INSERT INTO khata_entries(id,customer_id,invoice_id,type,amount,mode,note,created_by,shop_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)',
      [kid, customerId, '', 'PAYMENT', -amt, mode, note || 'Udhaar payment', user, LOCAL_SHOP_ID, Date.now()],
    );
    const krow = await first<Row>('SELECT * FROM khata_entries WHERE id=?', [kid]);
    if (krow) await enqueueInTx('khata_entries', kid, 'upsert', krow);
    // FIFO allocate against oldest unpaid invoices of this customer.
    let remaining = amt;
    const invs = await all<Row>(
      `SELECT * FROM invoices WHERE customer_id=? AND status<>'Paid' ORDER BY created_at ASC`,
      [customerId],
    );
    for (const inv of invs) {
      if (remaining <= 0.001) break;
      const dueInv = round2((+inv.total || 0) - (+inv.paid_amount || 0));
      if (dueInv <= 0) continue;
      const pay = Math.min(dueInv, remaining);
      const newPaid = round2((+inv.paid_amount || 0) + pay);
      const newStatus: InvoiceStatus = newPaid >= (+inv.total || 0) - 0.001 ? 'Paid' : 'Partial';
      await run('UPDATE invoices SET paid_amount=?, status=?, updated_at=? WHERE id=?', [newPaid, newStatus, Date.now(), inv.id]);
      const irow = await first<Row>('SELECT * FROM invoices WHERE id=?', [inv.id]);
      if (irow) await enqueueInTx('invoices', inv.id, 'upsert', irow);
      if (!invoiceIdUsed) invoiceIdUsed = String(inv.id);
      remaining = round2(remaining - pay);
    }
    await recalcCustomerDueInTx(customerId);
  });
  void invoiceIdUsed;
  const after = await getCustomer(customerId);
  return after ? after.dueBalance : 0;
}

export async function addKhataEntry(
  customerId: string, deltaAmount: number, note: string, user: string,
): Promise<number> {
  const amt = round2(deltaAmount);
  if (amt === 0) throw new Error('Enter an amount');
  await withTx(async () => {
    const kid = uid();
    await run(
      'INSERT INTO khata_entries(id,customer_id,invoice_id,type,amount,mode,note,created_by,shop_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)',
      [kid, customerId, '', amt > 0 ? 'ADJUSTMENT' : 'PAYMENT', amt, amt > 0 ? 'Credit' : 'Cash', note, user, LOCAL_SHOP_ID, Date.now()],
    );
    const krow = await first<Row>('SELECT * FROM khata_entries WHERE id=?', [kid]);
    if (krow) await enqueueInTx('khata_entries', kid, 'upsert', krow);
    await recalcCustomerDueInTx(customerId);
  });
  const after = await getCustomer(customerId);
  return after ? after.dueBalance : 0;
}

// ── Invoices ───────────────────────────────────────────────────────────────────
export interface CreateInvoiceInput {
  customerId: string; // '' = walk-in
  customerName: string;
  customerPhone: string;
  lines: Array<{ itemId: string; qty: number; price?: number }>;
  // Legacy callers may still pass these; billing ignores them — no GST is
  // added anywhere and no GSTIN is printed on invoices.
  customerGstin?: string;
  discount: number;
  paidAmount: number;
  paymentMode: string;
  intraState?: boolean;
  notes?: string;
  user: string;
}

export async function createInvoice(input: CreateInvoiceInput): Promise<Invoice> {
  if (!input.lines.length) throw new Error('Cart is empty');
  const now = Date.now();
  let created: Invoice | null = null;
  await withTx(async () => {
    // Resolve lines + stock guard BEFORE any mutation.
    interface RL { item: Item; qty: number; gross: number; price: number }
    const resolved: RL[] = [];
    let subtotal = 0;
    for (const l of input.lines) {
      const item = await getItem(l.itemId);
      if (!item) throw new Error('A cart item no longer exists — review the cart');
      const qty = Math.floor(l.qty);
      if (!isFinite(qty) || qty <= 0) throw new Error(`Invalid qty for ${item.name}`);
      if (qty > item.qty) throw new Error(`OVERSELL: only ${item.qty} pcs of ${item.name} in stock`);
      const unit = l.price !== undefined && l.price >= 0 ? round2(l.price) : item.sellingPrice;
      const gross = round2(unit * qty);
      subtotal = round2(subtotal + gross);
      resolved.push({ item, qty, gross, price: unit });
    }
    const discount = Math.max(0, Math.min(round2(isFinite(input.discount) ? input.discount : 0), subtotal));
    // Plain billing: total = Σ(price × qty) − discount. No GST component.
    // Legacy tax columns are written as 0 and stay dormant/unused.
    const taxableTotal = round2(subtotal - discount);

    const cgst = 0, sgst = 0, igst = 0, gstTotal = 0;
    const lineRows: Array<Row & { rl: RL }> = [];
    const shares = discountShares(resolved.map((r) => r.gross), discount);
    for (let li = 0; li < resolved.length; li++) {
      const rl = resolved[li];
      const share = shares[li] || 0;
      const taxable = round2(rl.gross - share);
      lineRows.push({
        rl, discountShare: round2(share), taxable,
        cgst: 0, sgst: 0, igst: 0, gst: 0,
      } as Row & { rl: RL });
    }
    const total = taxableTotal;
    const paidAmount = Math.min(Math.max(0, round2(input.paidAmount || 0)), total);
    const status: InvoiceStatus = paidAmount >= total - 0.001 ? 'Paid' : paidAmount > 0 ? 'Partial' : 'Pending';

    const counterRow = await first<Row>("SELECT value FROM settings WHERE key='invoice_counter'");
    const nextNo = (+(counterRow?.value || 0)) + 1;
    await setSetting('invoice_counter', String(nextNo));
    const invoiceNo = `HSH-${String(nextNo).padStart(4, '0')}`;

    const invId = uid();
    await run(
      `INSERT INTO invoices(id,invoice_no,customer_id,customer_name,customer_phone,customer_gstin,subtotal,discount,
        taxable,cgst,sgst,igst,gst_total,total,paid_amount,paid_at_sale,payment_mode,status,intra_state,
        photo_uri,notes,created_by,shop_id,created_at,updated_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [invId, invoiceNo, input.customerId || '', input.customerName || 'Walk-in Customer',
        input.customerPhone || '', '', subtotal, discount, taxableTotal, cgst, sgst, igst, gstTotal,
        total, paidAmount, paidAmount, input.paymentMode || 'Cash', status, 1,
        '', input.notes || '', input.user, LOCAL_SHOP_ID, now, now],
    );
    for (const lr of lineRows) {
      const lid = uid();
      const amount = lr.taxable;
      await run(
        `INSERT INTO invoice_lines(id,invoice_id,item_id,name,sku,qty,price,purchase_price,gst_rate,
          discount_share,taxable,cgst,sgst,igst,amount,shop_id,created_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [lid, invId, lr.rl.item.id, lr.rl.item.name, lr.rl.item.sku, lr.rl.qty,
          lr.rl.price, lr.rl.item.purchasePrice, 0,
          lr.discountShare, lr.taxable, lr.cgst, lr.sgst, lr.igst, amount,
          LOCAL_SHOP_ID, now],
      );
      const lrow = await first<Row>('SELECT * FROM invoice_lines WHERE id=?', [lid]);
      if (lrow) await enqueueInTx('invoice_lines', lid, 'upsert', lrow);
      await adjustInTx(lr.rl.item.id, -lr.rl.qty, 'SALE', 'invoice', invId, `Sold ${invoiceNo}`, input.user);
    }
    const invRow = await first<Row>('SELECT * FROM invoices WHERE id=?', [invId]);
    if (invRow) await enqueueInTx('invoices', invId, 'upsert', invRow);

    if (input.customerId) {
      const kid = uid();
      await run(
        'INSERT INTO khata_entries(id,customer_id,invoice_id,type,amount,mode,note,created_by,shop_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)',
        [kid, input.customerId, invId, 'SALE_DUE', total, 'Credit', `Invoice ${invoiceNo}`, input.user, LOCAL_SHOP_ID, now],
      );
      const krow = await first<Row>('SELECT * FROM khata_entries WHERE id=?', [kid]);
      if (krow) await enqueueInTx('khata_entries', kid, 'upsert', krow);
      if (paidAmount > 0) {
        const pid = uid();
        await run(
          'INSERT INTO khata_entries(id,customer_id,invoice_id,type,amount,mode,note,created_by,shop_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)',
          [pid, input.customerId, invId, 'PAYMENT', -paidAmount, input.paymentMode || 'Cash', `Paid at billing ${invoiceNo}`, input.user, LOCAL_SHOP_ID, now],
        );
        const prow = await first<Row>('SELECT * FROM khata_entries WHERE id=?', [pid]);
        if (prow) await enqueueInTx('khata_entries', pid, 'upsert', prow);
      }
      await recalcCustomerDueInTx(input.customerId);
    }
    const saved = await first<Row>('SELECT * FROM invoices WHERE id=?', [invId]);
    created = saved ? invoiceFrom(saved) : null;
  });
  if (!created) throw new Error('Invoice was not created');
  return created;
}

export async function listInvoices(search = '', limit = 100): Promise<Invoice[]> {
  const like = `%${escapeLike(search.trim())}%`;
  const rows = await all<Row>(
    `SELECT * FROM invoices WHERE (?='' OR invoice_no LIKE ? ESCAPE '\\' OR customer_name LIKE ? ESCAPE '\\' OR customer_phone LIKE ? ESCAPE '\\')
     ORDER BY created_at DESC LIMIT ?`,
    [search.trim(), like, like, like, limit],
  );
  return rows.map(invoiceFrom);
}

export async function getInvoice(id: string): Promise<Invoice | null> {
  const r = await first<Row>('SELECT * FROM invoices WHERE id=?', [id]);
  return r ? invoiceFrom(r) : null;
}

export async function getInvoiceLines(invoiceId: string): Promise<InvoiceLine[]> {
  const rows = await all<Row>('SELECT * FROM invoice_lines WHERE invoice_id=? ORDER BY created_at ASC', [invoiceId]);
  return rows.map(lineFrom);
}

export async function attachInvoicePhoto(invoiceId: string, uri: string): Promise<void> {
  await withTx(async () => {
    await run('UPDATE invoices SET photo_uri=?, updated_at=? WHERE id=?', [uri, Date.now(), invoiceId]);
    const row = await first<Row>('SELECT * FROM invoices WHERE id=?', [invoiceId]);
    if (row) await enqueueInTx('invoices', invoiceId, 'upsert', row);
  });
}

/** Pay against a (possibly walk-in) invoice directly — no khata customer needed. */
export async function applyInvoicePayment(
  invoiceId: string, amount: number, mode: string, user: string,
): Promise<Invoice> {
  const amt = round2(amount);
  if (!(amt > 0)) throw new Error('Enter an amount greater than 0');
  const inv0 = await getInvoice(invoiceId);
  if (!inv0) throw new Error('Invoice not found');
  await withTx(async () => {
    // Re-read inside the transaction so a double-tap / concurrent payment
    // cannot both pass the due check against the same stale paid amount.
    const inv = await getInvoice(invoiceId);
    if (!inv) throw new Error('Invoice not found');
    const due = round2(inv.total - inv.paidAmount);
    if (amt > due + 0.001) throw new Error(`Amount exceeds invoice due of ₹${due}`);
    const newPaid = round2(inv.paidAmount + amt);
    const status: InvoiceStatus = newPaid >= inv.total - 0.001 ? 'Paid' : 'Partial';
    await run('UPDATE invoices SET paid_amount=?, status=?, updated_at=? WHERE id=?', [newPaid, status, Date.now(), invoiceId]);
    const row = await first<Row>('SELECT * FROM invoices WHERE id=?', [invoiceId]);
    if (row) await enqueueInTx('invoices', invoiceId, 'upsert', row);
    if (inv.customerId) {
      const kid = uid();
      await run(
        'INSERT INTO khata_entries(id,customer_id,invoice_id,type,amount,mode,note,created_by,shop_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)',
        [kid, inv.customerId, invoiceId, 'PAYMENT', -amt, mode, `Payment for ${inv.invoiceNo}`, user, LOCAL_SHOP_ID, Date.now()],
      );
      const krow = await first<Row>('SELECT * FROM khata_entries WHERE id=?', [kid]);
      if (krow) await enqueueInTx('khata_entries', kid, 'upsert', krow);
      await recalcCustomerDueInTx(inv.customerId);
    }
  });
  const after = await getInvoice(invoiceId);
  if (!after) throw new Error('Invoice not found');
  return after;
}

// ── Suppliers & Purchase Orders ────────────────────────────────────────────────
export async function listSuppliers(search = ''): Promise<Supplier[]> {
  const like = `%${escapeLike(search.trim())}%`;
  const rows = await all<Row>(
    `SELECT * FROM suppliers WHERE deleted_at=0 AND (?='' OR name LIKE ? ESCAPE '\\' OR phone LIKE ? ESCAPE '\\' OR gstin LIKE ? ESCAPE '\\')
     ORDER BY name ASC`,
    [search.trim(), like, like, like],
  );
  return rows.map(supplierFrom);
}
export async function getSupplier(id: string): Promise<Supplier | null> {
  const r = await first<Row>('SELECT * FROM suppliers WHERE id=? AND deleted_at=0', [id]);
  return r ? supplierFrom(r) : null;
}
export async function createSupplier(input: { name: string; phone?: string; email?: string; address?: string; gstin?: string }, _user: string): Promise<Supplier> {
  const now = Date.now();
  const id = uid();
  const sup: Supplier = {
    id, name: input.name.trim(), phone: input.phone || '', email: input.email || '',
    address: input.address || '', gstin: input.gstin || '',
    shopId: LOCAL_SHOP_ID, createdAt: now, updatedAt: now, deletedAt: 0,
  };
  await withTx(async () => {
    await run(
      'INSERT INTO suppliers(id,name,phone,email,address,gstin,shop_id,created_at,updated_at,deleted_at) VALUES(?,?,?,?,?,?,?,?,?,0)',
      [id, sup.name, sup.phone, sup.email, sup.address, sup.gstin, sup.shopId, now, now],
    );
    const row = await first<Row>('SELECT * FROM suppliers WHERE id=?', [id]);
    if (row) await enqueueInTx('suppliers', id, 'upsert', row);
  });
  void _user;
  return sup;
}
export async function updateSupplier(id: string, patch: Partial<Supplier>): Promise<Supplier> {
  const cur = await getSupplier(id);
  if (!cur) throw new Error('Supplier not found');
  const next = { ...cur, ...patch, id: cur.id };
  await withTx(async () => {
    await run('UPDATE suppliers SET name=?,phone=?,email=?,address=?,gstin=?,updated_at=? WHERE id=?',
      [next.name, next.phone, next.email, next.address, next.gstin, Date.now(), id]);
    await run('UPDATE purchase_orders SET supplier_name=? WHERE supplier_id=?', [next.name, id]);
    const row = await first<Row>('SELECT * FROM suppliers WHERE id=?', [id]);
    if (row) await enqueueInTx('suppliers', id, 'upsert', row);
  });
  const saved = await getSupplier(id);
  return saved || next;
}
export async function deleteSupplier(id: string): Promise<void> {
  await withTx(async () => {
    await run('UPDATE suppliers SET deleted_at=?, updated_at=? WHERE id=?', [Date.now(), Date.now(), id]);
    const row = await first<Row>('SELECT * FROM suppliers WHERE id=?', [id]);
    if (row) await enqueueInTx('suppliers', id, 'upsert', row); // tombstone propagates
  });
}

export interface POLineInput { itemId?: string; name: string; sku?: string; qty: number; purchasePrice: number; sellingPrice?: number; gstRate?: number }

export async function createPO(
  supplierId: string, supplierName: string, lines: POLineInput[], notes: string, _user: string,
): Promise<PurchaseOrder> {
  if (!lines.length) throw new Error('Add at least one PO line');
  const now = Date.now();
  let created: PurchaseOrder | null = null;
  await withTx(async () => {
    const counterRow = await first<Row>("SELECT value FROM settings WHERE key='po_counter'");
    const nextNo = (+(counterRow?.value || 0)) + 1;
    await setSetting('po_counter', String(nextNo));
    const poNo = `PO-${String(nextNo).padStart(4, '0')}`;
    const total = round2(lines.reduce((s, l) => s + l.purchasePrice * Math.floor(l.qty), 0));
    const id = uid();
    await run(
      'INSERT INTO purchase_orders(id,po_no,supplier_id,supplier_name,status,total,notes,shop_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)',
      [id, poNo, supplierId || '', supplierName || 'Local Purchase', 'Open', total, notes || '', LOCAL_SHOP_ID, now, now],
    );
    for (const l of lines) {
      const lid = uid();
      await run(
        `INSERT INTO po_lines(id,po_id,item_id,name,sku,qty_ordered,qty_received,purchase_price,
          selling_price,gst_rate,shop_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [lid, id, l.itemId || '', l.name.trim(), (l.sku || '').trim(), Math.floor(l.qty), 0,
          round2(l.purchasePrice), round2(l.sellingPrice || 0), l.gstRate ?? 0, LOCAL_SHOP_ID, now, now],
      );
      const row = await first<Row>('SELECT * FROM po_lines WHERE id=?', [lid]);
      if (row) await enqueueInTx('po_lines', lid, 'upsert', row);
    }
    const row = await first<Row>('SELECT * FROM purchase_orders WHERE id=?', [id]);
    if (row) await enqueueInTx('purchase_orders', id, 'upsert', row);
    created = row ? poFrom(row) : null;
  });
  void _user;
  if (!created) throw new Error('PO was not created');
  return created;
}

export async function listPOs(): Promise<PurchaseOrder[]> {
  const rows = await all<Row>('SELECT * FROM purchase_orders ORDER BY created_at DESC');
  return rows.map(poFrom);
}
export async function getPOLines(poId: string): Promise<POLine[]> {
  const rows = await all<Row>('SELECT * FROM po_lines WHERE po_id=? ORDER BY created_at ASC', [poId]);
  return rows.map(poLineFrom);
}

async function refreshPOStatusInTx(poId: string): Promise<void> {
  const lines = await all<Row>('SELECT qty_ordered,qty_received FROM po_lines WHERE po_id=?', [poId]);
  const ordered = lines.reduce((s, l) => s + (+l.qty_ordered || 0), 0);
  const received = lines.reduce((s, l) => s + (+l.qty_received || 0), 0);
  const status: POStatus = received <= 0 ? 'Open' : received >= ordered ? 'Received' : 'Partially Received';
  await run('UPDATE purchase_orders SET status=?, updated_at=? WHERE id=?', [status, Date.now(), poId]);
  const row = await first<Row>('SELECT * FROM purchase_orders WHERE id=?', [poId]);
  if (row) await enqueueInTx('purchase_orders', poId, 'upsert', row);
}

/** Receives qty against a PO line: creates the part if it does not exist yet, then stock-in. */
export async function receivePOLine(poLineId: string, qty: number, user: string): Promise<POLine> {
  const q = Math.floor(qty);
  if (!isFinite(q) || q <= 0) throw new Error('Enter qty to receive');
  let result: POLine | null = null;
  await withTx(async () => {
    const lrow = await first<Row>('SELECT * FROM po_lines WHERE id=?', [poLineId]);
    if (!lrow) throw new Error('PO line not found');
    const line = poLineFrom(lrow);
    const poRow = await first<Row>('SELECT status FROM purchase_orders WHERE id=?', [line.poId]);
    if (poRow && String(poRow.status) === 'Cancelled') throw new Error('This PO is cancelled — receiving is closed');
    const remaining = line.qtyOrdered - line.qtyReceived;
    if (q > remaining) throw new Error(`Only ${remaining} pcs pending on this line`);
    let itemId = line.itemId;
    if (!itemId) {
      const existing = await findItemBySkuOrName(line.sku, line.name);
      if (existing) {
        itemId = existing.id;
      } else {
        itemId = uid();
        const now = Date.now();
        await run(
          `INSERT INTO items(id,name,sku,oem,barcode,brand,category,car_fitment,purchase_price,selling_price,
            gst_rate,hsn,warranty_months,warehouse,rack,shelf,bin,qty,min_stock_level,photo_uri,
            supplier_id,notes,shop_id,created_at,updated_at,deleted_at)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0)`,
          [itemId, line.name, line.sku || line.name, '', line.sku || '', '', '', '', line.purchasePrice,
            line.sellingPrice || line.purchasePrice, line.gstRate ?? 0, '', 0, '', '', '', '', 0, 5, '', '', '',
            LOCAL_SHOP_ID, now, now],
        );
        await run(
          'INSERT INTO stock_ledger(id,item_id,delta,qty_after,reason,ref_type,ref_id,note,created_by,shop_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
          [uid(), itemId, 0, 0, 'OPENING', 'item', itemId, 'Created from PO', user, LOCAL_SHOP_ID, now],
        );
        const irow = await itemRowInTx(itemId);
        if (irow) await enqueueInTx('items', itemId, 'upsert', irow);
      }
      await run('UPDATE po_lines SET item_id=? WHERE id=?', [itemId, poLineId]);
    }
    await adjustInTx(itemId, q, 'PO_RECEIVE', 'po', line.poId, `Received against PO line`, user);
    await run(
      'UPDATE po_lines SET qty_received=qty_received+?, updated_at=? WHERE id=?',
      [q, Date.now(), poLineId],
    );
    const newRow = await first<Row>('SELECT * FROM po_lines WHERE id=?', [poLineId]);
    if (newRow) await enqueueInTx('po_lines', poLineId, 'upsert', newRow);
    result = newRow ? poLineFrom(newRow) : null;
    await refreshPOStatusInTx(line.poId);
  });
  if (!result) throw new Error('Receive failed');
  return result;
}

export async function cancelPO(poId: string): Promise<void> {
  await withTx(async () => {
    await run("UPDATE purchase_orders SET status='Cancelled', updated_at=? WHERE id=?", [Date.now(), poId]);
    const row = await first<Row>('SELECT * FROM purchase_orders WHERE id=?', [poId]);
    if (row) await enqueueInTx('purchase_orders', poId, 'upsert', row);
  });
}

// ── Supplier invoice (OCR) stock-in ────────────────────────────────────────────
export interface OcrLineInput { name: string; sku?: string; qty: number; purchasePrice: number; sellingPrice?: number; gstRate?: number }
export async function createSupplierInvoiceWithStock(
  supplierId: string, supplierName: string, invoiceNo: string, photoUri: string,
  lines: OcrLineInput[], user: string,
): Promise<{ invoice: SupplierInvoice; createdItems: number; updatedItems: number }> {
  if (!lines.length) throw new Error('No lines to add');
  const now = Date.now();
  const sid = uid();
  const total = round2(lines.reduce((s, l) => s + l.purchasePrice * Math.floor(l.qty), 0));
  let createdItems = 0, updatedItems = 0;
  const inv: SupplierInvoice = {
    id: sid, supplierId: supplierId || '', supplierName: supplierName || 'Local Purchase',
    invoiceNo: invoiceNo || '', photoUri: photoUri || '', total, notes: '',
    shopId: LOCAL_SHOP_ID, createdAt: now,
  };
  await withTx(async () => {
    await run(
      'INSERT INTO supplier_invoices(id,supplier_id,supplier_name,invoice_no,photo_uri,total,notes,shop_id,created_at) VALUES(?,?,?,?,?,?,?,?,?)',
      [sid, inv.supplierId, inv.supplierName, inv.invoiceNo, inv.photoUri, inv.total, '', LOCAL_SHOP_ID, now],
    );
    const srow = await first<Row>('SELECT * FROM supplier_invoices WHERE id=?', [sid]);
    if (srow) await enqueueInTx('supplier_invoices', sid, 'upsert', srow);
    for (const l of lines) {
      const q = Math.floor(l.qty);
      if (q <= 0 || !l.name.trim()) continue;
      const existing = await findItemBySkuOrName(l.sku || '', l.name);
      let itemId: string;
      if (existing) {
        itemId = existing.id;
        updatedItems++;
        await run('UPDATE items SET purchase_price=?, selling_price=CASE WHEN selling_price=0 THEN ? ELSE selling_price END, supplier_id=?, updated_at=? WHERE id=?',
          [round2(l.purchasePrice), round2(l.sellingPrice || l.purchasePrice), supplierId || existing.supplierId, now, itemId]);
      } else {
        itemId = uid();
        createdItems++;
        await run(
          `INSERT INTO items(id,name,sku,oem,barcode,brand,category,car_fitment,purchase_price,selling_price,
            gst_rate,hsn,warranty_months,warehouse,rack,shelf,bin,qty,min_stock_level,photo_uri,
            supplier_id,notes,shop_id,created_at,updated_at,deleted_at)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0)`,
          [itemId, l.name.trim(), (l.sku || l.name).trim(), '', (l.sku || '').trim(), '', '', '',
            round2(l.purchasePrice), round2(l.sellingPrice || l.purchasePrice), l.gstRate ?? 0, '', 0,
            '', '', '', '', 0, 5, '', supplierId || '', '', LOCAL_SHOP_ID, now, now],
        );
        await run(
          'INSERT INTO stock_ledger(id,item_id,delta,qty_after,reason,ref_type,ref_id,note,created_by,shop_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
          [uid(), itemId, 0, 0, 'OPENING', 'item', itemId, 'Created from supplier invoice', user, LOCAL_SHOP_ID, now],
        );
      }
      await adjustInTx(itemId, q, 'SUPPLIER_INVOICE_IN', 'supplier_invoice', sid, `Supplier invoice ${inv.invoiceNo}`, user);
    }
  });
  return { invoice: inv, createdItems, updatedItems };
}

export async function listSupplierInvoices(limit = 30): Promise<SupplierInvoice[]> {
  const rows = await all<Row>('SELECT * FROM supplier_invoices ORDER BY created_at DESC LIMIT ?', [limit]);
  return rows.map((r) => ({
    id: r.id, supplierId: r.supplier_id || '', supplierName: r.supplier_name || '',
    invoiceNo: r.invoice_no || '', photoUri: r.photo_uri || '', total: +r.total || 0,
    notes: r.notes || '', shopId: r.shop_id || LOCAL_SHOP_ID, createdAt: +r.created_at || 0,
  }));
}

export async function recordSupplierPayment(
  supplierId: string, amount: number, mode: string, note: string, user: string,
): Promise<void> {
  const amt = round2(amount);
  if (!(amt > 0)) throw new Error('Enter an amount greater than 0');
  const payable = await getSupplierPayable(supplierId);
  if (amt > payable + 0.001 && payable >= 0) throw new Error(`Payment exceeds payable ${payable}`);
  await withTx(async () => {
    const id = uid();
    await run(
      'INSERT INTO supplier_payments(id,supplier_id,amount,mode,note,created_by,shop_id,created_at) VALUES(?,?,?,?,?,?,?,?)',
      [id, supplierId, amt, mode, note || 'Supplier payment', user, LOCAL_SHOP_ID, Date.now()],
    );
    const row = await first<Row>('SELECT * FROM supplier_payments WHERE id=?', [id]);
    if (row) await enqueueInTx('supplier_payments', id, 'upsert', row);
  });
}

export async function listSupplierPayments(supplierId: string): Promise<SupplierPayment[]> {
  const rows = await all<Row>(
    'SELECT * FROM supplier_payments WHERE supplier_id=? ORDER BY created_at DESC',
    [supplierId],
  );
  return rows.map((r) => ({
    id: r.id, supplierId: r.supplier_id || '', amount: +r.amount || 0, mode: r.mode || '',
    note: r.note || '', createdBy: r.created_by || '', shopId: r.shop_id || LOCAL_SHOP_ID,
    createdAt: +r.created_at || 0,
  }));
}

/** Payable = GRN-received PO value + supplier-bill value − payments made. */
export async function getSupplierPayable(supplierId: string): Promise<number> {
  if (!supplierId) return 0;
  const po = await first<{ v: number }>(
    `SELECT COALESCE(SUM(pl.qty_received * pl.purchase_price),0) AS v
     FROM po_lines pl JOIN purchase_orders po ON po.id = pl.po_id WHERE po.supplier_id=?`,
    [supplierId],
  );
  const bills = await first<{ v: number }>(
    'SELECT COALESCE(SUM(total),0) AS v FROM supplier_invoices WHERE supplier_id=?',
    [supplierId],
  );
  const pays = await first<{ v: number }>(
    'SELECT COALESCE(SUM(amount),0) AS v FROM supplier_payments WHERE supplier_id=?',
    [supplierId],
  );
  return round2((+(po?.v || 0)) + (+(bills?.v || 0)) - (+(pays?.v || 0)));
}

// ── Returns / Warranty ─────────────────────────────────────────────────────────
export interface CreateReturnInput {
  invoiceId: string; itemId: string; qty: number; type: string; reason: string;
  refundAmount: number; restock: boolean; replacementItemId?: string; user: string;
}
export async function createReturn(input: CreateReturnInput): Promise<ReturnRecord> {
  const item = await getItem(input.itemId);
  if (!item) throw new Error('Part not found');
  const qty = Math.floor(input.qty);
  if (!isFinite(qty) || qty <= 0) throw new Error('Enter qty');
  const inv = input.invoiceId ? await getInvoice(input.invoiceId) : null;
  let purchasePrice = item.purchasePrice;
  if (inv) {
    const lines = await getInvoiceLines(inv.id);
    const sold = lines.find((l) => l.itemId === item.id);
    if (sold) {
      purchasePrice = sold.purchasePrice;
      const prevRet = await first<{ q: number }>(
        'SELECT COALESCE(SUM(qty),0) AS q FROM returns WHERE invoice_id=? AND item_id=?', [inv.id, item.id],
      );
      const alreadyReturned = +(prevRet?.q || 0);
      if (qty + alreadyReturned > sold.qty) {
        throw new Error(`Only ${Math.max(0, sold.qty - alreadyReturned)} pcs remain returnable on this invoice (${sold.qty} sold, ${alreadyReturned} already returned)`);
      }
    }
  }
  const expiry = new Date();
  if (inv) expiry.setTime(inv.createdAt);
  expiry.setMonth(expiry.getMonth() + (item.warrantyMonths || 0));
  const now = Date.now();
  const id = uid();
  const rec: ReturnRecord = {
    id, invoiceId: input.invoiceId || '', itemId: item.id, itemName: item.name, sku: item.sku,
    customerId: inv ? inv.customerId : '', customerName: inv ? inv.customerName : '',
    qty, type: input.type, reason: input.reason || '', refundAmount: round2(input.refundAmount || 0),
    purchasePrice, restocked: input.restock ? 1 : 0,
    replacementItemId: input.replacementItemId || '',
    warrantyExpiry: (item.warrantyMonths || 0) > 0 ? expiry.getTime() : 0,
    createdBy: input.user, shopId: LOCAL_SHOP_ID, createdAt: now,
  };
  await withTx(async () => {
    await run(
      `INSERT INTO returns(id,invoice_id,item_id,item_name,sku,customer_id,customer_name,qty,type,
        reason,refund_amount,purchase_price,restocked,replacement_item_id,warranty_expiry,created_by,shop_id,created_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [id, rec.invoiceId, rec.itemId, rec.itemName, rec.sku, rec.customerId, rec.customerName, rec.qty,
        rec.type, rec.reason, rec.refundAmount, rec.purchasePrice, rec.restocked, rec.replacementItemId,
        rec.warrantyExpiry, rec.createdBy, rec.shopId, now],
    );
    const rrow = await first<Row>('SELECT * FROM returns WHERE id=?', [id]);
    if (rrow) await enqueueInTx('returns', id, 'upsert', rrow);
    if (input.restock) {
      await adjustInTx(item.id, qty, 'RETURN_IN', 'return', id, `${input.type}: ${input.reason}`, input.user);
    }
    if (inv && inv.customerId && rec.refundAmount > 0) {
      const kid = uid();
      await run(
        'INSERT INTO khata_entries(id,customer_id,invoice_id,type,amount,mode,note,created_by,shop_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)',
        [kid, inv.customerId, inv.id, 'RETURN', -rec.refundAmount, 'Cash', `Return refund ${inv.invoiceNo}`, input.user, LOCAL_SHOP_ID, now],
      );
      const krow = await first<Row>('SELECT * FROM khata_entries WHERE id=?', [kid]);
      if (krow) await enqueueInTx('khata_entries', kid, 'upsert', krow);
      await recalcCustomerDueInTx(inv.customerId);
    }
  });
  return rec;
}
export async function listReturns(limit = 50): Promise<ReturnRecord[]> {
  const rows = await all<Row>('SELECT * FROM returns ORDER BY created_at DESC LIMIT ?', [limit]);
  return rows.map(returnFrom);
}

// ── Locations & Transfers ──────────────────────────────────────────────────────
export async function listLocations(): Promise<LocationNode[]> {
  const rows = await all<Row>("SELECT * FROM locations WHERE COALESCE(deleted_at,0)=0 ORDER BY path ASC");
  return rows.map((r) => ({
    id: r.id, type: r.type || '', name: r.name || '', path: r.path || '',
    shopId: r.shop_id || LOCAL_SHOP_ID, createdAt: +r.created_at || 0,
  }));
}
export async function createLocation(type: string, name: string, parentPath: string): Promise<LocationNode> {
  const clean = name.trim();
  if (!clean) throw new Error('Location name required');
  const path = parentPath ? `${parentPath} › ${clean}` : clean;
  const id = uid();
  const node: LocationNode = { id, type, name: clean, path, shopId: LOCAL_SHOP_ID, createdAt: Date.now() };
  await withTx(async () => {
    await run('INSERT INTO locations(id,type,name,path,shop_id,created_at,updated_at,deleted_at) VALUES(?,?,?,?,?,?,?,0)',
      [id, type, clean, path, LOCAL_SHOP_ID, node.createdAt, node.createdAt]);
    const row = await first<Row>('SELECT * FROM locations WHERE id=?', [id]);
    if (row) await enqueueInTx('locations', id, 'upsert', row);
  });
  return node;
}
export async function deleteLocation(id: string): Promise<void> {
  await withTx(async () => {
    const now = Date.now();
    await run('UPDATE locations SET deleted_at=?, updated_at=? WHERE id=?', [now, now, id]);
    const row = await first<Row>('SELECT * FROM locations WHERE id=?', [id]);
    if (row) await enqueueInTx('locations', id, 'upsert', row); // tombstone propagates
  });
}
export async function getLocationCounts(): Promise<Array<{ node: LocationNode; parts: number; units: number }>> {
  const nodes = await listLocations();
  const items = await listItems({});
  return nodes.map((node) => {
    let parts = 0, units = 0;
    for (const it of items) {
      const p = locationPath(it);
      if (p === node.path || p.startsWith(node.path + ' › ') || (node.type === 'Warehouse' && it.warehouse === node.name)) {
        parts++; units += it.qty;
      }
    }
    return { node, parts, units };
  });
}

export interface TransferInput { warehouse: string; rack: string; shelf: string; bin: string }
export async function transferStock(
  itemId: string, qty: number, to: TransferInput, note: string, user: string,
): Promise<{ movedItemId: string; split: boolean }> {
  const q = Math.floor(qty);
  if (q <= 0) throw new Error('Enter qty to transfer');
  const item = await getItem(itemId);
  if (!item) throw new Error('Part not found');
  if (q > item.qty) throw new Error(`Only ${item.qty} pcs available to transfer`);
  const fromPath = locationPath(item);
  const toPath = [to.warehouse, to.rack, to.shelf, to.bin].filter(Boolean).join(' › ');
  if (fromPath === toPath) throw new Error('Target location is the same as current location');
  const now = Date.now();
  let movedItemId = itemId;
  let split = false;
  await withTx(async () => {
    if (q === item.qty) {
      // Full move: update the part's location, audit with an OUT/IN pair (net 0).
      await run('UPDATE items SET warehouse=?,rack=?,shelf=?,bin=?,updated_at=? WHERE id=?',
        [to.warehouse, to.rack, to.shelf, to.bin, now, itemId]);
      await adjustInTx(itemId, -q, 'TRANSFER_OUT', 'transfer', itemId, `To ${toPath} — ${note}`, user);
      await adjustInTx(itemId, q, 'TRANSFER_IN', 'transfer', itemId, `From ${fromPath} — ${note}`, user);
    } else {
      // Partial: clone a lot at the target location, ledger TRANSFER_OUT/IN.
      split = true;
      const cloneId = uid();
      await run(
        `INSERT INTO items(id,name,sku,oem,barcode,brand,category,car_fitment,purchase_price,selling_price,
          gst_rate,hsn,warranty_months,warehouse,rack,shelf,bin,qty,min_stock_level,photo_uri,
          supplier_id,notes,shop_id,created_at,updated_at,deleted_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0)`,
        [cloneId, item.name, item.sku, item.oem, item.barcode, item.brand, item.category, item.carFitment,
          item.purchasePrice, item.sellingPrice, item.gstRate, item.hsn, item.warrantyMonths,
          to.warehouse, to.rack, to.shelf, to.bin, 0, item.minStockLevel, item.photoUri,
          item.supplierId, item.notes, item.shopId, now, now],
      );
      await run(
        'UPDATE items SET sub_category=?,unit=?,mrp=?,make=?,model=?,year=?,variant_engine=? WHERE id=?',
        [item.subCategory, item.unit, item.mrp, item.make, item.model, item.year, item.variantEngine, cloneId],
      );
      await run(
        'INSERT INTO stock_ledger(id,item_id,delta,qty_after,reason,ref_type,ref_id,note,created_by,shop_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
        [uid(), cloneId, 0, 0, 'OPENING', 'item', cloneId, `Split lot from ${fromPath}`, user, LOCAL_SHOP_ID, now],
      );
      const crow = await itemRowInTx(cloneId);
      if (crow) await enqueueInTx('items', cloneId, 'upsert', crow);
      await adjustInTx(itemId, -q, 'TRANSFER_OUT', 'transfer', cloneId, `To ${toPath} — ${note}`, user);
      await adjustInTx(cloneId, q, 'TRANSFER_IN', 'transfer', itemId, `From ${fromPath} — ${note}`, user);
      movedItemId = cloneId;
    }
    const tid = uid();
    await run('INSERT INTO stock_transfers(id,item_id,item_name,qty,from_path,to_path,note,shop_id,created_at) VALUES(?,?,?,?,?,?,?,?,?)',
      [tid, movedItemId, item.name, q, fromPath, toPath, note, LOCAL_SHOP_ID, now]);
    const trow = await first<Row>('SELECT * FROM stock_transfers WHERE id=?', [tid]);
    if (trow) await enqueueInTx('stock_transfers', tid, 'upsert', trow);
  });
  return { movedItemId, split };
}
export async function listTransfers(limit = 30): Promise<StockTransfer[]> {
  const rows = await all<Row>('SELECT * FROM stock_transfers ORDER BY created_at DESC LIMIT ?', [limit]);
  return rows.map((r) => ({
    id: r.id, itemId: r.item_id || '', itemName: r.item_name || '', qty: +r.qty || 0,
    fromPath: r.from_path || '', toPath: r.to_path || '', note: r.note || '',
    shopId: r.shop_id || LOCAL_SHOP_ID, createdAt: +r.created_at || 0,
  }));
}

// ── Staff ──────────────────────────────────────────────────────────────────────
export async function listStaff(): Promise<StaffMember[]> {
  const rows = await all<Row>('SELECT id,name,pin_hash,role,active,created_at FROM staff ORDER BY created_at ASC');
  return rows.map((r) => ({
    id: r.id, name: r.name || '', pinHash: r.pin_hash || '', role: r.role || 'staff',
    active: +r.active || 0, createdAt: +r.created_at || 0,
  }));
}
export async function createStaff(name: string, pin: string): Promise<StaffMember> {
  const id = uid();
  const member: StaffMember = {
    id, name: name.trim(), pinHash: hashPin(pin, id), role: 'staff', active: 1, createdAt: Date.now(),
  };
  await run('INSERT INTO staff(id,name,pin_hash,role,active,created_at) VALUES(?,?,?,?,1,?)',
    [id, member.name, member.pinHash, 'staff', member.createdAt]);
  return member;
}
export async function setStaffPin(id: string, pin: string): Promise<void> {
  await run('UPDATE staff SET pin_hash=? WHERE id=?', [hashPin(pin, id), id]);
}
export async function setStaffActive(id: string, active: boolean): Promise<void> {
  await run('UPDATE staff SET active=? WHERE id=?', [active ? 1 : 0, id]);
}
export async function verifyStaffPin(id: string, pin: string): Promise<boolean> {
  const m = (await listStaff()).find((s) => s.id === id);
  return !!m && m.active === 1 && m.pinHash === hashPin(pin, id);
}

// ── Cart persistence ───────────────────────────────────────────────────────────
export async function getCart(): Promise<CartLine[]> {
  const raw = await getSetting('cart_json', '[]');
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.filter((l) => l && typeof l.itemId === 'string') : [];
  } catch { return []; }
}
export async function saveCart(lines: CartLine[]): Promise<void> {
  await setSetting('cart_json', JSON.stringify(lines));
}

// ── Earnings (owner-only data; UI gates this, staff never see purchase price) ──
export interface EarningsResult {
  salesGross: number;
  discount: number;
  gstCollected: number;
  totalBilled: number;
  netEarning: number;
  collected: number;
  pendingUdhaar: number;
  returnsTotal: number;
  invoiceCount: number;
  avgBill: number;
  prevSalesGross: number;
  prevTotalBilled: number;
  byCategory: Array<{ name: string; qty: number; revenue: number; profit: number }>;
  topParts: Array<{ name: string; sku: string; qty: number; revenue: number; profit: number }>;
  daily: Array<{ dateKey: string; label: string; sales: number; count: number }>;
  collectedByMode: { Cash: number; UPI: number; Card: number; Credit: number };
  deadStock: Array<{ itemId: string; name: string; sku: string; qty: number; unit: string; costValue: number; lastMovementAt: number }>;
}

export async function getEarnings(fromTs: number, toTs: number): Promise<EarningsResult> {
  const len = Math.max(1, toTs - fromTs);
  const prevFrom = fromTs - len;
  const prevTo = fromTs - 1;
  const invs = await all<Row>('SELECT * FROM invoices WHERE created_at>=? AND created_at<=?', [fromTs, toTs]);
  const prevInvs = await all<Row>('SELECT * FROM invoices WHERE created_at>=? AND created_at<=?', [prevFrom, prevTo]);
  let salesGross = 0, discount = 0, gstCollected = 0, totalBilled = 0;
  const catMap = new Map<string, { qty: number; revenue: number; profit: number }>();
  const partMap = new Map<string, { name: string; sku: string; qty: number; revenue: number; profit: number }>();
  const dayMap = new Map<string, { sales: number; count: number }>();
  let netEarning = 0;
  for (const r of invs) {
    salesGross = round2(salesGross + (+r.subtotal || 0));
    discount = round2(discount + (+r.discount || 0));
    // No GST is collected: legacy gst_total is never summed into earnings.
    totalBilled = round2(totalBilled + (+r.total || 0));
    const dk = toKey(new Date(+r.created_at));
    const d = dayMap.get(dk) || { sales: 0, count: 0 };
    d.sales = round2(d.sales + (+r.total || 0)); d.count += 1;
    dayMap.set(dk, d);
    const lines = await all<Row>('SELECT * FROM invoice_lines WHERE invoice_id=?', [r.id]);
    for (const l of lines) {
      const qty = +l.qty || 0;
      const gross = (+l.price || 0) * qty;
      const profit = gross - (+l.discount_share || 0) - (+l.purchase_price || 0) * qty;
      netEarning += profit;
      const item = await getItem(String(l.item_id));
      const cat = item ? item.category || 'Uncategorised' : 'Uncategorised';
      const c = catMap.get(cat) || { qty: 0, revenue: 0, profit: 0 };
      c.qty += qty; c.revenue = round2(c.revenue + (+l.amount || 0)); c.profit = round2(c.profit + profit);
      catMap.set(cat, c);
      const pk = String(l.item_id);
      const p = partMap.get(pk) || { name: String(l.name || ''), sku: String(l.sku || ''), qty: 0, revenue: 0, profit: 0 };
      p.qty += qty; p.revenue = round2(p.revenue + (+l.amount || 0)); p.profit = round2(p.profit + profit);
      partMap.set(pk, p);
    }
  }
  // Returns inside range reduce earning; restocked units return their cost value.
  const rets = await all<Row>('SELECT * FROM returns WHERE created_at>=? AND created_at<=?', [fromTs, toTs]);
  let returnsTotal = 0;
  for (const r of rets) {
    returnsTotal = round2(returnsTotal + (+r.refund_amount || 0));
    netEarning -= (+r.refund_amount || 0);
    if (+r.restocked === 1) netEarning += (+r.purchase_price || 0) * (+r.qty || 0);
  }
  netEarning = round2(netEarning);
  // Collected in range: at-sale payments on invoices created in range
  // + subsequent khata PAYMENT entries in range that are NOT the at-sale leg.
  // At-sale legs are identifiable: note starts with "Paid at billing".
  let collected = 0;
  const collectedByMode = { Cash: 0, UPI: 0, Card: 0, Credit: 0 };
  const modeKey = (m: string): keyof typeof collectedByMode =>
    m === 'UPI' ? 'UPI' : m === 'Card' ? 'Card' : m === 'Cash' ? 'Cash' : 'Credit';
  for (const r of invs) {
    const amt = +(r.paid_at_sale || 0);
    collected = round2(collected + amt);
    collectedByMode[modeKey(String(r.payment_mode || ''))] = round2(collectedByMode[modeKey(String(r.payment_mode || ''))] + amt);
  }
  const pays = await all<Row>(
    "SELECT amount, mode FROM khata_entries WHERE type='PAYMENT' AND created_at>=? AND created_at<=? AND note NOT LIKE 'Paid at billing%'",
    [fromTs, toTs],
  );
  for (const p of pays) {
    const amt = Math.abs(+p.amount || 0);
    collected = round2(collected + amt);
    collectedByMode[modeKey(String(p.mode || ''))] = round2(collectedByMode[modeKey(String(p.mode || ''))] + amt);
  }
  // Dead stock: units in store with no ledger movement for 90+ days (as of now).
  const nowTs = Date.now();
  const cutoff = nowTs - 90 * 86400000;
  const deadStock: EarningsResult['deadStock'] = [];
  const stocked = await all<Row>('SELECT * FROM items WHERE deleted_at=0 AND qty>0');
  for (const r of stocked) {
    const lm = await first<{ t: number }>(
      'SELECT MAX(created_at) AS t FROM stock_ledger WHERE item_id=?', [r.id],
    );
    const last = lm?.t ? +lm.t : (+r.created_at || 0);
    if (last <= cutoff) {
      deadStock.push({
        itemId: String(r.id), name: String(r.name || ''), sku: String(r.sku || ''),
        qty: +r.qty || 0, unit: String(r.unit || 'pcs'),
        costValue: round2((+r.qty || 0) * (+r.purchase_price || 0)), lastMovementAt: last,
      });
    }
  }
  deadStock.sort((a, b) => b.costValue - a.costValue);
  const udhaar = await first<Row>('SELECT COALESCE(SUM(due_balance),0) AS t FROM customers WHERE deleted_at=0 AND due_balance>0');
  const daily: EarningsResult['daily'] = [];
  const days = Math.min(31, Math.max(1, Math.floor((toTs - fromTs) / 86400000) + 1));
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(toTs - i * 86400000);
    const k = toKey(d);
    const v = dayMap.get(k) || { sales: 0, count: 0 };
    daily.push({ dateKey: k, label: `${d.getDate()} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()]}`, sales: v.sales, count: v.count });
  }
  return {
    salesGross, discount, gstCollected, totalBilled, netEarning, collected,
    pendingUdhaar: +(udhaar?.t || 0), returnsTotal,
    invoiceCount: invs.length,
    avgBill: invs.length ? round2(totalBilled / invs.length) : 0,
    prevSalesGross: round2(prevInvs.reduce((s, r) => s + (+r.subtotal || 0), 0)),
    prevTotalBilled: round2(prevInvs.reduce((s, r) => s + (+r.total || 0), 0)),
    byCategory: [...catMap.entries()].map(([name, v]) => ({ name, ...v })).sort((a, b) => b.revenue - a.revenue),
    topParts: [...partMap.values()].sort((a, b) => b.qty - a.qty).slice(0, 10),
    daily,
    collectedByMode,
    deadStock: deadStock.slice(0, 10),
  };
}

export interface DeadStockItemRow {
  itemId: string; name: string; sku: string; brand: string; category: string;
  qty: number; unit: string; purchasePrice: number; sellingPrice: number;
  costValue: number; lastMovementAt: number; ageDays: number; photoUri: string;
}

/** Every stocked item with no ledger movement for 90+ days (full list, unlike
 *  the top-10 slice inside getEarnings). Rule mirrors getEarnings exactly. */
export async function listDeadStock(thresholdDays = 90): Promise<DeadStockItemRow[]> {
  const nowTs = Date.now();
  const cutoff = nowTs - thresholdDays * 86400000;
  const stocked = await all<Row>('SELECT * FROM items WHERE deleted_at=0 AND qty>0');
  const out: DeadStockItemRow[] = [];
  for (const r of stocked) {
    const lm = await first<{ t: number }>(
      'SELECT MAX(created_at) AS t FROM stock_ledger WHERE item_id=?', [r.id],
    );
    const last = lm?.t ? +lm.t : (+r.created_at || 0);
    if (last && last <= cutoff) {
      out.push({
        itemId: String(r.id), name: String(r.name || ''), sku: String(r.sku || ''),
        brand: String(r.brand || ''), category: String(r.category || ''),
        qty: +r.qty || 0, unit: String(r.unit || 'pcs'),
        purchasePrice: round2(+r.purchase_price || 0), sellingPrice: round2(+r.selling_price || 0),
        costValue: round2((+r.qty || 0) * (+r.purchase_price || 0)),
        lastMovementAt: last,
        ageDays: Math.floor((nowTs - last) / 86400000),
        photoUri: String(r.photo_uri || ''),
      });
    }
  }
  out.sort((a, b) => b.costValue - a.costValue);
  return out;
}

export async function saveDailyClosing(user: string): Promise<DailyClosing> {
  const { from, to } = rangeFor('today');
  const e = await getEarnings(from, to);
  const closing: DailyClosing = {
    id: uid(), closingDate: todayKey(), salesTotal: e.totalBilled, collected: e.collected,
    invoicesCount: e.invoiceCount, returnsTotal: e.returnsTotal, pendingUdhaar: e.pendingUdhaar,
    createdBy: user, createdAt: Date.now(),
  };
  await withTx(async () => {
    await run(
      'INSERT INTO daily_closings(id,closing_date,sales_total,collected,invoices_count,returns_total,pending_udhaar,created_by,created_at) VALUES(?,?,?,?,?,?,?,?,?)',
      [closing.id, closing.closingDate, closing.salesTotal, closing.collected, closing.invoicesCount, closing.returnsTotal, closing.pendingUdhaar, user, closing.createdAt],
    );
    const row = await first<Row>('SELECT * FROM daily_closings WHERE id=?', [closing.id]);
    if (row) await enqueueInTx('daily_closings', closing.id, 'upsert', row);
  });
  return closing;
}
export async function listClosings(limit = 14): Promise<DailyClosing[]> {
  const rows = await all<Row>('SELECT * FROM daily_closings ORDER BY created_at DESC LIMIT ?', [limit]);
  return rows.map((r) => ({
    id: r.id, closingDate: r.closing_date || '', salesTotal: +r.sales_total || 0,
    collected: +r.collected || 0, invoicesCount: +r.invoices_count || 0,
    returnsTotal: +r.returns_total || 0, pendingUdhaar: +r.pending_udhaar || 0,
    createdBy: r.created_by || '', createdAt: +r.created_at || 0,
  }));
}

// ── Outbox access (sync.ts) ────────────────────────────────────────────────────
export async function pendingOutboxCount(): Promise<number> {
  const r = await first<{ c: number }>('SELECT COUNT(*) AS c FROM outbox');
  return r?.c || 0;
}
export async function listOutbox(limit = 500): Promise<Array<{
  id: string; tableName: string; recordId: string; op: string; payload: string; attempts: number; lastError: string; createdAt: number;
}>> {
  const rows = await all<Row>('SELECT * FROM outbox ORDER BY created_at ASC LIMIT ?', [limit]);
  return rows.map((r) => ({
    id: r.id, tableName: r.table_name, recordId: r.record_id, op: r.op,
    payload: r.payload || '{}', attempts: +r.attempts || 0, lastError: r.last_error || '', createdAt: +r.created_at || 0,
  }));
}
export async function deleteOutbox(ids: string[]): Promise<void> {
  if (!ids.length) return;
  const marks = ids.map(() => '?').join(',');
  await run(`DELETE FROM outbox WHERE id IN (${marks})`, ids);
}
export async function bumpOutbox(id: string, error: string): Promise<void> {
  await run('UPDATE outbox SET attempts=attempts+1, last_error=? WHERE id=?', [error.slice(0, 300), id]);
}
export async function purgeCatalogOutbox(): Promise<number> {
  const r = await first<{ c: number }>("SELECT COUNT(*) AS c FROM outbox WHERE table_name='part_catalog'");
  const n = r?.c || 0;
  if (n) await run("DELETE FROM outbox WHERE table_name='part_catalog'");
  return n;
}

export interface OutboxHealth { pending: number; stuck: number; lastError: string; maxAttempts: number }

/** Honest queue health for the Backend card: how many rows wait, how many are
 *  stuck (repeatedly failing), and the most recent error text. */
export async function getOutboxHealth(): Promise<OutboxHealth> {
  const p = await first<{ c: number }>('SELECT COUNT(*) AS c FROM outbox');
  const st = await first<{ c: number; m: number }>('SELECT COUNT(*) AS c, COALESCE(MAX(attempts),0) AS m FROM outbox WHERE attempts >= 8');
  const le = await first<{ last_error: string }>("SELECT last_error FROM outbox WHERE last_error <> '' ORDER BY created_at DESC LIMIT 1");
  return {
    pending: p?.c || 0,
    stuck: st?.c || 0,
    lastError: le?.last_error || '',
    maxAttempts: st?.m || 0,
  };
}

export async function resetOutboxAttempts(): Promise<void> {
  await run('UPDATE outbox SET attempts=0, last_error=\'\'');
}

// ── Backup export / import / clear ─────────────────────────────────────────────
export const BACKUP_TABLES: Record<string, string[]> = {
  items: ITEM_COLUMNS,
  stock_ledger: ['id', 'item_id', 'delta', 'qty_after', 'reason', 'ref_type', 'ref_id', 'note', 'created_by', 'shop_id', 'created_at'],
  customers: ['id', 'name', 'phone', 'address', 'type', 'gstin', 'opening_due', 'due_balance', 'shop_id', 'created_at', 'updated_at', 'deleted_at'],
  khata_entries: ['id', 'customer_id', 'invoice_id', 'type', 'amount', 'mode', 'note', 'created_by', 'shop_id', 'created_at'],
  invoices: ['id', 'invoice_no', 'customer_id', 'customer_name', 'customer_phone', 'customer_gstin', 'subtotal', 'discount', 'taxable', 'cgst', 'sgst', 'igst', 'gst_total', 'total', 'paid_amount', 'paid_at_sale', 'payment_mode', 'status', 'intra_state', 'photo_uri', 'notes', 'created_by', 'shop_id', 'created_at', 'updated_at'],
  invoice_lines: ['id', 'invoice_id', 'item_id', 'name', 'sku', 'qty', 'price', 'purchase_price', 'gst_rate', 'discount_share', 'taxable', 'cgst', 'sgst', 'igst', 'amount', 'shop_id', 'created_at'],
  suppliers: ['id', 'name', 'phone', 'email', 'address', 'gstin', 'shop_id', 'created_at', 'updated_at', 'deleted_at'],
  purchase_orders: ['id', 'po_no', 'supplier_id', 'supplier_name', 'status', 'total', 'notes', 'shop_id', 'created_at', 'updated_at'],
  po_lines: ['id', 'po_id', 'item_id', 'name', 'sku', 'qty_ordered', 'qty_received', 'purchase_price', 'selling_price', 'gst_rate', 'shop_id', 'created_at', 'updated_at'],
  supplier_invoices: ['id', 'supplier_id', 'supplier_name', 'invoice_no', 'photo_uri', 'total', 'notes', 'shop_id', 'created_at'],
  supplier_payments: ['id', 'supplier_id', 'amount', 'mode', 'note', 'created_by', 'shop_id', 'created_at'],
  returns: ['id', 'invoice_id', 'item_id', 'item_name', 'sku', 'customer_id', 'customer_name', 'qty', 'type', 'reason', 'refund_amount', 'purchase_price', 'restocked', 'replacement_item_id', 'warranty_expiry', 'created_by', 'shop_id', 'created_at'],
  locations: ['id', 'type', 'name', 'path', 'shop_id', 'created_at', 'updated_at', 'deleted_at'],
  stock_transfers: ['id', 'item_id', 'item_name', 'qty', 'from_path', 'to_path', 'note', 'shop_id', 'created_at'],
  daily_closings: ['id', 'closing_date', 'sales_total', 'collected', 'invoices_count', 'returns_total', 'pending_udhaar', 'created_by', 'created_at',
    'opening_float', 'counted_cash', 'cash_difference', 'expenses_total', 'refunds_total', 'by_mode_json',
    'locked_at', 'locked_by', 'reopened_count', 'close_note'],
  quotations: ['id', 'quote_no', 'customer_id', 'customer_name', 'customer_phone', 'vehicle_id', 'vehicle_label',
    'lines_json', 'bill_discount', 'sub_total', 'tax_total', 'round_off', 'total', 'gst_enabled', 'intra_state',
    'validity_days', 'valid_until', 'status', 'converted_invoice_id', 'note', 'created_by', 'shop_id',
    'created_at', 'updated_at', 'deleted_at'],
  warranty_records: ['id', 'invoice_id', 'invoice_line_id', 'item_id', 'item_name', 'sku', 'customer_id',
    'customer_name', 'vehicle_id', 'months', 'terms', 'issued_at', 'expires_at', 'status', 'claim_status',
    'replacement_item_id', 'claimed_count', 'note', 'created_by', 'shop_id', 'created_at', 'updated_at', 'deleted_at'],
  warranty_events: ['id', 'warranty_id', 'status', 'from_status', 'reason', 'actor', 'shop_id', 'created_at'],
  vehicle_records: ['id', 'reg_no', 'make', 'model', 'year', 'fuel', 'variant', 'customer_id',
    'customer_name', 'source', 'notes', 'shop_id', 'created_at', 'updated_at', 'deleted_at'],
  expenses: ['id', 'day', 'category', 'amount', 'mode', 'note', 'created_by', 'shop_id', 'created_at'],
  audit_log: ['seq', 'id', 'action', 'entity', 'entity_id', 'actor', 'at', 'before_json', 'after_json',
    'note', 'prev_hash', 'hash', 'shop_id', 'created_at'],
  sync_conflicts: ['id', 'table_name', 'row_id', 'outcome', 'rule', 'loser_json', 'fields_from_remote',
    'resolved', 'resolution', 'actor', 'shop_id', 'created_at', 'resolved_at'],
  part_catalog: ['id', 'code', 'oem', 'sku', 'norm_code', 'norm_oem', 'norm_sku', 'name', 'brand', 'category', 'fitment', 'image_url', 'image_local', 'price', 'currency', 'description', 'source', 'source_url', 'fetched_at', 'updated_at', 'shop_id', 'created_at', 'created_by', 'deleted_at'],
};

export async function exportAllData(): Promise<Record<string, any>> {
  const tables: Record<string, Row[]> = {};
  for (const [t, cols] of Object.entries(BACKUP_TABLES)) {
    tables[t] = await all<Row>(`SELECT ${cols.join(',')} FROM ${t}`);
  }
  const settings = await getAllSettings();
  return {
    app: 'Hashmi',
    format: 'hashmi-backup-v1',
    version: '1.2.9',
    exportedAt: Date.now(),
    tables,
    settings,
  };
}

function insertRowsSql(table: string, cols: string[]): { sql: string } {
  const placeholders = cols.map(() => '?').join(',');
  return { sql: `INSERT OR REPLACE INTO ${table}(${cols.join(',')}) VALUES(${placeholders})` };
}

/** Hard cap for backup import. 32 MB of JSON is far beyond any real shop
 *  backup (a 1,000-part shop exports ~1–2 MB) and keeps a hostile or corrupt
 *  file from exhausting memory during parse/write. Enforced at the picker
 *  (stat before read, services.ts) AND here at the write choke point. */
export const BACKUP_MAX_BYTES = 32 * 1024 * 1024;

export async function importAllData(data: any, mode: 'replace' | 'merge'): Promise<{ counts: Record<string, number> }> {
  if (!data || data.format !== 'hashmi-backup-v1' || !data.tables) {
    throw new Error('This is not a Hashmi backup file');
  }
  if (JSON.stringify(data).length > BACKUP_MAX_BYTES) {
    throw new Error('Backup is too large to import safely (over 32 MB) — nothing was changed.');
  }
  const counts: Record<string, number> = {};
  await withTx(async () => {
    if (mode === 'replace') {
      for (const t of Object.keys(BACKUP_TABLES)) {
        await run(`DELETE FROM ${t}`);
      }
      // Purge pre-import outbox rows: they reference records that may no
      // longer exist after a replace and would push ghost rows on next sync.
      await run('DELETE FROM outbox');
    }
    for (const [t, cols] of Object.entries(BACKUP_TABLES)) {
      const rows: Row[] = Array.isArray(data.tables[t]) ? data.tables[t] : [];
      counts[t] = rows.length;
      const { sql } = insertRowsSql(t, cols);
      for (const r of rows) {
        const params = cols.map((c) => (r[c] === undefined ? null : r[c]));
        await run(sql, params);
      }
    }
    if (data.settings && typeof data.settings === 'object') {
      for (const [k, v] of Object.entries(data.settings)) {
        if (['custom_categories', 'custom_brands', 'language', 'intra_state'].includes(k)) {
          await setSetting(k, String(v));
        }
      }
    }
    // Recompute counters from imported invoice/PO numbers and quantities from ledgers.
    const invRows = await all<Row>('SELECT invoice_no FROM invoices');
    let maxInv = 0;
    for (const r of invRows) {
      const m = /HSH-(\d+)/.exec(String(r.invoice_no || ''));
      if (m) maxInv = Math.max(maxInv, parseInt(m[1], 10));
    }
    await setSetting('invoice_counter', String(maxInv));
    const poRows = await all<Row>('SELECT po_no FROM purchase_orders');
    let maxPo = 0;
    for (const r of poRows) {
      const m = /PO-(\d+)/.exec(String(r.po_no || ''));
      if (m) maxPo = Math.max(maxPo, parseInt(m[1], 10));
    }
    await setSetting('po_counter', String(maxPo));
    const itemRows = await all<Row>('SELECT id FROM items');
    for (const r of itemRows) await recomputeQtyInTx(String(r.id));
    // Re-queue everything for the next cloud push.
    for (const [t, cols] of Object.entries(BACKUP_TABLES)) {
      void cols;
      const rows = await all<Row>(`SELECT * FROM ${t}`);
      for (const r of rows) await enqueueInTx(t, String(r.id), 'upsert', r);
    }
  });
  return { counts };
}

/** CSV import for items / customers / suppliers (headers must match CSV export). */
export async function importCsvRows(table: 'items' | 'customers' | 'suppliers', rows: Record<string, string>[], user: string): Promise<number> {
  let count = 0;
  for (const r of rows) {
    if (table === 'items') {
      const name = (r.name || '').trim();
      if (!name) continue;
      const sku = (r.sku || '').trim();
      const existing = sku ? await getItemByCode(sku) : null;
      const qty = Math.max(0, parseInt(r.qty || '0', 10) || 0);
      if (existing) {
        await updateItem(existing.id, {
          name, brand: r.brand || existing.brand, category: r.category || existing.category,
          purchasePrice: parseFloat(r.purchase_price || '') || existing.purchasePrice,
          sellingPrice: parseFloat(r.selling_price || '') || existing.sellingPrice,
          gstRate: parseFloat(r.gst_rate || '') || existing.gstRate,
          subCategory: r.sub_category || existing.subCategory, unit: r.unit || existing.unit || 'pcs',
          mrp: parseFloat(r.mrp || '') || existing.mrp,
          make: r.make || existing.make, model: r.model || existing.model,
          year: r.year || existing.year, variantEngine: r.variant_engine || existing.variantEngine,
          carFitment: r.car_fitment || existing.carFitment,
          warehouse: r.warehouse || existing.warehouse, rack: r.rack || existing.rack,
          shelf: r.shelf || existing.shelf, bin: r.bin || existing.bin,
        }, user);
        const delta = qty - existing.qty;
        if (delta !== 0) await adjustStock(existing.id, delta, 'ADJUST', 'csv_import', existing.id, 'CSV import correction', user);
      } else {
        await addItem({
          name, sku: sku || name, oem: r.oem || '', barcode: r.barcode || sku,
          brand: r.brand || '', category: r.category || '', carFitment: r.car_fitment || '',
          purchasePrice: parseFloat(r.purchase_price || '') || 0,
          sellingPrice: parseFloat(r.selling_price || '') || 0,
          gstRate: parseFloat(r.gst_rate || '') || 0, hsn: r.hsn || '',
          subCategory: r.sub_category || '', unit: r.unit || 'pcs', mrp: parseFloat(r.mrp || '') || 0,
          make: r.make || '', model: r.model || '', year: r.year || '', variantEngine: r.variant_engine || '',
          warrantyMonths: parseInt(r.warranty_months || '0', 10) || 0,
          warehouse: r.warehouse || '', rack: r.rack || '', shelf: r.shelf || '', bin: r.bin || '',
          minStockLevel: parseInt(r.min_stock_level || '5', 10) || 5,
          notes: r.notes || '',
        }, qty, user);
      }
      count++;
    } else if (table === 'customers') {
      const name = (r.name || '').trim();
      if (!name) continue;
      await createCustomer({
        name, phone: r.phone || '', address: r.address || '', type: r.type || 'Retail',
        gstin: r.gstin || '', openingDue: parseFloat(r.opening_due || '') || 0,
      }, user);
      count++;
    } else {
      const name = (r.name || '').trim();
      if (!name) continue;
      await createSupplier({ name, phone: r.phone || '', email: r.email || '', address: r.address || '', gstin: r.gstin || '' }, user);
      count++;
    }
  }
  return count;
}

export async function clearBusinessData(): Promise<void> {
  await withTx(async () => {
    for (const t of Object.keys(BACKUP_TABLES)) {
      await run(`DELETE FROM ${t}`);
    }
    await run('DELETE FROM outbox');
    await setSetting('invoice_counter', '0');
    await setSetting('po_counter', '0');
    await setSetting('cart_json', '[]');
    await setSetting('sync_last_pull', '{}');
    for (const n of DEFAULT_LOCATION_NODES) {
      await run('INSERT INTO locations(id,type,name,path,shop_id,created_at) VALUES(?,?,?,?,?,?)',
        [uid(), n.type, n.name, n.path, LOCAL_SHOP_ID, Date.now()]);
    }
  });
}

// ── Part catalog (Addendum 5) ──────────────────────────────────────────────────
// A shared knowledge cache SEPARATE from inventory: product facts fetched from
// the internet/link imports/bulk lists, kept locally (works fully offline) and
// synced to Supabase `part_catalog` when configured. Dedupe key = normalized
// code/OEM/SKU (any field matching any field). Local inventory always wins
// over catalog in lookups — catalog only ever suggests candidates.

export interface CatalogEntry {
  id: string; code: string; oem: string; sku: string; name: string; brand: string;
  category: string; fitment: string; imageUrl: string; imageLocal: string;
  price: number; currency: string; description: string;
  source: string; sourceUrl: string; fetchedAt: number; updatedAt: number;
  createdAt: number; createdBy: string;
}

export interface CatalogInput {
  code?: string; oem?: string; sku?: string; name?: string; brand?: string;
  category?: string; fitment?: string; imageUrl?: string; imageLocal?: string;
  price?: number; currency?: string; description?: string;
  source?: string; sourceUrl?: string; fetchedAt?: number;
}

export const CATALOG_COLUMNS = [
  'id', 'code', 'oem', 'sku', 'norm_code', 'norm_oem', 'norm_sku', 'name', 'brand',
  'category', 'fitment', 'image_url', 'image_local', 'price', 'currency', 'description',
  'source', 'source_url', 'fetched_at', 'updated_at', 'shop_id', 'created_at', 'created_by', 'deleted_at',
];

/** Dedupe normalization: trim, uppercase, strip spaces + hyphens (same spirit as lookup). */
export function normalizeCatalogKey(v: string | null | undefined): string {
  return (v || '').trim().toUpperCase().replace(/[\s-]/g, '');
}

function catalogFromRow(r: Row): CatalogEntry {
  return {
    id: String(r.id || ''), code: r.code || '', oem: r.oem || '', sku: r.sku || '',
    name: r.name || '', brand: r.brand || '', category: r.category || '', fitment: r.fitment || '',
    imageUrl: r.image_url || '', imageLocal: r.image_local || '',
    price: +r.price || 0, currency: r.currency || '', description: r.description || '',
    source: r.source || '', sourceUrl: r.source_url || '',
    fetchedAt: +r.fetched_at || 0, updatedAt: +r.updated_at || 0,
    createdAt: +r.created_at || 0, createdBy: r.created_by || '',
  };
}

function catalogParse(row: Row): CatalogEntry { return catalogFromRow(row); }

async function findCatalogMatchInTx(norms: string[]): Promise<Row | null> {
  const wanted = norms.filter(Boolean);
  if (!wanted.length) return null;
  const marks = wanted.map(() => '?').join(',');
  const rows = await all<Row>(
    `SELECT * FROM part_catalog WHERE deleted_at=0 AND (norm_code IN (${marks}) OR norm_oem IN (${marks}) OR norm_sku IN (${marks})) ORDER BY updated_at DESC`,
    [...wanted, ...wanted, ...wanted],
  );
  return rows[0] || null;
}

function mergeCatalogRow(old: Row, inp: CatalogInput, norms: { code: string; oem: string; sku: string }, now: number): Row {
  const pick = (next: string | undefined, prev: any) => (next && next.trim() ? next.trim() : prev || '');
  return {
    code: pick(inp.code, old.code), oem: pick(inp.oem, old.oem), sku: pick(inp.sku, old.sku),
    norm_code: norms.code || old.norm_code || '', norm_oem: norms.oem || old.norm_oem || '', norm_sku: norms.sku || old.norm_sku || '',
    name: pick(inp.name, old.name), brand: pick(inp.brand, old.brand),
    category: pick(inp.category, old.category), fitment: pick(inp.fitment, old.fitment),
    image_url: pick(inp.imageUrl, old.image_url), image_local: pick(inp.imageLocal, old.image_local),
    price: inp.price && inp.price > 0 ? inp.price : (+old.price || 0),
    currency: pick(inp.currency, old.currency), description: pick(inp.description, old.description),
    source: pick(inp.source, old.source), source_url: pick(inp.sourceUrl, old.source_url),
    fetched_at: inp.fetchedAt || now,
  };
}

/** Insert or update a catalog entry, deduped by normalized code/OEM/SKU.
 *  Non-empty new fields win; blanks never erase known facts. Enqueues sync. */
export async function upsertCatalogEntry(input: CatalogInput, user: string): Promise<{ entry: CatalogEntry; created: boolean }> {
  const now = Date.now();
  const norms = {
    code: normalizeCatalogKey(input.code), oem: normalizeCatalogKey(input.oem), sku: normalizeCatalogKey(input.sku),
  };
  let result: { entry: CatalogEntry; created: boolean } | null = null;
  await withTx(async () => {
    const existing = await findCatalogMatchInTx([norms.code, norms.oem, norms.sku]);
    if (existing) {
      const merged = mergeCatalogRow(existing, input, norms, now);
      await run(
        `UPDATE part_catalog SET code=?,oem=?,sku=?,norm_code=?,norm_oem=?,norm_sku=?,name=?,brand=?,category=?,fitment=?,
         image_url=?,image_local=?,price=?,currency=?,description=?,source=?,source_url=?,fetched_at=?,updated_at=?
         WHERE id=?`,
        [merged.code, merged.oem, merged.sku, merged.norm_code, merged.norm_oem, merged.norm_sku, merged.name,
         merged.brand, merged.category, merged.fitment, merged.image_url, merged.image_local, merged.price,
         merged.currency, merged.description, merged.source, merged.source_url, merged.fetched_at, now, existing.id],
      );
      const row = await first<Row>('SELECT * FROM part_catalog WHERE id=?', [existing.id]);
      if (+merged.price !== (+existing.price || 0)) {
        await run('INSERT INTO catalog_price_history(id,catalog_id,source_url,price,fetched_at) VALUES(?,?,?,?,?)',
          [uid(), String(existing.id), merged.source_url || String(existing.source_url || ''), +merged.price || 0, now]);
      }
      result = { entry: catalogParse(row || existing), created: false };
    } else {
      const merged = mergeCatalogRow({}, input, norms, now);
      const id = uid();
      await run(
        `INSERT INTO part_catalog(id,code,oem,sku,norm_code,norm_oem,norm_sku,name,brand,category,fitment,
         image_url,image_local,price,currency,description,source,source_url,fetched_at,updated_at,shop_id,created_at,created_by,deleted_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [id, merged.code, merged.oem, merged.sku, merged.norm_code, merged.norm_oem, merged.norm_sku, merged.name,
         merged.brand, merged.category, merged.fitment, merged.image_url, merged.image_local, merged.price,
         merged.currency, merged.description, merged.source, merged.source_url, merged.fetched_at, now,
         LOCAL_SHOP_ID, now, user, 0],
      );
      const row = await first<Row>('SELECT * FROM part_catalog WHERE id=?', [id]);
      if (+merged.price > 0) {
        await run('INSERT INTO catalog_price_history(id,catalog_id,source_url,price,fetched_at) VALUES(?,?,?,?,?)',
          [uid(), id, merged.source_url || '', +merged.price, now]);
      }
      result = { entry: catalogParse(row || ({ id, ...merged } as Row)), created: true };
    }
  });
  if (!result) throw new Error('Catalog save failed');
  return result;
}

export async function getCatalogEntry(id: string): Promise<CatalogEntry | null> {
  const r = await first<Row>('SELECT * FROM part_catalog WHERE id=? AND deleted_at=0', [id]);
  return r ? catalogParse(r) : null;
}

/** Find catalog entries matching ANY of the given raw codes (normalized, any field). */
export async function findCatalogByAnyCode(keys: string[]): Promise<CatalogEntry[]> {
  const norms = [...new Set(keys.map((k) => normalizeCatalogKey(k)).filter(Boolean))];
  if (!norms.length) return [];
  const marks = norms.map(() => '?').join(',');
  const rows = await all<Row>(
    `SELECT * FROM part_catalog WHERE deleted_at=0 AND (norm_code IN (${marks}) OR norm_oem IN (${marks}) OR norm_sku IN (${marks})) ORDER BY updated_at DESC LIMIT 10`,
    [...norms, ...norms, ...norms],
  );
  return rows.map(catalogParse);
}

export async function searchCatalog(query: string, limit = 30): Promise<CatalogEntry[]> {
  const q = (query || '').trim();
  if (!q) return listCatalog(limit, 0);
  const parsed = parseCatalogueQuery(q);
  const useTokenSearch = /\s/.test(q) && !/[\\%_]/.test(q);
  const searchTokens = useTokenSearch ? localSearchTokens(parsed) : [];
  if (useTokenSearch && searchTokens.length > 1) {
    const nq = normalizeCatalogKey(q);
    const cols = ['name', 'brand', 'oem', 'sku', 'code', 'category', 'fitment', 'description'];
    const params: any[] = [nq, nq, nq];
    const clauses = searchTokens.map((t) => {
      const like = `%${escapeLike(t)}%`;
      cols.forEach(() => params.push(like));
      return `(${cols.map((c) => `lower(${c}) LIKE ? ESCAPE '\\'`).join(' OR ')})`;
    });
    const rows = await all<Row>(
      `SELECT * FROM part_catalog WHERE deleted_at=0 AND (norm_code=? OR norm_oem=? OR norm_sku=? OR ${clauses.join(' OR ')})`,
      params,
    );
    const entries = rows.map(catalogParse);
    return rankLocalRows(entries, q, (e) => ({
      partText: [e.name, e.category, e.brand, e.description].filter(Boolean).join(' '),
      vehicleText: e.fitment || '',
      codes: [e.code, e.oem, e.sku],
    }), (a, b) => (b.fetchedAt || b.updatedAt || 0) - (a.fetchedAt || a.updatedAt || 0) || a.name.localeCompare(b.name)).slice(0, limit);
  }
  const nq = normalizeCatalogKey(q);
  const like = `%${escapeLike(q.toLowerCase())}%`;
  const rows = await all<Row>(
    `SELECT * FROM part_catalog WHERE deleted_at=0 AND (
       norm_code=? OR norm_oem=? OR norm_sku=?
       OR lower(name) LIKE ? ESCAPE '\\' OR lower(brand) LIKE ? ESCAPE '\\' OR lower(oem) LIKE ? ESCAPE '\\' OR lower(sku) LIKE ? ESCAPE '\\' OR lower(code) LIKE ? ESCAPE '\\'
       OR lower(category) LIKE ? ESCAPE '\\' OR lower(fitment) LIKE ? ESCAPE '\\' OR lower(description) LIKE ? ESCAPE '\\'
     ) ORDER BY updated_at DESC LIMIT ?`,
    [nq, nq, nq, like, like, like, like, like, like, like, like, limit],
  );
  return rows.map(catalogParse);
}

export async function listCatalog(limit = 100, offset = 0): Promise<CatalogEntry[]> {
  const rows = await all<Row>(
    'SELECT * FROM part_catalog WHERE deleted_at=0 ORDER BY updated_at DESC LIMIT ? OFFSET ?', [limit, offset],
  );
  return rows.map(catalogParse);
}

export async function countCatalog(): Promise<number> {
  const r = await first<{ c: number }>('SELECT COUNT(*) AS c FROM part_catalog WHERE deleted_at=0');
  return r ? +r.c || 0 : 0;
}

export async function deleteCatalogEntry(id: string): Promise<void> {
  await withTx(async () => {
    const now = Date.now();
    await run('UPDATE part_catalog SET deleted_at=?, updated_at=? WHERE id=?', [now, now, id]);
    // Catalogue is local reference only — tombstone stays on this device.
  });
}

/** Wipe the local catalog on this device only (catalogue never syncs). */
export async function clearCatalog(): Promise<number> {
  let n = 0;
  await withTx(async () => {
    const rows = await all<Row>('SELECT * FROM part_catalog WHERE COALESCE(deleted_at,0)=0');
    n = rows.length;
    const now = Date.now();
    for (const r of rows) {
      await run('UPDATE part_catalog SET deleted_at=?, updated_at=? WHERE id=?', [now, now, String(r.id)]);
      // Catalogue is local reference only — no outbox rows for tombstones.
    }
  });
  return n;
}

/** All normalized catalog keys (for bulk-import dedupe checks). */
export async function catalogKeySet(): Promise<Set<string>> {
  const rows = await all<Row>('SELECT norm_code, norm_oem, norm_sku FROM part_catalog WHERE deleted_at=0');
  const set = new Set<string>();
  for (const r of rows) {
    if (r.norm_code) set.add(String(r.norm_code));
    if (r.norm_oem) set.add(String(r.norm_oem));
    if (r.norm_sku) set.add(String(r.norm_sku));
  }
  return set;
}

/** All normalized inventory keys (sku/oem/barcode) for bulk dedupe vs stock. */
export async function listInventoryKeys(): Promise<Set<string>> {
  const rows = await all<Row>('SELECT sku, oem, barcode FROM items WHERE deleted_at=0');
  const set = new Set<string>();
  for (const r of rows) {
    for (const f of [r.sku, r.oem, r.barcode]) {
      const n = normalizeCatalogKey(f ? String(f) : '');
      if (n) set.add(n);
    }
  }
  return set;
}

/** Merge catalog rows that share a normalized key but arrived with different
 *  ids (e.g. created independently on two phones before sync). Keeps the
 *  newest row, fills its blanks from the others, deletes the rest locally
 *  and queues the deletes upstream. Returns rows merged away. */
export async function dedupeCatalogLocal(): Promise<number> {
  const rows = await all<Row>('SELECT * FROM part_catalog WHERE deleted_at=0 ORDER BY updated_at DESC');
  if (rows.length < 2) return 0;
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    let root = x;
    while (parent.get(root) && parent.get(root) !== root) root = parent.get(root) as string;
    return root;
  };
  const union = (a: string, b: string) => {
    const ra = find(a); const rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  };
  rows.forEach((r) => parent.set(String(r.id), String(r.id)));
  const keyOwner = new Map<string, string>();
  for (const r of rows) {
    for (const f of ['norm_code', 'norm_oem', 'norm_sku']) {
      const k = r[f] ? String(r[f]) : '';
      if (!k) continue;
      const owner = keyOwner.get(k);
      if (owner) union(String(r.id), owner); else keyOwner.set(k, String(r.id));
    }
  }
  const groups = new Map<string, Row[]>();
  for (const r of rows) {
    const root = find(String(r.id));
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root)?.push(r);
  }
  let merged = 0;
  await withTx(async () => {
    for (const group of groups.values()) {
      if (group.length < 2) continue;
      const survivor = group[0]; // newest first (ORDER BY updated_at DESC)
      const mergedInput: CatalogInput = {
        code: survivor.code || undefined, oem: survivor.oem || undefined, sku: survivor.sku || undefined,
        name: survivor.name || undefined, brand: survivor.brand || undefined,
        category: survivor.category || undefined, fitment: survivor.fitment || undefined,
        imageUrl: survivor.image_url || undefined, imageLocal: survivor.image_local || undefined,
        price: +survivor.price || 0, currency: survivor.currency || undefined,
        description: survivor.description || undefined, source: survivor.source || undefined,
        sourceUrl: survivor.source_url || undefined, fetchedAt: +survivor.fetched_at || undefined,
      };
      for (const other of group.slice(1)) {
        const fill = (next: any, cur: any) => (cur && String(cur).trim() ? cur : next);
        mergedInput.code = fill(other.code, mergedInput.code);
        mergedInput.oem = fill(other.oem, mergedInput.oem);
        mergedInput.sku = fill(other.sku, mergedInput.sku);
        mergedInput.name = fill(other.name, mergedInput.name);
        mergedInput.brand = fill(other.brand, mergedInput.brand);
        mergedInput.category = fill(other.category, mergedInput.category);
        mergedInput.fitment = fill(other.fitment, mergedInput.fitment);
        mergedInput.imageUrl = fill(other.image_url, mergedInput.imageUrl);
        mergedInput.imageLocal = fill(other.image_local, mergedInput.imageLocal);
        mergedInput.description = fill(other.description, mergedInput.description);
        if (!mergedInput.price && +other.price > 0) mergedInput.price = +other.price;
        await run('UPDATE part_catalog SET deleted_at=?, updated_at=? WHERE id=?', [Date.now(), Date.now(), other.id]);
        // Local-only dedupe: loser tombstone never enters the sync outbox.
        merged++;
      }
      // rewrite survivor with merged fields (norms recomputed by upsert path logic)
      const norms = {
        code: normalizeCatalogKey(mergedInput.code) || String(survivor.norm_code || ''),
        oem: normalizeCatalogKey(mergedInput.oem) || String(survivor.norm_oem || ''),
        sku: normalizeCatalogKey(mergedInput.sku) || String(survivor.norm_sku || ''),
      };
      const now = Date.now();
      await run(
        `UPDATE part_catalog SET code=?,oem=?,sku=?,norm_code=?,norm_oem=?,norm_sku=?,name=?,brand=?,category=?,fitment=?,
         image_url=?,image_local=?,price=?,currency=?,description=?,source=?,source_url=?,fetched_at=?,updated_at=? WHERE id=?`,
        [mergedInput.code || '', mergedInput.oem || '', mergedInput.sku || '', norms.code, norms.oem, norms.sku,
         mergedInput.name || '', mergedInput.brand || '', mergedInput.category || '', mergedInput.fitment || '',
         mergedInput.imageUrl || '', mergedInput.imageLocal || '', mergedInput.price || 0, mergedInput.currency || '',
         mergedInput.description || '', mergedInput.source || '', mergedInput.sourceUrl || '',
         mergedInput.fetchedAt || now, now, survivor.id],
      );
      // Local-only dedupe: survivor rewrite never enters the sync outbox.
    }
  });
  return merged;
}


// ── Seed reference catalog (source='seed'; see seedcatalog.ts honesty rules) ──
export async function installSeedCatalog(force = false): Promise<number> {
  // Seed rows are device-local reference data and must NEVER sit in the sync
  // outbox (v1.1.2 queued 1,305 of them, inflating the pending count on every
  // install). Purge any leftovers — including on upgrade from v1.1.2 — and
  // never enqueue seeds again; every device installs its own local seed copy.
  await run("DELETE FROM outbox WHERE table_name='part_catalog' AND record_id LIKE 'seed-%'").catch(() => undefined);
  if (!force) {
    const flag = await getSetting(SEED_CATALOG_FLAG, '');
    if (flag === '1') return 0;
  }
  const rows = buildSeedCatalog();
  const now = Date.now();
  let inserted = 0;
  let restored = 0;
  await withTx(async () => {
    for (const r of rows) {
      const existing = await first<Row>('SELECT id FROM part_catalog WHERE id=?', [r.id]);
      if (existing) {
        if (!force) continue; // tombstones (user deletions) are respected
        await run('UPDATE part_catalog SET deleted_at=0, updated_at=? WHERE id=?', [now, r.id]);
        // No outbox enqueue: seed rows are local-only reference (see above).
        restored++;
        continue;
      }
      await run(
        `INSERT INTO part_catalog(id,code,oem,sku,norm_code,norm_oem,norm_sku,name,brand,category,fitment,
          image_url,image_local,price,currency,description,source,source_url,fetched_at,updated_at,shop_id,created_at,created_by,deleted_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [r.id, '', '', '', '', '', '', r.name, r.brand, r.category, r.fitment,
          '', '', 0, '', r.description, 'seed', '', now, now, LOCAL_SHOP_ID, now, 'seed', 0],
      );
      // No outbox enqueue: seed rows are local-only reference (see above).
      inserted++;
    }
  });
  await setSetting(SEED_CATALOG_FLAG, '1');
  await setSetting('seed_catalog_error', '');
  return force ? restored : inserted;
}

/** Soft-delete ONLY seed rows. The installed flag stays set, so seeds do not
 *  resurrect on restart — only an explicit Re-seed tap (force) restores them. */
export async function clearSeedCatalog(): Promise<number> {
  let n = 0;
  await withTx(async () => {
    const rows = await all<Row>("SELECT * FROM part_catalog WHERE source='seed' AND COALESCE(deleted_at,0)=0");
    n = rows.length;
    const now = Date.now();
    for (const r of rows) {
      await run('UPDATE part_catalog SET deleted_at=?, updated_at=? WHERE id=?', [now, now, String(r.id)]);
      // No outbox enqueue: clearing the local seed must not queue 1,305
      // tombstones for upload either.
    }
  });
  return n;
}

export async function countSeedCatalog(): Promise<number> {
  const r = await first<{ c: number }>("SELECT COUNT(*) AS c FROM part_catalog WHERE source='seed' AND deleted_at=0");
  return r ? +r.c || 0 : 0;
}

export interface CatalogPricePoint { price: number; sourceUrl: string; fetchedAt: number }

/** Device-local price history (recorded whenever a re-fetch/re-import changes
 *  a catalog entry's price). Not synced — it is this phone's audit trail. */
export async function getCatalogPriceHistory(catalogId: string): Promise<CatalogPricePoint[]> {
  const rows = await all<Row>(
    'SELECT price, source_url, fetched_at FROM catalog_price_history WHERE catalog_id=? ORDER BY fetched_at DESC LIMIT 20',
    [catalogId],
  );
  return rows.map((r) => ({ price: +r.price || 0, sourceUrl: String(r.source_url || ''), fetchedAt: +r.fetched_at || 0 }));
}

export interface CrossReference { id: string; name: string; brand: string; category: string; source: string; price: number; currency: string }

function crossRefFrom(r: Row): CrossReference {
  return {
    id: String(r.id), name: String(r.name || ''), brand: String(r.brand || ''),
    category: String(r.category || ''), source: String(r.source || ''),
    price: +r.price || 0, currency: String(r.currency || ''),
  };
}

/**
 * Alternate brands / cross-references for a catalog entry: same normalized
 * OEM/code (true cross-reference) OR same part name in the same category
 * under a different brand. Excludes the entry itself and tombstones.
 */
export async function getCrossReferencesForEntry(entryId: string): Promise<CrossReference[]> {
  const e = await first<Row>('SELECT * FROM part_catalog WHERE id=?', [entryId]);
  if (!e) return [];
  const norms = [String(e.norm_oem || ''), String(e.norm_code || ''), String(e.norm_sku || '')].filter(Boolean);
  const byId = new Map<string, Row>();
  if (norms.length) {
    const marks = norms.map(() => '?').join(',');
    const rows = await all<Row>(
      `SELECT * FROM part_catalog WHERE deleted_at=0 AND id<>? AND (norm_oem IN (${marks}) OR norm_code IN (${marks}) OR norm_sku IN (${marks}))`,
      [entryId, ...norms, ...norms, ...norms],
    );
    rows.forEach((r) => byId.set(String(r.id), r));
  }
  const sameName = await all<Row>(
    'SELECT * FROM part_catalog WHERE deleted_at=0 AND id<>? AND lower(name)=lower(?) AND lower(category)=lower(?) LIMIT 24',
    [entryId, String(e.name || ''), String(e.category || '')],
  );
  sameName.forEach((r) => byId.set(String(r.id), r));
  return Array.from(byId.values()).filter((r) => String(r.brand || '') !== String(e.brand || '')).slice(0, 12).map(crossRefFrom);
}

/** Supplier-wise purchase prices for a part (from PO history) — owner-facing. */
export async function getSupplierPricesForPart(sku: string, name: string): Promise<Array<{ supplierName: string; purchasePrice: number; sku: string; name: string; at: number }>> {
  const s = (sku || '').trim();
  const n = (name || '').trim();
  if (!s && !n) return [];
  const rows = await all<Row>(
    `SELECT po.supplier_name AS supplier_name, pl.purchase_price AS purchase_price, pl.sku AS sku, pl.name AS name, po.created_at AS created_at
     FROM po_lines pl JOIN purchase_orders po ON po.id = pl.po_id
     WHERE (? <> '' AND lower(pl.sku) = lower(?)) OR (? <> '' AND lower(pl.name) = lower(?))
     ORDER BY po.created_at DESC LIMIT 20`,
    [s, s, n, n],
  );
  return rows.map((r) => ({
    supplierName: String(r.supplier_name || 'Supplier'), purchasePrice: +r.purchase_price || 0,
    sku: String(r.sku || ''), name: String(r.name || ''), at: +r.created_at || 0,
  }));
}

/** Read one raw row by id (used by the conflict resolver in sync.ts). */
export async function getLocalRow(table: string, id: string): Promise<Record<string, any> | null> {
  if (!BACKUP_TABLES[table] || !id) return null;
  const row = await first<Row>(`SELECT * FROM ${table} WHERE id=?`, [id]);
  return row || null;
}

// ── Remote-apply helpers for sync.ts ───────────────────────────────────────────
// Last-write-wins per record by updated_at/created_at, EXCEPT items.qty which is
// never taken from the server (recomputed from stock_ledger afterwards).
export async function applyRemoteRow(table: string, row: Row): Promise<'applied' | 'skipped'> {
  const cols = BACKUP_TABLES[table];
  if (!cols || !row || !row.id) return 'skipped';
  // Single LWW comparison for every table: updated_at where the table has
  // one, else created_at. The three append-only tables (stock_ledger,
  // khata_entries, invoice_lines) have no updated_at column at all, so this
  // is exactly equivalent to the old per-table branch — verified against
  // their CREATE TABLE definitions.
  const remoteTs = +row.updated_at || +row.created_at || 0;
  const local = await first<Row>(`SELECT * FROM ${table} WHERE id=?`, [String(row.id)]);
  const localTs = local ? (+local.updated_at || +local.created_at || 0) : 0;
  if (local && localTs > remoteTs) return 'skipped';
  const params = cols.map((c) => {
    if (table === 'items' && c === 'qty') {
      // Quantity is ledger-derived only — never overwrite from server payload.
      return local ? (+local.qty || 0) : 0;
    }
    if (c === 'photo_uri' && (row[c] === null || row[c] === undefined) && local && local.photo_uri) {
      // A3: the pusher strips its device-local file:// photo to null (see
      // sync.ts) — that null must never erase this device's local photo.
      // (Consequence: clearing a photo on one phone does not clear it on
      // others; documented residual in the audit report.)
      return local.photo_uri;
    }
    return row[c] === undefined ? null : row[c];
  });
  const placeholders = cols.map(() => '?').join(',');
  await withTx(async () => {
    await run(`INSERT OR REPLACE INTO ${table}(${cols.join(',')}) VALUES(${placeholders})`, params);
  });
  return 'applied';
}

// ── Pull-window helpers (A1/A14) ────────────────────────────────────────────────────────────
// A stored watermark can lie in the future when a device clock runs ahead of
// the server/other phones. Trusting it would strand every row stamped before
// that future time. So: cap any watermark at local now, and always re-pull
// from (cap − overlap) — rows stamped slightly in the future arrive once
// local time catches up. sync.ts drains pages with a (ts, id) composite
// cursor on top of pullWindowStart.
export const PULL_OVERLAP_MS = 5 * 60 * 1000;

export function cappedWatermark(stored: number, now: number): number {
  const s = +stored || 0;
  return s > 0 ? Math.min(s, now) : 0;
}

export function pullWindowStart(stored: number, now: number): number {
  return Math.max(0, cappedWatermark(stored, now) - PULL_OVERLAP_MS);
}

export async function getLastPullMap(): Promise<Record<string, number>> {
  const raw = await getSetting('sync_last_pull', '{}');
  try { return JSON.parse(raw); } catch { return {}; }
}
export async function setLastPullMap(map: Record<string, number>): Promise<void> {
  await setSetting('sync_last_pull', JSON.stringify(map));
}
export async function getLastSyncAt(): Promise<number> {
  const v = await getSetting('last_sync_at', '');
  const n = parseInt(v, 10);
  return isFinite(n) ? n : 0;
}
export async function setLastSyncAt(ts: number): Promise<void> {
  await setSetting('last_sync_at', String(ts));
}

/** Full cloud backup: re-queue every table row for push. */
export async function enqueueAllForPush(): Promise<number> {
  let n = 0;
  await withTx(async () => {
    for (const t of Object.keys(BACKUP_TABLES)) {
      // Catalogue reference rows are device-local and NEVER sync (separation).
      // (They still ride along in local backup FILES via exportAllData.)
      if (t === 'part_catalog') continue;
      const rows = await all<Row>(`SELECT * FROM ${t}`);
      for (const r of rows) {
        await enqueueInTx(t, String(r.id), 'upsert', r);
        n++;
      }
    }
  });
  return n;
}

// Fitment helper re-export for screens.
export { fitmentList };
