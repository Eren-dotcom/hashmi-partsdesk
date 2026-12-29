// ── Fitment evidence: provenance + confidence (v1.2.1+) ─────────────────────
// Maruti (and every other source) fitment arrives in three very different
// qualities. This module is the single place that names them, ranks them and
// turns them into honest UI labels — nothing here invents fitment.
//
//   confirmed  ← real compat rows (vehicles/compat join): the only evidence
//                that may set modelMatch / "Perfect fit".
//   text       ← free-text fitment ("Swift 2011-2023") parsed for matching.
//   title      ← model/make guessed from a part TITLE (search hint only).
//   none       ← nothing recorded: displayed as "Fitment not recorded".
//
// Weights are also the ranking bonuses used by src/semantic.ts, so the order
// can never drift from what the labels claim.

import {
  TITLE_HINT_LABEL, FITMENT_NOT_RECORDED, titleFitmentHints, canonicalBrand,
} from './catalogueTaxonomy';
import type { CataloguePart, YearRange } from './semantic';

export type FitmentLevel = 'confirmed' | 'text' | 'title' | 'none';

/** Ranking bonuses (single source of truth — semantic.ts imports these). */
export const FITMENT_WEIGHT: Record<FitmentLevel, number> = {
  confirmed: 300,
  text: 200,
  title: 60,
  none: 0,
};

/** Make-only fitment bonus (weaker than any model-level evidence). */
export const MAKE_ONLY_WEIGHT = 150;

export interface FitmentEvidence {
  level: FitmentLevel;
  /** Which evidence sources produced this level (for audit/reporting). */
  sources: Array<'compat' | 'fitment_text' | 'title'>;
  models: string[];
  makes: string[];
  years: YearRange[];
  /** True only for confirmed compat evidence. */
  confirmed: boolean;
  /** Honest one-line label for the UI. */
  label: string;
}

export interface FitmentPartLike {
  fitModels?: string[];
  fitMakes?: string[];
  fitmentText?: string;
  name?: string;
  description?: string;
  compat?: Array<{ make?: string; model?: string; year?: string; yearFrom?: string | number | null; yearTo?: string | number | null }>;
}

function yearRangeOf(f: string | number | null | undefined, t: string | number | null | undefined): YearRange {
  const n = (v: string | number | null | undefined): number | undefined => {
    if (v === null || v === undefined || v === '') return undefined;
    const x = Math.floor(Number(v));
    return Number.isFinite(x) && x > 1950 ? x : undefined;
  };
  return { yearFrom: n(f), yearTo: n(t) };
}

/** Free-text fitment parsed into the same shape as compat rows. */
export function parseFitmentText(text: string): { models: string[]; makes: string[]; years: YearRange[] } {
  const t = (text || '').trim();
  if (!t) return { models: [], makes: [], years: [] };
  const hints = titleFitmentHints(t);
  const years: YearRange[] = [];
  const range = t.match(/(19|20)\d{2}\s*[-–to]+\s*(19|20)\d{2}/i);
  if (range) {
    const [a, b] = range[0].split(/[-–]|to/i).map((x) => parseInt(x.trim(), 10));
    if (a && b) years.push({ yearFrom: Math.min(a, b), yearTo: Math.max(a, b) });
  } else {
    const single = t.match(/\b(19|20)\d{2}\b/);
    if (single) {
      const y = parseInt(single[0], 10);
      years.push({ yearFrom: y, yearTo: y });
    }
  }
  return { models: hints.models, makes: hints.makes, years };
}

/**
 * Merge every fitment signal a part carries into one honest evidence record.
 * Compat rows win outright; text adds models/years but never upgrades the
 * level above `text`; title hints are only reported when nothing else exists.
 */
