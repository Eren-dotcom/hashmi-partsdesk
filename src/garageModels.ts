// ── v1.2.7 garage for EVERY car, not just the demo one ──────────────────────
// The v1.2.6 garage was effectively one car (Swift Dzire) because the UI only
// ever built its list from a single saved row. The catalogue knows 337 vehicles
// and many more model names parsed out of part fitment text; a shop that also
// keeps a Swift, a Dzire Type 2 and an EcoSport must be able to save all three
// and switch between them in one tap.
//
// This module is the pure logic: the saved list, honest labels (unknown stays
// unknown), generation/type labels ONLY when the catalogue really carries them,
// category-count rows for the selected car, and the “may fit / check” split.
//
// Nothing here invents a generation, engine, variant or year.

export interface GarageVehicle {
  /** Stable key: make|model|year|fuel, lower-cased. */
  key: string;
  make: string;
  model: string;
  /** Generation/type label exactly as the catalogue states it (“Type 2”). */
  generation?: string;
  yearFrom?: number;
  yearTo?: number;
  year?: number;
  fuel?: string;
}

/** A garage holds a handful of cars; more than this is a data-entry mistake. */
export const GARAGE_MAX_VEHICLES = 12;

const norm = (v: unknown): string => String(v ?? '').replace(/\s+/g, ' ').trim();

/** Key used for de-duplication and the persisted selection. */
export function vehicleKey(v: Partial<GarageVehicle> | null | undefined): string {
  if (!v) return '';
  const make = norm(v.make).toLowerCase();
  const model = norm(v.model).toLowerCase();
  const year = Number(v.year) > 0 ? String(Math.floor(Number(v.year))) : '';
  const fuel = norm(v.fuel).toLowerCase();
  const gen = norm(v.generation).toLowerCase();
  return [make, model, gen, year, fuel].filter(Boolean).join('|');
}

/** “Maruti Swift Dzire (Type 2) · 2015 · Petrol” — only from real fields. */
export function garageLabel(v: Partial<GarageVehicle> | null | undefined): string {
  if (!v) return 'No car selected';
  const name = [norm(v.make), norm(v.model)].filter(Boolean).join(' ');
  if (!name) return norm(v.generation) || 'No car selected';
  const gen = norm(v.generation);
  const head = gen && !name.toLowerCase().includes(gen.toLowerCase()) ? `${name} (${gen})` : name;
  const bits = [head];
  if (Number(v.year) > 0) bits.push(String(Math.floor(Number(v.year))));
  else if (Number(v.yearFrom) > 0 || Number(v.yearTo) > 0) {
    const from = Number(v.yearFrom) > 0 ? String(Math.floor(Number(v.yearFrom))) : '';
    const to = Number(v.yearTo) > 0 ? String(Math.floor(Number(v.yearTo))) : '';
    bits.push(from && to ? (from === to ? from : `${from}–${to}`) : (from || to));
  }
  if (norm(v.fuel)) bits.push(norm(v.fuel));
  return bits.join(' · ');
}

/** Secondary line: honest about what the catalogue does not know. */
export function garageSubtitle(v: Partial<GarageVehicle> | null | undefined): string {
  if (!v) return 'Tap to choose the car you are working on';
  const missing: string[] = [];
  const hasYear = Number(v.year) > 0 || Number(v.yearFrom) > 0 || Number(v.yearTo) > 0;
  if (!hasYear) missing.push('year');
  if (!norm(v.fuel)) missing.push('fuel');
  if (!norm(v.generation)) missing.push('generation/type');
  if (!missing.length) return 'Saved on this phone';
  return `Catalogue does not state: ${missing.join(', ')} — that stays unknown rather than guessed`;
}

export interface GarageAddInput {
  make?: string;
  model?: string;
  generation?: string;
  year?: number | string;
  yearFrom?: number | string;
  yearTo?: number | string;
  fuel?: string;
}

/**
 * Add (or update) a car. Returns a NEW list — pure, so React state stays simple.
 * Rejects rows with no make or no model: a garage entry without a car is noise.
 */
export function addGarageVehicle(
  list: GarageVehicle[] | null | undefined,
  input: GarageAddInput,
  max = GARAGE_MAX_VEHICLES,
): { list: GarageVehicle[]; added: boolean; error: string } {
  const current = Array.isArray(list) ? list.filter(Boolean).slice() : [];
  const toNum = (v: unknown): number | undefined => {
    const n = Number(v);
    return Number.isFinite(n) && n >= 1950 && n <= 2035 ? Math.floor(n) : undefined;
  };
  const make = norm(input && input.make);
  const model = norm(input && input.model);
  if (!make) return { list: current, added: false, error: 'Pick the car’s make first.' };
  if (!model) return { list: current, added: false, error: 'Pick the model first.' };
  const v: GarageVehicle = {
    key: '',
    make,
    model,
    generation: norm(input && input.generation) || undefined,
    year: toNum(input && input.year),
    yearFrom: toNum(input && input.yearFrom),
    yearTo: toNum(input && input.yearTo),
    fuel: norm(input && input.fuel) || undefined,
  };
  v.key = vehicleKey(v);
  const existing = current.findIndex((x) => x.key === v.key);
  if (existing >= 0) {
    const next = current.slice();
    next[existing] = v;
    return { list: next, added: false, error: '' };
  }
  if (current.length >= Math.max(1, max)) {
    return { list: current, added: false, error: `A garage holds up to ${max} cars — remove one first.` };
  }
  return { list: [v, ...current], added: true, error: '' };
}

