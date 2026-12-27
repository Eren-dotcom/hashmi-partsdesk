import { getDb } from './database';
import {
  Category,
  Customer,
  DashboardStats,
  EarningsPeriod,
  Invoice,
  InvoiceItem,
  Item,
  KhataEntry,
  LocationSite,
  POItem,
  PurchaseOrder,
  ReturnRecord,
  ShopSettings,
  StockDirection,
  StockMovement,
  Supplier,
  Transfer,
} from './types';
import { generateSKU, safeNum, startOfDay, endOfDay, toDateKey, addDays, startOfMonth, startOfYear, todayISO } from './utils';

// ─── Settings ───────────────────────────────────────────────
export async function getSettings(): Promise<ShopSettings> {
  const db = await getDb();
  const row = await db.getFirstAsync<ShopSettings>('SELECT * FROM settings WHERE id = 1');
  return row!;
}

export async function updateSettings(patch: Partial<ShopSettings>): Promise<void> {
  const db = await getDb();
  const keys = Object.keys(patch).filter((k) => k !== 'id');
  if (!keys.length) return;
  const sets = keys.map((k) => `${k} = ?`).join(', ');
  await db.runAsync(
    `UPDATE settings SET ${sets} WHERE id = 1`,
    keys.map((k) => (patch as any)[k])
  );
}

// ─── Categories ─────────────────────────────────────────────
export async function getCategories(): Promise<Category[]> {
  const db = await getDb();
  return db.getAllAsync<Category>('SELECT * FROM categories ORDER BY sort_order, name');
}

export async function addCategory(name: string, icon = 'cube', color = '#F5A623'): Promise<number> {
  const db = await getDb();
  const r = await db.runAsync(
    'INSERT INTO categories (name, icon, color, is_custom, sort_order) VALUES (?, ?, ?, 1, 999)',
    [name.trim(), icon, color]
  );
  return r.lastInsertRowId;
}

export async function deleteCategory(id: number): Promise<void> {
  const db = await getDb();
  await db.runAsync('UPDATE items SET category_id = NULL WHERE category_id = ?', [id]);
  await db.runAsync('DELETE FROM categories WHERE id = ? AND is_custom = 1', [id]);
}

// ─── Locations ──────────────────────────────────────────────
export async function getLocations(): Promise<LocationSite[]> {
  const db = await getDb();
  return db.getAllAsync<LocationSite>('SELECT * FROM location_sites ORDER BY is_default DESC, name');
}

export async function addLocation(name: string, type: 'Shop' | 'Godown' | 'Custom' = 'Custom'): Promise<number> {
  const db = await getDb();
  const r = await db.runAsync('INSERT INTO location_sites (name, type, is_default) VALUES (?, ?, 0)', [name, type]);
  return r.lastInsertRowId;
}

export async function getLocationCounts(): Promise<Array<LocationSite & { item_count: number; total_qty: number }>> {
  const db = await getDb();
  return db.getAllAsync(
    `SELECT ls.*,
      COALESCE((SELECT COUNT(DISTINCT il.item_id) FROM item_location_qty il WHERE il.location_site_id = ls.id AND il.qty > 0), 0) as item_count,
      COALESCE((SELECT SUM(il.qty) FROM item_location_qty il WHERE il.location_site_id = ls.id), 0) as total_qty
     FROM location_sites ls ORDER BY ls.is_default DESC, ls.name`
  );
}

// ─── Items ──────────────────────────────────────────────────
export async function getItems(opts?: {
  search?: string;
  categoryId?: number | null;
  lowStockOnly?: boolean;
  outOnly?: boolean;
  sort?: string;
  location?: string;
  make?: string;
  model?: string;
  year?: string;
}): Promise<Item[]> {
  const db = await getDb();
  let sql = 'SELECT * FROM items WHERE 1=1';
  const params: any[] = [];

  if (opts?.search) {
    const q = `%${opts.search.trim()}%`;
    sql += ` AND (name LIKE ? OR sku LIKE ? OR oem LIKE ? OR brand LIKE ? OR barcode LIKE ? OR fitment_json LIKE ? OR rack LIKE ? OR shelf LIKE ? OR bin LIKE ? OR warehouse LIKE ?)`;
    params.push(q, q, q, q, q, q, q, q, q, q);
  }
  if (opts?.categoryId) {
    sql += ' AND category_id = ?';
    params.push(opts.categoryId);
  }
  if (opts?.lowStockOnly) {
    sql += ' AND qty > 0 AND qty <= reorder_point';
  }
  if (opts?.outOnly) {
    sql += ' AND qty <= 0';
  }
  if (opts?.location) {
    const q = `%${opts.location}%`;
    sql += ' AND (rack LIKE ? OR shelf LIKE ? OR bin LIKE ? OR warehouse LIKE ?)';
    params.push(q, q, q, q);
  }
  if (opts?.make) {
    sql += ' AND fitment_json LIKE ?';
    params.push(`%${opts.make}%`);
  }
  if (opts?.model) {
    sql += ' AND fitment_json LIKE ?';
    params.push(`%${opts.model}%`);
  }
  if (opts?.year) {
    sql += ' AND fitment_json LIKE ?';
    params.push(`%${opts.year}%`);
  }

  switch (opts?.sort) {
    case 'name':
      sql += ' ORDER BY name COLLATE NOCASE';
      break;
    case 'qty_asc':
      sql += ' ORDER BY qty ASC';
      break;
    case 'qty_desc':
      sql += ' ORDER BY qty DESC';
      break;
    case 'price':
      sql += ' ORDER BY selling_price DESC';
      break;
    case 'recent':
      sql += ' ORDER BY updated_at DESC';
      break;
    default:
      sql += ' ORDER BY name COLLATE NOCASE';
  }

  return db.getAllAsync<Item>(sql, params);
}

export async function getItem(id: number): Promise<Item | null> {
  const db = await getDb();
  return db.getFirstAsync<Item>('SELECT * FROM items WHERE id = ?', [id]);
}

export async function findItemByCode(code: string): Promise<Item | null> {
  if (!code?.trim()) return null;
  const db = await getDb();
  const c = code.trim();
  return db.getFirstAsync<Item>(
    `SELECT * FROM items WHERE barcode = ? OR sku = ? OR oem = ? COLLATE NOCASE LIMIT 1`,
    [c, c, c]
  );
}