export function fitmentEvidence(part: FitmentPartLike): FitmentEvidence {
  const compat = part.compat || [];
  const compatModels = (part.fitModels || []).filter(Boolean);
  const compatMakes = (part.fitMakes || []).filter(Boolean);
  const compatYears: YearRange[] = compat
    .map((c) => yearRangeOf(c.yearFrom, c.yearTo))
    .filter((r) => r.yearFrom !== undefined || r.yearTo !== undefined);

  if (compatModels.length || compatMakes.length || compat.length) {
    const models = Array.from(new Set([...compatModels, ...compat.map((c) => c.model || '')].filter(Boolean)));
    const makes = Array.from(new Set([...compatMakes, ...compat.map((c) => c.make || '')].filter(Boolean)));
    return {
      level: 'confirmed',
      sources: ['compat'],
      models,
      makes,
      years: compatYears,
      confirmed: true,
      label: models.length
        ? `Fits ${models.slice(0, 3).join(' · ')} (confirmed)`
        : makes.length ? `Fits ${makes.slice(0, 2).join(' · ')} (confirmed)` : 'Fits (confirmed)',
    };
  }

  const text = parseFitmentText(part.fitmentText || '');
  if (text.models.length || text.makes.length || text.years.length) {
    return {
      level: 'text',
      sources: ['fitment_text'],
      models: text.models,
      makes: text.makes,
      years: text.years,
      confirmed: false,
      label: text.models.length
        ? `Fits ${text.models.slice(0, 3).join(' · ')} (from fitment text)`
        : 'Fitment from text (unconfirmed)',
    };
  }

  const hints = titleFitmentHints(`${part.name || ''} ${part.description || ''}`);
  if (hints.models.length || hints.makes.length) {
    return {
      level: 'title',
      sources: ['title'],
      models: hints.models,
      makes: hints.makes,
      years: [],
      confirmed: false,
      label: TITLE_HINT_LABEL,
    };
  }

  return { level: 'none', sources: [], models: [], makes: [], years: [], confirmed: false, label: FITMENT_NOT_RECORDED };
}

/** Compact provenance tag for lists/SQL-free reporting: compat > text > title. */
export function fitmentProvenanceLabel(level: FitmentLevel): string {
  switch (level) {
    case 'confirmed': return 'Confirmed fitment (compat table)';
    case 'text': return 'Unconfirmed — parsed from fitment text';
    case 'title': return 'Unconfirmed — model parsed from title';
    default: return FITMENT_NOT_RECORDED;
  }
}

// ── Maruti staged coverage (offline enrichment) ─────────────────────────────

export interface MarutiStagedRow {
  id?: string;
  name?: string;
  brand?: string;
  category?: string;
  type?: string;
  oem?: string;
  partNumber?: string;
  fitMake?: string;
  fitModels?: string;
  yearFrom?: number | string | null;
  yearTo?: number | string | null;
  fuel?: string;
}

export interface ModelCoverage {
  model: string;
  parts: number;
  yearFrom: number | null;
  yearTo: number | null;
  fuels: string[];
  /** Staged imports are the shop's own scrape: never presented as confirmed. */
  provenance: 'staged-import';
  confidence: 'unconfirmed';
}

export interface MarutiCoverageReport {
  make: string;
  rows: number;
  /** Rows carrying ANY fitment (make-level counts — every MSGP row is Maruti). */
  rowsWithFitment: number;
  rowsWithoutFitment: number;
  /** Rows that name a MODEL — the only model-level evidence that exists. */
  rowsWithModel: number;
  /** Fraction (0..1) of rows with any fitment, 3 decimals. */
  fitmentCoverage: number;
  /** Fraction (0..1) of rows with MODEL-level fitment, 3 decimals. */
  modelFitmentCoverage: number;
  models: ModelCoverage[];
  generatedFrom: 'data/maruti-staged-import.json';
}

/**
 * Deterministic, idempotent coverage roll-up of the staged Maruti import.
 * Used by tools/enrich-maruti-fitment.cjs (writes the JSON) and by tests.
 * Rows without fitment are COUNTED, never guessed.
 */
