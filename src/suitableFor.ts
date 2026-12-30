// ── Automatic "Suitable for / Compatible cars" (PURE — no React, no DB) ──────
// v1.3.0 (owner fix): the part detail screen must never ask the shop to pick a
// Make/Model to find out whether a part fits. Compatibility is derived from the
// catalogue itself, in this priority order:
//
//   1. compatibility rows in the DB for THIS part      → "Confirmed"
//   2. parsed fitment text on the part                 → "Likely — from title/fitment text"
//   3. make/model/year mentions in title/description   → "Likely — from title/fitment text"
//   4. other parts sharing the same OEM/part number
//      that DO have fitment (cross-reference)          → "Likely — via same OEM cross-reference"
//
// Results are grouped Make → Model → Year range, deduped, year ranges merged,
// and every group carries the confidence of its best source. Inferred rows are
// NEVER presented as confirmed. When nothing at all exists the caller shows the
// honest empty line and offers similar parts with known fitment.

import type { CataloguePart, CompatRow } from './semantic';
import { buildCompatibilityEvidence, type KnownVehicles } from './catalogueEvidence';

export type SuitableConfidence = 'confirmed' | 'text' | 'crossRef' | 'none';

/** Exact user-facing labels (asserted by tests — do not reword casually). */
export const SUITABLE_LABEL: Record<SuitableConfidence, string> = {
  confirmed: 'Confirmed',
  text: 'Likely — from title/fitment text',
  crossRef: 'Likely — via same OEM cross-reference',
  none: 'Not recorded',
};

export const NOT_RECORDED_TEXT = 'Compatibility not recorded for this part yet';
export const SIMILAR_HAS_FITMENT_TEXT = 'Similar parts with known fitment — similar, not the same part';

/** Source tags, in priority order (lower number wins). */
export type SuitableSource = 'compat' | 'fitmentText' | 'title' | 'crossRef';

export const SOURCE_CONFIDENCE: Record<SuitableSource, SuitableConfidence> = {
  compat: 'confirmed',
  fitmentText: 'text',
  title: 'text',
  crossRef: 'crossRef',
};

const RANK: Record<SuitableConfidence, number> = { confirmed: 0, text: 1, crossRef: 2, none: 3 };

export interface SuitableEntry {
  make: string;
  model: string;
  yearFrom: number | null;
  yearTo: number | null;
  confidence: SuitableConfidence;
  source: SuitableSource;
}

export interface SuitableModel {
  model: string;
  /** Merged, human-readable year label: "2011–2015" · "2011–2015, 2018" · "". */
  years: string;
  confidence: SuitableConfidence;
  /** Raw spans kept for tests/debug (never rendered). */
  spans: Array<{ from: number; to: number }>;
}

export interface SuitableMake {
  make: string;
  confidence: SuitableConfidence;
  models: SuitableModel[];
  /** Distinct source labels that contributed to this make, best first. */
  sources: SuitableSource[];
}

export interface SuitableFor {
  /** Best confidence anywhere in the result. */
  confidence: SuitableConfidence;
  /** True when there is nothing to show — the caller prints NOT_RECORDED_TEXT. */
  empty: boolean;
  makes: SuitableMake[];
  /** Distinct make·model pairs after dedupe. */
  total: number;
  /** Models held back by the per-make cap. */
  hiddenModels: number;
  /** Where the answer came from, best first — never empty when not empty. */
  sources: SuitableSource[];
}

const EMPTY: SuitableFor = {
  confidence: 'none', empty: true, makes: [], total: 0, hiddenModels: 0, sources: [],
};

const cleanText = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** Case/punctuation-insensitive key for a make or model word. */
export function suitableKey(v: unknown): string {
  return String(v ?? '').toLowerCase().replace(/[^a-z0-9\u0900-\u097f]+/g, ' ').trim();
}

/**
 * Makes the catalogue text actually uses, longest first. Only used to ATTRIBUTE
 * a model that the text already named — it never invents a vehicle: if the text
 * does not contain the make, the make stays blank ("Make not recorded").
 */
const KNOWN_MAKE_WORDS = [
  'Maruti Suzuki', 'Ashok Leyland', 'Mercedes-Benz', 'Volkswagen', 'Mahindra', 'Chevrolet',
  'Hyundai', 'Renault', 'Nissan', 'Toyota', 'Honda', 'Tata', 'Ford', 'Skoda', 'Kia',
  'Datsun', 'Fiat', 'Jeep', 'BMW', 'Audi', 'Bentley', 'MG', 'Isuzu', 'Force',
];

/**
 * Attribute a make to a model mention using the part's own text.
 * Returns '' unless exactly ONE make is named in that text — a guess between two
 * makes is worse than saying "Make not recorded".
 */
