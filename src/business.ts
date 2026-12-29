// ── Business flows: quotations, warranty lifecycle, vehicle records, closing ──
// Pure, dependency-free money + state machine logic. db.ts persists these and
// the screens render them; every rule here is unit-tested with exact rupees.
//
// Money convention (project-wide): all amounts are rupees, rounded with
// round2 at each boundary; GST is split equally CGST/SGST intra-state and
// charged as IGST otherwise. Round-off is applied to the paisa-digit only so
// the printed total is a whole rupee and the difference is recorded.

export const round2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;

/** Whole-rupee round-off: returns the adjustment needed (can be negative). */
export function roundOffDelta(total: number): number {
  const t = round2(total);
  const whole = Math.round(t);
  return round2(whole - t);
}

export interface MoneyLine {
  qty: number;
  price: number;
  /** Per-line discount in rupees (not %). */
  discount?: number;
  taxPct?: number;
  purchasePrice?: number;
}

export interface MoneyTotals {
  subTotal: number;
  lineDiscount: number;
  billDiscount: number;
  taxable: number;
  cgst: number;
  sgst: number;
  igst: number;
  taxTotal: number;
  roundOff: number;
  total: number;
}

/**
 * Document totals used by BOTH bills and quotations, so a quotation converts
 * to a bill without the amount moving by a paisa.
 */
export function computeTotals(input: {
  lines: MoneyLine[];
  billDiscount?: number;
  intraState?: boolean;
  gstEnabled?: boolean;
  applyRoundOff?: boolean;
}): MoneyTotals {
  const lines = input.lines || [];
  let subTotal = 0;
  let lineDiscount = 0;
  for (const l of lines) {
    const gross = round2((Number(l.price) || 0) * (Number(l.qty) || 0));
    const disc = Math.min(gross, Math.max(0, round2(Number(l.discount) || 0)));
    subTotal = round2(subTotal + gross);
    lineDiscount = round2(lineDiscount + disc);
  }
  const billDiscount = Math.max(0, round2(Number(input.billDiscount) || 0));
  const taxable = Math.max(0, round2(subTotal - lineDiscount - billDiscount));
  // Tax is computed per line on its discounted share, pro-rating the bill
  // discount across lines — this keeps per-line tax reproducible on the print.
  let tax = 0;
  const preBill = Math.max(0, round2(subTotal - lineDiscount));
  const billFactor = preBill > 0 ? Math.max(0, (preBill - billDiscount)) / preBill : 0;
  for (const l of lines) {
    if (!input.gstEnabled) continue;
    const pct = Number(l.taxPct) || 0;
    if (!pct) continue;
    const gross = round2((Number(l.price) || 0) * (Number(l.qty) || 0));
    const disc = Math.min(gross, Math.max(0, round2(Number(l.discount) || 0)));
    const lineTaxable = round2((gross - disc) * billFactor);
    tax = round2(tax + round2(lineTaxable * pct / 100));
  }
  const intra = input.intraState !== false;
  const cgst = intra ? round2(tax / 2) : 0;
  const sgst = intra ? round2(tax - cgst) : 0;
  const igst = intra ? 0 : tax;
  const preRound = round2(taxable + tax);
  const delta = input.applyRoundOff === false ? 0 : roundOffDelta(preRound);
  return {
    subTotal, lineDiscount, billDiscount, taxable,
    cgst, sgst, igst, taxTotal: round2(tax),
    roundOff: delta, total: round2(preRound + delta),
  };
}

// ── Quotations ───────────────────────────────────────────────────────────────

export const QUOTATION_VALIDITY_DAYS = 7;
export const QUOTATION_VALIDITY_CHOICES = [3, 7, 15, 30];
export type QuotationStatus = 'open' | 'converted' | 'expired' | 'cancelled';

export interface QuotationLite {
  id: string;
  customerId?: string;
  customerName?: string;
  vehicleId?: string;
  lines: MoneyLine[];
  billDiscount?: number;
  createdAt: number;
  validUntil: number;
  status: QuotationStatus;
  gstEnabled?: boolean;
  intraState?: boolean;
}

export const DAY_MS = 24 * 60 * 60 * 1000;

export function quotationValidUntil(createdAt: number, days = QUOTATION_VALIDITY_DAYS): number {
  const d = QUOTATION_VALIDITY_CHOICES.includes(days) ? days : QUOTATION_VALIDITY_DAYS;
  return createdAt + d * DAY_MS;
}

