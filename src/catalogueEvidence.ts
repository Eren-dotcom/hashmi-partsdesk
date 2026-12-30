// ── v1.2.7 catalogue evidence: names, part-type gates, fitment parsing ───────
// Pure functions only (no DB, no React) so every honesty rule is testable.
//
// Three jobs:
//
//  1. CLEAN the dirty names that come out of a scraped catalogue
//     ('.Box Assy', '"Brake Pad"', 'C1BZ6068H', stray quotes/whitespace) and
//     give every part a display title with an honest fallback.
//
//  2. Decide whether a search word really names a PART TYPE ('pad' → brake pad)
//     so the search protocol can gate on it while vehicle words only boost.
//
//  3. TURN FITMENT TEXT INTO COMPATIBILITY. A part whose free-text fitment says
//     "Ford EcoSport 2013-2021" IS compatible with that car even when the
//     compat table has no row for it (compat is only ~24.7% covered). Every
//     evidence row carries a confidence label:
//        verified — a compat row (make/model/years/confidence from the DB)
//        parsed   — a make/model found in the part's fitment text
//        title    — a make/model found only in the title/name
//     The UI labels them, so a parsed match is never presented as verified.

import type { CataloguePart, CompatRow } from './semantic';

// ── 1. names ────────────────────────────────────────────────────────────────
const CODE_ONLY = /^[A-Z0-9][A-Z0-9\-\/._ ]{2,}$/;
const HAS_LETTER = /[A-Za-z]/;

/**
 * Clean a raw catalogue name: strip leading punctuation ('...Box Assy' → 'Box
 * Assy'), remove wrapping/stray quotes, collapse whitespace and drop a trailing
 * comma. Never invents words — if the result is empty the caller falls back.
 */
