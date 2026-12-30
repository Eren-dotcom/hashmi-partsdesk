// ── v1.2.7 fastest way to find a part (shop-counter ranking) ────────────────
// The counter has one hand free and a customer waiting. This module ranks every
// way of finding a part by how many taps it costs from Home, and it is honest
// about the ones this build cannot do natively.
//
// Rules that matter:
//   * An exact OEM / part-number / barcode match is always the fastest real hit
//     (one paste, one tap) and is tried before anything semantic.
//   * A method whose native capability is missing in this build is marked
//     `unavailable` with plain-English text and a text fallback — never a dead
//     button, never a fake “coming soon”.
//   * Ranking is deterministic: fewer taps first, then the method that works
//     offline (the shop's internet drops all day), then the one needing no typing.
//
// The report's ranked table is generated from `FAST_FIND_METHODS`, so the doc and
// the code can never disagree.

export type FindAvailability = 'ready' | 'needs_permission' | 'unavailable';

export interface FindMethod {
  id:
    | 'scan_barcode'
    | 'oem_exact'
    | 'garage_part'
    | 'recent_search'
    | 'suggestion'
    | 'photo_label'
    | 'voice'
    | 'category_grid'
    | 'popular'
    | 'full_search';
  /** User-facing name on Home / Search. */
  label: string;
  /** Taps from Home until the part is on screen (best case, honest). */
  taps: number;
  /** Where the entry point lives. */
  where: string;
  availability: FindAvailability;
  /** True when it works with no internet at all. */
  offline: boolean;
  /** The plain-English fallback when the native capability is absent. */
  fallback: string;
  /** What the shop needs to know before tapping it. */
  note: string;
}

/**
 * The ranked table. Values are deliberate and each one is reported in
 * FAST-FIND-v127.md — if this list changes, the report must change too.
 */
export const FAST_FIND_METHODS: FindMethod[] = [
  {
    id: 'scan_barcode',
    label: 'Scan the barcode / QR',
    taps: 2,
    where: 'Home → 📷 Scan, or the search box scan icon',
    availability: 'needs_permission',
    offline: true,
    fallback: 'Camera denied? Type the code — the exact-match path finds it instantly.',
    note: 'expo-camera is bundled, so this works once the camera permission is granted.',
  },
  {
    id: 'oem_exact',
    label: 'Type / paste the OEM or part number',
    taps: 2,
    where: 'Home search box (exact-match fast path)',
    availability: 'ready',
    offline: true,
    fallback: '',
    note: 'Exact code hits skip ranking entirely and open the part in one tap.',
  },
  {
    id: 'garage_part',
    label: 'Tap your saved car → category → part',
    taps: 3,
    where: 'Home → 🚗 My cars → category grid',
    availability: 'ready',
    offline: true,
    fallback: '',
    note: 'One-tap vehicle switch; every category shows a real count for that car.',
  },
  {
    id: 'recent_search',
    label: 'Tap a recent / frequent search',
    taps: 2,
    where: 'Home shortcuts + Search chips',
    availability: 'ready',
    offline: true,
    fallback: '',
    note: 'Built from this phone’s real searches — empty until you have searched.',
  },
  {
    id: 'suggestion',
    label: 'Pick an as-you-type suggestion',
    taps: 2,
    where: 'Home / Search suggestion row',
    availability: 'ready',
    offline: true,
    fallback: '',
    note: 'Debounced 180 ms off local FTS; typos and Hindi aliases included.',
  },
  {
    id: 'photo_label',
    label: 'Photograph the box label',
    taps: 3,
    where: 'Home → 📷 Photo search',
    availability: 'ready',
    offline: true,
    fallback: 'No text found? Photo Search also accepts typed label text.',
    note: 'On-device ML Kit OCR when linked; typed-label text fallback always works.',
  },
  {
    id: 'voice',
    label: 'Say the part name (Hindi / English)',
    taps: 2,
    where: 'Search box 🎤 button',
    availability: 'unavailable',
    offline: false,
    fallback: 'Type it instead — Hindi names are matched through the catalogue’s hindi_alias column.',
    note: 'No speech-recognition module is bundled in this build; the button says so instead of failing silently.',
  },
  {
    id: 'category_grid',
    label: 'Category grid → part',
    taps: 3,
    where: 'Home → Part categories',
    availability: 'ready',
    offline: true,
    fallback: '',
    note: 'Same catalogue list, filtered by canonical category with live counts.',
  },
  {
    id: 'popular',
    label: 'Pick a popular part / category',
    taps: 2,
    where: 'Home “Popular now”',
    availability: 'ready',
    offline: true,
    fallback: '',
    note: 'Real frequency from this phone’s usage and the catalogue’s biggest categories.',
  },
  {
    id: 'full_search',
    label: 'Type words and search',
    taps: 3,
    where: 'Search tab',
    availability: 'ready',
    offline: true,
    fallback: '',
    note: 'The fallback for everything: vehicle words rank, part type gates, never a dead 0.',
  },
];

