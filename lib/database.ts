import * as SQLite from 'expo-sqlite';
import { DEFAULT_CATEGORIES } from './types';

let dbPromise: Promise<SQLite.SQLiteDatabase> | null = null;

export function getDb(): Promise<SQLite.SQLiteDatabase> {
  if (!dbPromise) {
    dbPromise = (async () => {
      const db = await SQLite.openDatabaseAsync('hashmi_inventory.db');
      await db.execAsync('PRAGMA foreign_keys = ON;');
      await migrate(db);
      return db;
    })();
  }
  return dbPromise;
}

async function migrate(database: SQLite.SQLiteDatabase) {
  await database.execAsync(`
    CREATE TABLE IF NOT EXISTS settings (
      id INTEGER PRIMARY KEY NOT NULL DEFAULT 1,
      shop_name TEXT NOT NULL DEFAULT 'Hashmi',
      address TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL DEFAULT '',
      gstin TEXT NOT NULL DEFAULT '',
      upi_id TEXT NOT NULL DEFAULT '',
      invoice_prefix TEXT NOT NULL DEFAULT 'HSH-',
      next_invoice_no INTEGER NOT NULL DEFAULT 1,
      language TEXT NOT NULL DEFAULT 'en',
      currency TEXT NOT NULL DEFAULT 'INR'
    );

    CREATE TABLE IF NOT EXISTS categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      icon TEXT NOT NULL DEFAULT 'cube',
      color TEXT NOT NULL DEFAULT '#F5A623',
      is_custom INTEGER NOT NULL DEFAULT 0,
      sort_order INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS location_sites (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      type TEXT NOT NULL DEFAULT 'Shop',
      is_default INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS suppliers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      phone TEXT NOT NULL DEFAULT '',
      address TEXT NOT NULL DEFAULT '',
      gstin TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      payable REAL NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS customers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      phone TEXT NOT NULL DEFAULT '',
      address TEXT NOT NULL DEFAULT '',
      gstin TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      balance REAL NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      sku TEXT NOT NULL DEFAULT '',
      oem TEXT NOT NULL DEFAULT '',
      barcode TEXT NOT NULL DEFAULT '',
      brand TEXT NOT NULL DEFAULT '',
      category_id INTEGER,
      sub_category TEXT NOT NULL DEFAULT '',
      unit TEXT NOT NULL DEFAULT 'pcs',
      qty REAL NOT NULL DEFAULT 0,
      reorder_point REAL NOT NULL DEFAULT 5,
      purchase_price REAL NOT NULL DEFAULT 0,
      mrp REAL NOT NULL DEFAULT 0,
      selling_price REAL NOT NULL DEFAULT 0,
      gst_percent REAL NOT NULL DEFAULT 18,
      hsn TEXT NOT NULL DEFAULT '',
      supplier_id INTEGER,
      warranty_months INTEGER NOT NULL DEFAULT 0,
      notes TEXT NOT NULL DEFAULT '',
      photo_uri TEXT NOT NULL DEFAULT '',
      warehouse TEXT NOT NULL DEFAULT '',
      rack TEXT NOT NULL DEFAULT '',
      shelf TEXT NOT NULL DEFAULT '',
      bin TEXT NOT NULL DEFAULT '',
      location_site_id INTEGER,
      fitment_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      last_sold_at TEXT,
      FOREIGN KEY (category_id) REFERENCES categories(id),
      FOREIGN KEY (supplier_id) REFERENCES suppliers(id),
      FOREIGN KEY (location_site_id) REFERENCES location_sites(id)
    );

    CREATE TABLE IF NOT EXISTS item_location_qty (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      item_id INTEGER NOT NULL,
      location_site_id INTEGER NOT NULL,
      qty REAL NOT NULL DEFAULT 0,
      rack TEXT NOT NULL DEFAULT '',
      shelf TEXT NOT NULL DEFAULT '',
      bin TEXT NOT NULL DEFAULT '',
      UNIQUE(item_id, location_site_id),
      FOREIGN KEY (item_id) REFERENCES items(id) ON DELETE CASCADE,
      FOREIGN KEY (location_site_id) REFERENCES location_sites(id)
    );

    CREATE TABLE IF NOT EXISTS stock_movements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      item_id INTEGER NOT NULL,
      direction TEXT NOT NULL,
      qty REAL NOT NULL,
      balance_after REAL NOT NULL,
      reason TEXT NOT NULL DEFAULT '',
      invoice_ref TEXT NOT NULL DEFAULT '',
      location_site_id INTEGER,
      created_at TEXT NOT NULL,
      FOREIGN KEY (item_id) REFERENCES items(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS invoices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_no TEXT NOT NULL UNIQUE,
      customer_id INTEGER,
      customer_name TEXT NOT NULL DEFAULT '',
      customer_phone TEXT NOT NULL DEFAULT '',
      customer_gstin TEXT NOT NULL DEFAULT '',
      subtotal REAL NOT NULL DEFAULT 0,
      discount REAL NOT NULL DEFAULT 0,
      cgst REAL NOT NULL DEFAULT 0,
      sgst REAL NOT NULL DEFAULT 0,
      igst REAL NOT NULL DEFAULT 0,
      gst_total REAL NOT NULL DEFAULT 0,
      grand_total REAL NOT NULL DEFAULT 0,
      paid_amount REAL NOT NULL DEFAULT 0,
      payment_status TEXT NOT NULL DEFAULT 'Pending',
      payment_method TEXT NOT NULL DEFAULT 'Cash',
      notes TEXT NOT NULL DEFAULT '',
      is_interstate INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      qr_payload TEXT NOT NULL DEFAULT '',
      FOREIGN KEY (customer_id) REFERENCES customers(id)
    );

    CREATE TABLE IF NOT EXISTS invoice_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_id INTEGER NOT NULL,
      item_id INTEGER,
      name TEXT NOT NULL,
      sku TEXT NOT NULL DEFAULT '',
      hsn TEXT NOT NULL DEFAULT '',
      qty REAL NOT NULL,
      rate REAL NOT NULL,
      discount REAL NOT NULL DEFAULT 0,
      gst_percent REAL NOT NULL DEFAULT 0,
      amount REAL NOT NULL,
      FOREIGN KEY (invoice_id) REFERENCES invoices(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS khata_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER NOT NULL,
      type TEXT NOT NULL,
      amount REAL NOT NULL,
      method TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '',
      invoice_id INTEGER,
      created_at TEXT NOT NULL,
      FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS supplier_payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      supplier_id INTEGER NOT NULL,
      amount REAL NOT NULL,
      method TEXT NOT NULL DEFAULT 'Cash',
      note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS purchase_orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      po_no TEXT NOT NULL UNIQUE,
      supplier_id INTEGER,
      supplier_name TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'Pending',
      notes TEXT NOT NULL DEFAULT '',
      total REAL NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      received_at TEXT,
      FOREIGN KEY (supplier_id) REFERENCES suppliers(id)
    );

    CREATE TABLE IF NOT EXISTS po_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      po_id INTEGER NOT NULL,
      item_id INTEGER,
      name TEXT NOT NULL,
      sku TEXT NOT NULL DEFAULT '',
      qty_ordered REAL NOT NULL,
      qty_received REAL NOT NULL DEFAULT 0,
      rate REAL NOT NULL DEFAULT 0,
      FOREIGN KEY (po_id) REFERENCES purchase_orders(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS returns (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      type TEXT NOT NULL,
      invoice_id INTEGER,
      customer_id INTEGER,
      item_id INTEGER,
      item_name TEXT NOT NULL DEFAULT '',
      qty REAL NOT NULL,
      amount REAL NOT NULL DEFAULT 0,
      reason TEXT NOT NULL DEFAULT '',
      restock INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      warranty_expiry TEXT
    );

    CREATE TABLE IF NOT EXISTS transfers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      item_id INTEGER NOT NULL,
      from_site_id INTEGER NOT NULL,
      to_site_id INTEGER NOT NULL,
      qty REAL NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      FOREIGN KEY (item_id) REFERENCES items(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS supplier_invoice_drafts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      supplier_id INTEGER,
      photo_uri TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      lines_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'draft'
    );

    CREATE INDEX IF NOT EXISTS idx_items_sku ON items(sku);
    CREATE INDEX IF NOT EXISTS idx_items_oem ON items(oem);
    CREATE INDEX IF NOT EXISTS idx_items_barcode ON items(barcode);
    CREATE INDEX IF NOT EXISTS idx_items_name ON items(name);
    CREATE INDEX IF NOT EXISTS idx_items_brand ON items(brand);
    CREATE INDEX IF NOT EXISTS idx_movements_item ON stock_movements(item_id);
    CREATE INDEX IF NOT EXISTS idx_movements_date ON stock_movements(created_at);
    CREATE INDEX IF NOT EXISTS idx_invoices_date ON invoices(created_at);
  `);

  // Seed settings row if missing
  const settings = await database.getFirstAsync<{ c: number }>('SELECT COUNT(*) as c FROM settings');
  if (!settings || settings.c === 0) {
    await database.runAsync(
      `INSERT INTO settings (id, shop_name, address, phone, gstin, upi_id, invoice_prefix, next_invoice_no, language, currency)
       VALUES (1, 'Hashmi', '', '', '', '', 'HSH-', 1, 'en', 'INR')`
    );
  }

  // Seed categories only (no items)
  const catCount = await database.getFirstAsync<{ c: number }>('SELECT COUNT(*) as c FROM categories');
  if (!catCount || catCount.c === 0) {
    for (let i = 0; i < DEFAULT_CATEGORIES.length; i++) {
      const c = DEFAULT_CATEGORIES[i];
      await database.runAsync(
        'INSERT INTO categories (name, icon, color, is_custom, sort_order) VALUES (?, ?, ?, 0, ?)',
        [c.name, c.icon, c.color, i]
      );
    }
  }

  // Default locations: Shop + Godown (empty inventory still)
  const locCount = await database.getFirstAsync<{ c: number }>('SELECT COUNT(*) as c FROM location_sites');
  if (!locCount || locCount.c === 0) {
    await database.runAsync(
      `INSERT INTO location_sites (name, type, is_default) VALUES ('Shop', 'Shop', 1)`
    );
    await database.runAsync(
      `INSERT INTO location_sites (name, type, is_default) VALUES ('Godown', 'Godown', 0)`
    );
  }
}