/** Status with expiry resolved against `now` (stored status is never trusted alone). */
export function quotationStatusAt(q: Pick<QuotationLite, 'status' | 'validUntil' | 'createdAt'>, now: number): QuotationStatus {
  if (q.status === 'converted' || q.status === 'cancelled') return q.status;
  return now > q.validUntil ? 'expired' : 'open';
}

export function canConvertQuotation(q: Pick<QuotationLite, 'status' | 'validUntil'>, now: number): { ok: boolean; reason: string } {
  const st = quotationStatusAt({ ...q, createdAt: 0 }, now);
  if (st === 'converted') return { ok: false, reason: 'Already converted to a bill' };
  if (st === 'cancelled') return { ok: false, reason: 'Quotation was cancelled' };
  if (st === 'expired') return { ok: false, reason: `Validity ended on ${new Date(q.validUntil).toLocaleDateString('en-IN')} — create a fresh quotation` };
  return { ok: true, reason: '' };
}

/** Convert → bill input. Prices are frozen at quotation time; stock is NOT
 *  reserved (a quotation never moves stock) and the bill still re-checks it. */
export function quotationToBillInput(q: QuotationLite): {
  customerId: string; customerName: string; lines: MoneyLine[]; billDiscount: number;
  total: number; quotationId: string; gstEnabled: boolean; intraState: boolean;
} {
  const totals = computeTotals({ lines: q.lines, billDiscount: q.billDiscount, gstEnabled: q.gstEnabled, intraState: q.intraState });
  return {
    customerId: q.customerId || '',
    customerName: q.customerName || 'Walk-in',
    lines: q.lines.map((l) => ({ ...l })),
    billDiscount: q.billDiscount || 0,
    total: totals.total,
    quotationId: q.id,
    gstEnabled: !!q.gstEnabled,
    intraState: q.intraState !== false,
  };
}

// ── Warranty lifecycle ───────────────────────────────────────────────────────

export type WarrantyStatus = 'active' | 'claimed' | 'replaced' | 'expired' | 'void';
export type WarrantyClaimStatus = 'pending' | 'approved' | 'rejected' | 'completed';

export const WARRANTY_MONTH_CHOICES = [0, 1, 3, 6, 12, 24];

/** Expiry = issue date + N months, clamped to the month's last day.
 *  Returns 0 for "no warranty" — 0 means "not recorded", never "lifetime". */
export function warrantyExpiry(issuedAt: number, months: number): number {
  const m = Math.max(0, Math.floor(Number(months) || 0));
  if (!m || !issuedAt) return 0;
  const d = new Date(issuedAt);
  const day = d.getDate();
  d.setDate(1);
  d.setMonth(d.getMonth() + m);
  const lastDay = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  d.setDate(Math.min(day, lastDay));
  return d.getTime();
}

export function warrantyStatusAt(w: { status: WarrantyStatus; expiresAt: number }, now: number): WarrantyStatus {
  if (w.status === 'void' || w.status === 'replaced') return w.status;
  if (w.status === 'claimed') return 'claimed';
  if (w.expiresAt && now > w.expiresAt) return 'expired';
  return 'active';
}

export function warrantyRemainingDays(expiresAt: number, now: number): number {
  if (!expiresAt) return 0;
  return Math.max(0, Math.ceil((expiresAt - now) / DAY_MS));
}

/** Claim transition table — anything not listed is refused with a reason. */
export const WARRANTY_CLAIM_TRANSITIONS: Record<WarrantyClaimStatus, WarrantyClaimStatus[]> = {
  pending: ['approved', 'rejected'],
  approved: ['completed', 'rejected'],
  rejected: [],
  completed: [],
};

export function canAdvanceClaim(from: WarrantyClaimStatus, to: WarrantyClaimStatus): boolean {
  return (WARRANTY_CLAIM_TRANSITIONS[from] || []).includes(to);
}

/** A claim is only valid while the part is under warranty. */
export function canFileClaim(w: { status: WarrantyStatus; expiresAt: number }, now: number): { ok: boolean; reason: string } {
  const st = warrantyStatusAt(w, now);
  if (st === 'void') return { ok: false, reason: 'Warranty was voided' };
  if (st === 'replaced') return { ok: false, reason: 'Part was already replaced under warranty' };
  if (st === 'expired') return { ok: false, reason: 'Warranty period is over' };
  return { ok: true, reason: '' };
}

export const WARRANTY_STATUS_LABEL: Record<WarrantyStatus, string> = {
  active: 'Under warranty', claimed: 'Claim in progress', replaced: 'Replaced under warranty',
  expired: 'Warranty over', void: 'Warranty void',
};
export const WARRANTY_CLAIM_LABEL: Record<WarrantyClaimStatus, string> = {
  pending: 'Pending', approved: 'Approved', rejected: 'Rejected', completed: 'Completed',
};

