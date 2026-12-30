// ── Catalogue data quality (PURE — no React, no DB) ──────────────────────────
// v1.3.0 (owner request): the catalogue can contain junk/unnecessary records and
// parts that are impossible to find. This module classifies both WITHOUT ever
// mutating data, so the app can:
//   * hide/fall back for broken names (displayName / rowTitle),
//   * report junk for a local cleanup (tools/audit-data-quality.cjs),
//   * normalise search keys the same way the SQL layer does.
// Nothing here deletes a row — the owner's injected catalogue is read-only.

export type JunkFlag =
  | 'empty-name'
  | 'code-only-name'
  | 'leading-dot'
  | 'price-in-name'
  | 'junk-name'
  | 'malformed-oem'
  | 'malformed-part-number'
  | 'no-code'
  | 'duplicate-content';

export const JUNK_FLAG_LABEL: Record<JunkFlag, string> = {
  'empty-name': 'No name',
  'code-only-name': 'Name is only a code',
  'leading-dot': 'Name starts with a dot fragment',
  'price-in-name': 'Price inside the name',
  'junk-name': 'Non-part word (mascot/sticker/etc.)',
  'malformed-oem': 'Malformed OEM number',
  'malformed-part-number': 'Malformed part number',
  'no-code': 'No OEM / part number / barcode',
  'duplicate-content': 'Duplicate of another row',
};

export interface PartLike {
  id?: string;
  name?: string;
  brand?: string;
  category?: string;
  oem?: string;
  partNumber?: string;
  barcode?: string;
  price?: number | string;
}

/** Lower-case, diacritics-free, punctuation-free key (same rules as SQL). */
export function normaliseKey(raw: unknown): string {
  return String(raw ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\u0900-\u097f]+/g, ' ')
    .trim();
}

