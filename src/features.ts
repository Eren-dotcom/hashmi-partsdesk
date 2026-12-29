// ── v1.2.1 feature core logic (pure, no native deps) ─────────────────────────
// Photo-search confidence, vehicle garage fitment, price-compare/margin
// math, WhatsApp order building, daily-closing summary, dead-stock rule.
// Screens (PhotoSearch/Garage/DailyClosing/DeadStock/LowStock/CatalogueDetail)
// all share these helpers so behaviour is identical everywhere and testable
// in plain Node (tests/fixture-runner.cjs). No AI is claimed anywhere:
// photo search is OCR text + exact/semantic catalogue matching only.

import { parseYearRange, yearRangeOverlaps, type CatalogueFilters, type YearRange } from './semantic';
import { round2 } from './format';

// ── 1 · Photo search ──────────────────────────────────────────────────────────

/** Code-like tokens read from a label photo (digits/hyphens), deduped, capped. */
export function extractOcrSearchTokens(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const m of String(text || '').match(/[A-Za-z0-9][A-Za-z0-9\-/]{2,}/g) || []) {
    const t = m.trim();
    if (!/\d/.test(t) && !/[-/]/.test(t)) continue; // codes only for exact lookup
    const key = t.toUpperCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(t);
    if (out.length >= 20) break;
  }
  return out;
}

export type PhotoMatchLevel = 'High' | 'Medium' | 'Low' | 'None';
export interface PhotoMatchAssessment {
  level: PhotoMatchLevel;
  /** Why, in plain words — shown in the UI; never overclaims. */
  reasons: string[];
}

/**
 * Honest confidence for a photo-search result:
 * - High: an exact-checked code (OEM/part-no/barcode) literally appears in
 *   the OCR text (normalised) — the label itself carries the match.
 * - Medium: no code match, but at least two meaningful part-name words from
 *   the label appear in the catalogue title.
 * - Low: a single word overlaps. None: nothing overlaps / no OCR text.
 */
