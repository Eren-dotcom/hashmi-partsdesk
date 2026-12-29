// ── Business-flow persistence (quotations, warranty, vehicles, closing) ──────
// Lives beside db.ts so the pure rules stay in business.ts and the SQL stays
// here. Every write is transactional, enqueues its outbox row for Supabase, and
// appends an audit entry when the action is auditable (src/roles.ts).
//
// Migration is additive only: CREATE TABLE IF NOT EXISTS + guarded ALTERs, so
// an install from any earlier build upgrades in place with no data loss.

import {
  all, enqueueInTx, first, run, withTx, type Row,
} from './db';
import { LOCAL_SHOP_ID } from './constants';
import { round2, uid } from './format';
import {
  computeTotals, quotationValidUntil, quotationStatusAt, canConvertQuotation, quotationToBillInput,
  warrantyExpiry, warrantyStatusAt, canFileClaim, canAdvanceClaim, reconcileCash, canReopenDay, canCloseDay,
  dayKey, type MoneyLine, type QuotationStatus, type WarrantyStatus, type WarrantyClaimStatus,
  type ClosingReconciliation, type PaymentMode, MAX_REOPENS,
} from './business';

export async function initBusinessSchema(): Promise<void> {
  await run(`CREATE TABLE IF NOT EXISTS quotations (
    id TEXT PRIMARY KEY, quote_no TEXT, customer_id TEXT, customer_name TEXT, customer_phone TEXT,
    vehicle_id TEXT, vehicle_label TEXT, lines_json TEXT, bill_discount REAL DEFAULT 0,
    sub_total REAL DEFAULT 0, tax_total REAL DEFAULT 0, round_off REAL DEFAULT 0, total REAL DEFAULT 0,
    gst_enabled INTEGER DEFAULT 0, intra_state INTEGER DEFAULT 1, validity_days INTEGER DEFAULT 7,
    valid_until INTEGER, status TEXT DEFAULT 'open', converted_invoice_id TEXT, note TEXT,
    created_by TEXT, shop_id TEXT, created_at INTEGER, updated_at INTEGER, deleted_at INTEGER DEFAULT 0)`);
  await run(`CREATE TABLE IF NOT EXISTS warranty_records (
    id TEXT PRIMARY KEY, invoice_id TEXT, invoice_line_id TEXT, item_id TEXT, item_name TEXT, sku TEXT,
    customer_id TEXT, customer_name TEXT, vehicle_id TEXT, months INTEGER DEFAULT 0, terms TEXT,
    issued_at INTEGER, expires_at INTEGER, status TEXT DEFAULT 'active', claim_status TEXT DEFAULT '',
    replacement_item_id TEXT, claimed_count INTEGER DEFAULT 0, note TEXT, created_by TEXT, shop_id TEXT,
    created_at INTEGER, updated_at INTEGER, deleted_at INTEGER DEFAULT 0)`);
  {
    const wcols = await all<Row>('PRAGMA table_info(warranty_records)');
    if (!wcols.some((c) => String(c.name) === 'claim_status')) {
      await run(`ALTER TABLE warranty_records ADD COLUMN claim_status TEXT DEFAULT ''`);
    }
  }
  await run(`CREATE TABLE IF NOT EXISTS warranty_events (
    id TEXT PRIMARY KEY, warranty_id TEXT, status TEXT, from_status TEXT, reason TEXT, actor TEXT,
    shop_id TEXT, created_at INTEGER)`);
  await run(`CREATE TABLE IF NOT EXISTS vehicle_records (
    id TEXT PRIMARY KEY, reg_no TEXT, make TEXT, model TEXT, year TEXT, fuel TEXT, variant TEXT,
    customer_id TEXT, customer_name TEXT, source TEXT, notes TEXT, shop_id TEXT, created_at INTEGER,
    updated_at INTEGER, deleted_at INTEGER DEFAULT 0)`);
  await run(`CREATE TABLE IF NOT EXISTS expenses (
    id TEXT PRIMARY KEY, day TEXT, category TEXT, amount REAL DEFAULT 0, mode TEXT DEFAULT 'Cash',
    note TEXT, created_by TEXT, shop_id TEXT, created_at INTEGER)`);
  await run(`CREATE TABLE IF NOT EXISTS audit_log (
    seq INTEGER, id TEXT PRIMARY KEY, action TEXT, entity TEXT, entity_id TEXT, actor TEXT,
    at INTEGER, before_json TEXT, after_json TEXT, note TEXT, prev_hash TEXT, hash TEXT,
    shop_id TEXT, created_at INTEGER)`);
  await run(`CREATE TABLE IF NOT EXISTS sync_conflicts (
    id TEXT PRIMARY KEY, table_name TEXT, row_id TEXT, outcome TEXT, rule TEXT, loser_json TEXT,
    fields_from_remote TEXT, resolved INTEGER DEFAULT 0, resolution TEXT, actor TEXT,
    shop_id TEXT, created_at INTEGER, resolved_at INTEGER)`);
  // daily_closings: per-mode / reconciliation / lock columns (additive).
  const cols = await all<Row>('PRAGMA table_info(daily_closings)');
  const have = new Set(cols.map((c) => String(c.name)));
  const adds: Array<[string, string]> = [
    ['opening_float', 'REAL DEFAULT 0'], ['counted_cash', 'REAL DEFAULT 0'],
    ['cash_difference', 'REAL DEFAULT 0'], ['expenses_total', 'REAL DEFAULT 0'],
    ['refunds_total', 'REAL DEFAULT 0'], ['by_mode_json', "TEXT DEFAULT ''"],
    ['locked_at', 'INTEGER DEFAULT 0'], ['locked_by', "TEXT DEFAULT ''"],
    ['reopened_count', 'INTEGER DEFAULT 0'], ['close_note', "TEXT DEFAULT ''"],
  ];
  for (const [c, def] of adds) if (!have.has(c)) await run(`ALTER TABLE daily_closings ADD COLUMN ${c} ${def}`);
  // items: raw snapshot columns for the normalisation pass (write-once).
  const icols = await all<Row>('PRAGMA table_info(items)');
  const ihave = new Set(icols.map((c) => String(c.name)));
  for (const [c, def] of [['raw_name', "TEXT DEFAULT ''"], ['raw_category', "TEXT DEFAULT ''"], ['raw_position', "TEXT DEFAULT ''"], ['norm_at', 'INTEGER DEFAULT 0']] as Array<[string, string]>) {
    if (!ihave.has(c)) await run(`ALTER TABLE items ADD COLUMN ${c} ${def}`);
  }
}