export async function createItem(input: Partial<Item> & { name: string }): Promise<number> {
  const db = await getDb();
  const now = todayISO();
  const sku = input.sku?.trim() || generateSKU(input.name, input.brand);
  const qty = safeNum(input.qty, 0);
  const r = await db.runAsync(
    `INSERT INTO items (
      name, sku, oem, barcode, brand, category_id, sub_category, unit, qty, reorder_point,
      purchase_price, mrp, selling_price, gst_percent, hsn, supplier_id, warranty_months, notes,
      photo_uri, warehouse, rack, shelf, bin, location_site_id, fitment_json, created_at, updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [
      input.name.trim(),
      sku,
      input.oem || '',
      input.barcode || '',
      input.brand || '',
      input.category_id ?? null,
      input.sub_category || '',
      input.unit || 'pcs',
      qty,
      safeNum(input.reorder_point, 5),
      safeNum(input.purchase_price),
      safeNum(input.mrp),
      safeNum(input.selling_price),
      safeNum(input.gst_percent, 18),
      input.hsn || '',
      input.supplier_id ?? null,
      safeNum(input.warranty_months),
      input.notes || '',
      input.photo_uri || '',
      input.warehouse || '',
      input.rack || '',
      input.shelf || '',
      input.bin || '',
      input.location_site_id ?? null,
      input.fitment_json || '[]',
      now,
      now,
    ]
  );
  const id = r.lastInsertRowId;

  // location qty + initial stock movement
  if (input.location_site_id) {
    await db.runAsync(
      `INSERT OR REPLACE INTO item_location_qty (item_id, location_site_id, qty, rack, shelf, bin)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [id, input.location_site_id, qty, input.rack || '', input.shelf || '', input.bin || '']
    );
  } else {
    const def = await db.getFirstAsync<LocationSite>('SELECT * FROM location_sites WHERE is_default = 1');
    if (def) {
      await db.runAsync(
        `INSERT OR REPLACE INTO item_location_qty (item_id, location_site_id, qty, rack, shelf, bin)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [id, def.id, qty, input.rack || '', input.shelf || '', input.bin || '']
      );
    }
  }

  if (qty > 0) {
    await db.runAsync(
      `INSERT INTO stock_movements (item_id, direction, qty, balance_after, reason, invoice_ref, location_site_id, created_at)
       VALUES (?, 'IN', ?, ?, 'Initial stock', '', ?, ?)`,
      [id, qty, qty, input.location_site_id ?? null, now]
    );
  }
  return id;
}

export async function updateItem(id: number, input: Partial<Item>): Promise<void> {
  const db = await getDb();
  const allowed = [
    'name','sku','oem','barcode','brand','category_id','sub_category','unit','reorder_point',
    'purchase_price','mrp','selling_price','gst_percent','hsn','supplier_id','warranty_months','notes',
    'photo_uri','warehouse','rack','shelf','bin','location_site_id','fitment_json'
  ];
  const keys = Object.keys(input).filter((k) => allowed.includes(k));
  if (!keys.length) return;
  const sets = keys.map((k) => `${k} = ?`).join(', ');
  await db.runAsync(
    `UPDATE items SET ${sets}, updated_at = ? WHERE id = ?`,
    [...keys.map((k) => (input as any)[k]), todayISO(), id]
  );
}

export async function deleteItem(id: number): Promise<void> {
  const db = await getDb();
  await db.withTransactionAsync(async () => {
    await db.runAsync('DELETE FROM item_location_qty WHERE item_id = ?', [id]);
    await db.runAsync('DELETE FROM stock_movements WHERE item_id = ?', [id]);
    await db.runAsync('DELETE FROM items WHERE id = ?', [id]);
  });
}

/** Atomic stock adjust with oversell guard */
export async function adjustStock(opts: {
  itemId: number;
  direction: StockDirection;
  qty: number;
  reason?: string;
  invoiceRef?: string;
  locationSiteId?: number | null;
}): Promise<{ ok: true; balance: number } | { ok: false; error: string }> {
  const db = await getDb();
  const qty = safeNum(opts.qty);
  if (qty <= 0) return { ok: false, error: 'Quantity must be greater than zero' };

  try {
    let balance = 0;
    await db.withTransactionAsync(async () => {
      const item = await db.getFirstAsync<Item>('SELECT * FROM items WHERE id = ?', [opts.itemId]);
      if (!item) throw new Error('Item not found');

      if (opts.direction === 'OUT' && item.qty < qty) {
        throw new Error(`Insufficient stock. Available: ${item.qty}`);
      }

      const newQty = opts.direction === 'IN' ? item.qty + qty : item.qty - qty;
      balance = newQty;

      await db.runAsync('UPDATE items SET qty = ?, updated_at = ?, last_sold_at = CASE WHEN ? = \'OUT\' THEN ? ELSE last_sold_at END WHERE id = ?', [
        newQty,
        todayISO(),
        opts.direction,
        todayISO(),
        opts.itemId,
      ]);

      await db.runAsync(
        `INSERT INTO stock_movements (item_id, direction, qty, balance_after, reason, invoice_ref, location_site_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          opts.itemId,
          opts.direction,
          qty,
          newQty,
          opts.reason || (opts.direction === 'IN' ? 'Stock In' : 'Stock Out'),
          opts.invoiceRef || '',
          opts.locationSiteId ?? item.location_site_id,
          todayISO(),
        ]
      );

      // update per-location qty
      const siteId = opts.locationSiteId ?? item.location_site_id;
      if (siteId) {
        const loc = await db.getFirstAsync<{ qty: number }>(
          'SELECT qty FROM item_location_qty WHERE item_id = ? AND location_site_id = ?',
          [opts.itemId, siteId]
        );
        const locQty = loc?.qty ?? 0;
        if (opts.direction === 'OUT' && locQty < qty) {
          // allow if total ok but location short — clamp location to 0 after
        }
        const newLoc =
          opts.direction === 'IN' ? locQty + qty : Math.max(0, locQty - qty);
        if (loc) {
          await db.runAsync(
            'UPDATE item_location_qty SET qty = ? WHERE item_id = ? AND location_site_id = ?',
            [newLoc, opts.itemId, siteId]
          );
        } else {
          await db.runAsync(
            'INSERT INTO item_location_qty (item_id, location_site_id, qty, rack, shelf, bin) VALUES (?,?,?,?,?,?)',
            [opts.itemId, siteId, newLoc, item.rack, item.shelf, item.bin]
          );
        }
      }
    });
    return { ok: true, balance };
  } catch (e: any) {
    return { ok: false, error: e?.message || 'Stock adjust failed' };
  }
}

