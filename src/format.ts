// Money, dates, plain billing math, amount-in-words (English + Hindi), hashing helpers.
// Pure functions — unit-testable, no native dependencies.

export function uid(): string {
  return (
    Date.now().toString(36) +
    Math.random().toString(36).slice(2, 10) +
    Math.random().toString(36).slice(2, 6)
  );
}

export function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/** ₹ with Indian digit grouping (lakh/crore), always real data — 0 shows ₹0. */
export function inr(n: number): string {
  if (!isFinite(n)) return '₹0';
  const neg = n < 0;
  const v = Math.round(Math.abs(n));
  const s = String(v);
  let grouped = s;
  if (s.length > 3) {
    const last3 = s.slice(-3);
    let rest = s.slice(0, -3);
    const parts: string[] = [];
    while (rest.length > 2) {
      parts.unshift(rest.slice(-2));
      rest = rest.slice(0, -2);
    }
    if (rest.length) parts.unshift(rest);
    grouped = parts.join(',') + ',' + last3;
  }
  return `${neg ? '-₹' : '₹'}${grouped}`;
}

export function num(n: number): string {
  if (!isFinite(n)) return '0';
  const neg = n < 0;
  const v = Math.round(Math.abs(n));
  return `${neg ? '-' : ''}${v.toLocaleString('en-IN')}`;
}

/**
 * Count label that always fits a badge/pill (v1.2.7).
 * `num(106227)` = "1,06,227" — that overflowed the header sticker and was
 * rendered as "1,06,2…". Indian-conventional short forms keep the real value
 * readable in the same width: 1,06,227 → "1.06L", 2,45,00,000 → "2.45Cr".
 * Never used for money — only for inventory/catalogue counts.
 */
export function compactCount(n: number): string {
  if (!isFinite(n)) return '0';
  const v = Math.round(Math.abs(n));
  if (v < 100000) return num(v);
  if (v < 10000000) {
    const l = v / 100000;
    return `${l >= 100 ? Math.round(l) : l.toFixed(l >= 10 ? 1 : 2).replace(/\.?0+$/, '')}L`;
  }
  const c = v / 10000000;
  return `${c >= 100 ? Math.round(c) : c.toFixed(c >= 10 ? 1 : 2).replace(/\.?0+$/, '')}Cr`;
}

// Device keyboards in Hindi/regional locales may emit Devanagari, Arabic-
// Indic, Extended Arabic or fullwidth digits. parseFloat('१२३') is NaN, which
// used to zero-out prices/qtys typed on such phones — normalize first.
export function normalizeDigits(v: string): string {
  return (v || '').replace(/[\u0966-\u096F\u0660-\u0669\u06F0-\u06F9\uFF10-\uFF19]/g, (ch) => {
    const c = ch.codePointAt(0) || 0;
    if (c >= 0x0966 && c <= 0x096f) return String(c - 0x0966);
    if (c >= 0x0660 && c <= 0x0669) return String(c - 0x0660);
    if (c >= 0x06f0 && c <= 0x06f9) return String(c - 0x06f0);
    return String(c - 0xff10);
  });
}

// ── Scanned-code tokens ────────────────────────────────────────────────────────
// A single scan can carry several codes at once (e.g. a label printed as
// "29932596 28860010690"): an 8-digit manufacturer PART NUMBER (OEM) plus an
// 11-digit retail BARCODE (EAN/GTIN). They must never be merged into one
// field. Heuristic kinds (user can reassign in the lookup sheet):
//   barcode — 11–14 pure digits (EAN-13 / UPC-A / GTIN-14 style)
//   oem     — 5–10 pure digits (typical manufacturer part numbers)
//   sku     — anything else (letters, hyphens, short codes)
export type CodeTokenKind = 'oem' | 'barcode' | 'sku';
export interface CodeToken { token: string; kind: CodeTokenKind }

export function classifyCodeToken(token: string): CodeTokenKind {
  const t = (token || '').trim();
  if (/^\d{11,14}$/.test(t)) return 'barcode';
  if (/^\d{5,10}$/.test(t)) return 'oem';
  return 'sku';
}

export function splitCodeTokens(rawInput: string): CodeToken[] {
  const raw = (rawInput || '').trim();
  if (!raw) return [];
  // JSON / URL payloads stay intact as a single token.
  if (raw.startsWith('{') || /^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) return [{ token: raw, kind: 'sku' }];
  return raw.split(/\s+/).filter(Boolean).map((token) => ({ token, kind: classifyCodeToken(token) }));
}

export function tokenKindLabel(kind: CodeTokenKind): string {
  return kind === 'oem' ? 'PART NUMBER / OEM' : kind === 'barcode' ? 'BARCODE / EAN-UPC' : 'SKU';
}

/** THE selling-price rule (Bug 4): one source of truth for what a part
 *  costs the customer. When the part is stocked, the inventory item's
 *  sellingPrice wins (that is what Billing and Part Detail charge);
 *  otherwise the catalogue price is shown. MRP/list is a SEPARATE field
 *  and never feeds this resolver. Stored prices are never altered here —
 *  this only decides which existing price is displayed as the selling price. */