// ── Quotations ──────────────────────────────────────────────────────────────

export interface QuotationRecord {
  id: string;
  quoteNo: string;
  customerId: string;
  customerName: string;
  customerPhone: string;
  vehicleId: string;
  vehicleLabel: string;
  lines: MoneyLine[];
  billDiscount: number;
  subTotal: number;
  taxTotal: number;
  roundOff: number;
  total: number;
  gstEnabled: boolean;
  intraState: boolean;
  validityDays: number;
  validUntil: number;
  status: QuotationStatus;
  convertedInvoiceId: string;
  note: string;
  createdBy: string;
  createdAt: number;
  updatedAt: number;
}

function quotationFromRow(r: Row): QuotationRecord {
  let lines: MoneyLine[] = [];
  try { lines = JSON.parse(r.lines_json || '[]'); } catch { lines = []; }
  return {
    id: r.id, quoteNo: r.quote_no || '', customerId: r.customer_id || '', customerName: r.customer_name || '',
    customerPhone: r.customer_phone || '', vehicleId: r.vehicle_id || '', vehicleLabel: r.vehicle_label || '',
    lines, billDiscount: +r.bill_discount || 0, subTotal: +r.sub_total || 0, taxTotal: +r.tax_total || 0,
    roundOff: +r.round_off || 0, total: +r.total || 0, gstEnabled: !!+r.gst_enabled, intraState: r.intra_state === undefined ? true : !!+r.intra_state,
    validityDays: +r.validity_days || 7, validUntil: +r.valid_until || 0,
    status: (r.status || 'open') as QuotationStatus, convertedInvoiceId: r.converted_invoice_id || '',
    note: r.note || '', createdBy: r.created_by || '', createdAt: +r.created_at || 0, updatedAt: +r.updated_at || 0,
  };
}

export interface QuotationInput {
  customerId?: string; customerName?: string; customerPhone?: string;
  vehicleId?: string; vehicleLabel?: string;
  lines: MoneyLine[]; billDiscount?: number; gstEnabled?: boolean; intraState?: boolean;
  validityDays?: number; note?: string; user: string;
}

export async function createQuotation(input: QuotationInput, now = Date.now()): Promise<QuotationRecord> {
  if (!input.lines || !input.lines.length) throw new Error('Add at least one part to the quotation');
  for (const l of input.lines) {
    if (!(Number(l.qty) > 0)) throw new Error('Every quotation line needs a qty');
    if (!(Number(l.price) >= 0)) throw new Error('Every quotation line needs a price');
  }
  const totals = computeTotals({ lines: input.lines, billDiscount: input.billDiscount, gstEnabled: input.gstEnabled, intraState: input.intraState });
  const id = uid();
  const seq = await nextQuoteSeq();
  const quoteNo = `Q-${String(seq).padStart(4, '0')}`;
  const validUntil = quotationValidUntil(now, input.validityDays);
  await withTx(async () => {
    await run(
      `INSERT INTO quotations(id,quote_no,customer_id,customer_name,customer_phone,vehicle_id,vehicle_label,
        lines_json,bill_discount,sub_total,tax_total,round_off,total,gst_enabled,intra_state,validity_days,
        valid_until,status,converted_invoice_id,note,created_by,shop_id,created_at,updated_at,deleted_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0)`,
      [id, quoteNo, input.customerId || '', input.customerName || '', input.customerPhone || '',
        input.vehicleId || '', input.vehicleLabel || '', JSON.stringify(input.lines), totals.billDiscount,
        totals.subTotal, totals.taxTotal, totals.roundOff, totals.total, input.gstEnabled ? 1 : 0,
        input.intraState === false ? 0 : 1, input.validityDays || 7, validUntil, 'open', '', input.note || '',
        input.user, LOCAL_SHOP_ID, now, now],
    );
    const row = await first<Row>('SELECT * FROM quotations WHERE id=?', [id]);
    if (row) await enqueueInTx('quotations', id, 'upsert', row);
  });
  const row = await first<Row>('SELECT * FROM quotations WHERE id=?', [id]);
  return quotationFromRow(row || {});
}