// ── Daily closing: cash reconciliation, expenses, lock/reopen ───────────────

export type PaymentMode = 'Cash' | 'UPI' | 'Card' | 'Credit';

export interface ClosingReconciliation {
  openingFloat: number;
  cashSales: number;
  cashIn: number;
  cashOut: number;
  expenses: number;
  expectedCash: number;
  countedCash: number;
  difference: number;
  matches: boolean;
  note: string;
}

/**
 * Drawer maths. expectedCash = opening float + cash received − cash refunds −
 * cash expenses. `countedCash` is what the owner physically counted.
 * A non-zero difference is shown, never hidden or auto-adjusted.
 */
export function reconcileCash(input: {
  openingFloat?: number;
  cashReceived: number;
  cashRefunds?: number;
  expenses?: number;
  countedCash?: number;
}): ClosingReconciliation {
  const openingFloat = round2(input.openingFloat || 0);
  const cashSales = round2(input.cashReceived || 0);
  const cashIn = round2(cashSales);
  const cashOut = round2((input.cashRefunds || 0) + (input.expenses || 0));
  const expectedCash = round2(openingFloat + cashIn - cashOut);
  const countedCash = round2(input.countedCash || 0);
  const difference = round2(countedCash - expectedCash);
  const matches = Math.abs(difference) < 0.5;
  const note = matches
    ? 'Drawer matches'
    : difference > 0
      ? `Drawer has Rs ${Math.abs(difference).toFixed(2)} more than expected`
      : `Drawer is short by Rs ${Math.abs(difference).toFixed(2)}`;
  return { openingFloat, cashSales, cashIn, cashOut, expenses: round2(input.expenses || 0), expectedCash, countedCash, difference, matches, note };
}

export interface ClosingLite {
  closingDate: string;
  createdAt: number;
  lockedAt: number;
  reopenedCount: number;
  salesTotal: number;
  byMode: Record<string, number>;
  returnsTotal: number;
  expenses: number;
  pendingUdhaar: number;
  cashDifference: number;
}

