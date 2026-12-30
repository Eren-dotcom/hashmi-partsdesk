// ── v1.2.6 rich catalogue detail: pure logic ─────────────────────────────────
// Everything in this file is a pure function over real catalogue fields, so the
// "never fabricate" rules are testable without a database:
//
//   * origin badge      — only when the catalogue says OEM or Aftermarket
//   * discount          — only when BOTH price and MRP are real and MRP > price
//   * replacement match — same OEM number, or same part type + shared fitment
//   * compatibility     — fits / does-not-fit / not-enough-data, never a guess
//   * spec rows         — one row per real field, empty fields produce nothing
//   * generation label  — only from a generation marker in real fitment text
//   * images            — real URLs only, bounded
//
// The DB layer (src/catalogue.ts) and the screen both use these helpers, so a
// rule can only exist in one place.

import type { CataloguePart, CompatRow } from './semantic';
import { normalizeImageList } from './imageUrl';

// ── money / discount ─────────────────────────────────────────────────────────
export interface DiscountInfo {
  /** Percent off, integer ≥ 1, or 0 when there is no honest discount. */
  pct: number;
  /** Rupees saved (mrp - price), 0 when unknown. */
  save: number;
  /** True only when both numbers are real and mrp > price. */
  has: boolean;
}

/**
 * Discount is shown ONLY when both the price and the MRP are real catalogue
 * numbers and the MRP is genuinely higher. price = selling rate (never derived
 * from MRP), MRP stays a separate compare-at value.
 */
export function discountInfo(price: number, mrp: number): DiscountInfo {
  const p = Number.isFinite(price) ? price : 0;
  const m = Number.isFinite(mrp) ? mrp : 0;
  if (!(p > 0) || !(m > 0) || m <= p) return { pct: 0, save: 0, has: false };
  const save = Math.round((m - p) * 100) / 100;
  const pct = Math.round(((m - p) / m) * 100);
  if (pct < 1) return { pct: 0, save, has: false };
  return { pct, save, has: true };
}

/** Human price text; 0/NaN means the catalogue has no price for this part. */
export function priceText(price: number): string {
  const n = Number.isFinite(price) ? price : 0;
  return n > 0 ? `₹${Math.round(n * 100) / 100}` : 'Price not in catalogue';
}

// ── origin (OEM vs aftermarket) ──────────────────────────────────────────────
export type OriginKind = 'oem' | 'aftermarket' | 'unknown';

export interface OriginBadge {
  kind: OriginKind;
  /** Short badge text; '' when there is nothing honest to show. */
  label: string;
  /** The raw catalogue value, trimmed (for the spec row / tooltip). */
  raw: string;
  /** True when the section should be drawn at all. */
  show: boolean;
}

/**
 * brand_type_guess is filled on 100% of rows upstream, but this function holds
 * the honest line anyway: anything that is not clearly OEM or Aftermarket
 * reports `unknown` and the badge is hidden. It NEVER infers "Genuine OEM"
 * from a brand name, a price level, or a part-number pattern.
 */
export function originBadge(origin: string | undefined | null): OriginBadge {
  const raw = String(origin ?? '').trim();
  if (!raw) return { kind: 'unknown', label: '', raw: '', show: false };
  const t = raw.toLowerCase();
  if (/(^|[^a-z])(genuine|oem|oe\b|original)/.test(t) && !/after\s*market/.test(t)) {
    return { kind: 'oem', label: 'GENUINE OEM', raw, show: true };
  }
  if (/(after\s*market|aftermarket|duplicate|replacement|local|imported)/.test(t)) {
    return { kind: 'aftermarket', label: 'AFTERMARKET', raw, show: true };
  }
  return { kind: 'unknown', label: '', raw, show: false };
}

// ── part type / category text ────────────────────────────────────────────────
/** Best real type label: explicit type column → subcategory → category. */
export function partTypeLabel(p: Partial<CataloguePart> | null | undefined): string {
  if (!p) return '';
  return String(p.type || p.subcategory || p.category || '').trim();
}

/**
 * "SWIFT 2ND GEN"-style generation title, derived ONLY from a generation
 * marker that is already present in real fitment/title text. No marker in the
 * data ⇒ '' (the caller then shows the plain fitment line instead).
 */