async function nextQuoteSeq(): Promise<number> {
  const r = await first<{ n: number }>('SELECT COUNT(*) AS n FROM quotations');
  return (+(r?.n ?? 0)) + 1;
}

export async function listQuotations(limit = 100): Promise<QuotationRecord[]> {
  const rows = await all<Row>('SELECT * FROM quotations WHERE COALESCE(deleted_at,0)=0 ORDER BY created_at DESC LIMIT ?', [limit]);
  return rows.map(quotationFromRow);
}

export async function getQuotation(id: string): Promise<QuotationRecord | null> {
  const row = await first<Row>('SELECT * FROM quotations WHERE id=?', [id]);
  return row ? quotationFromRow(row) : null;
}

export async function updateQuotation(id: string, patch: Partial<QuotationInput>, user: string, now = Date.now()): Promise<QuotationRecord> {
  const q = await getQuotation(id);
  if (!q) throw new Error('Quotation not found');
  if (q.status !== 'open') throw new Error(`This quotation is ${q.status} — it cannot be edited`);
  const lines = patch.lines || q.lines;
  const totals = computeTotals({
    lines, billDiscount: patch.billDiscount ?? q.billDiscount,
    gstEnabled: patch.gstEnabled ?? q.gstEnabled, intraState: patch.intraState ?? q.intraState,
  });
  const validityDays = patch.validityDays ?? q.validityDays;
  const validUntil = patch.validityDays ? quotationValidUntil(now, validityDays) : q.validUntil;
  await withTx(async () => {
    await run(
      `UPDATE quotations SET lines_json=?,bill_discount=?,sub_total=?,tax_total=?,round_off=?,total=?,
        customer_id=?,customer_name=?,customer_phone=?,vehicle_id=?,vehicle_label=?,note=?,
        validity_days=?,valid_until=?,updated_at=? WHERE id=?`,
      [JSON.stringify(lines), totals.billDiscount, totals.subTotal, totals.taxTotal, totals.roundOff, totals.total,
        patch.customerId ?? q.customerId, patch.customerName ?? q.customerName, patch.customerPhone ?? q.customerPhone,
        patch.vehicleId ?? q.vehicleId, patch.vehicleLabel ?? q.vehicleLabel, patch.note ?? q.note,
        validityDays, validUntil, now, id],
    );
    const row = await first<Row>('SELECT * FROM quotations WHERE id=?', [id]);
    if (row) await enqueueInTx('quotations', id, 'upsert', row);
  });
  return (await getQuotation(id))!;
}

/** Convert → bill. Refuses expired/converted quotes (never silently bills). */
export async function convertQuotation(id: string, user: string, now = Date.now()): Promise<{ quotation: QuotationRecord; billInput: ReturnType<typeof quotationToBillInput> }> {
  const q = await getQuotation(id);
  if (!q) throw new Error('Quotation not found');
  const check = canConvertQuotation(q, now);
  if (!check.ok) throw new Error(check.reason);
  await withTx(async () => {
    await run('UPDATE quotations SET status=?, updated_at=? WHERE id=?', ['converted', now, id]);
    const row = await first<Row>('SELECT * FROM quotations WHERE id=?', [id]);
    if (row) await enqueueInTx('quotations', id, 'upsert', row);
  });
  const updated = (await getQuotation(id))!;
  return { quotation: updated, billInput: quotationToBillInput(updated) };
}

export async function cancelQuotation(id: string, user: string, now = Date.now()): Promise<void> {
  const q = await getQuotation(id);
  if (!q) throw new Error('Quotation not found');
  if (q.status === 'converted') throw new Error('A converted quotation cannot be cancelled — cancel the bill instead');
  await withTx(async () => {
    await run('UPDATE quotations SET status=?, updated_at=? WHERE id=?', ['cancelled', now, id]);
    const row = await first<Row>('SELECT * FROM quotations WHERE id=?', [id]);
    if (row) await enqueueInTx('quotations', id, 'upsert', row);
  });
}

