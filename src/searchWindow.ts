// ── Search window / memory guard (v1.2.5 crash fix) ──────────────────────────
// The phone force-closed while scrolling a Search list of 106,227 catalogue
// results. Cause: the Search screen appended EVERY page into one state array
// (`[...prev, ...page]`) forever, rendered it with a FlatList that had no
// windowing props and an index-based key, and mounted a remote full-size image
// per row. Memory therefore grew with scroll distance until Android killed the
// app.
//
// This module is the pure, testable core of the fix — no React, no SQLite, no
// device APIs — so the caps below are proven by unit tests AND by a simulated
// 106,227-row catalogue in the DB suite (see tests/):
//
//   * SEARCH_PAGE_SIZE / SEARCH_PAGE_MAX = 30  → one page can never be > 30 rows
//   * MAX_WINDOW_ROWS = 120                    → rows held in memory are hard-capped
//   * planLoadMore() decides append / replace / stop; once the cap is hit the
//     window is REPLACED (offset advances, list resets) instead of growing, so
//     endless scrolling cannot grow memory without bound.
//   * ImageBudget caps simultaneously-mounted remote thumbnails.
//   * shouldUseEmbeddings() keeps the 23 MB model OFF unless the user opts in.
//   * staleness guards drop superseded query results instead of keeping them.

/** Rows requested per page. Hard maximum for every Search query. */
export const SEARCH_PAGE_SIZE = 30;
/** Absolute ceiling a caller may request (clamped, never trusted). */
export const SEARCH_PAGE_MAX = 30;
/** Hard cap on ScoredPart rows held in React state by the Search screen. */
export const MAX_WINDOW_ROWS = 120;
/** Remote thumbnails allowed to be mounted at the same time. */
export const MAX_LIVE_IMAGES = 12;
/** onEndReached is ignored more than this far from the end. */
export const END_REACHED_THRESHOLD = 0.4;
/** Search input debounce (ms) — one query per pause, never per keystroke. */
export const SEARCH_DEBOUNCE_MS = 350;

export interface SearchPageBounds {
  limit: number;
  offset: number;
}

/**
 * Clamp a page request to the Search contract: 1 ≤ limit ≤ 30, offset ≥ 0.
 * Anything else (NaN, Infinity, negative, absurd) collapses to a safe page
 * instead of being forwarded to SQL.
 */
export function clampSearchPageBounds(limit: unknown, offset: unknown): SearchPageBounds {
  const l = Number(limit);
  const o = Number(offset);
  const safeLimit = Number.isFinite(l) ? Math.max(1, Math.min(SEARCH_PAGE_MAX, Math.floor(l))) : SEARCH_PAGE_SIZE;
  const safeOffset = Number.isFinite(o) ? Math.max(0, Math.floor(o)) : 0;
  return { limit: safeLimit, offset: safeOffset };
}

export interface RowLike {
  part: { id: string };
}

export interface WindowState<T extends RowLike> {
  rows: T[];
  /** Offset (in the full result set) of rows[0]. */
  windowStart: number;
  /** No further page exists past this window. */
  atEnd: boolean;
}

export interface LoadMoreState {
  shown: number;
  total: number;
  windowStart: number;
  loading?: boolean;
  error?: boolean;
  pageSize?: number;
  cap?: number;
}

export type LoadMoreAction = 'append' | 'replace' | 'stop';

export interface LoadMorePlan {
  action: LoadMoreAction;
  nextOffset: number;
  /** Rows held after the action (for the UI to show honestly). */
  heldAfter: number;
  reason: string;
}

/**
 * Single decision point for "load more". Append while the window has room,
 * replace the window when the cap would be exceeded, stop at the real end or
 * while a request is already in flight / failed (inline retry instead).
 */
