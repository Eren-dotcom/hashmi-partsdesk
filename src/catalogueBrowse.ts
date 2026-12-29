// ── Catalogue browse helpers (v1.2.1+ "all parts easily accessible") ───────—
// Pure, unit-tested helpers behind the Vehicle-first browse, quick chips and
// pagination. The DB side lives in catalogue.ts (getBrowseMakes etc.); this
// module holds only deterministic maths so it can be tested without SQLite.
//
// Design rules:
//   * Never hardcode catalogue totals — counts always come from live queries
//     (the app shows SELECT COUNT(*)). Nothing here knows "106,227".
//   * Cascade options are only the ones that actually exist for the current
//     selection; counts are the real distinct-part counts.
//   * Pagination is bounded (LIMIT/OFFSET, page size ≤ 30) and every page is
//     disjoint from the previous one while the filter set is unchanged.
//   * v1.2.5 (crash fix): the page size was 40 with a 100-row ceiling; a phone
//     scrolling a 106,227-row Search list died because nothing capped the rows
//     HELD in memory. The page is now 30 and the Search window is hard-capped
//     at 120 rows (see src/searchWindow.ts) — 30 is the single page contract
//     shared by browse, search and the vector reranker.

import { synonymCanonicalTerms } from './semantic';
import { SEARCH_PAGE_SIZE } from './searchWindow';

export const PAGE_SIZE_DEFAULT = SEARCH_PAGE_SIZE; // 30
export const PAGE_SIZE_MAX = SEARCH_PAGE_SIZE;     // 30 — nothing may request more

export interface BrowseOption {
  value: string;
  count: number;
}

/** Clamp limit/offset so a bad caller can never ask for 50k rows. */
export function clampPageBounds(limit: number, offset: number): { limit: number; offset: number } {
  const l = Math.floor(Number(limit));
  const o = Math.floor(Number(offset));
  return {
    limit: Math.min(PAGE_SIZE_MAX, Math.max(1, Number.isFinite(l) ? l : PAGE_SIZE_DEFAULT)),
    offset: Math.max(0, Number.isFinite(o) ? o : 0),
  };
}

/** Which UI affordances the current page supports (no dead buttons). */
export function pageNavState(total: number, shown: number): { canPrev: boolean; canNext: boolean; page: number; pages: number } {
  const totalN = Math.max(0, Math.floor(Number(total) || 0));
  const shownN = Math.max(0, Math.min(totalN, Math.floor(Number(shown) || 0)));
  const per = PAGE_SIZE_DEFAULT;
  const pages = Math.max(1, Math.ceil(totalN / per));
  const page = Math.min(pages, Math.floor(shownN > 0 ? (shownN - 1) / per : 0) + 1);
  return { canPrev: shownN > 0 && page > 1, canNext: shownN < totalN, page, pages };
}

/** Searchable/paginated option list (used by make/model lists). */
export function filterOptions(options: BrowseOption[], term: string): BrowseOption[] {
  const t = (term || '').trim().toLowerCase();
  if (!t) return options;
  return options.filter((o) => o.value.toLowerCase().includes(t));
}

export function pageOptions(options: BrowseOption[], page: number, per = 24): BrowseOption[] {
  const p = Math.max(0, Math.floor(Number(page) || 0));
  return options.slice(p * per, (p + 1) * per);
}

/** Drop zero-count options (never show a make with nothing behind it). */
export function pruneEmpty(options: BrowseOption[]): BrowseOption[] {
  return options.filter((o) => o.count > 0 && !!o.value);
}

/** Stable, useful order: most parts first, then alphabetically. */
export function sortOptions(options: BrowseOption[]): BrowseOption[] {
  return [...options].sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
}

/**
 * Expand vehicle year ranges into concrete years. Ranges with unknown bounds
 * (null/0) are skipped — the UI shows a "Year not listed" option instead, and
 * rows with unknown fitment stay reachable from the all-parts path.
 */
export function expandYearRanges(ranges: Array<{ from: number | null; to: number | null }>, minYear = 1980, maxYear = 2035): number[] {
  const seen = new Set<number>();
  for (const r of ranges) {
    const from = r.from == null ? null : Number(r.from);
    const to = r.to == null ? null : Number(r.to);
    if (!from || !to) continue;
    for (let y = Math.max(minYear, from); y <= Math.min(maxYear, to); y++) seen.add(y);
  }
  return [...seen].sort((a, b) => b - a);
}

// ── Quick chips ─────────────────────────────────────────────────────────────

/** Common part types shops ask for daily — canonical synonym-dictionary names,
 *  so a chip runs through exactly the same Search v2 pipeline (and the same
 *  part-type gate) as a typed query. */
export const QUICK_PART_TYPES: string[] = [
  'oil filter', 'brake pad', 'air filter', 'clutch plate', 'spark plug',
  'shock absorber', 'brake disc', 'wiper', 'battery', 'radiator',
  'headlight', 'alternator', 'fuel filter', 'cabin filter',
];

/** Symptom shortcuts (same intents as Search v2 — nothing new invented). */
export const QUICK_SYMPTOMS: string[] = ['engine garam ho raha hai', 'ac thandi nahi ho rahi'];

/** Search shortcuts shown under the box. */
export const QUICK_SEARCH_HINTS: string[] = ['exact OEM code', 'brek pad swift', 'Creta ka aage wala shocker'];

/** Chips respect the selected vehicle: text becomes "<type> <model>". */
export function chipQuery(term: string, vehicle: { make?: string; model?: string } = {}): string {
  const model = (vehicle.model || '').trim();
  return model ? `${term} ${model}` : term;
}

/** Only canonical terms the synonym dictionary actually knows (guards a
 *  future rename from silently producing dead chips). */
export function availableQuickPartTypes(): string[] {
  const known = new Set(synonymCanonicalTerms());
  return QUICK_PART_TYPES.filter((t) => known.has(t));
}

/** Cap the visible chip row; the rest collapse behind "More". */
export const QUICK_CHIP_VISIBLE = 6;
export function splitChips(chips: string[], visible = QUICK_CHIP_VISIBLE): { shown: string[]; more: string[] } {
  return { shown: chips.slice(0, visible), more: chips.slice(visible) };
}

// ── Browse-path honesty ─────────────────────────────────────────────────────

/** Parts with no fitment data at all are never orphaned: they appear in the
 *  all-parts path, in category browse and in text search. This predicate is
 *  what the UI uses to explain that. */
export function isUnknownFitment(part: { fitMakes?: string[]; fitModels?: string[]; fitmentText?: string }): boolean {
  const hasMakes = (part.fitMakes || []).length > 0;
  const hasModels = (part.fitModels || []).length > 0;
  const text = (part.fitmentText || '').trim();
  return !hasMakes && !hasModels && !text;
}

export const UNKNOWN_FITMENT_NOTE = 'Parts without fitment data are always listed under All parts, by category, and in search.';