// ── Warranty ────────────────────────────────────────────────────────────────

export interface WarrantyRecordLite {
  id: string; invoiceId: string; itemId: string; itemName: string; sku: string;
  customerId: string; customerName: string; vehicleId: string; months: number; terms: string;
  issuedAt: number; expiresAt: number; status: WarrantyStatus; claimStatus: WarrantyClaimStatus | '';
  replacementItemId: string;
  claimedCount: number; note: string; createdAt: number;
}

function warrantyFromRow(r: Row): WarrantyRecordLite {
  return {
    id: r.id, invoiceId: r.invoice_id || '', itemId: r.item_id || '', itemName: r.item_name || '', sku: r.sku || '',
    customerId: r.customer_id || '', customerName: r.customer_name || '', vehicleId: r.vehicle_id || '',
    months: +r.months || 0, terms: r.terms || '', issuedAt: +r.issued_at || 0, expiresAt: +r.expires_at || 0,
    status: (r.status || 'active') as WarrantyStatus, claimStatus: (r.claim_status || '') as WarrantyClaimStatus | '',
    replacementItemId: r.replacement_item_id || '',
    claimedCount: +r.claimed_count || 0, note: r.note || '', createdAt: +r.created_at || 0,
  };
}

export async function createWarrantyRecord(input: {
  invoiceId: string; itemId: string; itemName: string; sku?: string; customerId?: string;
  customerName?: string; vehicleId?: string; months: number; terms?: string; note?: string;
  issuedAt?: number; user: string;
}): Promise<WarrantyRecordLite> {
  const issuedAt = input.issuedAt || Date.now();
  const months = Math.max(0, Math.floor(input.months || 0));
  const expiresAt = warrantyExpiry(issuedAt, months);
  const id = uid();
  const now = Date.now();
  await withTx(async () => {
    await run(
      `INSERT INTO warranty_records(id,invoice_id,invoice_line_id,item_id,item_name,sku,customer_id,
        customer_name,vehicle_id,months,terms,issued_at,expires_at,status,claim_status,
        replacement_item_id,claimed_count,note,created_by,shop_id,created_at,updated_at,deleted_at)
       VALUES(?,?,'',?,?,?,?,?,?,?,?,?,?,?,?,?,0,?,?,?,?,?,0)`,
      [id, input.invoiceId, input.itemId, input.itemName, input.sku || '', input.customerId || '',
        input.customerName || '', input.vehicleId || '', months, input.terms || '', issuedAt, expiresAt,
        months > 0 ? 'active' : 'void', '', '', input.note || '', input.user, LOCAL_SHOP_ID, now, now],
    );
    await run(
      'INSERT INTO warranty_events(id,warranty_id,status,from_status,reason,actor,shop_id,created_at) VALUES(?,?,?,?,?,?,?,?)',
      [uid(), id, months > 0 ? 'active' : 'void', '', months > 0 ? 'Warranty recorded' : 'No warranty on this part', input.user, LOCAL_SHOP_ID, now],
    );
    const row = await first<Row>('SELECT * FROM warranty_records WHERE id=?', [id]);
    if (row) await enqueueInTx('warranty_records', id, 'upsert', row);
  });
  const row = await first<Row>('SELECT * FROM warranty_records WHERE id=?', [id]);
  return warrantyFromRow(row || {});
}

export async function listWarranties(limit = 200): Promise<WarrantyRecordLite[]> {
  const rows = await all<Row>('SELECT * FROM warranty_records WHERE COALESCE(deleted_at,0)=0 ORDER BY created_at DESC LIMIT ?', [limit]);
  return rows.map(warrantyFromRow);
}

export async function listWarrantyEvents(warrantyId: string): Promise<Array<{ status: string; fromStatus: string; reason: string; actor: string; at: number }>> {
  const rows = await all<Row>('SELECT * FROM warranty_events WHERE warranty_id=? ORDER BY created_at ASC', [warrantyId]);
  return rows.map((r) => ({ status: r.status || '', fromStatus: r.from_status || '', reason: r.reason || '', actor: r.actor || '', at: +r.created_at || 0 }));
}