export async function clearAllData(): Promise<void> {
  const database = await getDb();
  await database.withTransactionAsync(async () => {
    await database.execAsync(`
      DELETE FROM transfers;
      DELETE FROM returns;
      DELETE FROM po_items;
      DELETE FROM purchase_orders;
      DELETE FROM supplier_payments;
      DELETE FROM khata_entries;
      DELETE FROM invoice_items;
      DELETE FROM invoices;
      DELETE FROM stock_movements;
      DELETE FROM item_location_qty;
      DELETE FROM items;
      DELETE FROM customers;
      DELETE FROM suppliers;
      DELETE FROM supplier_invoice_drafts;
      DELETE FROM categories WHERE is_custom = 1;
      UPDATE settings SET next_invoice_no = 1, shop_name = 'Hashmi', address = '', phone = '', gstin = '', upi_id = '';
    `);
  });
}

export async function exportAllData(): Promise<any> {
  const database = await getDb();
  const tables = [
    'settings',
    'categories',
    'location_sites',
    'suppliers',
    'customers',
    'items',
    'item_location_qty',
    'stock_movements',
    'invoices',
    'invoice_items',
    'khata_entries',
    'supplier_payments',
    'purchase_orders',
    'po_items',
    'returns',
    'transfers',
  ];
  const data: Record<string, any[]> = {};
  for (const t of tables) {
    data[t] = await database.getAllAsync(`SELECT * FROM ${t}`);
  }
  return {
    version: 1,
    app: 'Hashmi',
    exported_at: new Date().toISOString(),
    data,
  };
}