export function generationTitle(p: Partial<CataloguePart> | null | undefined): string {
  if (!p) return '';
  const text = [p.fitmentText, p.name, p.description, p.variantNote]
    .filter((x) => typeof x === 'string' && x)
    .join(' | ');
  if (!text) return '';
  const m = text.match(
    /\b([A-Za-z][A-Za-z0-9 .\-]{2,28}?)\s*[-–]?\s*(\d(?:st|nd|rd|th)|[IVX]{1,4})\s*(gen|generation)\b/i,
  );
  if (!m) return '';
  const model = m[1].replace(/\s+/g, ' ').trim().toUpperCase();
  const ord = m[2].toUpperCase();
  return `${model} ${ord} GEN`;
}

/** Trimmed, de-duplicated model list from real compat/fitment data. */
export function fitmentModels(part: Partial<CataloguePart> | null | undefined, cap = 12): string[] {
  if (!part) return [];
  const out: string[] = [];
  const push = (v: unknown) => {
    const s = String(v ?? '').trim();
    if (s && !out.some((x) => x.toLowerCase() === s.toLowerCase())) out.push(s);
  };
  (Array.isArray(part.fitModels) ? part.fitModels : []).forEach(push);
  (Array.isArray(part.compat) ? part.compat : []).forEach((c) => push(c && c.model));
  return out.slice(0, Math.max(1, cap));
}

// ── spec rows (hide empty) ───────────────────────────────────────────────────
export interface SpecRow {
  label: string;
  value: string;
}

const clean = (v: unknown): string => String(v ?? '').trim();

/**
 * The Features & Specification list. A row appears ONLY when its real field is
 * non-empty — this is what makes "hide empty sections" automatic, including
 * for fields that do not exist in the shipped catalogue at all (country,
 * dimensions, weight, manufacturer address, warranty): they can be supplied
 * after an enrichment import and appear by themselves.
 */
export function specRows(p: Partial<CataloguePart> | null | undefined): SpecRow[] {
  if (!p) return [];
  const rows: SpecRow[] = [];
  const add = (label: string, value: unknown) => {
    const v = clean(value);
    if (v) rows.push({ label, value: v });
  };
  add('Net quantity / unit', p.unit);
  add('Position', p.position);
  add('Part number type', p.partNumberType);
  add('HSN code', p.hsn);
  add('Replacement interval', p.replacementInterval);
  add('Country of origin', p.country);
  add('Weight', p.weight);
  add('Dimensions', p.dimensions);
  add('Manufacturer', p.manufacturerName);
  add('Manufacturer address', p.manufacturerAddress);
  add('Warranty', p.warranty);
  add('Manufacturer verified', p.manufacturerVerified);
  add('Cross-check source', p.crosscheckSource);
  add('Cross-check status', p.crosscheckStatus);
  add('Verification status', p.verificationStatus);
  add('Source category (raw)', p.sourceCategoryRaw);
  add('Fuel applicability', p.fuelApplicability);
  add('Year applicability (raw)', p.yearApplicabilityRaw);
  return rows;
}

/** Notes/description shown as prose, never duplicated twice on screen. */
export function proseFor(p: Partial<CataloguePart> | null | undefined): string[] {
  if (!p) return [];
  const out: string[] = [];
  const d = clean(p.description);
  const n = clean(p.notes);
  if (d) out.push(d);
  if (n && n !== d) out.push(n);
  return out;
}

// ── gallery ──────────────────────────────────────────────────────────────────
export const MAX_DETAIL_IMAGES = 8;

/**
 * Real image URLs only: an explicit images[] list when the catalogue provides
 * one, else the single parts.image_url. Pipe/comma separated values inside a
 * single URL column are split (some exports do that). Capped so a part with a
 * pathological list can never start a decode storm on open.
 */
export function galleryImages(p: Partial<CataloguePart> | null | undefined): string[] {
  if (!p) return [];
  const raw: unknown[] = [];
  // v1.3.1: every photo field is normalised first (trim, `//host` → https,
  // `http` → https when safe, %20 for spaces, data:/file: kept, junk rejected).
  // Page-link columns (source / sourceUrl / otherSourceUrl) are NEVER photos —
  // loading one is what put a web page in the gallery.
  (Array.isArray(p.images) ? p.images : []).forEach((v) => raw.push(v));
  const single = clean(p.imageUrl);
  if (single && /[|,]/.test(single)) single.split(/[|,]/).forEach((x) => raw.push(x.trim()));
  else if (single) raw.push(single);
  return normalizeImageList(raw, MAX_DETAIL_IMAGES);
}