export function buildMarutiCoverage(rows: MarutiStagedRow[], make = 'Maruti Suzuki'): MarutiCoverageReport {
  const models = new Map<string, ModelCoverage>();
  let withFitment = 0;
  let withModel = 0;
  for (const r of rows) {
    const fitMake = canonicalBrand(r.fitMake || '');
    const modelText = (r.fitModels || '').split(/[,;/]/).map((m) => m.trim()).filter(Boolean);
    const hasFitment = !!(fitMake || modelText.length || r.yearFrom || r.yearTo);
    if (hasFitment) withFitment++;
    if (modelText.length) withModel++;
    for (const rawModel of modelText) {
      const key = rawModel.toLowerCase();
      const cur = models.get(key);
      const yf = Number(r.yearFrom) || 0;
      const yt = Number(r.yearTo) || 0;
      if (!cur) {
        models.set(key, {
          model: rawModel,
          parts: 1,
          yearFrom: yf > 1950 ? yf : null,
          yearTo: yt > 1950 ? yt : null,
          fuels: r.fuel ? [r.fuel] : [],
          provenance: 'staged-import',
          confidence: 'unconfirmed',
        });
      } else {
        cur.parts += 1;
        if (yf > 1950) cur.yearFrom = cur.yearFrom === null ? yf : Math.min(cur.yearFrom, yf);
        if (yt > 1950) cur.yearTo = cur.yearTo === null ? yt : Math.max(cur.yearTo, yt);
        if (r.fuel && !cur.fuels.includes(r.fuel)) cur.fuels.push(r.fuel);
      }
    }
  }
  const list = [...models.values()].sort((a, b) => b.parts - a.parts || a.model.localeCompare(b.model));
  const total = rows.length;
  return {
    make,
    rows: total,
    rowsWithFitment: withFitment,
    rowsWithoutFitment: total - withFitment,
    rowsWithModel: withModel,
    models: list,
    fitmentCoverage: total ? Math.round((withFitment / total) * 1000) / 1000 : 0,
    modelFitmentCoverage: total ? Math.round((withModel / total) * 1000) / 1000 : 0,
    generatedFrom: 'data/maruti-staged-import.json',
  };
}

// ── Maruti model canon (enrichment) ─────────────────────────────────────────
// The staged import carries model strings only on seed rows; MSGP rows carry
// make only. These canon entries let a make-only row still be MODEL-matched
// when the part NAME mentions the model ("Swift front brake pad"), and they
// keep "wagonr"/"Wagon R"/"वैगन आर" on one key.

export const MARUTI_MODEL_CANON: Record<string, string[]> = {
  'Alto': ['alto', 'alto 800', 'alto k10', 'अल्टो'],
  'S-Presso': ['s-presso', 's presso', 'spresso'],
  'Wagon R': ['wagon r', 'wagonr', 'वैगन आर', 'वैगनआर'],
  'Celerio': ['celerio'],
  'Ignis': ['ignis'],
  'Swift': ['swift', 'स्विफ्ट'],
  'Dzire': ['dzire', 'swift dzire', 'dizire'],
  'Baleno': ['baleno', 'बलेनो'],
  'Glanza': ['glanza'],
  'Brezza': ['brezza', 'vitara brezza'],
  'Fronx': ['fronx'],
  'Ertiga': ['ertiga'],
  'XL6': ['xl6', 'xl 6'],
  'Ciaz': ['ciaz'],
  'Grand Vitara': ['grand vitara'],
  'Jimny': ['jimny'],
  'Gypsy': ['gypsy'],
  'Omni': ['omni'],
  'Eeco': ['eeco'],
  'Versa': ['versa'],
  'Kizashi': ['kizashi'],
  'SX4': ['sx4', 'sx 4'],
  'S-Cross': ['s-cross', 's cross', 'scross'],
  'Ritz': ['ritz'],
  'A-Star': ['a-star', 'a star', 'astar'],
  'Estilo': ['estilo'],
  'Zen': ['zen', 'zen estilo'],
  'Super Carry': ['super carry', 'supercarry'],
  'Invicto': ['invicto'],
  'eVitara': ['evitara', 'e vitara'],
};