export async function bulkAdjustStock(
  lines: Array<{ itemId: number; qty: number }>,
  direction: StockDirection,
  reason?: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  const db = await getDb();
  try {
    await db.withTransactionAsync(async () => {
      for (const line of lines) {
        const item = await db.getFirstAsync<Item>('SELECT * FROM items WHERE id = ?', [line.itemId]);
        if (!item) throw new Error(`Item #${line.itemId} not found`);
        const qty = safeNum(line.qty);
        if (qty <= 0) continue;
        if (direction === 'OUT' && item.qty < qty) {
          throw new Error(`Oversell guard: ${item.name} has only ${item.qty}`);
        }
        const newQty = direction === 'IN' ? item.qty + qty : item.qty - qty;
        await db.runAsync('UPDATE items SET qty = ?, updated_at = ? WHERE id = ?', [newQty, todayISO(), line.itemId]);
        await db.runAsync(
          `INSERT INTO stock_movements (item_id, direction, qty, balance_after, reason, invoice_ref, location_site_id, created_at)
           VALUES (?, ?, ?, ?, ?, '', ?, ?)`,
          [line.itemId, direction, qty, newQty, reason || `Bulk ${direction}`, item.location_site_id, todayISO()]
        );
      }
    });
    return { ok: true };
  } catch (e: any) {
    return { ok: false, error: e?.message || 'Bulk failed' };
  }
}

export async function getMovements(itemId?: number, limit = 50): Promise<Array<StockMovement & { item_name?: string }>> {
  const db = await getDb();
  if (itemId) {
    return db.getAllAsync(
      `SELECT * FROM stock_movements WHERE item_id = ? ORDER BY created_at DESC, id DESC LIMIT ?`,
      [itemId, limit]
    );
  }
  return db.getAllAsync(
    `SELECT m.*, i.name as item_name FROM stock_movements m
     LEFT JOIN items i ON i.id = m.item_id
     ORDER BY m.created_at DESC, m.id DESC LIMIT ?`,
    [limit]
  );
}

// ─── Dashboard ──────────────────────────────────────────────
export async function getDashboardStats(): Promise<DashboardStats> {
  const db = await getDb();
  const items = await db.getFirstAsync<{ c: number; q: number; v: number; low: number; out: number }>(`
    SELECT
      COUNT(*) as c,
      COALESCE(SUM(qty),0) as q,
      COALESCE(SUM(qty * purchase_price),0) as v,
      COALESCE(SUM(CASE WHEN qty > 0 AND qty <= reorder_point THEN 1 ELSE 0 END),0) as low,
      COALESCE(SUM(CASE WHEN qty <= 0 THEN 1 ELSE 0 END),0) as out
    FROM items
  `);

  const start = startOfDay().toISOString();
  const end = endOfDay().toISOString();

  const mov = await db.getFirstAsync<{ tin: number; tout: number }>(`
    SELECT
      COALESCE(SUM(CASE WHEN direction='IN' THEN qty ELSE 0 END),0) as tin,
      COALESCE(SUM(CASE WHEN direction='OUT' THEN qty ELSE 0 END),0) as tout
    FROM stock_movements WHERE created_at >= ? AND created_at <= ?
  `, [start, end]);

  const sales = await db.getFirstAsync<{ s: number; e: number }>(`
    SELECT
      COALESCE(SUM(grand_total),0) as s,
      COALESCE(SUM(grand_total - gst_total - (
        SELECT COALESCE(SUM(ii.qty * COALESCE(it.purchase_price,0)),0)
        FROM invoice_items ii LEFT JOIN items it ON it.id = ii.item_id
        WHERE ii.invoice_id = invoices.id
      )),0) as e
    FROM invoices WHERE created_at >= ? AND created_at <= ?
  `, [start, end]);

  const udhaar = await db.getFirstAsync<{ b: number }>('SELECT COALESCE(SUM(balance),0) as b FROM customers WHERE balance > 0');

  return {
    itemCount: items?.c || 0,
    totalQty: items?.q || 0,
    stockValue: items?.v || 0,
    lowStock: items?.low || 0,
    outOfStock: items?.out || 0,
    todayIn: mov?.tin || 0,
    todayOut: mov?.tout || 0,
    todaySales: sales?.s || 0,
    todayEarning: Math.max(0, sales?.e || 0),
    pendingUdhaar: udhaar?.b || 0,
  };
}

// ─── Customers / Khata ──────────────────────────────────────
export async function getCustomers(search?: string): Promise<Customer[]> {
  const db = await getDb();
  if (search) {
    const q = `%${search}%`;
    return db.getAllAsync('SELECT * FROM customers WHERE name LIKE ? OR phone LIKE ? ORDER BY name', [q, q]);
  }
  return db.getAllAsync('SELECT * FROM customers ORDER BY name');
}

export async function getCustomer(id: number): Promise<Customer | null> {
  const db = await getDb();
  return db.getFirstAsync('SELECT * FROM customers WHERE id = ?', [id]);
}

export async function upsertCustomer(input: Partial<Customer> & { name: string }): Promise<number> {
  const db = await getDb();
  if (input.id) {
    await db.runAsync(
      'UPDATE customers SET name=?, phone=?, address=?, gstin=?, notes=? WHERE id=?',
      [input.name, input.phone || '', input.address || '', input.gstin || '', input.notes || '', input.id]
    );
    return input.id;
  }
  const r = await db.runAsync(
    'INSERT INTO customers (name, phone, address, gstin, notes, balance, created_at) VALUES (?,?,?,?,?,0,?)',
    [input.name, input.phone || '', input.address || '', input.gstin || '', input.notes || '', todayISO()]
  );
  return r.lastInsertRowId;
}

export async function deleteCustomer(id: number): Promise<void> {
  const db = await getDb();
  await db.runAsync('DELETE FROM khata_entries WHERE customer_id = ?', [id]);
  await db.runAsync('DELETE FROM customers WHERE id = ?', [id]);
}

export async function addKhataEntry(opts: {
  customerId: number;
  type: 'Udhaar' | 'Payment' | 'Credit' | 'Adjustment';
  amount: number;
  method?: string;
  note?: string;
  invoiceId?: number | null;
}): Promise<void> {
  const db = await getDb();
  const amount = safeNum(opts.amount);
  await db.withTransactionAsync(async () => {
    await db.runAsync(
      'INSERT INTO khata_entries (customer_id, type, amount, method, note, invoice_id, created_at) VALUES (?,?,?,?,?,?,?)',
      [opts.customerId, opts.type, amount, opts.method || '', opts.note || '', opts.invoiceId ?? null, todayISO()]
    );
    const delta =
      opts.type === 'Udhaar' || opts.type === 'Adjustment'
        ? amount
        : opts.type === 'Payment' || opts.type === 'Credit'
          ? -amount
          : 0;
    await db.runAsync('UPDATE customers SET balance = balance + ? WHERE id = ?', [delta, opts.customerId]);
  });
}

export async function getKhataHistory(customerId: number): Promise<KhataEntry[]> {
  const db = await getDb();
  return db.getAllAsync('SELECT * FROM khata_entries WHERE customer_id = ? ORDER BY created_at DESC', [customerId]);
}

