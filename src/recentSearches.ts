// ── Recent + popular searches (Search Protocol v2) ──────────────────────────
// Persisted locally in the settings KV. Recorded only for searches that
// actually returned results, deduped case-insensitively, capped — shown as
// chips on the Catalogue search when the box is empty/focused.
import { getSetting, setSetting } from './db';

export interface RecentSearchEntry {
  q: string;
  /** How many times this search returned results. */
  n: number;
  /** Last-used timestamp (ms). */
  t: number;
}

const RECENT_KEY = 'recent_searches_v1';
export const RECENT_SEARCH_MAX = 8;

/** Pure merge (tested): bump count + recency for a repeat, else prepend. */
export function mergeRecentSearch(list: RecentSearchEntry[], raw: string, now: number): RecentSearchEntry[] {
  const q = (raw || '').trim().replace(/\s+/g, ' ');
  if (q.length < 2) return list;
  const key = q.toLowerCase();
  const next = list.map((e) => ({ ...e }));
  const found = next.find((e) => e.q.toLowerCase() === key);
  if (found) {
    found.n += 1;
    found.t = now;
    found.q = q;
  } else {
    next.push({ q, n: 1, t: now });
  }
  return next.sort((a, b) => b.t - a.t).slice(0, RECENT_SEARCH_MAX);
}

/** Most-recent-first query strings. */
export function recentSearchOrder(list: RecentSearchEntry[]): string[] {
  return [...list].sort((a, b) => b.t - a.t).map((e) => e.q);
}

/** Most-frequently-used query strings (popular), ties broken by recency. */
export function popularSearchOrder(list: RecentSearchEntry[]): string[] {
  return [...list].sort((a, b) => b.n - a.n || b.t - a.t).map((e) => e.q);
}

/** Popular list needs at least this many hits (a one-off search is not "popular"). */
export const POPULAR_MIN_COUNT = 2;
/** Chips shown for recent / popular (capped — the list itself is capped too). */
export const RECENT_CHIP_MAX = 5;
export const POPULAR_CHIP_MAX = 5;

/**
 * Storage sanitiser: whatever is on disk (corrupt, duplicated, oversized,
 * wrong-typed, mixed case) becomes a clean, deduped, most-recent-first list.
 * Never throws — a damaged settings row must not break the search screen.
 */
export function sanitizeRecentList(input: unknown): RecentSearchEntry[] {
  if (!Array.isArray(input)) return [];
  const byKey = new Map<string, RecentSearchEntry>();
  for (const raw of input) {
    // A row with a real query string is REPAIRED rather than thrown away: a
    // corrupt count/timestamp must not silently erase the user's history, and
    // junk rows (no usable `q`) are dropped.
    if (!raw || typeof raw !== 'object') continue;
    const rec = raw as Record<string, unknown>;
    if (typeof rec.q !== 'string' || rec.q.trim().length < 2) continue;
    const repaired: RecentSearchEntry = {
      q: String(rec.q),
      n: Math.max(1, Math.floor(Number(rec.n) || 1)),
      t: Math.max(0, Math.floor(Number(rec.t) || 0)),
    };
    if (!validEntry(repaired)) continue;
    const key = repaired.q.trim().replace(/\s+/g, ' ').toLowerCase();
    if (key.length < 2) continue;
    const prev = byKey.get(key);
    const entry: RecentSearchEntry = {
      q: repaired.q.trim().replace(/\s+/g, ' '),
      n: Math.max(1, Math.floor(Number(repaired.n) || 1)),
      t: Math.max(0, Math.floor(Number(repaired.t) || 0)),
    };
    // Duplicate spelling of the same query: keep the newest, sum the counts.
    if (prev) {
      entry.n += prev.n;
      entry.t = Math.max(entry.t, prev.t);
      if (prev.t > entry.t) entry.q = prev.q;
    }
    byKey.set(key, entry);
  }
  return [...byKey.values()]
    .sort((a, b) => b.t - a.t || a.q.localeCompare(b.q))
    .slice(0, RECENT_SEARCH_MAX);
}

/** Most-recent-first chips (capped). */
export function recentChips(list: RecentSearchEntry[], max = RECENT_CHIP_MAX): string[] {
  return recentSearchOrder(sanitizeRecentList(list)).slice(0, Math.max(0, max));
}

/** Frequently-used chips: only queries used ≥ POPULAR_MIN_COUNT times. */
export function popularChips(list: RecentSearchEntry[], max = POPULAR_CHIP_MAX): string[] {
  return popularSearchOrder(sanitizeRecentList(list).filter((e) => e.n >= POPULAR_MIN_COUNT))
    .slice(0, Math.max(0, max));
}

function validEntry(e: unknown): e is RecentSearchEntry {
  if (!e || typeof e !== 'object') return false;
  const r = e as Record<string, unknown>;
  return typeof r.q === 'string' && r.q.trim().length >= 2 && typeof r.n === 'number' && typeof r.t === 'number';
}

export async function getRecentSearches(): Promise<RecentSearchEntry[]> {
  try {
    const raw = await getSetting(RECENT_KEY, '[]');
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    // v1.2.8: dedupe + repair whatever is stored (see sanitizeRecentList).
    return sanitizeRecentList(parsed);
  } catch {
    return [];
  }
}

/**
 * Clear the whole history (the "Clear" chip on the search screen). Also wipes
 * the stored value so a corrupted row cannot resurrect old searches.
 */
export async function clearRecentSearches(): Promise<RecentSearchEntry[]> {
  try { await setSetting(RECENT_KEY, ''); } catch { /* storage best-effort */ }
  return [];
}

/** Strictly-increasing recency stamp: Date.now(), or +1 when two searches land
 *  in the same millisecond, so "last used" is always deterministic. */
export function nextRecencyStamp(list: RecentSearchEntry[], now = Date.now()): number {
  const maxT = (Array.isArray(list) ? list : []).reduce((m, e) => Math.max(m, Number(e && e.t) || 0), 0);
  return Math.max(now, maxT + 1);
}

export async function recordSearch(raw: string): Promise<RecentSearchEntry[]> {
  const cur = await getRecentSearches();
  const next = mergeRecentSearch(cur, raw, nextRecencyStamp(cur));
  try {
    await setSetting(RECENT_KEY, JSON.stringify(next));
  } catch { /* storage best-effort; in-memory caller state still updates */ }
  return next;
}