export function attributeMakeFromText(text: string): string {
  const hay = ` ${String(text || '').toLowerCase()} `;
  const hits: string[] = [];
  for (const mk of KNOWN_MAKE_WORDS) {
    // Match the full make, or its first distinctive word ("Maruti" for Maruti Suzuki).
    const tokens = [mk.toLowerCase(), mk.toLowerCase().split(/[\s-]+/)[0]];
    if (tokens.some((t) => t.length >= 3 && hay.includes(` ${t} `))) {
      // Avoid double-counting "Maruti Suzuki" + "Suzuki".
      if (!hits.some((h) => h === mk)) hits.push(mk);
    }
  }
  const distinct = [...new Set(hits.map((h) => h.split(/[\s-]+/)[0]))];
  return distinct.length === 1 ? hits[0] : '';
}

const toYear = (v: unknown): number | null => {
  const m = String(v ?? '').match(/(19|20)\d{2}/);
  if (!m) return null;
  const n = parseInt(m[0], 10);
  return n >= 1950 && n <= 2035 ? n : null;
};

/** Year bounds from a compat row, honouring split columns and year text. */
function rowYears(r: CompatRow): { from: number | null; to: number | null } {
  const from = toYear(r.yearFrom) ?? toYear(r.year);
  const to = toYear(r.yearTo) ?? toYear(r.year);
  if (from === null && to === null) return { from: null, to: null };
  const a = from ?? to!;
  const b = to ?? from!;
  return a <= b ? { from: a, to: b } : { from: b, to: a };
}

/**
 * Merge year spans into a compact label.
 *   [2011-2015, 2014-2020] → "2011–2020"      (overlapping)
 *   [2011-2012, 2013-2015] → "2011–2015"      (adjacent)
 *   [2011-2012, 2018-2020] → "2011–2012, 2018–2020"
 *   []                     → ""               (years not stated)
 */
export function mergeYearSpans(spans: Array<{ from: number; to: number }>): { label: string; spans: Array<{ from: number; to: number }> } {
  const valid = (Array.isArray(spans) ? spans : [])
    .filter((s) => s && Number.isFinite(s.from) && Number.isFinite(s.to) && s.from <= s.to)
    .map((s) => ({ from: Math.trunc(s.from), to: Math.trunc(s.to) }))
    .sort((a, b) => a.from - b.from || a.to - b.to);
  if (!valid.length) return { label: '', spans: [] };
  const merged: Array<{ from: number; to: number }> = [];
  for (const s of valid) {
    const last = merged[merged.length - 1];
    if (last && s.from <= last.to + 1) last.to = Math.max(last.to, s.to);
    else merged.push({ ...s });
  }
  const label = merged.map((s) => (s.from === s.to ? String(s.from) : `${s.from}–${s.to}`)).join(', ');
  return { label, spans: merged };
}

/** Collect every real fitment claim about a part, tagged by source. */
export function collectSuitableEntries(input: {
  part: Partial<CataloguePart> | null | undefined;
  compatRows?: CompatRow[] | null;
  crossRefRows?: CompatRow[] | null;
  known?: KnownVehicles | null;
}): SuitableEntry[] {
  const part = input.part || {};
  const out: SuitableEntry[] = [];

  // 1 · Confirmed rows straight from the compatibility table.
  const rows = Array.isArray(input.compatRows) ? input.compatRows : (Array.isArray(part.compat) ? part.compat : []);
  for (const r of rows) {
    if (!r) continue;
    const make = cleanText(r.make);
    const model = cleanText(r.model);
    if (!make && !model) continue;
    const y = rowYears(r);
    out.push({ make, model, yearFrom: y.from, yearTo: y.to, confidence: 'confirmed', source: 'compat' });
  }

  // 2 + 3 · Parsed fitment text, then title/description mentions. The shared
  //         evidence builder already applies the "known vehicles" dictionary and
  //         only reports makes/models it actually saw in the text.
  const evidence = buildCompatibilityEvidence({ ...part, compat: [] }, input.known || null);
  const partText = [part.name, part.fitmentText, part.description].filter(Boolean).join(' ');
  const textMake = attributeMakeFromText(partText);
  for (const e of evidence) {
    const source: SuitableSource = e.confidence === 'verified' ? 'compat' : e.confidence === 'parsed' ? 'fitmentText' : 'title';
    if (source === 'compat') continue; // rows already added above
    // Attribute the make from the part's own text when the shared parser could
    // not (no vehicles dictionary loaded). Still never invented: the make has to
    // be written in the text, and only when exactly one make is named.
    const make = cleanText(e.make) || textMake;
    const model = cleanText(e.model);
    if (!make && !model) continue;
    out.push({
      make, model,
      yearFrom: e.yearFrom ?? null, yearTo: e.yearTo ?? null,
      confidence: SOURCE_CONFIDENCE[source], source,
    });
  }

  // 4 · Fitment inherited from other parts that share this part's OEM/part
  //     number. Always labelled as cross-reference, never as confirmed.
  for (const r of Array.isArray(input.crossRefRows) ? input.crossRefRows : []) {
    if (!r) continue;
    const make = cleanText(r.make);
    const model = cleanText(r.model);
    if (!make && !model) continue;
    const y = rowYears(r);
    out.push({ make, model, yearFrom: y.from, yearTo: y.to, confidence: 'crossRef', source: 'crossRef' });
  }

  return out;
}