export async function getPendingUdhaarTotal(): Promise<number> {
  const db = await getDb();
  const r = await db.getFirstAsync<{ b: number }>('SELECT COALESCE(SUM(balance),0) as b FROM customers WHERE balance > 0');
  return r?.b || 0;
}

// ─── Suppliers ──────────────────────────────────────────────
export async function getSuppliers(search?: string): Promise<Supplier[]> {
  const db = await getDb();
  if (search) {
    const q = `%${search}%`;
    return db.getAllAsync('SELECT * FROM suppliers WHERE name LIKE ? OR phone LIKE ? ORDER BY name', [q, q]);
  }
  return db.getAllAsync('SELECT * FROM suppliers ORDER BY name');
}

export async function upsertSupplier(input: Partial<Supplier> & { name: string }): Promise<number> {
  const db = await getDb();
  if (input.id) {
    await db.runAsync(
      'UPDATE suppliers SET name=?, phone=?, address=?, gstin=?, notes=? WHERE id=?',
      [input.name, input.phone || '', input.address || '', input.gstin || '', input.notes || '', input.id]
    );
    return input.id;
  }
  const r = await db.runAsync(
    'INSERT INTO suppliers (name, phone, address, gstin, notes, payable, created_at) VALUES (?,?,?,?,?,0,?)',
    [input.name, input.phone || '', input.address || '', input.gstin || '', input.notes || '', todayISO()]
  );
  return r.lastInsertRowId;
}

export async function deleteSupplier(id: number): Promise<void> {
  const db = await getDb();
  await db.runAsync('DELETE FROM supplier_payments WHERE supplier_id = ?', [id]);
  await db.runAsync('DELETE FROM suppliers WHERE id = ?', [id]);
}

export async function addSupplierPayment(supplierId: number, amount: number, method = 'Cash', note = ''): Promise<void> {
  const db = await getDb();
  await db.withTransactionAsync(async () => {
    await db.runAsync(
      'INSERT INTO supplier_payments (supplier_id, amount, method, note, created_at) VALUES (?,?,?,?,?)',
      [supplierId, amount, method, note, todayISO()]
    );
    await db.runAsync('UPDATE suppliers SET payable = MAX(0, payable - ?) WHERE id = ?', [amount, supplierId]);
  });
}

// ─── Invoices ───────────────────────────────────────────────
export async function getInvoices(search?: string): Promise<Invoice[]> {
  const db = await getDb();
  if (search) {
    const q = `%${search}%`;
    return db.getAllAsync(
      `SELECT * FROM invoices WHERE invoice_no LIKE ? OR customer_name LIKE ? OR customer_phone LIKE ? OR qr_payload LIKE ?
       ORDER BY created_at DESC`,
      [q, q, q, q]
    );
  }
  return db.getAllAsync('SELECT * FROM invoices ORDER BY created_at DESC');
}

export async function getInvoice(id: number): Promise<{ invoice: Invoice; items: InvoiceItem[] } | null> {
  const db = await getDb();
  const invoice = await db.getFirstAsync<Invoice>('SELECT * FROM invoices WHERE id = ?', [id]);
  if (!invoice) return null;
  const items = await db.getAllAsync<InvoiceItem>('SELECT * FROM invoice_items WHERE invoice_id = ?', [id]);
  return { invoice, items };
}

export async function findInvoiceByQr(payload: string): Promise<Invoice | null> {
  const db = await getDb();
  return db.getFirstAsync(
    'SELECT * FROM invoices WHERE qr_payload = ? OR invoice_no = ? LIMIT 1',
    [payload, payload]
  );
}