/** Same calendar day key in local time (YYYY-MM-DD). */
export function dayKey(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export const MAX_REOPENS = 3;

/** Closing is allowed once per day; a day can be reopened at most MAX_REOPENS
 *  times, and only by an owner (permission checked by roles.ts in the UI). */
export function canCloseDay(existing: ClosingLite[] | null | undefined, closingDate: string): { ok: boolean; reason: string } {
  const found = (existing || []).find((c) => c.closingDate === closingDate);
  if (!found) return { ok: true, reason: '' };
  if (!found.lockedAt) return { ok: true, reason: 'This day was saved but never locked — saving again replaces the draft.' };
  return { ok: false, reason: `${closingDate} is already closed and locked. Reopen it first (owner only).` };
}

export function canReopenDay(c: Pick<ClosingLite, 'lockedAt' | 'reopenedCount'>): { ok: boolean; reason: string } {
  if (!c.lockedAt) return { ok: false, reason: 'This day is not locked yet.' };
  if (c.reopenedCount >= MAX_REOPENS) return { ok: false, reason: `Reopened ${c.reopenedCount} times already — no more reopens allowed for this day.` };
  return { ok: true, reason: '' };
}

/** Locking requires the drawer to be reconciled OR an explicit note. */
export function canLockAfterReconcile(r: Pick<ClosingReconciliation, 'matches' | 'difference'>, countedProvided: boolean, note?: string): { ok: boolean; reason: string } {
  if (!countedProvided) return { ok: false, reason: 'Enter the cash counted in the drawer to lock the day.' };
  if (r.matches) return { ok: true, reason: '' };
  if ((note || '').trim().length >= 3) return { ok: true, reason: `Locked with a difference of Rs ${r.difference.toFixed(2)} — note saved.` };
  return { ok: false, reason: `Drawer differs by Rs ${Math.abs(r.difference).toFixed(2)}. Add a short note explaining it to lock.` };
}

export function closingTotalsText(c: Pick<ClosingLite, 'closingDate' | 'salesTotal' | 'byMode' | 'returnsTotal' | 'expenses' | 'pendingUdhaar' | 'cashDifference'>, shopName?: string): string {
  const rs = (n: number) => `Rs ${round2(n).toLocaleString('en-IN')}`;
  const modes = Object.keys(c.byMode || {}).sort();
  const lines = [
    `Hashmi${shopName ? ` — ${shopName}` : ''} · Closing ${c.closingDate}`,
    `Sales: ${rs(c.salesTotal)}`,
    ...modes.map((m) => `  ${m}: ${rs(c.byMode[m] || 0)}`),
    `Returns: ${rs(c.returnsTotal)}`,
    `Expenses: ${rs(c.expenses)}`,
    `Udhaar outstanding: ${rs(c.pendingUdhaar)}`,
    c.cashDifference ? `Cash difference: ${rs(c.cashDifference)}` : 'Cash: drawer matched',
  ];
  return lines.join('\n');
}

// ── Vehicle records: link a vehicle to customer, bills, quotes, fitment ─────

export interface VehicleRecordLite {
  id: string;
  regNo?: string;
  make: string;
  model: string;
  year?: number | string;
  fuel?: string;
  customerId?: string;
  customerName?: string;
}

export function vehicleKey(v: { regNo?: string; make?: string; model?: string; year?: number | string }): string {
  const reg = (v.regNo || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (reg) return `REG:${reg}`;
  const mk = (v.make || '').trim().toLowerCase();
  const md = (v.model || '').trim().toLowerCase();
  const yr = String(v.year ?? '').trim();
  return `VMY:${mk}|${md}|${yr}`;
}

/** Merge phone-local garage vehicles into linked customer records without loss. */
export function linkVehicles(input: {
  vehicles: VehicleRecordLite[];
  customers: Array<{ id: string; name: string; phone?: string }>;
  bills: Array<{ id: string; vehicleId?: string; customerId?: string; createdAt: number }>;
  quotations?: Array<{ id: string; vehicleId?: string; customerId?: string; createdAt: number }>;
}): {
  linked: VehicleRecordLite[];
  unlinked: VehicleRecordLite[];
  duplicates: Array<{ keptId: string; mergedIds: string[]; key: string }>;
  historyByVehicle: Record<string, { bills: string[]; quotations: string[] }>;
} {
  const seen = new Map<string, VehicleRecordLite>();
  const duplicates: Array<{ keptId: string; mergedIds: string[]; key: string }> = [];
  for (const v of input.vehicles) {
    const key = vehicleKey(v);
    const prev = seen.get(key);
    if (!prev) { seen.set(key, v); continue; }
    // Same vehicle twice: keep the record with a customer link, else the older id.
    const keep = (prev.customerId && !v.customerId) ? prev : (!prev.customerId && v.customerId) ? v : (prev.id <= v.id ? prev : v);
    const other = keep === prev ? v : prev;
    seen.set(key, { ...other, ...keep, customerId: keep.customerId || other.customerId, customerName: keep.customerName || other.customerName });
    const existing = duplicates.find((d) => d.key === key);
    if (existing) existing.mergedIds.push(other.id);
    else duplicates.push({ keptId: keep.id, mergedIds: [other.id], key });
  }
  const byId = new Map(input.customers.map((c) => [c.id, c]));
  const linked: VehicleRecordLite[] = [];
  const unlinked: VehicleRecordLite[] = [];
  for (const v of seen.values()) {
    if (v.customerId && byId.has(v.customerId)) linked.push({ ...v, customerName: v.customerName || byId.get(v.customerId)!.name });
    else unlinked.push(v);
  }
  const historyByVehicle: Record<string, { bills: string[]; quotations: string[] }> = {};
  for (const v of seen.values()) historyByVehicle[v.id] = { bills: [], quotations: [] };
  const matchVehicle = (vehicleId?: string, customerId?: string) => {
    if (vehicleId && historyByVehicle[vehicleId]) return vehicleId;
    if (!customerId) return '';
    // Fall back to a vehicle of the same customer when the bill has no vehicle id.
    const own = [...seen.values()].filter((v) => v.customerId === customerId);
    return own.length === 1 ? own[0].id : '';
  };
  for (const b of input.bills) {
    const vid = matchVehicle(b.vehicleId, b.customerId);
    if (vid) historyByVehicle[vid].bills.push(b.id);
  }
  for (const q of input.quotations || []) {
    const vid = matchVehicle(q.vehicleId, q.customerId);
    if (vid) historyByVehicle[vid].quotations.push(q.id);
  }
  return { linked, unlinked, duplicates, historyByVehicle };
}

/** Which vehicles a part is known to fit (confirmed vs text-derived). */
export function vehiclesForPart(part: { fitModels?: string[]; fitmentText?: string }, vehicles: VehicleRecordLite[]): VehicleRecordLite[] {
  const models = (part.fitModels || []).map((m) => m.trim().toLowerCase()).filter(Boolean);
  if (!models.length) return [];
  return vehicles.filter((v) => models.includes((v.model || '').trim().toLowerCase()));
}