// ── compatibility merge / grouping (v1.2.8: 6 merged sources) ───────────────
// The merged catalogue (Honda / Toyota / Maruti / Mahindra / Hyundai / Tata)
// describes the same fitment up to six times: different case, different year
// column, sometimes engine/fuel present, sometimes not. The detail screen must
// show ONE line per real fitment, grouped make → model → years, with an honest
// total — and it must never render thousands of rows on open.

export interface CompatGroupModel { model: string; years: string; count: number }
export interface CompatGroup { make: string; count: number; models: CompatGroupModel[] }
export interface GroupedCompat {
  groups: CompatGroup[];
  /** Distinct fitments after dedupe. */
  shown: number;
  /** Groups held back by the cap (never silently dropped — the UI expands). */
  hiddenGroups: number;
  hiddenModels: number;
}

/** Case/punctuation-insensitive key for a make or model word. */
function fitKey(v: unknown): string {
  return String(v ?? '').toLowerCase().replace(/[^a-z0-9\u0900-\u097f]+/g, ' ').trim();
}

/** "2015-2020" · "2019" · "" — from the year columns or the year text. */
export function compatYearLabel(row: { year?: unknown; yearFrom?: unknown; yearTo?: unknown }): string {
  const f = String(row.yearFrom ?? '').trim();
  const t = String(row.yearTo ?? '').trim();
  if (f && t && f !== t) return `${f}-${t}`;
  if (f || t) return f || t;
  const text = String(row.year ?? '').trim();
  return text;
}

/**
 * Dedupe + group compatibility rows. Deterministic: makes and models are sorted
 * by part count then alphabetically, years collapse to a range string.
 * `maxGroups` / `maxModels` cap what is returned (the screen expands on tap).
 */