export async function createInvoice(input: {
  customer_id?: number | null;
  customer_name: string;
  customer_phone?: string;
  customer_gstin?: string;
  items: Array<{ item_id?: number | null; name: string; sku?: string; hsn?: string; qty: number; rate: number; discount?: number; gst_percent?: number }>;
  discount?: number;
  is_interstate?: boolean;
  paid_amount?: number;
  payment_method?: string;
  notes?: string;
}): Promise<{ ok: true; id: number; invoice_no: string } | { ok: false; error: string }> {
  const db = await getDb();
  try {
    let invoiceId = 0;
    let invoiceNo = '';
    await db.withTransactionAsync(async () => {
      // oversell guard first (aggregate duplicate lines per item)
      const wanted = new Map<number, number>();
      for (const line of input.items) {
        if (line.item_id) wanted.set(line.item_id, (wanted.get(line.item_id) || 0) + safeNum(line.qty));
      }
      for (const [itemId, qty] of wanted) {
        const it = await db.getFirstAsync<Item>('SELECT * FROM items WHERE id = ?', [itemId]);
        if (!it) throw new Error(`Item missing: #${itemId}`);
        if (it.qty < qty) throw new Error(`Insufficient stock for ${it.name}. Available: ${it.qty}`);
      }

      const settings = await db.getFirstAsync<ShopSettings>('SELECT * FROM settings WHERE id = 1');
      invoiceNo = `${settings!.invoice_prefix}${String(settings!.next_invoice_no).padStart(4, '0')}`;

      let subtotal = 0;
      let gstTotal = 0;
      const computed = input.items.map((line) => {
        const lineBase = line.qty * line.rate - safeNum(line.discount);
        const gstPct = safeNum(line.gst_percent, 0);
        const gstAmt = (lineBase * gstPct) / 100;
        subtotal += lineBase;
        gstTotal += gstAmt;
        return { ...line, amount: lineBase + gstAmt };
      });

      const billDiscount = safeNum(input.discount);
      const taxable = Math.max(0, subtotal - billDiscount);
      // redistribute discount proportionally already applied at line; bill-level discount reduces grand
      const ratio = subtotal > 0 ? taxable / subtotal : 1;
      const adjGst = gstTotal * ratio;
      const cgst = input.is_interstate ? 0 : adjGst / 2;
      const sgst = input.is_interstate ? 0 : adjGst / 2;
      const igst = input.is_interstate ? adjGst : 0;
      const grand = taxable + adjGst;
      const paid = safeNum(input.paid_amount, 0);
      let status: 'Paid' | 'Pending' | 'Partial' = 'Pending';
      if (paid <= 0) status = 'Pending';
      else if (paid + 0.001 >= grand) status = 'Paid';
      else status = 'Partial';

      const qrPayload = `HASHMI|${invoiceNo}|${grand.toFixed(2)}`;
      const now = todayISO();

      const r = await db.runAsync(
        `INSERT INTO invoices (
          invoice_no, customer_id, customer_name, customer_phone, customer_gstin,
          subtotal, discount, cgst, sgst, igst, gst_total, grand_total, paid_amount,
          payment_status, payment_method, notes, is_interstate, created_at, qr_payload
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [
          invoiceNo,
          input.customer_id ?? null,
          input.customer_name || 'Walk-in',
          input.customer_phone || '',
          input.customer_gstin || '',
          subtotal,
          billDiscount,
          cgst,
          sgst,
          igst,
          adjGst,
          grand,
          Math.min(paid, grand),
          status,
          input.payment_method || 'Cash',
          input.notes || '',
          input.is_interstate ? 1 : 0,
          now,
          qrPayload,
        ]
      );
      invoiceId = r.lastInsertRowId;

      for (const line of computed) {
        await db.runAsync(
          `INSERT INTO invoice_items (invoice_id, item_id, name, sku, hsn, qty, rate, discount, gst_percent, amount)
           VALUES (?,?,?,?,?,?,?,?,?,?)`,
          [
            invoiceId,
            line.item_id ?? null,
            line.name,
            line.sku || '',
            line.hsn || '',
            line.qty,
            line.rate,
            safeNum(line.discount),
            safeNum(line.gst_percent),
            line.amount * ratio,
          ]
        );

        if (line.item_id) {
          const it = await db.getFirstAsync<Item>('SELECT * FROM items WHERE id = ?', [line.item_id]);
          if (it) {
            const newQty = it.qty - line.qty;
            await db.runAsync(
              'UPDATE items SET qty = ?, updated_at = ?, last_sold_at = ? WHERE id = ?',
              [newQty, now, now, line.item_id]
            );
            await db.runAsync(
              `INSERT INTO stock_movements (item_id, direction, qty, balance_after, reason, invoice_ref, location_site_id, created_at)
               VALUES (?, 'OUT', ?, ?, 'Invoice sale', ?, ?, ?)`,
              [line.item_id, line.qty, newQty, invoiceNo, it.location_site_id, now]
            );
          }
        }
      }

      await db.runAsync('UPDATE settings SET next_invoice_no = next_invoice_no + 1 WHERE id = 1');

      // Khata for unpaid portion
      const due = grand - Math.min(paid, grand);
      if (due > 0.01 && input.customer_id) {
        await db.runAsync(
          'INSERT INTO khata_entries (customer_id, type, amount, method, note, invoice_id, created_at) VALUES (?,?,?,?,?,?,?)',
          [input.customer_id, 'Udhaar', due, input.payment_method || '', `Invoice ${invoiceNo}`, invoiceId, now]
        );
        await db.runAsync('UPDATE customers SET balance = balance + ? WHERE id = ?', [due, input.customer_id]);
      }
    });
    return { ok: true, id: invoiceId, invoice_no: invoiceNo };
  } catch (e: any) {
    return { ok: false, error: e?.message || 'Failed to save invoice' };
  }
}

export async function updateInvoicePayment(
  invoiceId: number,
  paidAmount: number,
  method?: string
): Promise<void> {
  const db = await getDb();
  await db.withTransactionAsync(async () => {
    const inv = await db.getFirstAsync<Invoice>('SELECT * FROM invoices WHERE id = ?', [invoiceId]);
    if (!inv) throw new Error('Invoice not found');
    const prevPaid = inv.paid_amount;
    const newPaid = Math.min(inv.grand_total, safeNum(paidAmount));
    const delta = newPaid - prevPaid;
    let status: 'Paid' | 'Pending' | 'Partial' = 'Pending';
    if (newPaid <= 0) status = 'Pending';
    else if (newPaid + 0.001 >= inv.grand_total) status = 'Paid';
    else status = 'Partial';

    await db.runAsync(
      'UPDATE invoices SET paid_amount = ?, payment_status = ?, payment_method = COALESCE(?, payment_method) WHERE id = ?',
      [newPaid, status, method || null, invoiceId]
    );

    if (delta > 0 && inv.customer_id) {
      await db.runAsync(
        'INSERT INTO khata_entries (customer_id, type, amount, method, note, invoice_id, created_at) VALUES (?,?,?,?,?,?,?)',
        [inv.customer_id, 'Payment', delta, method || 'Cash', `Payment for ${inv.invoice_no}`, invoiceId, todayISO()]
      );
      await db.runAsync('UPDATE customers SET balance = MAX(0, balance - ?) WHERE id = ?', [delta, inv.customer_id]);
    }
  });
}

// ─── Purchase Orders ────────────────────────────────────────
export async function getPOs(): Promise<PurchaseOrder[]> {
  const db = await getDb();
  return db.getAllAsync('SELECT * FROM purchase_orders ORDER BY created_at DESC');
}

export async function getPO(id: number): Promise<{ po: PurchaseOrder; items: POItem[] } | null> {
  const db = await getDb();
  const po = await db.getFirstAsync<PurchaseOrder>('SELECT * FROM purchase_orders WHERE id = ?', [id]);
  if (!po) return null;
  const items = await db.getAllAsync<POItem>('SELECT * FROM po_items WHERE po_id = ?', [id]);
  return { po, items };
}

export async function createPO(input: {
  supplier_id?: number | null;
  supplier_name: string;
  notes?: string;
  items: Array<{ item_id?: number | null; name: string; sku?: string; qty_ordered: number; rate: number }>;
}): Promise<number> {
  const db = await getDb();
  const count = await db.getFirstAsync<{ c: number }>('SELECT COUNT(*) as c FROM purchase_orders');
  const poNo = `PO-${String((count?.c || 0) + 1).padStart(4, '0')}`;
  const total = input.items.reduce((s, i) => s + i.qty_ordered * i.rate, 0);
  let id = 0;
  await db.withTransactionAsync(async () => {
    const r = await db.runAsync(
      `INSERT INTO purchase_orders (po_no, supplier_id, supplier_name, status, notes, total, created_at)
       VALUES (?,?,?,'Pending',?,?,?)`,
      [poNo, input.supplier_id ?? null, input.supplier_name, input.notes || '', total, todayISO()]
    );
    id = r.lastInsertRowId;
    for (const it of input.items) {
      await db.runAsync(
        'INSERT INTO po_items (po_id, item_id, name, sku, qty_ordered, qty_received, rate) VALUES (?,?,?,?,?,0,?)',
        [id, it.item_id ?? null, it.name, it.sku || '', it.qty_ordered, it.rate]
      );
    }
  });
  return id;
}

export async function receivePO(
  poId: number,
  receives: Array<{ po_item_id: number; qty: number }>
): Promise<{ ok: true } | { ok: false; error: string }> {
  const db = await getDb();
  try {
    await db.withTransactionAsync(async () => {
      const po = await db.getFirstAsync<PurchaseOrder>('SELECT * FROM purchase_orders WHERE id = ?', [poId]);
      if (!po) throw new Error('PO not found');
      let payableAdd = 0;

      for (const rec of receives) {
        const line = await db.getFirstAsync<POItem>('SELECT * FROM po_items WHERE id = ? AND po_id = ?', [
          rec.po_item_id,
          poId,
        ]);
        if (!line) continue;
        const qty = Math.min(safeNum(rec.qty), line.qty_ordered - line.qty_received);
        if (qty <= 0) continue;

        await db.runAsync('UPDATE po_items SET qty_received = qty_received + ? WHERE id = ?', [qty, line.id]);
        payableAdd += qty * line.rate;

        if (line.item_id) {
          const item = await db.getFirstAsync<Item>('SELECT * FROM items WHERE id = ?', [line.item_id]);
          if (item) {
            const newQty = item.qty + qty;
            await db.runAsync('UPDATE items SET qty = ?, updated_at = ? WHERE id = ?', [newQty, todayISO(), item.id]);
            await db.runAsync(
              `INSERT INTO stock_movements (item_id, direction, qty, balance_after, reason, invoice_ref, location_site_id, created_at)
               VALUES (?, 'IN', ?, ?, 'PO Receive', ?, ?, ?)`,
              [item.id, qty, newQty, po.po_no, item.location_site_id, todayISO()]
            );
          }
        } else {
          // create item from PO line
          const now = todayISO();
          const r = await db.runAsync(
            `INSERT INTO items (name, sku, oem, barcode, brand, category_id, sub_category, unit, qty, reorder_point,
              purchase_price, mrp, selling_price, gst_percent, hsn, supplier_id, warranty_months, notes,
              photo_uri, warehouse, rack, shelf, bin, location_site_id, fitment_json, created_at, updated_at)
             VALUES (?,?,?,?,?,NULL,'','pcs',?,5,?,0,?,18,'',?,?, '','','','','','',NULL,'[]',?,?)`,
            [line.name, line.sku || generateSKU(line.name), '', line.sku || '', '', qty, line.rate, line.rate, po.supplier_id, '', now, now]
          );
          await db.runAsync('UPDATE po_items SET item_id = ? WHERE id = ?', [r.lastInsertRowId, line.id]);
          await db.runAsync(
            `INSERT INTO stock_movements (item_id, direction, qty, balance_after, reason, invoice_ref, location_site_id, created_at)
             VALUES (?, 'IN', ?, ?, 'PO Receive', ?, NULL, ?)`,
            [r.lastInsertRowId, qty, qty, po.po_no, now]
          );
        }
      }

      const lines = await db.getAllAsync<POItem>('SELECT * FROM po_items WHERE po_id = ?', [poId]);
      const allReceived = lines.every((l) => l.qty_received >= l.qty_ordered);
      const anyReceived = lines.some((l) => l.qty_received > 0);
      const status = allReceived ? 'Received' : anyReceived ? 'Partial' : 'Pending';
      await db.runAsync(
        'UPDATE purchase_orders SET status = ?, received_at = CASE WHEN ? = \'Received\' THEN ? ELSE received_at END WHERE id = ?',
        [status, status, todayISO(), poId]
      );

      if (payableAdd > 0 && po.supplier_id) {
        await db.runAsync('UPDATE suppliers SET payable = payable + ? WHERE id = ?', [payableAdd, po.supplier_id]);
      }
    });
    return { ok: true };
  } catch (e: any) {
    return { ok: false, error: e?.message || 'Receive failed' };
  }
}

// ─── Returns ────────────────────────────────────────────────
export async function createReturn(input: {
  type: 'Return' | 'Exchange' | 'Warranty';
  invoice_id?: number | null;
  customer_id?: number | null;
  item_id?: number | null;
  item_name: string;
  qty: number;
  amount: number;
  reason?: string;
  restock?: boolean;
  warranty_expiry?: string | null;
  exchange_item_id?: number | null;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const db = await getDb();
  try {
    await db.withTransactionAsync(async () => {
      await db.runAsync(
        `INSERT INTO returns (type, invoice_id, customer_id, item_id, item_name, qty, amount, reason, restock, created_at, warranty_expiry)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
        [
          input.type,
          input.invoice_id ?? null,
          input.customer_id ?? null,
          input.item_id ?? null,
          input.item_name,
          input.qty,
          input.amount,
          input.reason || '',
          input.restock === false ? 0 : 1,
          todayISO(),
          input.warranty_expiry ?? null,
        ]
      );

      if (input.restock !== false && input.item_id) {
        const item = await db.getFirstAsync<Item>('SELECT * FROM items WHERE id = ?', [input.item_id]);
        if (item) {
          const newQty = item.qty + input.qty;
          await db.runAsync('UPDATE items SET qty = ?, updated_at = ? WHERE id = ?', [newQty, todayISO(), item.id]);
          await db.runAsync(
            `INSERT INTO stock_movements (item_id, direction, qty, balance_after, reason, invoice_ref, location_site_id, created_at)
             VALUES (?, 'IN', ?, ?, ?, '', ?, ?)`,
            [item.id, input.qty, newQty, `${input.type} restock`, item.location_site_id, todayISO()]
          );
        }
      }

      // credit customer khata
      if (input.customer_id && input.amount > 0) {
        await db.runAsync(
          'INSERT INTO khata_entries (customer_id, type, amount, method, note, invoice_id, created_at) VALUES (?,?,?,?,?,?,?)',
          [input.customer_id, 'Credit', input.amount, '', `${input.type}: ${input.item_name}`, input.invoice_id ?? null, todayISO()]
        );
        await db.runAsync('UPDATE customers SET balance = balance - ? WHERE id = ?', [input.amount, input.customer_id]);
      }

      // exchange out
      if (input.type === 'Exchange' && input.exchange_item_id) {
        const ex = await db.getFirstAsync<Item>('SELECT * FROM items WHERE id = ?', [input.exchange_item_id]);
        if (!ex) throw new Error('Exchange item not found');
        if (ex.qty < 1) throw new Error('Exchange item out of stock');
        const newQty = ex.qty - 1;
        await db.runAsync('UPDATE items SET qty = ?, updated_at = ? WHERE id = ?', [newQty, todayISO(), ex.id]);
        await db.runAsync(
          `INSERT INTO stock_movements (item_id, direction, qty, balance_after, reason, invoice_ref, location_site_id, created_at)
           VALUES (?, 'OUT', 1, ?, 'Exchange out', '', ?, ?)`,
          [ex.id, newQty, ex.location_site_id, todayISO()]
        );
      }
    });
    return { ok: true };
  } catch (e: any) {
    return { ok: false, error: e?.message || 'Return failed' };
  }
}