export function assessPhotoMatch(input: {
  ocrText: string;
  exactCode?: string | null;
  catalogueTitle?: string | null;
}): PhotoMatchAssessment {
  const norm = (s: string) => (s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const ocrCompact = norm(input.ocrText || '');
  const code = norm(input.exactCode || '');
  if (code && ocrCompact.includes(code)) {
    return { level: 'High', reasons: [`Exact code ${input.exactCode} read from the label matches the catalogue`] };
  }
  const stop = new Set(['THE', 'AND', 'FOR', 'SET', 'PIECE', 'PCS', 'NOS', 'OEM', 'PART', 'WITH', 'SIZE']);
  const words = (s: string) => (s || '').toUpperCase().match(/[A-Z]{4,}/g) || [];
  const titleWords = new Set(words(input.catalogueTitle || '').filter((w) => !stop.has(w)));
  const hits = words(input.ocrText || '').filter((w) => !stop.has(w) && titleWords.has(w));
  const uniqueHits = Array.from(new Set(hits));
  if (uniqueHits.length >= 2) {
    return { level: 'Medium', reasons: [`Label words match the part name (${uniqueHits.slice(0, 3).join(', ')}) — no exact code read`] };
  }
  if (uniqueHits.length === 1) {
    return { level: 'Low', reasons: [`Only one label word matches (${uniqueHits[0]}) — check the part before adding`] };
  }
  return { level: 'None', reasons: ['No reliable match in the label text — nothing was guessed'] };
}

// ── 2 · Vehicle garage ────────────────────────────────────────────────────────

export interface GarageVehicle {
  id: string;
  make: string;
  model: string;
  year?: number;
  fuel?: string;
  customerName?: string;
}
const GARAGE_FUELS = ['Petrol', 'Diesel', 'CNG', 'Electric', 'Hybrid'];

export function validateGarageVehicle(v: { make?: string; model?: string; year?: number | string; fuel?: string }): string[] {
  const errs: string[] = [];
  if (!String(v.make || '').trim()) errs.push('Vehicle brand (make) is required');
  if (!String(v.model || '').trim()) errs.push('Model is required');
  if (v.year !== undefined && v.year !== '' && v.year !== null) {
    const y = typeof v.year === 'number' ? v.year : parseInt(String(v.year), 10);
    if (!Number.isInteger(y) || y < 1950 || y > 2035) errs.push('Year must be a 4-digit year (1950-2035)');
  }
  if (v.fuel && !GARAGE_FUELS.includes(v.fuel)) errs.push(`Fuel must be one of: ${GARAGE_FUELS.join(', ')}`);
  return errs;
}

export function normalizeGarageVehicle(v: { make?: string; model?: string; year?: number | string; fuel?: string; customerName?: string }, id: string): GarageVehicle {
  const y = v.year === undefined || v.year === '' || v.year === null
    ? undefined
    : (typeof v.year === 'number' ? v.year : parseInt(String(v.year), 10));
  return {
    id,
    make: String(v.make || '').trim(),
    model: String(v.model || '').trim(),
    year: y !== undefined && Number.isInteger(y) ? y : undefined,
    fuel: v.fuel ? String(v.fuel).trim() : undefined,
    customerName: v.customerName ? String(v.customerName).trim() : undefined,
  };
}

/** The shared catalogue filters for one garage vehicle (Year/Model reuse). */
export function garageCatalogueFilters(vehicle: GarageVehicle): CatalogueFilters {
  const f: CatalogueFilters = { vehicleBrand: vehicle.make, model: vehicle.model };
  if (vehicle.year) { f.yearFrom = vehicle.year; f.yearTo = vehicle.year; }
  // Fuel applies only where the catalogue records it (sparse) — the matcher
  // honestly excludes fuel-less rows while a garage fuel filter is active.
  if (vehicle.fuel) f.fuel = vehicle.fuel;
  return f;
}

const normWords = (s: string) => new Set((s || '').toLowerCase().match(/[a-z0-9]+/g) || []);
function modelInText(model: string, text: string): boolean {
  const m = normWords(model);
  if (!m.size) return false;
  const t = normWords(text);
  return Array.from(m).every((w) => t.has(w));
}

/** Does an inventory item (lite shape) fit this garage vehicle? */
export function garageFitsInventoryItem(
  vehicle: GarageVehicle,
  item: { carFitment?: string; model?: string; make?: string; year?: string },
): boolean {
  const text = `${item.model || ''} ${item.carFitment || ''}`;
  if (!modelInText(vehicle.model, text)) return false;
  if (vehicle.year) {
    const itemRange = parseYearRange(item.year || '');
    if (itemRange && !yearRangeOverlaps(itemRange, { yearFrom: vehicle.year, yearTo: vehicle.year })) return false;
    // No year stated on the item: model match alone still counts.
  }
  return true;
}

// ── 3 · Price compare ─────────────────────────────────────────────────────────

export interface ComparablePart {
  brand: string;
  price: number; // 0 = unknown
  mrp?: number;
  source?: string;
  name?: string;
}
export interface ComparedPart extends ComparablePart {
  marginPctVsMrp: number; // 0 when MRP unknown or <= price
  isCheapestWithPrice: boolean;
  savingVsMostExpensive: number;
}
export interface PriceComparison {
  rows: ComparedPart[];
  cheapestPrice: number; // 0 = no priced rows
  mostExpensivePrice: number;
  savingBestVsHighest: number;
  pricedCount: number;
}

export function comparePartPrices(parts: ComparablePart[]): PriceComparison {
  const priced = parts.filter((p) => p.price > 0);
  const cheapestPrice = priced.length ? Math.min(...priced.map((p) => p.price)) : 0;
  const mostExpensivePrice = priced.length ? Math.max(...priced.map((p) => p.price)) : 0;
  const rows: ComparedPart[] = parts
    .map((p) => ({
      ...p,
      marginPctVsMrp: p.mrp && p.mrp > p.price && p.price > 0
        ? Math.round(((p.mrp - p.price) / p.mrp) * 100)
        : 0,
      isCheapestWithPrice: p.price > 0 && cheapestPrice > 0 && p.price === cheapestPrice,
      savingVsMostExpensive: p.price > 0 ? round2(mostExpensivePrice - p.price) : 0,
    }))
    .sort((a, b) => {
      const ap = a.price > 0 ? a.price : Number.POSITIVE_INFINITY;
      const bp = b.price > 0 ? b.price : Number.POSITIVE_INFINITY;
      return ap - bp || a.brand.localeCompare(b.brand);
    });
  return {
    rows,
    cheapestPrice,
    mostExpensivePrice,
    savingBestVsHighest: round2(mostExpensivePrice - cheapestPrice),
    pricedCount: priced.length,
  };
}

/** Margin % of selling over purchase cost (0 when cost unknown). */
export function marginPct(sellingPrice: number, purchasePrice: number): number {
  if (!(sellingPrice > 0) || !(purchasePrice >= 0) || purchasePrice >= sellingPrice) return 0;
  return Math.round(((sellingPrice - purchasePrice) / sellingPrice) * 100);
}

// ── 4 · WhatsApp order ────────────────────────────────────────────────────────

/**
 * Normalises an Indian phone number for wa.me: strips punctuation, drops a
 * leading 0 or +91/91 country code, then re-adds 91 for 10-digit numbers.
 * Returns '' when the result is not a plausible 10-15 digit number.
 */
export function normalizeWhatsAppNumber(phone: string): string {
  let d = (phone || '').replace(/\D/g, '');
  if (!d) return '';
  if (d.startsWith('00')) d = d.slice(2);
  if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  if (d.length < 10 || d.length > 15) return '';
  return d.length === 10 ? `91${d}` : d;
}

export function buildWhatsAppUrl(phone: string, message: string): string {
  const intl = normalizeWhatsAppNumber(phone);
  if (!intl) return '';
  return `https://wa.me/${intl}?text=${encodeURIComponent(message)}`;
}

export interface SupplierOrderLine { name: string; sku?: string; qty: number }

export function buildSupplierOrderMessage(input: {
  shopName?: string;
  supplierName?: string;
  lines: SupplierOrderLine[];
}): string {
  const shop = (input.shopName || 'Hashmi').trim() || 'Hashmi';
  const sup = (input.supplierName || '').trim();
  const lines = input.lines.filter((l) => l && l.qty > 0);
  const head = sup ? `Hello ${sup},` : 'Hello,';
  const body = lines
    .map((l, i) => `${i + 1}. ${l.name}${l.sku ? ` (${l.sku})` : ''} — ${l.qty}`)
    .join('\n');
  return `${head}\nPlease supply the following for ${shop}:\n${body}\nPlease confirm price and delivery time. Thank you.`;
}

// ── 5 · Daily closing ─────────────────────────────────────────────────────────

export interface ClosingInvoiceLite { total: number; paidAtSale: number; paymentMode: string }
export interface ClosingLineLite { qty: number; price: number; discountShare: number; purchasePrice: number }
export interface ClosingPaymentLite { amount: number; mode: string }
export interface DailyClosingSummary {
  salesTotal: number; // billed incl. GST
  profit: number; // ex-GST revenue minus cost (mirrors db.getEarnings)
  cashReceived: number;
  upiReceived: number;
  cardReceived: number;
  creditCollected: number;
  udhaarToday: number; // today's Credit sales not paid at sale
  returnsTotal: number;
  invoiceCount: number;
}
const modeOf = (m: string) => (m === 'UPI' ? 'UPI' : m === 'Card' ? 'Card' : m === 'Cash' ? 'Cash' : 'Credit');

export function computeDailyClosingSummary(input: {
  invoices: ClosingInvoiceLite[];
  lines: ClosingLineLite[];
  payments?: ClosingPaymentLite[];
  returnsTotal?: number;
  returnsRestockedCost?: number;
}): DailyClosingSummary {
  let profit = 0;
  for (const l of input.lines || []) {
    profit += (l.price || 0) * (l.qty || 0) - (l.discountShare || 0) - (l.purchasePrice || 0) * (l.qty || 0);
  }
  profit -= input.returnsTotal || 0;
  profit += input.returnsRestockedCost || 0;
  const byMode = { Cash: 0, UPI: 0, Card: 0, Credit: 0 } as Record<'Cash' | 'UPI' | 'Card' | 'Credit', number>;
  let salesTotal = 0;
  let udhaarToday = 0;
  for (const inv of input.invoices || []) {
    salesTotal += inv.total || 0;
    const paid = inv.paidAtSale || 0;
    byMode[modeOf(inv.paymentMode)] += paid;
    if (modeOf(inv.paymentMode) === 'Credit') udhaarToday += Math.max(0, (inv.total || 0) - paid);
  }
  for (const p of input.payments || []) byMode[modeOf(p.mode)] += Math.abs(p.amount || 0);
  return {
    salesTotal: round2(salesTotal),
    profit: round2(profit),
    cashReceived: round2(byMode.Cash),
    upiReceived: round2(byMode.UPI),
    cardReceived: round2(byMode.Card),
    creditCollected: round2(byMode.Credit),
    udhaarToday: round2(udhaarToday),
    returnsTotal: round2(input.returnsTotal || 0),
    invoiceCount: (input.invoices || []).length,
  };
}

const rs = (n: number) => `Rs ${round2(n).toLocaleString('en-IN')}`;

export function buildDailyClosingText(dateKey: string, s: DailyClosingSummary, shopName?: string): string {
  const lines = [
    `Hashmi${shopName ? ` — ${shopName}` : ''} · Daily Closing ${dateKey}`,
    `Billed: ${rs(s.salesTotal)} (${s.invoiceCount} bill${s.invoiceCount === 1 ? '' : 's'})`,
    `Profit (ex-GST, after cost): ${rs(s.profit)}`,
    `Cash received: ${rs(s.cashReceived)}`,
    `UPI received: ${rs(s.upiReceived)}`,
    `Card received: ${rs(s.cardReceived)}`,
    `Credit collected: ${rs(s.creditCollected)}`,
    `New udhaar today: ${rs(s.udhaarToday)}`,
    `Returns: ${rs(s.returnsTotal)}`,
  ];
  return lines.join('\n');
}

// ── 8 · Dead stock ────────────────────────────────────────────────────────────

export interface DeadStockLite {
  id: string;
  qty: number;
  lastMovementAt?: number | null;
  createdAt?: number;
  [k: string]: unknown;
}
export const DEAD_STOCK_DAYS = 90;
const DAY_MS = 86400000;

export function deadStockAgeDays(item: DeadStockLite, now: number): number {
  const last = item.lastMovementAt ? +item.lastMovementAt : (item.createdAt ? +item.createdAt : 0);
  if (!last) return 0;
  return Math.floor((now - last) / DAY_MS);
}

export function findDeadStockItems<T extends DeadStockLite>(items: T[], now: number, thresholdDays = DEAD_STOCK_DAYS): Array<T & { ageDays: number }> {
  return items
    .filter((i) => i.qty > 0)
    .map((i) => ({ ...i, ageDays: deadStockAgeDays(i, now) }))
    .filter((i) => i.ageDays >= thresholdDays)
    .sort((a, b) => b.ageDays - a.ageDays);
}

export function suggestedDiscountPct(ageDays: number): number {
  if (ageDays >= 365) return 30;
  if (ageDays >= 180) return 20;
  if (ageDays >= DEAD_STOCK_DAYS) return 10;
  return 0;
}

/** Suggested clearance price; never below purchase cost (floored, flagged). */
export function suggestedClearancePrice(sellingPrice: number, purchaseCost: number, ageDays: number): { pct: number; price: number; flooredAtCost: boolean } {
  const pct = suggestedDiscountPct(ageDays);
  if (!(sellingPrice > 0) || pct === 0) return { pct, price: sellingPrice, flooredAtCost: false };
  const raw = round2(sellingPrice * (1 - pct / 100));
  if (purchaseCost > 0 && raw <= purchaseCost) return { pct, price: round2(purchaseCost), flooredAtCost: true };
  return { pct, price: raw, flooredAtCost: false };
}

export type { YearRange };

// ── 1b · OCR candidate extraction + ML Kit/cloud source choice (pure) ─────────

export interface OcrCandidates {
  /** Code-like tokens with digits (part numbers as read off the label). */
  partNumbers: string[];
  /** Longer code tokens more likely to be OEM numbers (letters+digits mix). */
  oems: string[];
  /** 8–14 digit sequences (EAN/UPC barcodes read as text). */
  barcodes: string[];
  /** Frequent long words (brand/model hints for the review screen). */
  words: string[];
}

/**
 * Splits raw OCR text into selectable candidates for the review screen.
 * Deterministic heuristics only — nothing here claims a candidate IS the
 * OEM/part number; the user picks/confirms in review (never auto-saved).
 */
export function extractOcrCandidates(text: string): OcrCandidates {
  const src = String(text || '');
  const seen = new Set<string>();
  const push = (arr: string[], v: string, cap: number) => {
    const key = v.toUpperCase();
    if (seen.has(key) || arr.length >= cap) return;
    seen.add(key);
    arr.push(v);
  };
  const barcodes: string[] = [];
  for (const m of src.match(/\b\d[\d ]{7,}\d\b/g) || []) {
    const digits = m.replace(/\D/g, '');
    if (digits.length >= 8 && digits.length <= 14) push(barcodes, digits, 6);
  }
  const partNumbers: string[] = [];
  const oems: string[] = [];
  for (const m of src.match(/[A-Za-z0-9][A-Za-z0-9\-/]{2,}/g) || []) {
    const t = m.trim();
    if (!/\d/.test(t)) continue;
    const hasLetter = /[A-Za-z]/.test(t);
    if (digitsOnly(t) && t.length >= 8 && t.length <= 14) continue; // barcode bucket
    if (hasLetter && /\d{2,}/.test(t) && t.length >= 6) push(oems, t, 10);
    else push(partNumbers, t, 10);
  }
  const freq = new Map<string, number>();
  for (const w of src.toUpperCase().match(/[A-Z]{4,}/g) || []) {
    if (['THIS', 'THAT', 'WITH', 'FROM', 'MADE'].includes(w)) continue;
    freq.set(w, (freq.get(w) || 0) + 1);
  }
  const words = Array.from(freq.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 12)
    .map(([w]) => w);
  return { partNumbers, oems, barcodes, words };
}

function digitsOnly(s: string): boolean {
  return /^\d+$/.test(s);
}

/** Is on-device OCR text worth trusting over a cloud call? */
export function ocrTextUsable(text: string): boolean {
  const t = String(text || '').trim();
  if (t.length >= 20) return true;
  return extractOcrSearchTokens(t).length > 0;
}

export type OcrChosenSource = 'mlkit-latin' | 'mlkit-devanagari' | 'cloud' | 'none';
export interface OcrChoice {
  source: OcrChosenSource;
  text: string;
  /** True when cloud was used because ML Kit yielded nothing/unusable text. */
  usedCloudFallback: boolean;
  label: string;
}

/**
 * OFFLINE-FIRST source selection (pure; services.ocrImageSmart feeds it):
 * usable ML Kit text always wins; cloud is attempted only when ML Kit is
 * unavailable/empty/thin; if cloud also fails, thin ML Kit text is still
 * returned (honestly labelled) rather than nothing.
 */
export function chooseOcrSource(input: {
  mlkitText?: string | null;
  mlkitSource?: 'mlkit-latin' | 'mlkit-devanagari' | null;
  cloudText?: string | null;
  cloudAttempted?: boolean;
}): OcrChoice {
  const mlkit = String(input.mlkitText || '').trim();
  const cloud = String(input.cloudText || '').trim();
  if (mlkit && ocrTextUsable(mlkit)) {
    const source = input.mlkitSource === 'mlkit-devanagari' ? 'mlkit-devanagari' : 'mlkit-latin';
    return {
      source,
      text: mlkit,
      usedCloudFallback: false,
      label: source === 'mlkit-devanagari' ? 'On-device · ML Kit (Hindi Devanagari)' : 'On-device · ML Kit (Latin)',
    };
  }
  if (cloud) {
    return { source: 'cloud', text: cloud, usedCloudFallback: true, label: 'Cloud OCR fallback (ML Kit read too little)' };
  }
  if (mlkit) {
    const source = input.mlkitSource === 'mlkit-devanagari' ? 'mlkit-devanagari' : 'mlkit-latin';
    return {
      source,
      text: mlkit,
      usedCloudFallback: !!input.cloudAttempted,
      label: source === 'mlkit-devanagari' ? 'On-device · ML Kit (Hindi Devanagari, low confidence)' : 'On-device · ML Kit (Latin, low confidence)',
    };
  }
  return { source: 'none', text: '', usedCloudFallback: !!input.cloudAttempted, label: 'No OCR text read' };
}
