// ── Favourites + recently viewed parts (v1.2.1+) ────────────────────────────
// Persisted locally in the settings KV, same pattern as recentSearches.ts.
// Nothing leaves the device; the lists are capped and clearable from the UI.
//
// Stored shape: a JSON array of { id, name, t } — id is the catalogue part id
// (or SKU when a catalogue row is added to inventory), name is a short label
// so the list renders without hitting the catalogue, t is last-touched ms.

import { getSetting, setSetting } from './db';

export interface SavedPartRef {
  id: string;
  name: string;
  t: number;
}

const FAV_KEY = 'catalogue_favourites_v1';
const VIEWED_KEY = 'catalogue_recently_viewed_v1';
export const FAVOURITES_MAX = 60;
export const RECENTLY_VIEWED_MAX = 20;

function clean(raw: string): SavedPartRef[] {
  try {
    const parsed: unknown = JSON.parse(raw || '[]');
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((e): e is SavedPartRef => {
      if (!e || typeof e !== 'object') return false;
      const r = e as Record<string, unknown>;
      return typeof r.id === 'string' && r.id.length > 0 && typeof r.t === 'number'
        && (r.name === undefined || typeof r.name === 'string');
    }).map((e) => ({ id: e.id, name: e.name || e.id, t: e.t }));
  } catch {
    return [];
  }
}

/** Pure: add/remove one id (never duplicates, newest first, capped). */
export function toggleInList(list: SavedPartRef[], ref: { id: string; name?: string }, now: number, cap: number): SavedPartRef[] {
  const id = (ref.id || '').trim();
  if (!id) return list;
  const existing = list.find((e) => e.id === id);
  if (existing) return list.filter((e) => e.id !== id);
  return [{ id, name: (ref.name || id).trim() || id, t: now }, ...list].slice(0, cap);
}

/** Pure: prepend a view (dedupe by id, keep newest position, capped). */
export function pushViewed(list: SavedPartRef[], ref: { id: string; name?: string }, now: number, cap = RECENTLY_VIEWED_MAX): SavedPartRef[] {
  const id = (ref.id || '').trim();
  if (!id) return list;
  const rest = list.filter((e) => e.id !== id);
  return [{ id, name: (ref.name || id).trim() || id, t: now }, ...rest].slice(0, cap);
}

export function isSaved(list: SavedPartRef[], id: string): boolean {
  return list.some((e) => e.id === id);
}

export async function getFavourites(): Promise<SavedPartRef[]> {
  try { return clean(await getSetting(FAV_KEY, '[]')); } catch { return []; }
}

export async function toggleFavourite(ref: { id: string; name?: string }, now = Date.now()): Promise<SavedPartRef[]> {
  const next = toggleInList(await getFavourites(), ref, now, FAVOURITES_MAX);
  await setSetting(FAV_KEY, JSON.stringify(next));
  return next;
}

export async function clearFavourites(): Promise<void> {
  await setSetting(FAV_KEY, '[]');
}

export async function getRecentlyViewed(): Promise<SavedPartRef[]> {
  try { return clean(await getSetting(VIEWED_KEY, '[]')); } catch { return []; }
}

export async function recordViewed(ref: { id: string; name?: string }, now = Date.now()): Promise<SavedPartRef[]> {
  const next = pushViewed(await getRecentlyViewed(), ref, now);
  await setSetting(VIEWED_KEY, JSON.stringify(next));
  return next;
}

export async function clearRecentlyViewed(): Promise<void> {
  await setSetting(VIEWED_KEY, '[]');
}