export function planLoadMore(state: LoadMoreState): LoadMorePlan {
  const pageSize = clampSearchPageBounds(state.pageSize ?? SEARCH_PAGE_SIZE, 0).limit;
  const cap = Number.isFinite(state.cap as number) && (state.cap as number) > 0 ? Math.floor(state.cap as number) : MAX_WINDOW_ROWS;
  const shown = Math.max(0, Math.min(state.shown || 0, cap));
  const total = Math.max(0, Math.floor(state.total || 0));
  const windowStart = Math.max(0, Math.floor(state.windowStart || 0));
  const nextOffset = windowStart + shown;
  const heldAfter = Math.min(cap, shown + pageSize);
  if (state.loading) return { action: 'stop', nextOffset, heldAfter: shown, reason: 'a page is already loading' };
  if (state.error) return { action: 'stop', nextOffset, heldAfter: shown, reason: 'last page failed — retry it inline' };
  if (!total || nextOffset >= total) return { action: 'stop', nextOffset, heldAfter: shown, reason: 'end of results reached' };
  if (shown + pageSize <= cap) return { action: 'append', nextOffset, heldAfter, reason: `append page ${Math.floor(shown / pageSize) + 1} (cap ${cap})` };
  return { action: 'replace', nextOffset, heldAfter, reason: `window cap ${cap} reached — replacing the window from row ${nextOffset + 1}` };
}

/**
 * v1.2.8: end-of-list guard. `onEndReached` is notorious for firing several
 * times in one scroll, during a load, or with a stale filter set (the user
 * changed the vehicle mid-fling). Every one of those would either duplicate a
 * page or append the wrong list, so the decision is made here, purely:
 *
 *   * ignore while a page is loading                     (double-fire)
 *   * ignore a second fire < MIN_END_REACHED_GAP_MS later (momentum burst)
 *   * ignore when the filters changed after this page loaded (stale list)
 *   * ignore when the list is already complete            (no wasted query)
 *   * ignore when the caller reports it is far from the end
 */
export const MIN_END_REACHED_GAP_MS = 250;

export interface EndReachedInput {
  loading?: boolean;
  shown: number;
  total: number;
  /** Incremented whenever query/filters change. */
  filtersVersion?: number;
  /** The version the currently-shown page was loaded with. */
  loadedFiltersVersion?: number;
  lastFireAt?: number;
  now?: number;
  distanceFromEnd?: number;
  threshold?: number;
}

export function shouldLoadMoreOnEndReached(input: EndReachedInput): boolean {
  if (!input) return false;
  if (input.loading) return false;
  const shown = Math.max(0, Math.floor(Number(input.shown) || 0));
  const total = Math.max(0, Math.floor(Number(input.total) || 0));
  if (total > 0 && shown >= total) return false;
  if (input.filtersVersion !== undefined && input.loadedFiltersVersion !== undefined
    && input.filtersVersion !== input.loadedFiltersVersion) return false;
  const now = Number.isFinite(input.now as number) ? (input.now as number) : Date.now();
  const last = Number(input.lastFireAt) || 0;
  if (last && now - last < MIN_END_REACHED_GAP_MS) return false;
  const dist = Number(input.distanceFromEnd);
  const threshold = Number.isFinite(input.threshold as number) ? (input.threshold as number) : END_REACHED_THRESHOLD;
  if (Number.isFinite(dist) && dist > threshold * 10) {
    // distanceFromEnd is in pixels for RN; a huge value means "nowhere near".
    if (dist > 1000) return false;
  }
  return true;
}

/** Merge one page into the window, de-duplicating by part id and hard-capping. */
export function applyPage<T extends RowLike>(
  prev: WindowState<T>,
  page: T[],
  action: 'append' | 'replace',
  cap: number = MAX_WINDOW_ROWS,
): WindowState<T> {
  const safeCap = Math.max(1, Math.floor(Number.isFinite(cap) ? cap : MAX_WINDOW_ROWS));
  const incoming = Array.isArray(page) ? page.filter((r) => r && r.part && r.part.id) : [];
  if (action === 'replace') {
    const rows = dedupeById(incoming).slice(0, safeCap);
    return { rows, windowStart: Math.max(0, Math.floor(prev.windowStart || 0) + (prev.rows ? prev.rows.length : 0)), atEnd: rows.length === 0 };
  }
  const base = Array.isArray(prev.rows) ? prev.rows : [];
  const merged: T[] = [];
  const seen = new Set<string>();
  for (const r of base) {
    if (!r || !r.part || !r.part.id || seen.has(r.part.id)) continue;
    seen.add(r.part.id);
    merged.push(r);
    if (merged.length >= safeCap) break; // cap wins — never grow past it
  }
  let appended = 0;
  for (const r of incoming) {
    if (merged.length >= safeCap) break;
    if (seen.has(r.part.id)) continue;
    seen.add(r.part.id);
    merged.push(r);
    appended += 1;
  }
  return { rows: merged, windowStart: Math.max(0, Math.floor(prev.windowStart || 0)), atEnd: appended === 0 };
}