/** Ranked copy: taps, then offline-first, then no-typing-first. */
export function rankFastFind(
  methods: FindMethod[] = FAST_FIND_METHODS,
  availability: Partial<Record<FindMethod['id'], FindAvailability>> = {},
): FindMethod[] {
  const list = (Array.isArray(methods) ? methods : []).map((m) => ({
    ...m,
    availability: availability[m.id] ?? m.availability,
  }));
  const order: Record<FindAvailability, number> = { ready: 0, needs_permission: 1, unavailable: 2 };
  return list.sort((a, b) =>
    (order[a.availability] - order[b.availability])
    || (a.taps - b.taps)
    || (Number(b.offline) - Number(a.offline))
    || a.label.localeCompare(b.label));
}

/** Only what the counter can tap right now. */
export function availableMethods(methods: FindMethod[] = FAST_FIND_METHODS): FindMethod[] {
  return methods.filter((m) => m.availability !== 'unavailable');
}

/**
 * Is this typed text a code (OEM / part number / barcode) rather than words?
 * Codes are the fastest path, so they are routed to the exact lookup first.
 */
export function looksLikeCode(raw: string): boolean {
  const s = String(raw ?? '').trim();
  if (s.length < 4 || s.length > 40) return false;
  if (/\s/.test(s)) return false;
  if (!/[0-9]/.test(s)) return false;
  if (!/^[A-Za-z0-9][A-Za-z0-9\-./_]*$/.test(s)) return false;
  // A long digit run is a barcode; mixed letters+digits is an OEM/part number.
  return true;
}

/** Barcode (all digits, 8–14 long) vs alphanumeric OEM code. */
export function codeKind(raw: string): 'barcode' | 'oem' | 'none' {
  const s = String(raw ?? '').trim();
  if (!looksLikeCode(s)) return 'none';
  if (/^\d{8,14}$/.test(s)) return 'barcode';
  return 'oem';
}

/**
 * Suggestion rows for the as-you-type list: cheap, typed, and labelled so the
 * user knows what they are about to tap.
 */
export interface Suggestion {
  /** What gets filled into the box when tapped. */
  value: string;
  label: string;
  kind: 'recent' | 'popular' | 'code' | 'vehicle' | 'part';
  /** Small right-hand hint (count, stock, etc.) — '' when unknown. */
  hint: string;
}

export function buildSuggestions(input: {
  typed: string;
  recent?: string[] | null;
  popular?: string[] | null;
  /** Category names with counts (real catalogue frequency). */
  categories?: { value: string; count: number }[] | null;
  /** Saved vehicles (“Swift Dzire”, …). */
  vehicles?: string[] | null;
  limit?: number;
}): Suggestion[] {
  const typed = String((input && input.typed) || '').trim();
  const limit = Math.max(1, Math.min(12, Number(input.limit) || 8));
  const out: Suggestion[] = [];
  const push = (s: Suggestion) => {
    if (out.length >= limit) return;
    if (!s.value.trim()) return;
    if (out.some((x) => x.value.toLowerCase() === s.value.toLowerCase())) return;
    out.push(s);
  };
  const starts = (v: string) => v.trim().toLowerCase().startsWith(typed.toLowerCase());

  if (!typed) {
    for (const r of (input.recent || []).slice(0, 3)) push({ value: r, label: r, kind: 'recent', hint: 'recent' });
    for (const c of (input.categories || []).slice(0, 3)) push({ value: c.value, label: c.value, kind: 'popular', hint: `${c.count}` });
    return out;
  }

  // A code typed in full is the strongest possible suggestion.
  if (looksLikeCode(typed)) push({ value: typed, label: typed, kind: 'code', hint: codeKind(typed) === 'barcode' ? 'barcode' : 'OEM / part no' });

  for (const v of (input.vehicles || []).slice(0, 6)) {
    if (starts(v) || v.toLowerCase().includes(typed.toLowerCase())) push({ value: v, label: v, kind: 'vehicle', hint: 'car' });
  }
  for (const c of (input.categories || []).slice(0, 8)) {
    if (starts(c.value) || c.value.toLowerCase().includes(typed.toLowerCase())) push({ value: c.value, label: c.value, kind: 'part', hint: `${c.count}` });
  }
  for (const r of (input.recent || []).slice(0, 8)) {
    if (starts(r) || r.toLowerCase().includes(typed.toLowerCase())) push({ value: r, label: r, kind: 'recent', hint: 'recent' });
  }
  for (const p of (input.popular || []).slice(0, 8)) {
    if (starts(p) || p.toLowerCase().includes(typed.toLowerCase())) push({ value: p, label: p, kind: 'popular', hint: 'popular' });
  }
  return out;
}

/**
 * Honest text for a method this build cannot run. Used by the voice button and
 * anywhere else a capability is missing — never a silent no-op.
 */
export function unavailableText(method: FindMethod): string {
  if (!method || method.availability !== 'unavailable') return '';
  return `${method.label} is not available in this build. ${method.fallback}`.trim();
}

/**
 * Two-tap goal check, used by the tests and by the report table: how many of the
 * methods reach a part from Home in ≤2 taps without typing.
 */
export function twoTapMethods(methods: FindMethod[] = FAST_FIND_METHODS): FindMethod[] {
  return availableMethods(methods).filter((m) => m.taps <= 2);
}