/** File a claim; state machine lives in business.ts (single source of truth). */
export async function fileWarrantyClaim(warrantyId: string, reason: string, user: string, now = Date.now()): Promise<WarrantyRecordLite> {
  const row = await first<Row>('SELECT * FROM warranty_records WHERE id=?', [warrantyId]);
  if (!row) throw new Error('Warranty record not found');
  const w = warrantyFromRow(row);
  const check = canFileClaim(w, now);
  if (!check.ok) throw new Error(check.reason);
  if (!reason.trim()) throw new Error('Enter why the part is being claimed');
  await withTx(async () => {
    await run('UPDATE warranty_records SET status=?,claim_status=?,claimed_count=claimed_count+1,updated_at=? WHERE id=?', ['claimed', 'pending', now, warrantyId]);
    await run(
      'INSERT INTO warranty_events(id,warranty_id,status,from_status,reason,actor,shop_id,created_at) VALUES(?,?,?,?,?,?,?,?)',
      [uid(), warrantyId, 'claimed', w.status, reason.trim(), user, LOCAL_SHOP_ID, now],
    );
    const r2 = await first<Row>('SELECT * FROM warranty_records WHERE id=?', [warrantyId]);
    if (r2) await enqueueInTx('warranty_records', warrantyId, 'upsert', r2);
  });
  const r2 = await first<Row>('SELECT * FROM warranty_records WHERE id=?', [warrantyId]);
  return warrantyFromRow(r2 || {});
}

/** Advance a claim: pending→approved/rejected, approved→completed/rejected. */
export async function setWarrantyClaimStatus(warrantyId: string, next: WarrantyClaimStatus, reason: string, user: string, now = Date.now(), replacementItemId = ''): Promise<WarrantyRecordLite> {
  const row = await first<Row>('SELECT * FROM warranty_records WHERE id=?', [warrantyId]);
  if (!row) throw new Error('Warranty record not found');
  const w = warrantyFromRow(row);
  const from: WarrantyClaimStatus = (w.claimStatus || (w.status === 'claimed' ? 'pending' : w.status === 'replaced' ? 'completed' : '')) as WarrantyClaimStatus;
  if (!from) throw new Error('No claim has been filed on this warranty yet');
  if (!canAdvanceClaim(from, next)) throw new Error(`Cannot move a ${from} claim to ${next}`);
  const nextStatus: WarrantyStatus = next === 'completed' && replacementItemId ? 'replaced' : next === 'rejected' ? 'void' : 'claimed';
  await withTx(async () => {
    await run('UPDATE warranty_records SET status=?,claim_status=?,replacement_item_id=?,updated_at=? WHERE id=?', [nextStatus, next, replacementItemId || w.replacementItemId, now, warrantyId]);
    await run(
      'INSERT INTO warranty_events(id,warranty_id,status,from_status,reason,actor,shop_id,created_at) VALUES(?,?,?,?,?,?,?,?)',
      [uid(), warrantyId, next, from, reason || '', user, LOCAL_SHOP_ID, now],
    );
    const r2 = await first<Row>('SELECT * FROM warranty_records WHERE id=?', [warrantyId]);
    if (r2) await enqueueInTx('warranty_records', warrantyId, 'upsert', r2);
  });
  const r2 = await first<Row>('SELECT * FROM warranty_records WHERE id=?', [warrantyId]);
  return warrantyFromRow(r2 || {});
}

/** Warranty status resolved against the clock (stored status alone can be stale). */
export function warrantyLiveStatus(w: { status: WarrantyStatus; expiresAt: number }, now = Date.now()): WarrantyStatus {
  return warrantyStatusAt(w, now);
}

// ── Vehicle records (linked to customer / bills / quotations) ───────────────

export interface VehicleRecordRow {
  id: string; regNo: string; make: string; model: string; year: string; fuel: string;
  variant: string; customerId: string; customerName: string; source: string; notes: string; createdAt: number;
}

function vehicleFromRow(r: Row): VehicleRecordRow {
  return {
    id: r.id, regNo: r.reg_no || '', make: r.make || '', model: r.model || '', year: r.year || '',
    fuel: r.fuel || '', variant: r.variant || '', customerId: r.customer_id || '',
    customerName: r.customer_name || '', source: r.source || '', notes: r.notes || '', createdAt: +r.created_at || 0,
  };
}

export async function saveVehicleRecord(input: {
  id?: string; regNo?: string; make: string; model: string; year?: string; fuel?: string;
  variant?: string; customerId?: string; customerName?: string; source?: string; notes?: string; user: string;
}): Promise<VehicleRecordRow> {
  if (!input.make.trim() || !input.model.trim()) throw new Error('Vehicle needs a make and a model');
  const now = Date.now();
  const id = input.id || uid();
  const existing = input.id ? await first<Row>('SELECT * FROM vehicle_records WHERE id=?', [input.id]) : null;
  await withTx(async () => {
    if (existing) {
      await run(
        `UPDATE vehicle_records SET reg_no=?,make=?,model=?,year=?,fuel=?,variant=?,customer_id=?,
          customer_name=?,source=?,notes=?,updated_at=? WHERE id=?`,
        [input.regNo || '', input.make.trim(), input.model.trim(), input.year || '', input.fuel || '',
          input.variant || '', input.customerId || '', input.customerName || '', input.source || '',
          input.notes || '', now, id],
      );
    } else {
      await run(
        `INSERT INTO vehicle_records(id,reg_no,make,model,year,fuel,variant,customer_id,customer_name,
          source,notes,shop_id,created_at,updated_at,deleted_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,0)`,
        [id, input.regNo || '', input.make.trim(), input.model.trim(), input.year || '', input.fuel || '',
          input.variant || '', input.customerId || '', input.customerName || '', input.source || '',
          input.notes || '', LOCAL_SHOP_ID, now, now],
      );
    }
    const row = await first<Row>('SELECT * FROM vehicle_records WHERE id=?', [id]);
    if (row) await enqueueInTx('vehicle_records', id, 'upsert', row);
  });
  const row = await first<Row>('SELECT * FROM vehicle_records WHERE id=?', [id]);
  return vehicleFromRow(row || {});
}