const MARUTI_MODEL_LOOKUP: Array<[string, string]> = (() => {
  const out: Array<[string, string]> = [];
  for (const [model, aliases] of Object.entries(MARUTI_MODEL_CANON)) {
    for (const a of aliases) out.push([a.toLowerCase(), model]);
  }
  // Longest alias first so "grand vitara" beats "vitara"/"swift dzire" beats "swift".
  return out.sort((a, b) => b[0].length - a[0].length);
})();

export function marutiModelCanonical(raw: string): string {
  const t = (raw || '').toLowerCase().replace(/\s+/g, ' ').trim();
  if (!t) return '';
  for (const [alias, model] of MARUTI_MODEL_LOOKUP) {
    if (t === alias) return model;
  }
  for (const [alias, model] of MARUTI_MODEL_LOOKUP) {
    if (new RegExp(`(^|[^a-z0-9])${alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^a-z0-9])`).test(t)) return model;
  }
  return '';
}

/** Parse a vehicle out of a free-text part title. TITLE-CONFIDENCE ONLY. */
export function parseVehicleFromTitle(title: string): {
  make: string;
  model: string;
  yearFrom?: number;
  yearTo?: number;
  confidence: 'title';
  label: string;
} {
  const text = (title || '').toLowerCase();
  const hints = titleFitmentHints(text);
  const model = hints.models.find((m) => !!m) ? marutiModelCanonical(hints.models[0]) || hints.models[0] : marutiModelCanonical(text);
  const make = hints.makes[0] || (model && MARUTI_MODEL_LOOKUP.some(([a, m]) => m === model && text.includes(a)) ? 'Maruti Suzuki' : '');
  const years = parseFitmentText(title).years;
  const yr = years[0] || null;
  const yf = yr?.yearFrom;
  const yt = yr?.yearTo;
  return {
    make,
    model: model || '',
    yearFrom: yf,
    yearTo: yt,
    confidence: 'title',
    label: [make, model, yf ? (yt && yt !== yf ? `${yf}-${yt}` : String(yf)) : ''].filter(Boolean).join(' ') || TITLE_HINT_LABEL,
  };
}

// ── Staged import: array-of-arrays → typed rows (idempotent) ────────────────
// data/maruti-staged-import.json stores `columns` + tuple `rows` to keep the
// file small. Mapping is pure and accepts either shape, so re-running the
// enrichment over an already-mapped file is a no-op.

export interface StagedImportFile {
  columns?: string[];
  rows?: unknown[];
  generatedAt?: string;
  counts?: Record<string, number>;
}

export function stagedRowsFromJson(json: StagedImportFile | unknown[]): MarutiStagedRow[] {
  const cols = (!Array.isArray(json) && json && json.columns) || [];
  const raw = Array.isArray(json) ? json : ((json && json.rows) || []) as unknown[];
  const out: MarutiStagedRow[] = [];
  for (const r of raw) {
    if (Array.isArray(r)) {
      const o: Record<string, unknown> = {};
      cols.forEach((c, i) => { o[c] = r[i]; });
      out.push(o as MarutiStagedRow);
    } else if (r && typeof r === 'object') {
      out.push(r as MarutiStagedRow);
    }
  }
  return out;
}

/** number of staged rows that name a MODEL (vs only a make). */
export function stagedModelCoverage(rows: MarutiStagedRow[]): { withMake: number; withModel: number; withYear: number; models: string[] } {
  const models = new Set<string>();
  let withMake = 0;
  let withModel = 0;
  let withYear = 0;
  for (const r of rows) {
    if (canonicalBrand(r.fitMake || '')) withMake++;
    const parts = String(r.fitModels || '').split(/[,;/]/).map((m) => m.trim()).filter(Boolean);
    if (parts.length) { withModel++; parts.forEach((m) => models.add(marutiModelCanonical(m) || m)); }
    if (Number(r.yearFrom) > 1950 || Number(r.yearTo) > 1950) withYear++;
  }
  return { withMake, withModel, withYear, models: [...models].sort() };
}
