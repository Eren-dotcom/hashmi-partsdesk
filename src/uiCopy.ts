// ── UI copy rules (PURE — no React, no DB) ───────────────────────────────────
// v1.3.0 (owner fix):
//   * empty states and helper lines say the short thing and stop — no lectures,
//     no "honest" self-praise, no demo-data talk;
//   * Home shows features (search, OCR, SCAN, summaries, quick actions,
//     categories) — not "2-tap / 3-tap" how-to instruction chips;
//   * raw parser/internal fitment strings never reach the screen.

// ── 1. Banned filler (audited on every rendered screen by the mock suite) ────
// Each entry is [label, regex]. Keep the labels short — they appear in failures.
export const BANNED_FILLER: Array<{ id: string; re: RegExp }> = [
  { id: 'nothing-here-yet', re: /nothing here yet/i },
  { id: 'thats-honest', re: /that['’]?s honest/i },
  { id: 'honest', re: /\bhonest(ly)?\b/i },
  { id: 'no-demo-data', re: /no demo data/i },
  { id: 'ever', re: /\bever\b/i },
  { id: 'shop-empty', re: /shop empty/i },
  { id: 'n-tap', re: /\b\d[\s-]?taps?\b/i },
  { id: 'voice-not-in-build', re: /voice \(not in this build\)/i },
  { id: 'tap-saved-car', re: /tap (a )?saved car/i },
  { id: 'type-oem', re: /\btype (the )?oem\b/i },
  { id: 'photograph', re: /\bphotograph (the|it|a)\b/i },
  { id: 'suggestion-chip', re: /\bsuggestions?\b.*\btap\b|\btap\b.*\bsuggestion/i },
  { id: 'start-the-trail', re: /start the trail/i },
  { id: 'never-invented', re: /never invent(ed)?/i },
  { id: 'lecture-add-part', re: /add (a|your) part to (start|begin)/i },
];

/** True when a UI string still contains filler/lecturing text. */
export function containsFiller(text: unknown): { bad: boolean; ids: string[] } {
  const s = String(text ?? '');
  if (!s) return { bad: false, ids: [] };
  const ids = BANNED_FILLER.filter((b) => b.re.test(s)).map((b) => b.id);
  return { bad: ids.length > 0, ids };
}

/** Scan a whole rendered screen's text and return the offending phrases. */
export function fillerHits(text: unknown): string[] {
  const s = String(text ?? '');
  const hits: string[] = [];
  for (const b of BANNED_FILLER) {
    const m = s.match(b.re);
    if (m) hits.push(`${b.id}:${m[0]}`);
  }
  return hits;
}

// ── 2. Short, professional copy ──────────────────────────────────────────────
export const EMPTY_COPY = {
  parts: 'No parts yet',
  partsAction: 'Add your first part',
  scanAction: 'Scan a code',
  bills: 'No bills yet',
  billsAction: 'Create a bill',
  customers: 'No customers yet',
  suppliers: 'No suppliers yet',
  purchaseOrders: 'No purchase orders yet',
  returns: 'No returns yet',
  movements: 'No movements yet',
  locations: 'No locations yet',
  cart: 'Bill is empty',
  search: 'No matches',
} as const;

// ── 3. Fitment-text sanitiser (never render parser notes) ────────────────────
// Things the catalogue's own parser writes into free text, which are meaningless
// to a shop owner: "No specific model parsed", "unparsed", "n/a", "null",
// bracketed parser notes, JSON/JS object leftovers, long id blobs.
const JUNK_PATTERNS: RegExp[] = [
  /no specific model[^.;\n]*/gi,
  /no models? (?:parsed|found|detected)[^.;\n]*/gi,
  /\bunparsed\b[^.;\n]*/gi,
  /\bparser (?:note|output|info)[^.;\n]*/gi,
  /\(\s*(?:parsed|parser|auto[- ]?detected|inferred)[^)]*\)/gi,
  /\b(?:null|undefined|nan)\b/gi,
  /\bn\/?a\b/gi,
  /[\{\[][^\]\}]*[\}\]]/g,
  /\b[0-9a-f]{16,}\b/gi,
  /\b(?:imported|fetched|scraped) (?:from|on|at)[^.;\n]*/gi,
];

/**
 * Clean a raw fitment/description string for display.
 * Returns '' when nothing meaningful is left — the caller then shows nothing at
 * all instead of a junk line.
 */
export function sanitizeFitmentText(raw: unknown): string {
  let s = typeof raw === 'string' ? raw : '';
  if (!s.trim()) return '';
  for (const re of JUNK_PATTERNS) s = s.replace(re, ' ');
  s = s
    .replace(/[|;]+/g, ' · ')
    .replace(/\s*·\s*(?:·\s*)+/g, ' · ')
    .replace(/^[\s·,;:\-–—]+|[\s·,;:\-–—]+$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  // Not meaningful on its own.
  if (s.length < 3) return '';
  if (!/[a-z\u0900-\u097f]/i.test(s)) return '';
  return s;
}

/** True when a raw string is pure parser noise (nothing a shop should read). */
export function isParserJunkText(raw: unknown): boolean {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s) return true;
  return sanitizeFitmentText(s) === '';
}