/** Stable de-duplication (keeps first occurrence, preserves order). */
export function dedupeById<T extends RowLike>(rows: T[]): T[] {
  const out: T[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    const id = r && r.part ? r.part.id : '';
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(r);
  }
  return out;
}

/**
 * Bounded budget for mounted remote images. A list that mounts 120 rows must
 * not start 120 downloads/bitmap decodes at once; rows ask for a slot and
 * release it when they unmount or scroll away.
 */
export class ImageBudget {
  private live = new Set<string>();
  private readonly cap: number;
  constructor(cap: number = MAX_LIVE_IMAGES) {
    this.cap = Math.max(1, Math.floor(Number.isFinite(cap) ? cap : MAX_LIVE_IMAGES));
  }
  /** True when this id may show its remote image now (idempotent). */
  request(id: string): boolean {
    if (!id) return false;
    if (this.live.has(id)) return true;
    if (this.live.size >= this.cap) return false;
    this.live.add(id);
    return true;
  }
  release(id: string): void {
    if (id) this.live.delete(id);
  }
  has(id: string): boolean {
    return this.live.has(id);
  }
  get size(): number {
    return this.live.size;
  }
  get limit(): number {
    return this.cap;
  }
  reset(): void {
    this.live.clear();
  }
}

export interface EmbeddingGateInput {
  /** Explicit user opt-in from Search (persisted). Default is OFF. */
  optIn?: boolean;
  killSwitch?: boolean;
  /** False when the model/sidecar asset is not on this build. */
  available?: boolean;
}

export interface EmbeddingGate {
  enabled: boolean;
  reason: string;
}

/**
 * Embeddings are a RERANK nicety, not a search requirement: they stay off
 * unless the user turns them on, the kill switch is clear and the asset is
 * actually present. Every caller gets a plain-SQL fallback when disabled.
 */
export function shouldUseEmbeddings(input: EmbeddingGateInput): EmbeddingGate {
  if (input.killSwitch) return { enabled: false, reason: 'embeddings are disabled by the kill switch' };
  if (!input.optIn) return { enabled: false, reason: 'AI re-rank is off (default) — plain SQL search in use' };
  if (input.available === false) return { enabled: false, reason: 'no embedding model on this build — plain SQL search in use' };
  return { enabled: true, reason: 'AI re-rank on (current page only)' };
}

/** True when a response belongs to a superseded query and must be dropped. */
export function isStaleResult(generation: number, currentGeneration: number): boolean {
  return generation !== currentGeneration;
}

/** Monotonic query generation counter (never reused, never reset backwards). */
export function nextGeneration(current: number): number {
  const c = Number.isFinite(current) ? Math.floor(current) : 0;
  return c < 0 ? 1 : c + 1;
}

/** Empty/whitespace query = browse mode (paginated SQL, no text ranking). */
export function isBrowseQuery(text: string): boolean {
  return !(text || '').trim();
}

/** Rows that fit in `total` starting at `windowStart` (1-based, for the UI). */
export function windowLabel(state: { shown: number; windowStart: number; total: number }): string {
  const shown = Math.max(0, Math.floor(state.shown || 0));
  const start = Math.max(0, Math.floor(state.windowStart || 0));
  if (!shown) return 'no rows';
  const first = start + 1;
  const last = start + shown;
  const total = Math.max(0, Math.floor(state.total || 0));
  return total ? `${first}–${last} of ${total.toLocaleString()}` : `${first}–${last}`;
}
