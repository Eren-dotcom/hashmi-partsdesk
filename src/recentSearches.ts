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

function validEntry(e: unknown): e is RecentSearchEntry {
  if (!e || typeof e !== 'object') return false;
  const r = e as Record<string, unknown>;
  return typeof r.q === 'string' && r.q.trim().length >= 2 && typeof r.n === 'number' && typeof r.t === 'number';
}

export async function getRecentSearches(): Promise<RecentSearchEntry[]> {
  try {
    const raw = await getSetting(RECENT_KEY, '[]');
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(validEntry).slice(0, RECENT_SEARCH_MAX);
  } catch {
    return [];
  }
}

export async function recordSearch(raw: string): Promise<RecentSearchEntry[]> {
  const cur = await getRecentSearches();
  const next = mergeRecentSearch(cur, raw, Date.now());
  try {
    await setSetting(RECENT_KEY, JSON.stringify(next));
  } catch { /* storage best-effort; in-memory caller state still updates */ }
  return next;
}