export function groupCompatibility(
  rows: CompatRow[] | null | undefined,
  opts: { maxGroups?: number; maxModels?: number; canonMake?: (raw: string) => string } = {},
): GroupedCompat {
  const maxGroups = Math.max(1, Math.min(50, Math.floor(opts.maxGroups ?? 8)));
  const maxModels = Math.max(1, Math.min(50, Math.floor(opts.maxModels ?? 6)));
  const canon = opts.canonMake || ((v: string) => String(v || '').trim());
  const seen = new Set<string>();
  const groups = new Map<string, { display: string; models: Map<string, { display: string; years: Set<string>; count: number }> }>();
  let distinct = 0;
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!r) continue;
    const makeRaw = String(r.make || '').trim();
    const modelRaw = String(r.model || '').trim();
    const years = compatYearLabel(r);
    const key = `${fitKey(makeRaw)}|${fitKey(modelRaw)}|${fitKey(years)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    distinct += 1;
    const makeKey = fitKey(makeRaw) || fitKey(canon(makeRaw)) || 'unknown';
    const g = groups.get(makeKey) || { display: canon(makeRaw) || makeRaw || 'Make not recorded', models: new Map() };
    const modelKey = fitKey(modelRaw) || 'unspecified';
    const m = g.models.get(modelKey) || { display: modelRaw || 'Model not recorded', years: new Set<string>(), count: 0 };
    if (years) m.years.add(years);
    m.count += 1;
    g.models.set(modelKey, m);
    groups.set(makeKey, g);
  }
  const all: CompatGroup[] = [...groups.values()].map((g) => {
    const models: CompatGroupModel[] = [...g.models.values()]
      .map((m) => ({ model: m.display, years: [...m.years].sort().join(', '), count: m.count }))
      .sort((a, b) => b.count - a.count || a.model.localeCompare(b.model));
    return {
      make: g.display,
      count: models.reduce((n, m) => n + m.count, 0),
      models,
    };
  }).sort((a, b) => b.count - a.count || a.make.localeCompare(b.make));

  let shown = 0;
  let hiddenModels = 0;
  for (const g of all) {
    shown += Math.min(g.models.length, maxModels);
    hiddenModels += Math.max(0, g.models.length - maxModels);
  }
  const capped = all.slice(0, maxGroups).map((g) => ({ ...g, models: g.models.slice(0, maxModels) }));
  const hiddenGroups = Math.max(0, all.length - maxGroups);
  return { groups: capped, shown: distinct, hiddenGroups, hiddenModels };
}

// ── compatibility paging ─────────────────────────────────────────────────────
export const COMPAT_PAGE_SIZE = 20;
export const COMPAT_PAGE_MAX = 40;

export interface CompatPageBounds {
  offset: number;
  limit: number;
}

/** Clamp a compatibility page request: 1..40 rows, never a table scan. */
export function compatPageBounds(offset: unknown, limit: unknown): CompatPageBounds {
  const o = Math.max(0, Math.floor(Number(offset) || 0));
  const rawLimit = Math.floor(Number(limit) || COMPAT_PAGE_SIZE);
  const l = Math.min(COMPAT_PAGE_MAX, Math.max(1, rawLimit));
  return { offset: o, limit: l };
}

// ── vehicle fitment check ────────────────────────────────────────────────────
export type FitVerdict = 'fits' | 'does_not_fit' | 'unknown';

export interface FitCheck {
  verdict: FitVerdict;
  /** Plain-English answer for the shop owner. */
  text: string;
  /** Why, using only the rows that were actually read. */
  reason: string;
  /** The compatibility rows that produced the answer (bounded). */
  matched: CompatRow[];
  /**
   * v1.2.7: how the answer was reached. `verified` = compatibility table,
   * `parsed` = the part's own fitment text, `title` = name mention only.
   * Absent on the v1.2.6 code path (which reads the table only).
   */
  confidence?: 'verified' | 'parsed' | 'title';
}

const norm = (v: unknown) => String(v ?? '').trim().toLowerCase();
const yearNum = (v: unknown): number | null => {
  const m = String(v ?? '').match(/(19|20)\d{2}/);
  if (!m) return null;
  const n = parseInt(m[0], 10);
  return n >= 1950 && n <= 2035 ? n : null;
};

/** Year bounds for one compat row: explicit bounds win over free text. */
export function compatYearBounds(row: CompatRow | null | undefined): { from: number | null; to: number | null } {
  if (!row) return { from: null, to: null };
  const f = yearNum(row.yearFrom) ?? yearNum(row.year);
  const t = yearNum(row.yearTo) ?? yearNum(row.year);
  return { from: f, to: t };
}

/**
 * Answer "does this part fit this vehicle?" from the compat rows that exist.
 *
 *   fits          — a row matches make+model AND the year is inside its bounds
 *                   (or the row records no year at all and the model matches —
 *                   that is stated in the reason, it is not an invented yes)
 *   does_not_fit  — a row matches make+model but the year is outside its bounds
 *   unknown       — no row for that make+model (NOT a "no")
 *
 * A completely different make/model is `unknown`, not `does_not_fit`: the
 * catalogue simply may not have that vehicle, which is not a fitment denial.
 */
export function evaluateFit(rows: CompatRow[] | null | undefined, vehicle: { make?: string; model?: string; year?: number | string }): FitCheck {
  const make = norm(vehicle && vehicle.make);
  const model = norm(vehicle && vehicle.model);
  const year = yearNum(vehicle && vehicle.year);
  const list = Array.isArray(rows) ? rows.filter(Boolean) : [];
  if (!make && !model) {
    return { verdict: 'unknown', text: 'Pick a vehicle first', reason: 'No vehicle selected.', matched: [] };
  }
  const sameVehicle = list.filter((r) => {
    const rm = norm(r.make);
    const rd = norm(r.model);
    const makeOk = !make || !rm || rm === make || rm.includes(make) || make.includes(rm);
    const modelOk = !model || !rd || rd === model || rd.includes(model) || model.includes(rd);
    return makeOk && modelOk;
  });
  if (!sameVehicle.length) {
    return {
      verdict: 'unknown',
      text: 'Not enough data to say',
      reason: 'The catalogue has no compatibility row for this vehicle and part, so we cannot promise a fit — check the OEM number or ask the supplier.',
      matched: [],
    };
  }
  if (year === null) {
    return {
      verdict: 'fits',
      text: 'Fits — model is listed',
      reason: `The catalogue lists ${sameVehicle[0].make} ${sameVehicle[0].model} for this part (year not specified).`,
      matched: sameVehicle.slice(0, 5),
    };
  }
  let sawYear = false;
  for (const r of sameVehicle) {
    const b = compatYearBounds(r);
    if (b.from === null && b.to === null) continue;
    sawYear = true;
    const from = b.from === null ? b.to! : b.from;
    const to = b.to === null ? b.from! : b.to;
    if (year >= from && year <= to) {
      return {
        verdict: 'fits',
        text: `Fits ${year}`,
        reason: `${r.make} ${r.model} is listed for ${from}${to !== from ? `–${to}` : ''}.`,
        matched: sameVehicle.slice(0, 5),
      };
    }
  }
  if (!sawYear) {
    return {
      verdict: 'fits',
      text: 'Fits — model is listed',
      reason: `The catalogue lists ${sameVehicle[0].make} ${sameVehicle[0].model} for this part but records no years.`,
      matched: sameVehicle.slice(0, 5),
    };
  }
  const b = compatYearBounds(sameVehicle[0]);
  return {
    verdict: 'does_not_fit',
    text: `Does not fit ${year}`,
    reason: `The catalogue lists ${sameVehicle[0].make} ${sameVehicle[0].model} only for ${b.from ?? '?'}${b.to && b.to !== b.from ? `–${b.to}` : ''}.`,
    matched: sameVehicle.slice(0, 5),
  };
}

// ── strict replacement matching ──────────────────────────────────────────────
export type ReplacementReason = 'same_oem' | 'same_type_shared_fitment' | 'none';

export interface ReplacementCandidate {
  part: Partial<CataloguePart>;
  id: string;
}

export interface ReplacementVerdict {
  ok: boolean;
  reason: ReplacementReason;
  /** Short label shown on the row ("Same OEM · 55810-63J00"). */
  label: string;
}

/** Normalise an OEM/part code for comparison: no spaces/dashes, upper case. */
export function normalizeCode(v: unknown): string {
  return String(v ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/**
 * STRICT: a candidate is a replacement for `part` only when
 *
 *   1. both OEM codes are real and equal after normalisation (dashes/spaces/
 *      case ignored), or
 *   2. both have a real part type AND at least one real fitment model in
 *      common.
 *
 * Anything else — same category, same brand, similar name, similar price — is
 * REJECTED. This is the rule that stops loose "same category" rows posing as
 * replacements.
 */
export function replacementVerdict(
  part: Partial<CataloguePart> | null | undefined,
  cand: Partial<CataloguePart> | null | undefined,
): ReplacementVerdict {
  if (!part || !cand) return { ok: false, reason: 'none', label: '' };
  if (String(cand.id ?? '') && String(cand.id) === String(part.id)) return { ok: false, reason: 'none', label: '' };
  const aOem = normalizeCode(part.oem);
  const bOem = normalizeCode(cand.oem);
  if (aOem.length >= 4 && aOem === bOem) {
    return { ok: true, reason: 'same_oem', label: `Same OEM · ${String(part.oem).trim()}` };
  }
  const aType = partTypeLabel(part).toLowerCase();
  const bType = partTypeLabel(cand).toLowerCase();
  if (!aType || !bType || aType !== bType) return { ok: false, reason: 'none', label: '' };
  const aModels = fitmentModels(part, 40).map(norm);
  const bModels = fitmentModels(cand, 40).map(norm);
  const shared = aModels.find((m) => m && bModels.includes(m));
  if (!shared) return { ok: false, reason: 'none', label: '' };
  const shown = String((part.fitModels || []).find((m) => norm(m) === shared) || shared).trim();
  return { ok: true, reason: 'same_type_shared_fitment', label: `Same type · fits ${shown}` };
}

/** Filter a candidate list down to strict replacements, keeping the reason. */
export function strictReplacements(
  part: Partial<CataloguePart> | null | undefined,
  candidates: ReplacementCandidate[],
  cap = 12,
): { item: ReplacementCandidate; verdict: ReplacementVerdict }[] {
  const out: { item: ReplacementCandidate; verdict: ReplacementVerdict }[] = [];
  const seen = new Set<string>();
  for (const c of Array.isArray(candidates) ? candidates : []) {
    if (!c || !c.part) continue;
    const id = String(c.id || c.part.id || '');
    if (!id || seen.has(id)) continue;
    const v = replacementVerdict(part, { ...c.part, id });
    if (!v.ok) continue;
    seen.add(id);
    out.push({ item: c, verdict: v });
    if (out.length >= Math.max(1, cap)) break;
  }
  // Same-OEM matches first — they are the strongest evidence.
  return out.sort((a, b) => (a.verdict.reason === 'same_oem' ? 0 : 1) - (b.verdict.reason === 'same_oem' ? 0 : 1));
}

// ── empty-section policy ─────────────────────────────────────────────────────
export interface DetailSections {
  gallery: boolean;
  origin: boolean;
  pricing: boolean;
  alternateSource: boolean;
  replacements: boolean;
  related: boolean;
  compatibility: boolean;
  specs: boolean;
  offers: boolean;
  priceHistory: boolean;
}

export interface Capabilities {
  hasOffers: boolean;
  hasPriceHistory: boolean;
  hasMultiImages: boolean;
  optionalColumns: string[];
}

/**
 * Which sections the screen may draw, from the part's real content plus what
 * the catalogue file actually provides (Capabilities). A section with no data
 * is false, so it is not rendered at all — including the schema-ready ones
 * (seller offers, price history) that this catalogue does not contain.
 */
export function detailSections(
  p: Partial<CataloguePart> | null | undefined,
  caps: Capabilities | null | undefined,
  extras?: { replacements?: number; related?: number; compatRows?: number },
): DetailSections {
  const part = p || {};
  const e = extras || {};
  const imgs = galleryImages(part);
  return {
    gallery: imgs.length > 0,
    origin: originBadge(part.origin).show,
    pricing: Number(part.price) > 0 || Number(part.mrp) > 0 || Number(part.otherPrice) > 0,
    alternateSource: Number(part.otherPrice) > 0 || !!clean(part.otherSourceUrl),
    replacements: (e.replacements ?? 0) > 0,
    related: (e.related ?? 0) > 0,
    compatibility: (e.compatRows ?? 0) > 0 || fitmentModels(part).length > 0,
    specs: specRows(part).length > 0,
    offers: !!(caps && caps.hasOffers),
    priceHistory: !!(caps && caps.hasPriceHistory),
  };
}

// ── vehicle picker options ───────────────────────────────────────────────────
export interface VehicleOption { value: string; label: string }

/** Make options from real vehicles rows (deduped, sorted, bounded). */
export function vehicleMakes(rows: { make?: string }[] | null | undefined, cap = 60): VehicleOption[] {
  const seen = new Map<string, string>();
  for (const r of Array.isArray(rows) ? rows : []) {
    const v = clean(r && r.make);
    if (!v) continue;
    const k = v.toLowerCase();
    if (!seen.has(k)) seen.set(k, v);
  }
  return [...seen.values()].sort((a, b) => a.localeCompare(b)).slice(0, cap).map((v) => ({ value: v, label: v }));
}

/** Year options for the picker: from real year_from/year_to/year values. */
export function vehicleYears(rows: { year?: unknown; yearFrom?: unknown; yearTo?: unknown }[] | null | undefined, cap = 60): number[] {
  const out = new Set<number>();
  for (const r of Array.isArray(rows) ? rows : []) {
    const from = yearNum(r && r.yearFrom);
    const to = yearNum(r && r.yearTo);
    const y = yearNum(r && r.year);
    if (from !== null && to !== null) {
      for (let v = from; v <= to && v - from < 40; v++) out.add(v);
    }
    if (y !== null) out.add(y);
    if (from !== null) out.add(from);
    if (to !== null) out.add(to);
  }
  return [...out].sort((a, b) => a - b).slice(0, cap);
}

/** "Fits 2018 Swift" confirmation line for the picker result. */
export function fitVerdictTone(v: FitVerdict): 'good' | 'bad' | 'warn' {
  return v === 'fits' ? 'good' : v === 'does_not_fit' ? 'bad' : 'warn';
}