export function cleanPartName(raw: unknown): string {
  let s = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (!s) return '';
  // Leading dots/dashes/bullets/commas that scrapers leave behind.
  s = s.replace(/^[.\-–—•·,;:|/\\]+/, '').trim();
  // Stray quotes (straight and smart) around or inside the name.
  s = s.replace(/["'“”‘’]/g, '').replace(/\s+/g, ' ').trim();
  // Trailing punctuation.
  s = s.replace(/[.,;:\-–—|]+$/, '').trim();
  // A name that is nothing but a code ('C1BZ6068H') is not a readable title.
  if (!s) return '';
  return s;
}

/** True when the text has no real words (only digits/codes/punctuation). */
export function isCodeOnlyName(raw: unknown): boolean {
  const s = cleanPartName(raw);
  if (!s) return true;
  if (!HAS_LETTER.test(s)) return true;
  // A single code-shaped token with no lowercase letters and no space.
  if (!/\s/.test(s) && !/[a-z]/.test(s) && CODE_ONLY.test(s) && /\d/.test(s)) return true;
  return false;
}

/**
 * Display title for a part: the cleaned name, else brand + type + OEM, else
 * "Unnamed part". Never a bare code, never a stray '.'.
 */
export function displayTitle(part: Partial<CataloguePart> | null | undefined): string {
  if (!part) return 'Unnamed part';
  const name = cleanPartName(part.name);
  if (name && !isCodeOnlyName(name)) return name;
  const bits = [cleanPartName(part.brand), cleanPartName(part.type || part.subcategory || part.category), cleanPartName(part.oem || part.partNumber)]
    .filter(Boolean);
  if (bits.length) return bits.join(' ');
  if (name) return name; // code-only name is still better than nothing
  return 'Unnamed part';
}

/**
 * JUNK names that must never be offered as an alternate or a related part.
 * The user's own examples were '.Box Assy', '.Cap ₹8' and 'Mascot'.
 *
 * The rules are deliberately narrow and explainable — a real part name is never
 * rejected by them:
 *   1. the raw name starts with a scraper fragment marker ('.', '…', '-', '•')
 *   2. the name carries a price (₹ / Rs / MRP) inside it
 *   3. the name is a non-part word (mascot, sticker, t-shirt, poster, bag …)
 *   4. after cleaning there is nothing left to read
 * A rejected row is not deleted from the catalogue — it simply cannot be
 * presented as “fits the same car” evidence.
 */
const NON_PART_WORDS = new Set([
  'mascot', 'sticker', 'stickers', 'tshirt', 'tshirts', 'shirt', 'poster', 'keychain', 'keyring',
  'mug', 'cap', 'hat', 'bag', 'toy', 'model', 'gift', 'pen', 'diary', 'calendar', 'banner',
]);

export function isJunkPartName(raw: unknown): boolean {
  const text = String(raw ?? '').trim();
  if (!text) return true;
  const cleaned = cleanPartName(text);
  if (!cleaned) return true;
  // 1. scraper fragments: a name that begins with punctuation in the raw data.
  if (/^[.\-–—•·,;:|/\\…]/.test(text)) return true;
  // 2. a price inside a part name ("... ₹8") is not a part.
  if (/[₹]|\brs\.?\s*\d|\bmrp\b/i.test(text)) return true;
  // 3. non-part merchandise words.
  const words = cleaned.toLowerCase().match(/[a-z]+/g) || [];
  if (words.length && words.every((w) => NON_PART_WORDS.has(w))) return true;
  // 4. nothing readable.
  if (!/[a-z]/i.test(cleaned)) return true;
  return false;
}

/** Short label for a related/alternate row (keeps brand + code when present). */
export function rowTitle(part: Partial<CataloguePart> | null | undefined): string {
  const t = displayTitle(part);
  return t.length > 64 ? `${t.slice(0, 61)}…` : t;
}

// ── 2. part-type gate ───────────────────────────────────────────────────────
export interface PartTypeGate {
  /** Canonical part type this query asks for. */
  type: string;
  /** Every token that proves the part is that type. */
  tokens: string[];
}

/**
 * Canonical part types with the tokens that identify them. Deliberately
 * conservative: only types a shop counter actually asks for, and only tokens
 * that are unambiguous enough to gate on.
 */
export const PART_TYPE_RULES: { type: string; tokens: string[] }[] = [
  { type: 'Brake Pad', tokens: ['brake pad', 'brake pads', 'pad', 'pads', 'brek pad', 'disc pad'] },
  { type: 'Brake Disc', tokens: ['brake disc', 'disc', 'discs', 'rotor', 'rotors'] },
  { type: 'Brake Shoe', tokens: ['brake shoe', 'shoe', 'shoes'] },
  { type: 'Brake Fluid', tokens: ['brake fluid', 'dot 3', 'dot 4', 'dot4'] },
  { type: 'Oil Filter', tokens: ['oil filter', 'oilfilter', 'filter oil'] },
  { type: 'Air Filter', tokens: ['air filter', 'airfilter', 'air cleaner'] },
  { type: 'Fuel Filter', tokens: ['fuel filter', 'diesel filter', 'petrol filter'] },
  { type: 'Cabin Filter', tokens: ['cabin filter', 'ac filter', 'pollen filter'] },
  { type: 'Engine Oil', tokens: ['engine oil', 'engineoil', 'mobil oil', 'synthetic oil', 'mineral oil'] },
  { type: 'Gear Oil', tokens: ['gear oil', 'gearoil', 'transmission oil', 'atf'] },
  { type: 'Clutch Plate', tokens: ['clutch plate', 'clutch disc', 'clutch set', 'clutch kit'] },
  { type: 'Spark Plug', tokens: ['spark plug', 'sparkplug', 'plug'] },
  { type: 'Glow Plug', tokens: ['glow plug'] },
  { type: 'Wiper Blade', tokens: ['wiper blade', 'wiper', 'wipers', 'wiper arm'] },
  { type: 'Shock Absorber', tokens: ['shock absorber', 'shocker', 'shockers', 'strut', 'damper'] },
  { type: 'Bearing', tokens: ['bearing', 'bearings'] },
  { type: 'Belt', tokens: ['belt', 'belts', 'timing belt', 'fan belt', 'alternator belt'] },
  { type: 'Battery', tokens: ['battery', 'batteries'] },
  { type: 'Bulb', tokens: ['bulb', 'bulbs', 'lamp', 'headlight bulb', 'led'] },
  { type: 'Headlight', tokens: ['headlight', 'head lamp', 'headlamp', 'head light'] },
  { type: 'Tail Light', tokens: ['tail light', 'taillight', 'tail lamp', 'back light'] },
  { type: 'Mirror', tokens: ['mirror', 'side mirror', 'orvm', 'rear view mirror'] },
  { type: 'Bumper', tokens: ['bumper', 'bumpers'] },
  { type: 'Mud Flap', tokens: ['mud flap', 'mudflap', 'flap'] },
  { type: 'Horn', tokens: ['horn', 'horns', 'horn pad'] },
  { type: 'Relay', tokens: ['relay', 'relays'] },
  { type: 'Fuse', tokens: ['fuse', 'fuses', 'fusible'] },
  { type: 'Sensor', tokens: ['sensor', 'sensors', 'o2 sensor'] },
  { type: 'Pump', tokens: ['pump', 'fuel pump', 'water pump', 'oil pump'] },
  { type: 'Radiator', tokens: ['radiator', 'condenser'] },
  { type: 'Compressor', tokens: ['compressor', 'ac compressor'] },
  { type: 'Alternator', tokens: ['alternator', 'alternator assembly'] },
  { type: 'Starter Motor', tokens: ['starter motor', 'self starter', 'starter'] },
  { type: 'Mounting', tokens: ['mounting', 'mount', 'mounts', 'engine mount', 'gearbox mounting'] },
  { type: 'Hose', tokens: ['hose', 'hoses', 'pipe'] },
  { type: 'Gasket', tokens: ['gasket', 'gaskets'] },
  { type: 'Oil Seal', tokens: ['oil seal', 'seal', 'seals'] },
  { type: 'Bush', tokens: ['bush', 'bushes', 'bushing'] },
  { type: 'Ball Joint', tokens: ['ball joint', 'balljoint'] },
  { type: 'Tie Rod End', tokens: ['tie rod', 'tie rod end', 'tie-rod'] },
  { type: 'Suspension Arm', tokens: ['suspension arm', 'lower arm', 'control arm', 'wishbone'] },
  { type: 'Antenna', tokens: ['antenna', 'aerial'] },
  { type: 'Mascot', tokens: ['mascot', 'emblem', 'logo'] },
  { type: 'Cap', tokens: ['cap', 'fuel cap', 'oil cap', 'radiator cap'] },
  { type: 'Cover', tokens: ['cover', 'seat cover', 'body cover'] },
  { type: 'Mat', tokens: ['mat', 'mats', 'floor mat'] },
  { type: 'Handle', tokens: ['handle', 'door handle'] },
  { type: 'Lock', tokens: ['lock', 'locking'] },
  { type: 'Switch', tokens: ['switch', 'switches'] },
  { type: 'Cable', tokens: ['cable', 'cables'] },
  { type: 'Spring', tokens: ['spring', 'coil spring', 'leaf spring'] },
  { type: 'Wheel Hub', tokens: ['wheel hub', 'hub', 'hub assembly'] },
  { type: 'Glass', tokens: ['glass', 'windshield', 'windscreen', 'window glass'] },
];

/** Words that are never part types (vehicle + colour + qualifier noise). */
const NON_TYPE_WORDS = new Set([
  'front', 'rear', 'left', 'right', 'upper', 'lower', 'inner', 'outer', 'set', 'kit', 'oe', 'oem',
  'genuine', 'aftermarket', 'new', 'old', 'original', 'for', 'the', 'and', 'with', 'without', 'type',
  'petrol', 'diesel', 'cng', 'electric', 'hybrid', 'maruti', 'suzuki', 'hyundai', 'tata', 'ford',
]);

const normWord = (w: string) => w.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();

/** Every part type whose token appears in a query, longest token first. */
export function partTypeGate(query: string): PartTypeGate | null {
  const q = ` ${normWord(query || '')} `;
  if (!q.trim()) return null;
  let best: { type: string; tokens: string[]; len: number } | null = null;
  for (const rule of PART_TYPE_RULES) {
    for (const token of rule.tokens) {
      const t = normWord(token);
      if (!t || NON_TYPE_WORDS.has(t)) continue;
      if (!q.includes(` ${t} `) && !q.includes(` ${t}s `)) continue;
      const len = t.length;
      if (!best || len > best.len) best = { type: rule.type, tokens: rule.tokens.map(normWord), len };
    }
  }
  return best ? { type: best.type, tokens: best.tokens } : null;
}

/**
 * Does this part belong to the gated part type? Matches the tokens against the
 * part's own text (name/title/type/category/subcategory). Fitment text is NOT
 * used here — a brake pad that fits a Swift must not become a "Swift" part.
 */
export function partMatchesTypeGate(part: Partial<CataloguePart> | null | undefined, gate: PartTypeGate | null | undefined): boolean {
  if (!part || !gate) return true;
  const hay = ` ${normWord([part.name, part.type, part.subcategory, part.category].filter(Boolean).join(' '))} `;
  if (!hay.trim()) return false;
  return gate.tokens.some((t) => t && hay.includes(` ${t} `));
}

// ── 3. fitment text → compatibility ─────────────────────────────────────────
export type EvidenceConfidence = 'verified' | 'parsed' | 'title';

export interface CompatEvidence {
  make: string;
  model: string;
  yearFrom: number | null;
  yearTo: number | null;
  fuel: string;
  confidence: EvidenceConfidence;
  /** Where the evidence came from, shown as-is in the UI. */
  source: string;
}

export interface KnownVehicles {
  makes?: string[];
  models?: string[];
  /** make+model pairs from the vehicles table (best source for attribution). */
  pairs?: { make: string; model: string }[];
}

const YEAR_RE = /(19|20)\d{2}/g;

function yearBoundsInText(text: string): { from: number | null; to: number | null } {
  const years = (String(text || '').match(YEAR_RE) || []).map((y) => parseInt(y, 10)).filter((y) => y >= 1950 && y <= 2035);
  if (!years.length) return { from: null, to: null };
  return { from: Math.min(...years), to: Math.max(...years) };
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Find every known model mentioned in `text`, with the make attributed. */
function mentionsIn(
  text: string,
  known: KnownVehicles | null | undefined,
): { make: string; model: string; snippet: string }[] {
  const hay = String(text || '');
  if (!hay.trim()) return [];
  const models = (known && known.models) || [];
  const pairs = (known && known.pairs) || [];
  const makes = (known && known.makes) || [];
  const out: { make: string; model: string; snippet: string }[] = [];
  const seen = new Set<string>();
  const candidates = models.length
    ? models.slice(0, 400)
    : // No vehicle list available (old catalogue / no vehicles table): fall back
      // to a small built-in list of the makes/models Indian shops actually say.
      ['Swift', 'Dzire', 'Swift Dzire', 'Baleno', 'Wagon R', 'Alto', 'Ertiga', 'Brezza', 'Ciaz', 'S-Presso',
        'EcoSport', 'Figo', 'Aspire', 'Endeavour', 'i10', 'i20', 'Creta', 'Venue', 'Santro', 'Verna',
        'Nexon', 'Altroz', 'Tiago', 'Tigor', 'Punch', 'Harrier', 'Safari', 'Bolero', 'Scorpio', 'XUV700',
        'Kwid', 'Duster', 'Triber', 'Glanza', 'Urban Cruiser', 'Innova', 'Fortuner', 'Etios'];
  for (const model of candidates) {
    const m = cleanPartName(model);
    if (!m || m.length < 2) continue;
    const re = new RegExp(`(^|[^a-z0-9])${esc(m.toLowerCase())}($|[^a-z0-9])`, 'i');
    if (!re.test(hay)) continue;
    const key = m.toLowerCase();
    if (seen.has(key)) continue;
    // Attribute the make: a pair from the vehicles table wins, else a make
    // mentioned next to the model, else the make of the only pair with it.
    const pair = pairs.find((p) => String(p.model || '').toLowerCase() === key);
    let make = pair ? String(pair.make || '') : '';
    if (!make) {
      const idx = hay.toLowerCase().indexOf(key);
      const window = hay.slice(Math.max(0, idx - 40), idx + m.length + 20).toLowerCase();
      make = makes.find((mk) => mk && window.includes(String(mk).toLowerCase())) || '';
    }
    seen.add(key);
    out.push({ make, model: m, snippet: hay });
  }
  return out;
}

/**
 * Build the compatibility evidence list for a part:
 *   verified rows (compat table) first, then fitment-text parses, then title
 *   mentions. Never returns "no fitment" while real fitment text exists.
 */
export function buildCompatibilityEvidence(
  part: Partial<CataloguePart> | null | undefined,
  known?: KnownVehicles | null,
): CompatEvidence[] {
  if (!part) return [];
  const out: CompatEvidence[] = [];
  const seen = new Set<string>();
  const push = (e: CompatEvidence) => {
    const key = `${e.make.toLowerCase()}|${e.model.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(e);
  };

  // 1. Verified compat rows.
  for (const c of (Array.isArray(part.compat) ? part.compat : []) as CompatRow[]) {
    if (!c) continue;
    const b = compatBounds(c);
    push({
      make: cleanPartName(c.make), model: cleanPartName(c.model),
      yearFrom: b.from, yearTo: b.to, fuel: String(c.fuel || ''),
      confidence: 'verified', source: 'Compatibility table',
    });
  }

  // 2. Fitment text (the whole point: compat is sparse, fitment text is 100%).
  const fitText = [part.fitmentText, part.description].filter(Boolean).join(' ');
  for (const m of mentionsIn(fitText, known)) {
    const b = yearBoundsInText(fitText);
    push({ make: m.make, model: m.model, yearFrom: b.from, yearTo: b.to, fuel: String(part.fuel || ''), confidence: 'parsed', source: 'Fitment text' });
  }

  // 3. Title/name mentions — weakest, still real.
  for (const m of mentionsIn([part.name, part.fitmentText].filter(Boolean).join(' '), known)) {
    const b = yearBoundsInText(String(part.name || ''));
    push({ make: m.make, model: m.model, yearFrom: b.from, yearTo: b.to, fuel: String(part.fuel || ''), confidence: 'title', source: 'Part title' });
  }

  return out;
}

function compatBounds(c: CompatRow): { from: number | null; to: number | null } {
  const num = (v: unknown): number | null => {
    const m = String(v ?? '').match(/(19|20)\d{2}/);
    if (!m) return null;
    const n = parseInt(m[0], 10);
    return n >= 1950 && n <= 2035 ? n : null;
  };
  const from = num(c.yearFrom) ?? num(c.year);
  const to = num(c.yearTo) ?? num(c.year);
  return { from, to };
}

/** Grouped view used by the detail screen: verified / parsed / title buckets. */
export interface EvidenceGroups {
  verified: CompatEvidence[];
  parsed: CompatEvidence[];
  title: CompatEvidence[];
  total: number;
  /** True when there is any real fitment information at all. */
  has: boolean;
  /** True when only free text exists and nothing could be parsed. */
  rawTextOnly: boolean;
}

export function groupEvidence(
  part: Partial<CataloguePart> | null | undefined,
  known?: KnownVehicles | null,
): EvidenceGroups {
  const all = buildCompatibilityEvidence(part, known);
  const groups: EvidenceGroups = {
    verified: all.filter((e) => e.confidence === 'verified'),
    parsed: all.filter((e) => e.confidence === 'parsed'),
    title: all.filter((e) => e.confidence === 'title'),
    total: all.length,
    has: all.length > 0,
    rawTextOnly: false,
  };
  if (!all.length) {
    const raw = String((part && part.fitmentText) || '').trim();
    groups.rawTextOnly = raw.length > 0;
  }
  return groups;
}

export const CONFIDENCE_LABEL: Record<EvidenceConfidence, string> = {
  verified: 'Verified fitment',
  parsed: 'Parsed from fitment text',
  title: 'Title mention only',
};

/** One-line, honest evidence summary for the detail header. */
export function evidenceSummary(g: EvidenceGroups | null | undefined): string {
  if (!g) return '';
  if (g.total === 0) return g.rawTextOnly ? 'Fitment text only — not machine-readable' : 'No fitment recorded';
  const bits: string[] = [];
  if (g.verified.length) bits.push(`${g.verified.length} verified`);
  if (g.parsed.length) bits.push(`${g.parsed.length} from fitment text`);
  if (g.title.length) bits.push(`${g.title.length} from title`);
  return bits.join(' · ');
}

// ── 4. strict alternates / related ──────────────────────────────────────────
const normCode = (v: unknown) => String(v ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');

export type AlternateReason = 'same_code' | 'same_type_shared_fitment' | 'same_type_only';

export interface AlternateVerdict {
  ok: boolean;
  reason: AlternateReason | 'none';
  label: string;
}

/**
 * ALTERNATE / REPLACEMENT strictness (v1.2.7):
 *   * same OEM **or** same part number across brands → “Same OEM/part no”
 *   * same standard part type **and** a shared vehicle in the compatibility
 *     evidence → “Same type · fits <car>”
 * Everything else is rejected: '.Box Assy', '.Cap ₹8' and mascots can never be
 * an alternate for a mounting.
 */
export function alternateVerdict(
  part: Partial<CataloguePart> | null | undefined,
  cand: Partial<CataloguePart> | null | undefined,
  known?: KnownVehicles | null,
): AlternateVerdict {
  if (!part || !cand) return { ok: false, reason: 'none', label: '' };
  if (String(cand.id || '') && String(cand.id) === String(part.id)) return { ok: false, reason: 'none', label: '' };
  // v1.2.7: junk names ('.Box Assy', '.Cap ₹8', 'Mascot') are never alternates,
  // even when their category/type columns say “Mounting”.
  if (isJunkPartName(cand.name)) return { ok: false, reason: 'none', label: '' };

  const pOem = normCode(part.oem);
  const cOem = normCode(cand.oem);
  if (pOem.length >= 4 && pOem === cOem) {
    return { ok: true, reason: 'same_code', label: `Same OEM · ${cleanPartName(part.oem)}` };
  }
  const pNo = normCode(part.partNumber);
  const cNo = normCode(cand.partNumber);
  if (pNo.length >= 4 && pNo === cNo) {
    return { ok: true, reason: 'same_code', label: `Same part number · ${cleanPartName(part.partNumber)}` };
  }

  const pType = normWord(String(part.type || part.subcategory || part.category || ''));
  const cType = normWord(String(cand.type || cand.subcategory || cand.category || ''));
  if (!pType || !cType || pType !== cType) return { ok: false, reason: 'none', label: '' };

  const shared = sharedVehicle(part, cand, known);
  if (!shared) return { ok: false, reason: 'none', label: '' };
  return { ok: true, reason: 'same_type_shared_fitment', label: `Same type · fits ${shared}` };
}

/** First vehicle both parts claim (compat rows or parsed fitment text). */
export function sharedVehicle(
  a: Partial<CataloguePart> | null | undefined,
  b: Partial<CataloguePart> | null | undefined,
  known?: KnownVehicles | null,
): string {
  const av = buildCompatibilityEvidence(a, known).map((e) => e.model.toLowerCase());
  const bv = buildCompatibilityEvidence(b, known).map((e) => e.model.toLowerCase());
  const hit = av.find((m) => m && bv.includes(m));
  if (!hit) return '';
  const ev = buildCompatibilityEvidence(a, known).find((e) => e.model.toLowerCase() === hit);
  return ev ? [ev.make, ev.model].filter(Boolean).join(' ') : hit;
}

/**
 * RELATED (not interchangeable) strictness: same standard part type is enough
 * to be *related*, but a junk-named row or a different type is dropped. When
 * nothing survives, the UI says so instead of showing noise.
 */
export function relatedVerdict(
  part: Partial<CataloguePart> | null | undefined,
  cand: Partial<CataloguePart> | null | undefined,
): AlternateVerdict {
  if (!part || !cand) return { ok: false, reason: 'none', label: '' };
  if (String(cand.id || '') && String(cand.id) === String(part.id)) return { ok: false, reason: 'none', label: '' };
  if (isJunkPartName(cand.name)) return { ok: false, reason: 'none', label: '' };
  const alt = alternateVerdict(part, cand);
  if (alt.ok) return alt;
  const pType = normWord(String(part.type || part.subcategory || part.category || ''));
  const cType = normWord(String(cand.type || cand.subcategory || cand.category || ''));
  if (!pType || !cType) return { ok: false, reason: 'none', label: '' };
  if (pType !== cType) return { ok: false, reason: 'none', label: '' };
  if (isCodeOnlyName(cand.name) && !cleanPartName(cand.oem) && !cleanPartName(cand.partNumber)) {
    return { ok: false, reason: 'none', label: '' };
  }
  return { ok: true, reason: 'same_type_only', label: `Same type · ${cleanPartName(cand.type || cand.subcategory) || 'related'}` };
}

/** Filter a candidate list to strict alternates, strongest evidence first. */
export function strictAlternates<T extends { part: Partial<CataloguePart>; id?: string }>(
  part: Partial<CataloguePart> | null | undefined,
  candidates: T[],
  known?: KnownVehicles | null,
  cap = 10,
): { item: T; verdict: AlternateVerdict }[] {
  const out: { item: T; verdict: AlternateVerdict }[] = [];
  const seen = new Set<string>();
  for (const c of Array.isArray(candidates) ? candidates : []) {
    if (!c || !c.part) continue;
    const id = String(c.id || c.part.id || '');
    if (!id || seen.has(id)) continue;
    const v = alternateVerdict(part, { ...c.part, id }, known);
    if (!v.ok) continue;
    seen.add(id);
    out.push({ item: c, verdict: v });
    if (out.length >= Math.max(1, cap)) break;
  }
  const rank = (v: AlternateVerdict) => (v.reason === 'same_code' ? 0 : 1);
  return out.sort((a, b) => rank(a.verdict) - rank(b.verdict));
}

// ── 5. fit check over MERGED evidence ───────────────────────────────────────
export type FitVerdict = 'fits' | 'does_not_fit' | 'unknown';

export interface EvidenceFit {
  verdict: FitVerdict;
  /** Short user-facing line — never claims more than the evidence says. */
  text: string;
  reason: string;
  confidence: EvidenceConfidence | null;
  matched: CompatEvidence[];
}

const normV = (v: unknown) => String(v ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

function sameVehicleName(a: string, b: string): boolean {
  const x = normV(a);
  const y = normV(b);
  if (!x || !y) return false;
  if (x === y) return true;
  // "swift dzire" vs "dzire" — a model written two ways is still the model.
  const xs = x.split(' ').filter((w) => w.length > 2);
  const ys = y.split(' ').filter((w) => w.length > 2);
  return xs.some((w) => ys.includes(w));
}

/**
 * THE FIX for “fitment text says Ford EcoSport but FITS said no vehicle
 * recorded”: the fit check reads the MERGED evidence (verified compat rows +
 * parsed fitment text + title mentions) and says how confident it is.
 *
 *   verified row  → “Fits …”                    confidence verified
 *   parsed text   → “Fits … (from fitment text)” confidence parsed  ← still a fit
 *   title mention → “May fit … check first”      confidence title    verdict unknown
 * Nothing found anywhere → unknown, and only then is “no fitment” allowed.
 */
export function checkFitWithEvidence(
  evidence: CompatEvidence[] | null | undefined,
  vehicle: { make?: string; model?: string; year?: number | string } | null | undefined,
): EvidenceFit {
  const list = Array.isArray(evidence) ? evidence.filter(Boolean) : [];
  const make = String((vehicle && vehicle.make) || '').trim();
  const model = String((vehicle && vehicle.model) || '').trim();
  const yearRaw = vehicle && vehicle.year != null ? String(vehicle.year) : '';
  const yMatch = yearRaw.match(/(19|20)\d{2}/);
  const year = yMatch ? parseInt(yMatch[0], 10) : null;
  const label = [make, model].filter(Boolean).join(' ').trim();

  if (!make && !model) {
    return { verdict: 'unknown', text: 'Pick a vehicle first', reason: 'No vehicle selected.', confidence: null, matched: [] };
  }

  const hits = list.filter((e) => {
    const modelOk = model ? sameVehicleName(e.model, model) : false;
    const makeOk = make ? (!e.make || sameVehicleName(e.make, make)) : true;
    return modelOk && makeOk;
  });

  if (!hits.length) {
    const anyEvidence = list.length > 0;
    return {
      verdict: 'unknown',
      text: 'Not enough data to say',
      reason: anyEvidence
        ? `The catalogue lists this part only for ${list.slice(0, 3).map((e) => [e.make, e.model].filter(Boolean).join(' ')).join(', ')} — not for ${label || 'this vehicle'}. Check the OEM number before selling.`
        : 'No fitment is recorded for this part anywhere (no compatibility row, no fitment text), so we cannot promise a fit — check the OEM number or ask the supplier.',
      confidence: null,
      matched: [],
    };
  }

  const rank: Record<EvidenceConfidence, number> = { verified: 0, parsed: 1, title: 2 };
  hits.sort((a, b) => rank[a.confidence] - rank[b.confidence]);
  const best = hits[0];
  const inYears = (e: CompatEvidence): boolean => {
    if (year === null) return true;
    const from = e.yearFrom;
    const to = e.yearTo;
    if (from === null && to === null) return true;
    const lo = from === null ? (to as number) : from;
    const hi = to === null ? (from as number) : to;
    return year >= lo && year <= hi;
  };
  const usable = hits.filter(inYears);
  if (!usable.length && year !== null) {
    const span = [best.yearFrom, best.yearTo].filter((n) => n !== null);
    return {
      verdict: 'does_not_fit',
      text: `Does not fit ${label} ${year}`,
      reason: `${label} is listed for ${best.make ? `${best.make} ` : ''}${best.model}${span.length ? ` ${span[0]}${span.length > 1 ? `–${span[1]}` : ''}` : ''}, not ${year}.`,
      confidence: best.confidence,
      matched: hits.slice(0, 5),
    };
  }
  const chosen = usable[0] || best;
  const src = chosen.source || CONFIDENCE_LABEL[chosen.confidence];
  const vehName = [chosen.make, chosen.model].filter(Boolean).join(' ');
  if (chosen.confidence === 'verified') {
    const span = [chosen.yearFrom, chosen.yearTo].filter((n) => n !== null);
    return {
      verdict: 'fits',
      text: year !== null ? `Fits ${year}` : 'Fits — model is listed',
      reason: `${vehName} is listed in the compatibility table${span.length ? ` for ${span[0]}${span.length > 1 ? `–${span[1]}` : ''}` : ''}.`,
      confidence: 'verified',
      matched: hits.slice(0, 5),
    };
  }
  if (chosen.confidence === 'parsed') {
    return {
      verdict: 'fits',
      text: 'Fits — from the fitment text',
      reason: `${vehName} is named in this part's fitment text (${src}). It is not in the verified compatibility table, so confirm the OEM number.`,
      confidence: 'parsed',
      matched: hits.slice(0, 5),
    };
  }
  return {
    verdict: 'unknown',
    text: 'May fit — check before selling',
    reason: `${vehName} only appears in the part title, which is the weakest evidence we have. Confirm the OEM number or ask the supplier.`,
    confidence: 'title',
    matched: hits.slice(0, 5),
  };
}