export function removeGarageVehicle(list: GarageVehicle[] | null | undefined, key: string): GarageVehicle[] {
  const k = norm(key);
  return (Array.isArray(list) ? list : []).filter((v) => v && v.key !== k);
}

/** Resolve the selected key, falling back to the first saved car. */
export function selectedVehicle(list: GarageVehicle[] | null | undefined, key: string): GarageVehicle | null {
  const arr = Array.isArray(list) ? list.filter(Boolean) : [];
  if (!arr.length) return null;
  const k = norm(key);
  return arr.find((v) => v.key === k) || arr[0];
}

/**
 * Generation/type options for a model — ONLY the ones the catalogue states.
 * A model that never carries a type label returns [] and the UI says so, rather
 * than offering “Type 1/Type 2/Type 3” as a guess.
 */
export function generationOptions(
  model: string,
  catalogueModels: string[] | null | undefined,
): string[] {
  const m = norm(model).toLowerCase();
  if (!m) return [];
  const out = new Set<string>();
  const re = /\(?\b(type\s*[1-9]|gen\s*[1-9]|generation\s*[1-9]|[1-9](?:st|nd|rd|th)\s*gen)\b\)?/i;
  for (const raw of Array.isArray(catalogueModels) ? catalogueModels : []) {
    const label = norm(raw);
    if (!label) continue;
    const low = label.toLowerCase();
    if (!low.includes(m)) continue;
    const match = low.match(re);
    if (!match) continue;
    // Keep the catalogue's own spelling of the type token.
    const idx = low.indexOf(match[1]);
    out.add(label.slice(idx, idx + match[1].length).replace(/\b\w/g, (c) => c.toUpperCase()));
  }
  return [...out].slice(0, 6);
}

// ── category counts for the selected car ────────────────────────────────────
export interface CategoryCount {
  category: string;
  count: number;
  label: string;
}

/**
 * Rows for the “all parts for this car, category-wise” grid. Counts are the real
 * catalogue counts for that vehicle selection (bounded query, cached upstream);
 * a category with 0 parts is dropped rather than shown as 0.
 */
export function categoryCountRows(
  options: { value: string; count: number }[] | null | undefined,
  cap = 24,
): CategoryCount[] {
  const rows = (Array.isArray(options) ? options : [])
    .filter((o) => o && norm(o.value) && Number(o.count) > 0)
    .map((o) => ({ category: norm(o.value), count: Math.floor(Number(o.count)), label: `${norm(o.value)} · ${Math.floor(Number(o.count))}` }));
  rows.sort((a, b) => (b.count - a.count) || a.category.localeCompare(b.category));
  return rows.slice(0, Math.max(1, cap));
}

/** Header line for the car’s parts screen — states the real total. */
export function garagePartsHeading(v: Partial<GarageVehicle> | null, totalParts: number): string {
  const n = Math.max(0, Math.floor(Number(totalParts) || 0));
  if (!v) return 'Pick a car to see its parts';
  return `${garageLabel(v)} — ${n} part${n === 1 ? '' : 's'} in the catalogue`;
}

/** Label for the honest “not verified for this car” bucket. */
export const MAY_FIT_LABEL = 'May fit — check before selling';
export const MAY_FIT_HELP =
  'These parts only mention this car in their title or fitment text, so they are NOT verified fits. Check the OEM number before you sell one.';

export interface FitBucket<T> {
  fits: T[];
  mayFit: T[];
  missing: T[];
}

/**
 * Split a part list into verified / may-fit / nothing-known for a car, using a
 * caller-supplied confidence string ('verified' | 'parsed' | 'title' | '').
 * Unknown parts are NEVER mixed into the verified list and never hidden — they
 * get their own “may fit / check” section.
 */
export function splitByFit<T>(
  rows: T[] | null | undefined,
  confidenceOf: (row: T) => string,
): FitBucket<T> {
  const key = (s: string) => String(s || '').toLowerCase();
  const fits: T[] = [];
  const mayFit: T[] = [];
  const missing: T[] = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    if (row == null) continue;
    const c = key(confidenceOf(row));
    if (c === 'verified' || c === 'parsed') fits.push(row);
    else if (c === 'title') mayFit.push(row);
    else missing.push(row);
  }
  return { fits, mayFit, missing };
}