/**
 * Build the grouped, deduped "Suitable for" view.
 * `maxMakes`/`maxModels` cap the render (the counts of what was held back are
 * returned so the UI can say "and N more" honestly).
 */
export function buildSuitableFor(input: {
  part: Partial<CataloguePart> | null | undefined;
  compatRows?: CompatRow[] | null;
  crossRefRows?: CompatRow[] | null;
  known?: KnownVehicles | null;
  maxMakes?: number;
  maxModels?: number;
}): SuitableFor {
  const maxMakes = Math.max(1, Math.min(24, Math.floor(input.maxMakes ?? 8)));
  const maxModels = Math.max(1, Math.min(24, Math.floor(input.maxModels ?? 6)));
  const entries = collectSuitableEntries(input);
  if (!entries.length) return { ...EMPTY };

  // Group: make → model → merged year spans. A (make, model) pair keeps the
  // BEST source that mentioned it (confirmed > text > cross-ref) and merges all
  // of its year spans, so 2011-2015 + 2014-2020 renders as 2011–2020.
  interface ModelAcc { display: string; spans: Array<{ from: number; to: number }>; confidence: SuitableConfidence; sources: Set<SuitableSource> }
  interface Acc { make: string; models: Map<string, ModelAcc>; sources: Set<SuitableSource>; confidence: SuitableConfidence }
  const makes = new Map<string, Acc>();
  let total = 0;
  const seenPairs = new Set<string>();
  const overallSources = new Set<SuitableSource>();

  for (const e of entries) {
    const makeKey = suitableKey(e.make) || 'unspecified';
    const modelKey = suitableKey(e.model) || 'unspecified';
    const pairKey = `${makeKey}|${modelKey}`;
    const acc: Acc = makes.get(makeKey) || { make: e.make, models: new Map<string, ModelAcc>(), sources: new Set<SuitableSource>(), confidence: 'none' };
    const m: ModelAcc = acc.models.get(modelKey) || { display: e.model, spans: [], confidence: 'none', sources: new Set<SuitableSource>() };
    if (e.yearFrom !== null && e.yearTo !== null) m.spans.push({ from: e.yearFrom, to: e.yearTo });
    if (RANK[e.confidence] < RANK[m.confidence]) m.confidence = e.confidence;
    m.sources.add(e.source);
    acc.models.set(modelKey, m);
    if (RANK[e.confidence] < RANK[acc.confidence]) acc.confidence = e.confidence;
    acc.sources.add(e.source);
    makes.set(makeKey, acc);
    overallSources.add(e.source);
    if (!seenPairs.has(pairKey)) { seenPairs.add(pairKey); total += 1; }
  }

  const sortByConfidenceThenCount = <T extends { confidence: SuitableConfidence }>(a: T, b: T) =>
    RANK[a.confidence] - RANK[b.confidence];

  const built: SuitableMake[] = [...makes.values()].map((acc) => {
    const models: SuitableModel[] = [...acc.models.values()].map((m) => {
      const merged = mergeYearSpans(m.spans);
      return { model: m.display, years: merged.label, confidence: m.confidence, spans: merged.spans };
    }).sort((a, b) => sortByConfidenceThenCount(a, b) || a.model.localeCompare(b.model));
    return {
      make: acc.make || 'Make not recorded',
      confidence: acc.confidence === 'none' ? 'crossRef' : acc.confidence,
      models,
      sources: [...acc.sources].sort((a, b) => SOURCE_ORDER.indexOf(a) - SOURCE_ORDER.indexOf(b)),
    };
  }).sort((a, b) => sortByConfidenceThenCount(a, b) || b.models.length - a.models.length || a.make.localeCompare(b.make));

  let hiddenModels = 0;
  for (const g of built) hiddenModels += Math.max(0, g.models.length - maxModels);
  const capped = built.slice(0, maxMakes).map((g) => ({ ...g, models: g.models.slice(0, maxModels) }));

  const sources = [...overallSources].sort((a, b) => SOURCE_ORDER.indexOf(a) - SOURCE_ORDER.indexOf(b));
  const confidence = sources.length ? SOURCE_CONFIDENCE[sources[0]] : 'none';
  return {
    confidence,
    empty: capped.length === 0,
    makes: capped,
    total: seenPairs.size,
    hiddenModels,
    sources,
  };
}

/** Stable source order for display/labels: confirmed → text → cross-ref. */
export const SOURCE_ORDER: SuitableSource[] = ['compat', 'fitmentText', 'title', 'crossRef'];

/** One-line, plain-English provenance line for the card header. */
export function suitableForSourceLine(sf: SuitableFor | null | undefined): string {
  if (!sf || sf.empty) return '';
  const bits: string[] = [];
  if (sf.sources.includes('compat')) bits.push('compatibility table');
  if (sf.sources.includes('fitmentText')) bits.push('fitment text');
  if (sf.sources.includes('title')) bits.push('part title');
  if (sf.sources.includes('crossRef')) bits.push('same OEM/part number');
  return bits.join(' · ');
}