/** Code inside a search key: nothing but alphanumerics, so "-", " ", "." vanish. */
export function normaliseCodeKey(raw: unknown): string {
  return String(raw ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

const NON_PART_WORDS = /\b(mascot|sticker|tshirt|t-shirt|poster|keychain|mug|cap|hat|bag|toy|gift|pen|diary|calendar|banner|logo)\b/i;
const PRICE_IN_NAME = /(?:₹|rs\.?|inr)\s*\d|\d+\s*(?:₹|rs\b)/i;

/** True when the "name" is really just a code (BP-1001, 55810-63J00, 890123…). */
export function isCodeOnly(name: unknown): boolean {
  const s = String(name ?? '').trim();
  if (!s) return false;
  return !/[a-z\u0900-\u097f]{3,}/i.test(s.replace(/\b(?:oem|part|no|sku|code)\b/gi, ''));
}

/** Classify one row. Returns [] for a clean row. */
export function flagsFor(part: PartLike | null | undefined): JunkFlag[] {
  if (!part) return ['empty-name'];
  const out: JunkFlag[] = [];
  const name = String(part.name ?? '').trim();
  if (!name) out.push('empty-name');
  else {
    if (name.startsWith('.')) out.push('leading-dot');
    if (PRICE_IN_NAME.test(name)) out.push('price-in-name');
    if (NON_PART_WORDS.test(name)) out.push('junk-name');
    if (isCodeOnly(name)) out.push('code-only-name');
  }
  const oem = String(part.oem ?? '').trim();
  const pn = String(part.partNumber ?? '').trim();
  const barcode = String(part.barcode ?? '').trim();
  // A code must be mostly alphanumeric and not a sentence.
  const badCode = (c: string) => c.length > 40 || (c.length > 0 && !/^[A-Za-z0-9][A-Za-z0-9 ./_-]*$/.test(c));
  if (oem && badCode(oem)) out.push('malformed-oem');
  if (pn && badCode(pn)) out.push('malformed-part-number');
  if (!oem && !pn && !barcode) out.push('no-code');
  return out;
}

export interface DisplaySafe {
  /** What to render as the title (never a junk fragment). */
  title: string;
  /** True when the catalogue name was unusable and a fallback was used. */
  fallback: boolean;
  /** Short reason for the fallback (for the report, not necessarily the UI). */
  reason: string;
}

/**
 * A safe title for any row: real name → "Brand · Type" → best code → "Part".
 * Empty / dot-fragment / price-in-name / code-only names never reach the screen
 * as-is.
 */
export function displayName(part: PartLike | null | undefined): DisplaySafe {
  const p = part || {};
  const raw = String(p.name ?? '').trim();
  const flags = flagsFor(p);
  const code = String(p.oem || p.partNumber || p.barcode || '').trim();
  const usable = raw && !flags.includes('leading-dot') && !flags.includes('price-in-name') && !flags.includes('code-only-name');
  if (usable) return { title: raw, fallback: false, reason: '' };
  const brand = String(p.brand ?? '').trim();
  const cat = String(p.category ?? '').trim();
  if (brand && cat) return { title: `${brand} ${cat}`, fallback: true, reason: flags[0] || 'empty-name' };
  if (code) return { title: `Part ${code}`, fallback: true, reason: flags[0] || 'empty-name' };
  if (cat) return { title: cat, fallback: true, reason: flags[0] || 'empty-name' };
  return { title: 'Part', fallback: true, reason: 'empty-name' };
}

/**
 * Every key a search must be able to match for this row: name words, brand,
 * category/type, OEM, part number, barcode and normalised codes. Used by the
 * audit tool to prove a part is findable.
 */
export function searchKeys(part: PartLike | null | undefined): string[] {
  const p = part || {};
  const out = new Set<string>();
  const add = (v: unknown) => {
    const k = normaliseKey(v);
    if (k) out.add(k);
    const c = normaliseCodeKey(v);
    if (c.length >= 3) out.add(c);
  };
  add(p.name);
  add(p.brand);
  add(p.category);
  add(p.oem);
  add(p.partNumber);
  add(p.barcode);
  // Single words of the name, so "shock absorber front" is findable by "absorber".
  for (const w of String(p.name ?? '').split(/[\s,/|()-]+/)) {
    const k = normaliseKey(w);
    if (k.length >= 3) out.add(k);
  }
  return [...out];
}

/** True when a typed query (any normalisation) can match this row. */
export function isSearchableBy(part: PartLike | null | undefined, query: string): boolean {
  const q = normaliseKey(query);
  const qc = normaliseCodeKey(query);
  if (!q && !qc) return false;
  const keys = searchKeys(part);
  const set = new Set(keys);
  if (set.has(q) || (qc.length >= 3 && set.has(qc))) return true;
  // Joined-word tolerance: "shockabsorber" finds "Shock Absorber".
  return keys.some((k) => k.startsWith(q) || k.includes(q) || (qc.length >= 3 && k.includes(qc)));
}

export interface QualityRow {
  id: string;
  name: string;
  flags: JunkFlag[];
  /** A row with no code at all can never be found by a scan/lookup. */
  searchable: boolean;
}

export interface QualityReport {
  total: number;
  clean: number;
  flagged: number;
  byFlag: Record<string, number>;
  unsearchable: number;
  duplicates: number;
  examples: QualityRow[];
}

/** Whole-catalogue classification (pure, read-only). */
export function auditParts(parts: Array<PartLike | null | undefined>): QualityReport {
  const rows: QualityRow[] = [];
  const byFlag: Record<string, number> = {};
  const seen = new Map<string, number>();
  let duplicates = 0;
  for (const p of parts) {
    const flags = flagsFor(p);
    const row: QualityRow = {
      id: String((p && p.id) || ''),
      name: String((p && p.name) || ''),
      flags,
      searchable: !!(p && searchKeys(p).length && isSearchableBy(p, String(p.name || p.oem || p.partNumber || ''))),
    };
    const dedupeKey = [normaliseKey(p && p.name), normaliseCodeKey(p && (p.oem || p.partNumber || p.barcode)), normaliseKey(p && p.brand)].join('|');
    if (dedupeKey !== '||') {
      const n = (seen.get(dedupeKey) || 0) + 1;
      seen.set(dedupeKey, n);
      if (n === 2) {
        duplicates += 1;
        row.flags.push('duplicate-content');
      }
    }
    for (const f of row.flags) byFlag[f] = (byFlag[f] || 0) + 1;
    rows.push(row);
  }
  const flagged = rows.filter((r) => r.flags.length > 0).length;
  return {
    total: rows.length,
    clean: rows.length - flagged,
    flagged,
    byFlag,
    unsearchable: rows.filter((r) => !r.searchable).length,
    duplicates,
    examples: rows.filter((r) => r.flags.length > 0).slice(0, 25),
  };
}
