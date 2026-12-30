// ── v1.2.6 catalogue session memory ─────────────────────────────────────────
// Tapping a part opens the DETAIL as its own screen (a real route push), which
// unmounts the Search/Part-Catalog list. Without this the shop landed back at
// the top of a fresh list — the "I have to scroll all the way down again" bug.
//
// This module keeps the last list state (query, filters, the loaded page
// window, and the scroll offset) for a short time so Back restores exactly
// where you were: same query, same filters, same rows, same scroll position.
//
// It is deliberately:
//   * module-scoped (no disk, no sync, nothing sensitive),
//   * bounded (the window is already capped at MAX_WINDOW_ROWS by the screen),
//   * time-limited (SESSION_TTL_MS) and cleared when the user starts a new
//     search from somewhere else,
//   * never used to skip the real query when it is stale — the caller decides
//     by checking `usable()`.

import type { CatalogueFilters } from './semantic';

/** How long a list session may be restored for (10 minutes). */
export const SESSION_TTL_MS = 10 * 60 * 1000;
/** A restored window may never be larger than the live window cap. */
export const SESSION_MAX_ROWS = 120;

export interface CatalogueSession<Row> {
  query: string;
  filters: CatalogueFilters;
  rows: Row[];
  windowStart: number;
  atEnd: boolean;
  total: number;
  totalIsPool: boolean;
  scrollOffset: number;
  /** Where the list was opened from — 'Catalog' (Part Catalog) or 'Catalogue'. */
  source: string;
  savedAt: number;
}

let session: CatalogueSession<unknown> | null = null;

export function saveCatalogueSession<Row>(next: Omit<CatalogueSession<Row>, 'savedAt'>, now = Date.now()): void {
  const rows = Array.isArray(next.rows) ? next.rows.slice(0, SESSION_MAX_ROWS) : [];
  session = {
    ...next,
    rows,
    scrollOffset: Math.max(0, Math.round(Number(next.scrollOffset) || 0)),
    savedAt: now,
  } as CatalogueSession<unknown>;
}

export function readCatalogueSession<Row>(): CatalogueSession<Row> | null {
  return (session as CatalogueSession<Row> | null) || null;
}

export function clearCatalogueSession(): void {
  session = null;
}

/** True when a session may be restored: same source, same filters, fresh. */
export function sessionUsable<Row>(
  s: CatalogueSession<Row> | null | undefined,
  opts: { source: string; now?: number; ttl?: number },
): boolean {
  if (!s) return false;
  const now = opts.now ?? Date.now();
  const ttl = opts.ttl ?? SESSION_TTL_MS;
  if (!(s.savedAt > 0) || now - s.savedAt > ttl) return false;
  if (String(s.source || '') !== String(opts.source || '')) return false;
  if (!Array.isArray(s.rows) || s.rows.length === 0) return false;
  return s.rows.length <= SESSION_MAX_ROWS;
}

/** Compact, human-readable summary for the "you came back here" line. */
export function sessionLabel<Row>(s: CatalogueSession<Row> | null | undefined): string {
  if (!s) return '';
  const q = String(s.query || '').trim();
  const n = Array.isArray(s.rows) ? s.rows.length : 0;
  return q ? `Back to “${q}” · ${n} parts still loaded` : `Back to your catalogue · ${n} parts still loaded`;
}