export function resolveSellingPrice(cataloguePrice?: number | null, inventoryPrice?: number | null): number {
  if (inventoryPrice !== undefined && inventoryPrice !== null) {
    const v = +inventoryPrice;
    if (isFinite(v)) return round2(v);
  }
  const c = +(cataloguePrice || 0);
  return isFinite(c) && c > 0 ? round2(c) : 0;
}

export function parseMoney(v: string): number {
  const cleaned = normalizeDigits(v || '').replace(/[^0-9.\-]/g, '');
  const n = parseFloat(cleaned);
  return isFinite(n) ? n : 0;
}

export function parseQty(v: string): number {
  // Quantities are whole numbers. Decimals are TRUNCATED at the first dot —
  // never re-interpreted ('3.9' → 3, not 39). Commas/spaces are grouping
  // noise ('1,000' → 1000). Devanagari/Arabic/fullwidth digits are mapped to
  // ASCII by normalizeDigits first, so they keep working.
  const s = normalizeDigits(v || '').replace(/[,\s]/g, '');
  const m = /-?\d+/.exec(s);
  if (!m) return 0;
  const n = parseInt(m[0], 10);
  return isFinite(n) ? n : 0;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function dateFmt(ts: number): string {
  if (!ts) return '—';
  const d = new Date(ts);
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

export function dateTimeFmt(ts: number): string {
  if (!ts) return '—';
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()} · ${hh}:${mm}`;
}

export function timeFmt(ts: number): string {
  if (!ts) return '—';
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function toKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate(),
  ).padStart(2, '0')}`;
}

export function todayKey(): string {
  return toKey(new Date());
}

export function dayStart(ts: number): number {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function rangeFor(preset: 'today' | 'yesterday' | 'last7' | 'month' | 'lastMonth' | 'year' | 'custom', fromKey?: string, toKeyStr?: string): { from: number; to: number } {
  const now = new Date();
  if (preset === 'yesterday') {
    const s = new Date(now); s.setDate(s.getDate() - 1); s.setHours(0, 0, 0, 0);
    const e = new Date(now); e.setDate(e.getDate() - 1); e.setHours(23, 59, 59, 999);
    return { from: s.getTime(), to: e.getTime() };
  }
  if (preset === 'last7') {
    const s = new Date(now); s.setDate(s.getDate() - 6); s.setHours(0, 0, 0, 0);
    const e = new Date(now); e.setHours(23, 59, 59, 999);
    return { from: s.getTime(), to: e.getTime() };
  }
  if (preset === 'lastMonth') {
    const s = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const e = new Date(now.getFullYear(), now.getMonth(), 0, 23, 59, 59, 999);
    return { from: s.getTime(), to: e.getTime() };
  }
  if (preset === 'today') {
    const s = new Date(now); s.setHours(0, 0, 0, 0);
    const e = new Date(now); e.setHours(23, 59, 59, 999);
    return { from: s.getTime(), to: e.getTime() };
  }
  if (preset === 'month') {
    const s = new Date(now.getFullYear(), now.getMonth(), 1);
    const e = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999);
    return { from: s.getTime(), to: e.getTime() };
  }
  if (preset === 'year') {
    const s = new Date(now.getFullYear(), 0, 1);
    const e = new Date(now.getFullYear(), 11, 31, 23, 59, 59, 999);
    return { from: s.getTime(), to: e.getTime() };
  }
  const f = fromKey ? new Date(fromKey + 'T00:00:00').getTime() : 0;
  const t = toKeyStr ? new Date(toKeyStr + 'T23:59:59').getTime() : Date.now();
  return { from: isFinite(f) ? f : 0, to: isFinite(t) ? t : Date.now() };
}

export function daysBetween(a: number, b: number): number {
  return Math.round((dayStart(b) - dayStart(a)) / 86400000);
}

/** Split an invoice-level discount across lines proportionally to gross,
 *  using cumulative rounding so the shares sum EXACTLY to the discount
 *  (and Σ line taxable == invoice taxable to the paise). Discount is clamped
 *  to [0, subtotal]. Pure + unit-tested (tests/db-logic.test.cjs). */
export function discountShares(grosses: number[], discount: number): number[] {
  const subtotal = round2(grosses.reduce((s, g) => s + (isFinite(g) ? g : 0), 0));
  const d = Math.max(0, Math.min(round2(isFinite(discount) ? discount : 0), subtotal));
  if (subtotal <= 0 || d <= 0) return grosses.map(() => 0);
  const shares: number[] = [];
  let cumGross = 0;
  let cumShare = 0;
  grosses.forEach((g, i) => {
    cumGross = round2(cumGross + (isFinite(g) ? g : 0));
    const target = i === grosses.length - 1 ? d : round2((d * cumGross) / subtotal);
    shares.push(round2(target - cumShare));
    cumShare = target;
  });
  return shares;
}

// ── Amount in words ────────────────────────────────────────────────────────────
const EN_ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const EN_TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

function enBelow1000(n: number): string {
  const parts: string[] = [];
  if (n >= 100) { parts.push(EN_ONES[Math.floor(n / 100)] + ' Hundred'); }
  const r = n % 100;
  if (r >= 20) {
    parts.push(EN_TENS[Math.floor(r / 10)] + (r % 10 ? ' ' + EN_ONES[r % 10] : ''));
  } else if (r > 0) {
    parts.push(EN_ONES[r]);
  }
  return parts.join(' ').trim();
}

function enIndian(n: number): string {
  if (n === 0) return 'Zero';
  const parts: string[] = [];
  const crore = Math.floor(n / 10000000);
  const lakh = Math.floor((n % 10000000) / 100000);
  const thousand = Math.floor((n % 100000) / 1000);
  const rest = n % 1000;
  if (crore) parts.push(enIndian(crore) + ' Crore');
  if (lakh) parts.push(enBelow1000(lakh) + ' Lakh');
  if (thousand) parts.push(enBelow1000(thousand) + ' Thousand');
  if (rest) parts.push(enBelow1000(rest));
  return parts.join(' ').trim();
}

export function amountInWordsEn(amount: number): string {
  const v = Math.floor(Math.abs(amount));
  return `Rupees ${enIndian(v)} Only`;
}

const HI_ONES = ['', 'एक', 'दो', 'तीन', 'चार', 'पाँच', 'छह', 'सात', 'आठ', 'नौ', 'दस', 'ग्यारह', 'बारह', 'तेरह', 'चौदह', 'पंद्रह', 'सोलह', 'सत्रह', 'अठारह', 'उन्नीस'];
const HI_TENS = ['', '', 'बीस', 'तीस', 'चालीस', 'पचास', 'साठ', 'सत्तर', 'अस्सी', 'नब्बे'];

function hiBelow1000(n: number): string {
  const parts: string[] = [];
  if (n >= 100) parts.push(HI_ONES[Math.floor(n / 100)] + ' सौ');
  const r = n % 100;
  if (r >= 20) parts.push(HI_TENS[Math.floor(r / 10)] + (r % 10 ? ' ' + HI_ONES[r % 10] : ''));
  else if (r > 0) parts.push(HI_ONES[r]);
  return parts.join(' ').trim();
}

function hiIndian(n: number): string {
  if (n === 0) return 'शून्य';
  const parts: string[] = [];
  const crore = Math.floor(n / 10000000);
  const lakh = Math.floor((n % 10000000) / 100000);
  const thousand = Math.floor((n % 100000) / 1000);
  const rest = n % 1000;
  if (crore) parts.push(hiIndian(crore) + ' करोड़');
  if (lakh) parts.push(hiBelow1000(lakh) + ' लाख');
  if (thousand) parts.push(hiBelow1000(thousand) + ' हज़ार');
  if (rest) parts.push(hiBelow1000(rest));
  return parts.join(' ').trim();
}

export function amountInWordsHi(amount: number): string {
  const v = Math.floor(Math.abs(amount));
  return `रुपये ${hiIndian(v)} मात्र`;
}

// ── PIN hashing ────────────────────────────────────────────────────────────────
// Local gate only (owner/staff PINs never leave the device in plaintext).
// Salted FNV-1a stretched — deliberately not a password store for secrets.
export function hashPin(pin: string, salt: string): string {
  let h = 0x811c9dc5;
  const s = salt + '::' + pin + '::HashmiShop';
  for (let round = 0; round < 64; round++) {
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    h ^= round + 0x9e3779b9;
    h = Math.imul(h, 0x85ebca6b) >>> 0;
  }
  return 'h' + h.toString(36) + h.toString(16).padStart(8, '0');
}

export function csvEscape(v: string | number): string {
  const s = String(v ?? '');
  if (/[",\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}

export function rowsToCsv(headers: string[], rows: Array<Array<string | number>>): string {
  const lines = [headers.map(csvEscape).join(',')];
  for (const r of rows) lines.push(r.map(csvEscape).join(','));
  return lines.join('\n');
}

/** Minimal CSV parser (handles quoted fields). */
export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQ = false;
  const src = text.replace(/\r\n/g, '\n');
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (inQ) {
      if (c === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; }
        else inQ = false;
      } else field += c;
    } else if (c === '"') {
      inQ = true;
    } else if (c === ',') {
      row.push(field); field = '';
    } else if (c === '\n') {
      row.push(field); field = ''; rows.push(row); row = [];
    } else {
      field += c;
    }
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  const clean = rows.filter((r) => r.some((c) => c.trim() !== ''));
  if (clean.length < 2) return [];
  const headers = clean[0].map((h) => h.trim());
  return clean.slice(1).map((r) => {
    const o: Record<string, string> = {};
    headers.forEach((h, idx) => { o[h] = (r[idx] ?? '').trim(); });
    return o;
  });
}

export function initials(name: string): string {
  const parts = (name || '?').trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] || '?') + (parts[1]?.[0] || '')).toUpperCase();
}

export function onlyDigits(v: string): string {
  return (v || '').replace(/\D/g, '');
}

export function pctChange(current: number, previous: number): number | null {
  if (!previous) return null;
  return ((current - previous) / Math.abs(previous)) * 100;
}