export async function listVehicleRecords(limit = 300): Promise<VehicleRecordRow[]> {
  const rows = await all<Row>('SELECT * FROM vehicle_records WHERE COALESCE(deleted_at,0)=0 ORDER BY created_at DESC LIMIT ?', [limit]);
  return rows.map(vehicleFromRow);
}

/** Full history for one vehicle: bills, quotations, warranties, fitment. */
export async function vehicleHistory(vehicleId: string): Promise<{
  vehicle: VehicleRecordRow | null;
  bills: Array<{ id: string; invoiceNo: string; total: number; createdAt: number }>;
  quotations: Array<{ id: string; quoteNo: string; total: number; status: string; createdAt: number }>;
  warranties: Array<{ id: string; itemName: string; status: string; expiresAt: number }>;
}> {
  const v = await first<Row>('SELECT * FROM vehicle_records WHERE id=?', [vehicleId]);
  if (!v) return { vehicle: null, bills: [], quotations: [], warranties: [] };
  const vehicle = vehicleFromRow(v);
  const bills: Array<{ id: string; invoiceNo: string; total: number; createdAt: number }> = [];
  if (vehicle.customerId) {
    const rows = await all<Row>("SELECT id,invoice_no,total,created_at FROM invoices WHERE customer_id=? AND COALESCE(status,'') <> 'Cancelled' ORDER BY created_at DESC", [vehicle.customerId]);
    rows.forEach((r) => bills.push({ id: r.id, invoiceNo: r.invoice_no || '', total: +r.total || 0, createdAt: +r.created_at || 0 }));
  }
  const qrows = await all<Row>('SELECT id,quote_no,total,status,created_at FROM quotations WHERE vehicle_id=? AND COALESCE(deleted_at,0)=0 ORDER BY created_at DESC', [vehicleId]);
  const wrows = await all<Row>('SELECT id,item_name,status,expires_at FROM warranty_records WHERE vehicle_id=? AND COALESCE(deleted_at,0)=0 ORDER BY created_at DESC', [vehicleId]);
  return {
    vehicle,
    bills,
    quotations: qrows.map((r) => ({ id: r.id, quoteNo: r.quote_no || '', total: +r.total || 0, status: r.status || 'open', createdAt: +r.created_at || 0 })),
    warranties: wrows.map((r) => ({ id: r.id, itemName: r.item_name || '', status: r.status || 'active', expiresAt: +r.expires_at || 0 })),
  };
}

// ── Expenses ────────────────────────────────────────────────────────────────

export const EXPENSE_CATEGORIES = ['Tea/Snacks', 'Transport', 'Salary', 'Rent', 'Electricity', 'Packing', 'Tools', 'Other'];

export async function addExpense(input: { day?: string; category: string; amount: number; mode?: PaymentMode | string; note?: string; user: string; at?: number }): Promise<{ id: string; day: string; category: string; amount: number; mode: string }> {
  const at = input.at || Date.now();
  const amount = round2(input.amount);
  if (!(amount > 0)) throw new Error('Enter an expense amount');
  const id = uid();
  const day = input.day || dayKey(at);
  await withTx(async () => {
    await run(
      'INSERT INTO expenses(id,day,category,amount,mode,note,created_by,shop_id,created_at) VALUES(?,?,?,?,?,?,?,?,?)',
      [id, day, input.category || 'Other', amount, input.mode || 'Cash', input.note || '', input.user, LOCAL_SHOP_ID, at],
    );
    const row = await first<Row>('SELECT * FROM expenses WHERE id=?', [id]);
    if (row) await enqueueInTx('expenses', id, 'upsert', row);
  });
  return { id, day, category: input.category || 'Other', amount, mode: input.mode || 'Cash' };
}

export async function listExpenses(day: string): Promise<Array<{ id: string; category: string; amount: number; mode: string; note: string; at: number }>> {
  const rows = await all<Row>('SELECT * FROM expenses WHERE day=? ORDER BY created_at ASC', [day]);
  return rows.map((r) => ({ id: r.id, category: r.category || '', amount: +r.amount || 0, mode: r.mode || '', note: r.note || '', at: +r.created_at || 0 }));
}