export async function importAllData(payload: any): Promise<void> {
  if (!payload?.data) throw new Error('Invalid backup file');
  const database = await getDb();
  const data = payload.data as Record<string, any[]>;

  await database.withTransactionAsync(async () => {
    await database.execAsync(`
      DELETE FROM transfers;
      DELETE FROM returns;
      DELETE FROM po_items;
      DELETE FROM purchase_orders;
      DELETE FROM supplier_payments;
      DELETE FROM khata_entries;
      DELETE FROM invoice_items;
      DELETE FROM invoices;
      DELETE FROM stock_movements;
      DELETE FROM item_location_qty;
      DELETE FROM items;
      DELETE FROM customers;
      DELETE FROM suppliers;
      DELETE FROM categories;
      DELETE FROM location_sites;
      DELETE FROM settings;
      DELETE FROM supplier_invoice_drafts;
    `);

    const order = [
      'settings',
      'categories',
      'location_sites',
      'suppliers',
      'customers',
      'items',
      'item_location_qty',
      'stock_movements',
      'invoices',
      'invoice_items',
      'khata_entries',
      'supplier_payments',
      'purchase_orders',
      'po_items',
      'returns',
      'transfers',
    ];

    for (const table of order) {
      const rows = data[table] || [];
      for (const row of rows) {
        const keys = Object.keys(row);
        if (!keys.length) continue;
        const placeholders = keys.map(() => '?').join(',');
        const cols = keys.join(',');
        await database.runAsync(
          `INSERT INTO ${table} (${cols}) VALUES (${placeholders})`,
          keys.map((k) => row[k])
        );
      }
    }
  });
}

export async function exportItemsCSV(): Promise<string> {
  const database = await getDb();
  const items = await database.getAllAsync<any>(`
    SELECT i.*, c.name as category_name, s.name as supplier_name
    FROM items i
    LEFT JOIN categories c ON c.id = i.category_id
    LEFT JOIN suppliers s ON s.id = i.supplier_id
    ORDER BY i.name
  `);
  const headers = [
    'id','name','sku','oem','barcode','brand','category','sub_category','unit','qty','reorder_point',
    'purchase_price','mrp','selling_price','gst_percent','hsn','supplier','warranty_months','notes',
    'warehouse','rack','shelf','bin','fitment_json','created_at'
  ];
  const lines = [headers.join(',')];
  for (const it of items) {
    const row = [
      it.id, csv(it.name), csv(it.sku), csv(it.oem), csv(it.barcode), csv(it.brand),
      csv(it.category_name), csv(it.sub_category), csv(it.unit), it.qty, it.reorder_point,
      it.purchase_price, it.mrp, it.selling_price, it.gst_percent, csv(it.hsn),
      csv(it.supplier_name), it.warranty_months, csv(it.notes),
      csv(it.warehouse), csv(it.rack), csv(it.shelf), csv(it.bin), csv(it.fitment_json), csv(it.created_at)
    ];
    lines.push(row.join(','));
  }
  return lines.join('\n');
}

function csv(v: any): string {
  const s = v == null ? '' : String(v);
  if (/[",\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}