export async function getReturns(): Promise<ReturnRecord[]> {
  const db = await getDb();
  return db.getAllAsync('SELECT * FROM returns ORDER BY created_at DESC');
}

export async function getWarrantyAlerts(): Promise<ReturnRecord[]> {
  const db = await getDb();
  const soon = addDays(new Date(), 30).toISOString();
  return db.getAllAsync(
    `SELECT * FROM returns WHERE type = 'Warranty' AND warranty_expiry IS NOT NULL AND warranty_expiry <= ? ORDER BY warranty_expiry`,
    [soon]
  );
}

// ─── Transfers ──────────────────────────────────────────────
export async function transferStock(opts: {
  itemId: number;
  fromSiteId: number;
  toSiteId: number;
  qty: number;
  note?: string;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const db = await getDb();
  const qty = safeNum(opts.qty);
  if (qty <= 0) return { ok: false, error: 'Invalid qty' };
  if (opts.fromSiteId === opts.toSiteId) return { ok: false, error: 'Same location' };
  try {
    await db.withTransactionAsync(async () => {
      const from = await db.getFirstAsync<{ qty: number }>(
        'SELECT qty FROM item_location_qty WHERE item_id = ? AND location_site_id = ?',
        [opts.itemId, opts.fromSiteId]
      );
      const fromQty = from?.qty ?? 0;
      // Also check total item qty as source of truth when location rows incomplete
      const item = await db.getFirstAsync<Item>('SELECT * FROM items WHERE id = ?', [opts.itemId]);
      if (!item) throw new Error('Item not found');
      // Items created via PO/supplier invoice may have no location row yet:
      // treat total qty as sitting at the source and backfill the row.
      const effectiveFromQty = from ? fromQty : item.qty;
      if (effectiveFromQty < qty) throw new Error('Not enough qty at source');

      if (from) {
        await db.runAsync(
          'UPDATE item_location_qty SET qty = qty - ? WHERE item_id = ? AND location_site_id = ?',
          [qty, opts.itemId, opts.fromSiteId]
        );
      } else {
        await db.runAsync(
          'INSERT INTO item_location_qty (item_id, location_site_id, qty, rack, shelf, bin) VALUES (?,?,?,?,?,?)',
          [opts.itemId, opts.fromSiteId, item.qty - qty, item.rack, item.shelf, item.bin]
        );
      }

      const to = await db.getFirstAsync<{ id: number }>(
        'SELECT id FROM item_location_qty WHERE item_id = ? AND location_site_id = ?',
        [opts.itemId, opts.toSiteId]
      );
      if (to) {
        await db.runAsync(
          'UPDATE item_location_qty SET qty = qty + ? WHERE item_id = ? AND location_site_id = ?',
          [qty, opts.itemId, opts.toSiteId]
        );
      } else {
        await db.runAsync(
          'INSERT INTO item_location_qty (item_id, location_site_id, qty, rack, shelf, bin) VALUES (?,?,?,?,?,?)',
          [opts.itemId, opts.toSiteId, qty, item.rack, item.shelf, item.bin]
        );
      }

      await db.runAsync(
        'UPDATE items SET location_site_id = ?, updated_at = ? WHERE id = ?',
        [opts.toSiteId, todayISO(), opts.itemId]
      );

      await db.runAsync(
        'INSERT INTO transfers (item_id, from_site_id, to_site_id, qty, note, created_at) VALUES (?,?,?,?,?,?)',
        [opts.itemId, opts.fromSiteId, opts.toSiteId, qty, opts.note || '', todayISO()]
      );

      await db.runAsync(
        `INSERT INTO stock_movements (item_id, direction, qty, balance_after, reason, invoice_ref, location_site_id, created_at)
         VALUES (?, 'OUT', ?, ?, 'Transfer out', '', ?, ?)`,
        [opts.itemId, qty, item.qty, opts.fromSiteId, todayISO()]
      );
      await db.runAsync(
        `INSERT INTO stock_movements (item_id, direction, qty, balance_after, reason, invoice_ref, location_site_id, created_at)
         VALUES (?, 'IN', ?, ?, 'Transfer in', '', ?, ?)`,
        [opts.itemId, qty, item.qty, opts.toSiteId, todayISO()]
      );
    });
    return { ok: true };
  } catch (e: any) {
    return { ok: false, error: e?.message || 'Transfer failed' };
  }
}

export async function getTransfers(): Promise<Array<Transfer & { item_name?: string; from_name?: string; to_name?: string }>> {
  const db = await getDb();
  return db.getAllAsync(`
    SELECT t.*, i.name as item_name, f.name as from_name, dest.name as to_name
    FROM transfers t
    LEFT JOIN items i ON i.id = t.item_id
    LEFT JOIN location_sites f ON f.id = t.from_site_id
    LEFT JOIN location_sites dest ON dest.id = t.to_site_id
    ORDER BY t.created_at DESC
  `);
}

// ─── Earnings ───────────────────────────────────────────────
export async function getEarnings(from: Date, to: Date): Promise<EarningsPeriod & { topCategories: any[]; topParts: any[]; daily: any[] }> {
  const db = await getDb();
  const a = from.toISOString();
  const b = to.toISOString();

  const inv = await db.getAllAsync<Invoice>(
    'SELECT * FROM invoices WHERE created_at >= ? AND created_at <= ?',
    [a, b]
  );

  const rets = await db.getFirstAsync<{ r: number }>(
    `SELECT COALESCE(SUM(amount),0) as r FROM returns WHERE created_at >= ? AND created_at <= ? AND type IN ('Return','Warranty')`,
    [a, b]
  );

  let sales = 0,
    gst = 0,
    cash = 0,
    upi = 0,
    bank = 0,
    udhaar = 0,
    cogs = 0;

  for (const i of inv) {
    sales += i.grand_total;
    gst += i.gst_total;
    const collected = i.paid_amount;
    const due = i.grand_total - i.paid_amount;
    udhaar += Math.max(0, due);
    const m = (i.payment_method || '').toLowerCase();
    if (m.includes('upi')) upi += collected;
    else if (m.includes('bank')) bank += collected;
    else cash += collected;

    const lines = await db.getAllAsync<InvoiceItem & { purchase_price?: number }>(
      `SELECT ii.*, it.purchase_price FROM invoice_items ii LEFT JOIN items it ON it.id = ii.item_id WHERE ii.invoice_id = ?`,
      [i.id]
    );
    for (const l of lines) {
      cogs += l.qty * safeNum((l as any).purchase_price);
    }
  }

  const returns = rets?.r || 0;
  const retCogsRow = await db.getFirstAsync<{ c: number }>(
    `SELECT COALESCE(SUM(r.qty * COALESCE(it.purchase_price,0)),0) as c
     FROM returns r LEFT JOIN items it ON it.id = r.item_id
     WHERE r.created_at >= ? AND r.created_at <= ? AND r.type IN ('Return','Warranty') AND r.restock = 1`,
    [a, b]
  );
  const netEarning = sales - gst - cogs - returns + (retCogsRow?.c || 0);
  const profit = netEarning;

  const topCategories = await db.getAllAsync(`
    SELECT COALESCE(c.name, 'Uncategorized') as name, SUM(ii.amount) as total
    FROM invoice_items ii
    JOIN invoices inv ON inv.id = ii.invoice_id
    LEFT JOIN items it ON it.id = ii.item_id
    LEFT JOIN categories c ON c.id = it.category_id
    WHERE inv.created_at >= ? AND inv.created_at <= ?
    GROUP BY c.name ORDER BY total DESC LIMIT 8
  `, [a, b]);

  const topParts = await db.getAllAsync(`
    SELECT ii.name, SUM(ii.amount) as total, SUM(ii.qty) as qty
    FROM invoice_items ii
    JOIN invoices inv ON inv.id = ii.invoice_id
    WHERE inv.created_at >= ? AND inv.created_at <= ?
    GROUP BY ii.name ORDER BY total DESC LIMIT 8
  `, [a, b]);

  // daily buckets
  const dailyMap: Record<string, number> = {};
  for (const i of inv) {
    const k = toDateKey(i.created_at);
    dailyMap[k] = (dailyMap[k] || 0) + i.grand_total;
  }
  const daily = Object.keys(dailyMap)
    .sort()
    .map((date) => ({ date, amount: dailyMap[date] }));

  return {
    sales,
    profit,
    netEarning,
    cash,
    upi,
    bank,
    udhaar,
    gst,
    invoiceCount: inv.length,
    averageBill: inv.length ? sales / inv.length : 0,
    returns,
    topCategories,
    topParts,
    daily,
  };
}

export async function getLowStockItems(): Promise<Item[]> {
  const db = await getDb();
  return db.getAllAsync('SELECT * FROM items WHERE qty <= reorder_point ORDER BY qty ASC, name');
}

export async function getDeadStock(days = 90): Promise<Item[]> {
  const db = await getDb();
  const cutoff = addDays(new Date(), -days).toISOString();
  return db.getAllAsync(
    `SELECT * FROM items WHERE qty > 0 AND (last_sold_at IS NULL OR last_sold_at < ?) AND created_at < ? ORDER BY qty DESC`,
    [cutoff, cutoff]
  );
}

export async function getDailyClosing(date = new Date()) {
  const from = startOfDay(date);
  const to = endOfDay(date);
  const e = await getEarnings(from, to);
  const db = await getDb();
  const mov = await db.getFirstAsync<{ tin: number; tout: number }>(`
    SELECT
      COALESCE(SUM(CASE WHEN direction='IN' THEN qty ELSE 0 END),0) as tin,
      COALESCE(SUM(CASE WHEN direction='OUT' THEN qty ELSE 0 END),0) as tout
    FROM stock_movements WHERE created_at >= ? AND created_at <= ?
  `, [from.toISOString(), to.toISOString()]);
  return { ...e, todayIn: mov?.tin || 0, todayOut: mov?.tout || 0 };
}

// Supplier invoice lines → stock in
export async function importSupplierInvoiceLines(
  lines: Array<{
    name: string;
    sku?: string;
    oem?: string;
    brand?: string;
    qty: number;
    purchase_price?: number;
    selling_price?: number;
    category_name?: string;
  }>,
  supplierId?: number | null
): Promise<{ created: number; updated: number }> {
  const db = await getDb();
  let created = 0,
    updated = 0;
  await db.withTransactionAsync(async () => {
    for (const line of lines) {
      if (!line.name?.trim() || safeNum(line.qty) <= 0) continue;
      let item: Item | null = null;
      if (line.sku) item = await db.getFirstAsync('SELECT * FROM items WHERE sku = ?', [line.sku]);
      if (!item && line.oem) item = await db.getFirstAsync('SELECT * FROM items WHERE oem = ?', [line.oem]);

      let categoryId: number | null = null;
      if (line.category_name) {
        const cat = await db.getFirstAsync<Category>('SELECT * FROM categories WHERE name = ? COLLATE NOCASE', [
          line.category_name,
        ]);
        categoryId = cat?.id ?? null;
      }

      if (item) {
        const newQty = item.qty + line.qty;
        await db.runAsync(
          'UPDATE items SET qty = ?, purchase_price = COALESCE(?, purchase_price), updated_at = ?, supplier_id = COALESCE(?, supplier_id) WHERE id = ?',
          [newQty, line.purchase_price ?? null, todayISO(), supplierId ?? null, item.id]
        );
        await db.runAsync(
          `INSERT INTO stock_movements (item_id, direction, qty, balance_after, reason, invoice_ref, location_site_id, created_at)
           VALUES (?, 'IN', ?, ?, 'Supplier invoice', '', ?, ?)`,
          [item.id, line.qty, newQty, item.location_site_id, todayISO()]
        );
        updated++;
      } else {
        const now = todayISO();
        const sku = line.sku || generateSKU(line.name, line.brand);
        const r = await db.runAsync(
          `INSERT INTO items (name, sku, oem, barcode, brand, category_id, sub_category, unit, qty, reorder_point,
            purchase_price, mrp, selling_price, gst_percent, hsn, supplier_id, warranty_months, notes,
            photo_uri, warehouse, rack, shelf, bin, location_site_id, fitment_json, created_at, updated_at)
           VALUES (?,?,?,?,?,?, '','pcs',?,5,?,0,?,18,'',?,0,'','','','','','',NULL,'[]',?,?)`,
          [
            line.name.trim(),
            sku,
            line.oem || '',
            sku,
            line.brand || '',
            categoryId,
            line.qty,
            safeNum(line.purchase_price),
            safeNum(line.selling_price, safeNum(line.purchase_price) * 1.2),
            supplierId ?? null,
            now,
            now,
          ]
        );
        await db.runAsync(
          `INSERT INTO stock_movements (item_id, direction, qty, balance_after, reason, invoice_ref, location_site_id, created_at)
           VALUES (?, 'IN', ?, ?, 'Supplier invoice', '', NULL, ?)`,
          [r.lastInsertRowId, line.qty, line.qty, now]
        );
        created++;
      }
    }
    if (supplierId) {
      const total = lines.reduce((s, l) => s + safeNum(l.qty) * safeNum(l.purchase_price), 0);
      if (total > 0) {
        await db.runAsync('UPDATE suppliers SET payable = payable + ? WHERE id = ?', [total, supplierId]);
      }
    }
  });
  return { created, updated };
}