export async function expensesTotal(day: string): Promise<number> {
  const r = await first<{ t: number }>('SELECT COALESCE(SUM(amount),0) AS t FROM expenses WHERE day=?', [day]);
  return round2(+(r?.t ?? 0));
}

// ── Daily closing: reconciliation + lock/reopen ─────────────────────────────

export interface ClosingRecord {
  id: string; closingDate: string; salesTotal: number; collected: number; invoicesCount: number;
  returnsTotal: number; pendingUdhaar: number; openingFloat: number; countedCash: number;
  cashDifference: number; expensesTotal: number; byMode: Record<string, number>;
  lockedAt: number; lockedBy: string; reopenedCount: number; closeNote: string;
  createdBy: string; createdAt: number;
}

function closingFromRow(r: Row): ClosingRecord {
  let byMode: Record<string, number> = {};
  try { byMode = JSON.parse(r.by_mode_json || '{}'); } catch { byMode = {}; }
  return {
    id: r.id, closingDate: r.closing_date || '', salesTotal: +r.sales_total || 0, collected: +r.collected || 0,
    invoicesCount: +r.invoices_count || 0, returnsTotal: +r.returns_total || 0,
    pendingUdhaar: +r.pending_udhaar || 0, openingFloat: +r.opening_float || 0,
    countedCash: +r.counted_cash || 0, cashDifference: +r.cash_difference || 0,
    expensesTotal: +r.expenses_total || 0, byMode,
    lockedAt: +r.locked_at || 0, lockedBy: r.locked_by || '', reopenedCount: +r.reopened_count || 0,
    closeNote: r.close_note || '', createdBy: r.created_by || '', createdAt: +r.created_at || 0,
  };
}

export interface CloseDayInput {
  closingDate: string;
  openingFloat?: number;
  countedCash: number;
  byMode: Record<string, number>;
  refundsTotal?: number;
  note?: string;
  lock?: boolean;
  user: string;
  at?: number;
}

/**
 * Close (or re-save a draft for) one day. Reconciliation is computed here, so
 * the saved difference always matches what the owner saw. Locking is refused
 * when the drawer differs and no note explains it.
 */
export async function closeDay(input: CloseDayInput): Promise<{ closing: ClosingRecord; reconciliation: ClosingReconciliation; locked: boolean }> {
  const at = input.at || Date.now();
  const existing = await first<Row>('SELECT * FROM daily_closings WHERE closing_date=?', [input.closingDate]);
  const prior = existing ? closingFromRow(existing) : null;
  const guard = canCloseDay(prior ? [prior as never] : [], input.closingDate);
  if (!guard.ok) throw new Error(guard.reason);

  const totals = await closingTotalsFor(input.closingDate);
  const expenses = await expensesTotal(input.closingDate);
  const recon = reconcileCash({
    openingFloat: input.openingFloat ?? prior?.openingFloat ?? 0,
    cashReceived: totals.byMode.Cash || 0,
    cashRefunds: input.refundsTotal || 0,
    expenses,
    countedCash: input.countedCash,
  });
  const salesTotal = round2(Object.values(totals.byMode).reduce((a, b) => a + b, 0));
  const id = prior?.id || uid();
  const lock = !!input.lock;
  if (lock) {
    const allowed = recon.matches || (input.note || '').trim().length >= 3;
    if (!allowed) throw new Error(`Drawer differs by Rs ${Math.abs(recon.difference).toFixed(2)}. Add a short note explaining it to lock.`);
  }
  const lockedAt = lock ? at : 0;
  await withTx(async () => {
    if (prior) {
      await run(
        `UPDATE daily_closings SET sales_total=?,collected=?,invoices_count=?,returns_total=?,pending_udhaar=?,
          opening_float=?,counted_cash=?,cash_difference=?,expenses_total=?,refunds_total=?,by_mode_json=?,
          locked_at=?,locked_by=?,close_note=?,created_at=? WHERE id=?`,
        [salesTotal, round2(totals.collected), totals.invoicesCount, input.refundsTotal || 0, round2(totals.pendingUdhaar),
          recon.openingFloat, recon.countedCash, recon.difference, expenses, input.refundsTotal || 0,
          JSON.stringify(totals.byMode), lockedAt, lock ? input.user : '', input.note || '', at, id],
      );
    } else {
      await run(
        `INSERT INTO daily_closings(id,closing_date,sales_total,collected,invoices_count,returns_total,
          pending_udhaar,created_by,created_at,opening_float,counted_cash,cash_difference,expenses_total,
          refunds_total,by_mode_json,locked_at,locked_by,reopened_count,close_note)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,?)`,
        [id, input.closingDate, salesTotal, round2(totals.collected), totals.invoicesCount, input.refundsTotal || 0,
          round2(totals.pendingUdhaar), input.user, at, recon.openingFloat, recon.countedCash, recon.difference,
          expenses, input.refundsTotal || 0, JSON.stringify(totals.byMode), lockedAt, lock ? input.user : '', input.note || ''],
      );
    }
    const row = await first<Row>('SELECT * FROM daily_closings WHERE id=?', [id]);
    if (row) await enqueueInTx('daily_closings', id, 'upsert', row);
  });
  const row = await first<Row>('SELECT * FROM daily_closings WHERE id=?', [id]);
  return { closing: closingFromRow(row || {}), reconciliation: recon, locked: lock };
}

/** Totals straight from today's invoices (never hardcoded, never estimated). */
export async function closingTotalsFor(closingDate: string): Promise<{ byMode: Record<string, number>; collected: number; invoicesCount: number; pendingUdhaar: number }> {
  const start = new Date(`${closingDate}T00:00:00`).getTime();
  const end = start + 24 * 60 * 60 * 1000;
  const rows = await all<Row>(
    // Invoices are never soft-deleted in this app; a cancelled bill keeps its row
    // with status 'Cancelled' and is excluded from the day's collections.
    "SELECT total,paid_amount,payment_mode FROM invoices WHERE COALESCE(status,'') <> 'Cancelled' AND created_at>=? AND created_at<?",
    [start, end],
  );
  const byMode: Record<string, number> = { Cash: 0, UPI: 0, Card: 0, Credit: 0 };
  let collected = 0;
  let pendingUdhaar = 0;
  for (const r of rows) {
    const mode = (r.payment_mode || 'Cash') as string;
    const paid = +r.paid_amount || 0;
    byMode[mode] = round2((byMode[mode] || 0) + paid);
    collected = round2(collected + paid);
    pendingUdhaar = round2(pendingUdhaar + Math.max(0, (+r.total || 0) - paid));
  }
  return { byMode, collected, invoicesCount: rows.length, pendingUdhaar };
}

export async function reopenDay(closingDate: string, user: string, reason: string, now = Date.now()): Promise<ClosingRecord> {
  const row = await first<Row>('SELECT * FROM daily_closings WHERE closing_date=?', [closingDate]);
  if (!row) throw new Error('No closing recorded for that date');
  const c = closingFromRow(row);
  const check = canReopenDay(c);
  if (!check.ok) throw new Error(check.reason);
  if (!reason.trim()) throw new Error('Enter why this day is being reopened');
  await withTx(async () => {
    await run(
      'UPDATE daily_closings SET locked_at=0,locked_by=?,reopened_count=reopened_count+1,close_note=?,created_at=? WHERE id=?',
      [user, `${c.closeNote ? c.closeNote + ' | ' : ''}Reopened: ${reason.trim()}`, now, c.id],
    );
    const r2 = await first<Row>('SELECT * FROM daily_closings WHERE id=?', [c.id]);
    if (r2) await enqueueInTx('daily_closings', c.id, 'upsert', r2);
  });
  const r2 = await first<Row>('SELECT * FROM daily_closings WHERE id=?', [c.id]);
  return closingFromRow(r2 || {});
}

export async function listClosingRecords(limit = 60): Promise<ClosingRecord[]> {
  const rows = await all<Row>('SELECT * FROM daily_closings ORDER BY closing_date DESC LIMIT ?', [limit]);
  return rows.map(closingFromRow);
}

export const CLOSING_MAX_REOPENS = MAX_REOPENS;

// ── Suggestion candidates for Sunny suggestions (src/suggest.ts) ────────────
// Popularity is real local history: how many times a part appears on this
// phone's bills. Nothing synthetic, nothing server-side.
export interface SuggestionCandidateRow {
  id: string; name: string; brand: string; category: string; oem: string;
  sku: string; price: number; fitModels: string[]; fitmentText: string;
  imageUrl: string; popularity: number;
}

export async function getSuggestionCandidates(limit = 300): Promise<SuggestionCandidateRow[]> {
  const sold = await all<Row>(
    `SELECT item_id AS item_id, COUNT(*) AS n FROM invoice_lines GROUP BY item_id ORDER BY n DESC LIMIT ?`,
    [limit],
  );
  const pop = new Map<string, number>();
  sold.forEach((r) => pop.set(String(r.item_id || ''), +r.n || 0));
  const items = await all<Row>(
    `SELECT id,name,brand,category,oem,sku,selling_price,car_fitment,photo_uri,model
     FROM items WHERE COALESCE(deleted_at,0)=0 ORDER BY updated_at DESC LIMIT ?`,
    [limit],
  );
  return items.map((r) => ({
    id: String(r.id), name: r.name || '', brand: r.brand || '', category: r.category || '',
    oem: r.oem || '', sku: r.sku || '', price: round2(+r.selling_price || 0),
    fitModels: String(r.model || '').split(',').map((m) => m.trim()).filter(Boolean),
    fitmentText: r.car_fitment || '', imageUrl: r.photo_uri || '',
    popularity: pop.get(String(r.id)) || 0,
  }));
}
