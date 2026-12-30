// ── Catalogue taxonomy: categories, brands, positions, completeness ─────────
// v1.2.1+ (Long Long / Sunny + existing sources).
//
// The raw catalogue mixes source vocabularies: the Maruti MSGP export uses
// "Brakes"/"Suspension"/"Upgrades", Long Long / Sunny sheets use their own
// spellings ("BREAK", "SUSP.", "MARUTI-SUZUKI", "LH/FR"…). Nothing in the app
// may leak that mess into the UI, and nothing may be silently deleted either.
//
// Contract:
//   * Every raw category maps to EXACTLY ONE of 18 canonical categories via an
//     explicit, unit-tested table — or to the hidden bucket `Other-Verify`.
//   * `Other-Verify` never appears in category browse, filter lists or chips,
//     but those parts stay searchable by code/name and are counted in a
//     data-quality line for the owner to verify later.
//   * Brands and positions are canonicalised for filtering/search/chips only.
//     Raw values are preserved everywhere (never rewritten in the catalogue).
//   * All functions here are pure and deterministic — no I/O, no clock.

export const OTHER_VERIFY = 'Other-Verify';

/** The 18 canonical categories. Order is the display order. */
export const CANONICAL_CATEGORIES = [
  'Brakes',
  'Filters',
  'Engine',
  'Suspension & Steering',
  'Transmission & Clutch',
  'Electrical & Battery',
  'Lighting',
  'Cooling',
  'Fuel System',
  'Air Conditioning',
  'Body & Exterior',
  'Interior & Trim',
  'Glass & Mirrors',
  'Tyres, Wheels & Bearings',
  'Exhaust',
  'Belts, Hoses & Pulleys',
  'Oils & Fluids',
  'Accessories & Tools',
] as const;

export type CanonicalCategory = typeof CANONICAL_CATEGORIES[number];

/**
 * Explicit raw → canonical table. Each entry is [canonical, match tokens]:
 * a raw value is canonicalised when, after normalisation, it equals a token or
 * contains it as a whole word. First match wins in table order, so the most
 * specific families come before the general ones.
 */
export const CATEGORY_TABLE: Array<[CanonicalCategory, string[]]> = [
  ['Brakes', [
    'brake', 'brakes', 'break', 'breaks', 'brek', 'brake pad', 'brakepad', 'disc pad', 'brake disc',
    'brake shoe', 'brake drum', 'caliper', 'abs', 'brake pipe', 'brake hose', 'master cylinder',
    'wheel cylinder', 'hand brake', 'parking brake', 'ब्रेक', 'ब्रेक पैड',
  ]],
  ['Filters', [
    'filter', 'filters', 'oil filter', 'air filter', 'fuel filter', 'cabin filter', 'ac filter',
    'pollen filter', 'oilfilter', 'filtr', 'फिल्टर', 'फ़िल्टर',
  ]],
  ['Transmission & Clutch', [
    'clutch', 'transmission', 'gearbox', 'gear box', 'gear', 'flywheel', 'pressure plate',
    'clutch plate', 'gearshift', 'gear shift', 'क्लच',
  ]],
  ['Suspension & Steering', [
    'suspension', 'susp', 'susp.', 'shock', 'shocker', 'shock absorber', 'absorber', 'strut',
    'damper', 'steering', 'tie rod', 'ball joint', 'control arm', 'link rod', 'bush', 'bushes',
    'stabilizer', 'stabiliser', 'silent block', 'leaf spring', 'सस्पेंशन', 'शॉकर',
  ]],
  ['Cooling', [
    'cooling', 'radiator', 'thermostat', 'water pump', 'coolant', 'fan', 'cooling fan',
    'condenser fan', 'intercooler', 'रेडिएटर',
  ]],
  ['Air Conditioning', [
    'air conditioning', 'air conditioning & heating', 'ac', 'a/c', 'a.c.', 'a c', 'hvac',
    'compressor', 'evaporator', 'blower', 'heater', 'condenser', 'ac parts', 'एसी',
  ]],
  ['Electrical & Battery', [
    'electrical', 'electric', 'battery', 'alternator', 'starter', 'self motor', 'ignition coil',
    'wiring', 'sensor', 'fuse', 'relay', 'horn', 'ecu', 'बैटरी',
  ]],
  ['Lighting', [
    'lighting', 'light', 'lights', 'lamp', 'lamps', 'headlight', 'head lamp', 'tail light',
    'tail lamp', 'fog lamp', 'fog light', 'indicator', 'bulb', 'led', 'हैडलाइट', 'लाइट',
  ]],
  ['Fuel System', [
    'fuel system', 'fuel pump', 'injector', 'carburetor', 'carburettor', 'fuel tank',
    'fuel line', 'throttle body', 'mpfi', 'फ्यूल',
  ]],
  ['Engine', [
    'engine', 'engine parts', 'ignition', 'spark plug', 'sparkplug', 'piston', 'crankshaft',
    'camshaft', 'valve', 'cylinder', 'turbo', 'gasket', 'timing chain', 'engine mount',
    'इंजन', 'स्पार्क प्लग',
  ]],
  ['Exhaust', [
    'exhaust', 'silencer', 'muffler', 'catalytic', 'catcon', 'exhaust pipe', 'dpf', 'साइलेंसर',
  ]],
  ['Belts, Hoses & Pulleys', [
    'belt', 'belts', 'fan belt', 'timing belt', 'v belt', 'hose', 'hoses', 'pulley', 'tensioner',
  ]],
  ['Glass & Mirrors', [
    'glass', 'windshield', 'windscreen', 'mirror', 'mirrors', 'orvm', 'side mirror',
    'rear view', 'window glass', 'शीशा', 'दर्पण',
  ]],
  ['Tyres, Wheels & Bearings', [
    'tyre', 'tyres', 'tire', 'tires', 'wheel', 'wheels', 'bearing', 'hub', 'rim', 'alloy',
    'tube', 'tubes', 'टायर', 'पहिया',
  ]],
  ['Interior & Trim', [
    'interior', 'trim', 'seat', 'seats', 'seat cover', 'mat', 'mats', 'roof lining', 'dashboard',
    'steering cover', 'door trim', 'अंदरूनी',
  ]],
  ['Body & Exterior', [
    'body', 'body parts', 'exterior', 'bumper', 'bonnet', 'hood', 'fender', 'door', 'dicky',
    'boot', 'grill', 'grille', 'wiper', 'wipers', 'wiper blade', 'wiper blades', 'wiping', 'mud flap', 'mirror cover',
    'cladding', 'pillar', 'बॉडी', 'बम्पर',
  ]],
  ['Oils & Fluids', [
    'oil', 'oils', 'fluids', 'lubricant', 'grease', 'engine oil', 'gear oil', 'brake fluid',
    'coolant fluid', 'additive', 'तेल', 'ऑयल', 'ग्रीस',
  ]],
  ['Accessories & Tools', [
    'accessories', 'accessory', 'tools', 'tool', 'car care', 'cleaning', 'polish', 'cover',
    'covers', 'phone holder', 'charger', 'सामान',
  ]],
];

function norm(v: string): string {
  return (v || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[\u2010-\u2015]/g, '-')
    .replace(/[^a-z0-9\u0900-\u097F]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Canonical category for a raw value. `Other-Verify` when nothing matches or
 * when the value is a *source/batch marker* rather than a part family
 * (e.g. "Upgrades", "New Arrivals", "misc") — those are exactly the rows the
 * owner should verify, so they are bucketed, not guessed.
 */
export function canonicalCategory(raw: string): CanonicalCategory | typeof OTHER_VERIFY {
  const v = norm(raw);
  if (!v) return OTHER_VERIFY;
  if (SOURCE_MARKERS.some((m) => v === m || v.includes(m))) return OTHER_VERIFY;
  for (const [canonical, tokens] of CATEGORY_TABLE) {
    for (const t of tokens) {
      const nt = norm(t);
      if (!nt) continue;
      if (v === nt) return canonical;
      // whole-word containment ("brake pad set" → brake, "front suspension kit" → suspension)
      if (new RegExp(`(^| )${nt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($| )`).test(v)) return canonical;
    }
  }
  return OTHER_VERIFY;
}

/** Values that describe where a row came from, not what it is. */
export const SOURCE_MARKERS = [
  'upgrade', 'upgrades', 'new', 'new arrival', 'new arrivals', 'misc', 'others', 'other',
  'general', 'uncategorized', 'unclassified', 'assorted', 'lot', 'sample', 'miscellaneous',
];

export function isOtherVerify(raw: string): boolean {
  return canonicalCategory(raw) === OTHER_VERIFY;
}

/** Canonical categories actually present, in display order, Other-Verify excluded. */
export function presentCanonicalCategories(rawValues: string[]): CanonicalCategory[] {
  const present = new Set(rawValues.map((v) => canonicalCategory(v)));
  return CANONICAL_CATEGORIES.filter((c) => present.has(c));
}

/** Category chips for browse/filters — never includes the hidden bucket. */
export function visibleCategories(rawValues: string[]): string[] {
  return presentCanonicalCategories(rawValues) as unknown as string[];
}

/** Raw values that map to a canonical category (used to build SQL filters). */
export function rawValuesForCategory(canonical: string, rawValues: string[]): string[] {
  return rawValues.filter((v) => canonicalCategory(v) === canonical);
}

// ── Brands ──────────────────────────────────────────────────────────────────

/**
 * Canonical brand table. Keys are already-normalised raw spellings; the value
 * is the display name. Only spelling/case/punctuation variants are merged —
 * genuinely different brands are never merged.
 *
 * Documented cases:
 *   'MARUTI SUZUKI' / 'Maruti-Suzuki' / 'maruti_suzuki' → "Maruti Suzuki"
 *   'MSGP' / 'Maruti Genuine Parts' / 'MGP'            → "Maruti Suzuki (Genuine)"
 *   'LONGLONG' / 'Long Long' / 'long-long'            → "Long Long"
 *   'SUNNY' / 'Sunny Auto' / 'sunny-auto'             → "Sunny"
 */
export const BRAND_TABLE: Array<[string, string[]]> = [
  ['Maruti Suzuki (Genuine)', ['msgp', 'maruti genuine', 'maruti genuine parts', 'mgp', 'maruti suzuki genuine']],
  ['Maruti Suzuki', ['maruti', 'maruti suzuki', 'marutisuzuki', 'ms']],
  ['Long Long', ['long long', 'longlong', 'long-long', 'll']],
  ['Sunny', ['sunny', 'sunny auto', 'sunny-auto', 'sunnyauto']],
  ['Bosch', ['bosch', 'bosch ltd', 'bosch india']],
  ['TVS', ['tvs', 'tvs motor', 'tvs motors']],
  ['Gabriel', ['gabriel', 'gabriel india']],
  ['Valeo', ['valeo', 'valeo india']],
  ['Lumax', ['lumax', 'lumax auto', 'lumax industries']],
  ['Exide', ['exide', 'exide industries']],
  ['NGK', ['ngk', 'ngk spark']],
  ['Philips', ['philips', 'philips india']],
  ['Brembo', ['brembo']],
  ['Minda', ['minda', 'uno minda']],
  ['Subros', ['subros']],
  ['Amaron', ['amaron']],
  ['Denso', ['denso']],
  ['Valeo Service', ['valeo service']],
];

/** Canonical brand display name (falls back to a tidy version of the raw). */
export function canonicalBrand(raw: string): string {
  const v = norm(raw);
  if (!v) return '';
  for (const [name, aliases] of BRAND_TABLE) {
    if (aliases.includes(v)) return name;
  }
  // Title-case the raw value so 'MARUTI-SUZUKI' and 'maruti suzuki' render the
  // same even when the brand is not in the table (raw stays untouched in data).
  return titleCaseWords(raw);
}

function titleCaseWords(raw: string): string {
  return (raw || '')
    .trim()
    .replace(/\s+/g, ' ')
    .split(' ')
    .map((w) => (w.length <= 3 && w === w.toUpperCase() ? w : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()))
    .join(' ');
}

/** Normalised comparison key: lowercase, punctuation/spaces removed. */
export function brandKey(raw: string): string {
  return (raw || '').toLowerCase().replace(/[\s\-_.,()/]/g, '');
}

/**
 * Every normalised spelling a canonical brand may appear as in the raw
 * catalogue (display name + documented aliases) — used to build SQL that
 * matches 'MSGP', 'MARUTI-SUZUKI' and 'Maruti Suzuki' alike.
 */
export function brandSqlVariants(filter: string): string[] {
  const canonical = canonicalBrand(filter);
  const keys = new Set<string>([brandKey(filter), brandKey(canonical)]);
  for (const [name, aliases] of BRAND_TABLE) {
    if (name !== canonical) continue;
    aliases.forEach((a) => keys.add(brandKey(a)));
  }
  return [...keys].filter(Boolean);
}

export function brandMatches(raw: string, filter: string): boolean {
  if (!filter) return true;
  const a = canonicalBrand(raw).toLowerCase();
  const b = canonicalBrand(filter).toLowerCase();
  return a === b || norm(raw) === norm(filter);
}

// ── Vehicle makes (merged Honda / Toyota / Maruti / Mahindra / Hyundai / Tata) ─

/**
 * Canonical VEHICLE makes. The six merged feeds spell the same manufacturer
 * several ways ("MARUTI SUZUKI", "Maruti", "Maruti Suzuki India", "MSIL").
 * Only spelling/case/punctuation/suffix variants are merged — genuinely
 * different manufacturers are never merged, and a supplier-sounding value
 * ("Hyundai Mobis") is left alone because only the exact known suffixes below
 * are stripped.
 *
 * Deterministic: normalise → strip legal/geo suffixes → alias table → display
 * name. Same input always gives the same output (asserted in the tests).
 */
export const MAKE_SUFFIXES = [
  'motor india', 'motors india', 'motor company', 'motors company', 'cars india',
  'kirloskar motor', 'kirloskar motors', 'and mahindra', '& mahindra',
  'india limited', 'india ltd', 'pvt ltd', 'private limited', 'limited', 'ltd',
  'motors', 'motor', 'cars', 'india', 'automobiles', 'auto',
];

/** Alias keys are already normalised (lowercase, single spaces, no punctuation). */
export const MAKE_TABLE: Array<[string, string[]]> = [
  ['Maruti Suzuki', ['maruti', 'maruti suzuki', 'marutisuzuki', 'msil', 'maruti udyog']],
  ['Hyundai', ['hyundai', 'hyundai motor', 'hyundai motors', 'hmi']],
  ['Tata', ['tata', 'tata motors', 'tata motor', 'tml']],
  ['Honda', ['honda', 'honda cars', 'honda cars india', 'hci', 'honda india', 'honda siel']],
  ['Toyota', ['toyota', 'toyota kirloskar', 'toyota kirloskar motor', 'tkm', 'toyota india']],
  ['Mahindra', ['mahindra', 'mahindra mahindra', 'mahindra and mahindra', 'm&m', 'mm', 'mahindra india']],
  ['Kia', ['kia', 'kia motors', 'kia india']],
  ['Nissan', ['nissan', 'nissan motors', 'nissan india']],
  ['Renault', ['renault', 'renault india']],
  ['Volkswagen', ['volkswagen', 'vw', 'vw india']],
  ['Skoda', ['skoda', 'skoda auto']],
  ['Ford', ['ford', 'ford india']],
  ['Chevrolet', ['chevrolet', 'chevy', 'general motors']],
  ['MG', ['mg', 'mg motor', 'mg motor india']],
  ['Fiat', ['fiat', 'fiat india']],
  ['Datsun', ['datsun']],
  ['Jeep', ['jeep']],
  ['Force', ['force', 'force motors']],
  ['Isuzu', ['isuzu']],
  ['Ashok Leyland', ['ashok leyland']],
];

function normMakeKey(raw: string): string {
  let v = (raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9&\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!v) return '';
  // Strip one trailing known suffix at a time (never more than two, so
  // "Hyundai Mobis" keeps "mobis" and stays distinct).
  for (let pass = 0; pass < 2; pass++) {
    const before = v;
    for (const suffix of MAKE_SUFFIXES) {
      if (v.length > suffix.length && v.endsWith(' ' + suffix)) {
        v = v.slice(0, v.length - suffix.length - 1).trim();
        break;
      }
    }
    if (v === before) break;
  }
  return v;
}

/** Canonical vehicle make for grouping/counting/chips (display-ready). */
export function canonicalMake(raw: string): string {
  const key = normMakeKey(raw);
  if (!key) return '';
  for (const [name, aliases] of MAKE_TABLE) {
    if (aliases.includes(key)) return name;
  }
  for (const [name, aliases] of MAKE_TABLE) {
    if (aliases.some((a) => a === key)) return name;
  }
  // Unknown make: tidy title-case of the ORIGINAL value (raw data untouched).
  return titleCaseWords(raw);
}

/** True when two raw make spellings are the same manufacturer. */
export function sameMake(a: string, b: string): boolean {
  const ka = normMakeKey(a);
  const kb = normMakeKey(b);
  if (!ka || !kb) return false;
  return canonicalMake(a).toLowerCase() === canonicalMake(b).toLowerCase() || ka === kb;
}

/**
 * Every raw spelling a canonical make may appear as in the merged catalogue,
 * for SQL `IN (...)` prefilters. Deterministic order (alias order preserved).
 */
export function makeSqlVariants(make: string): string[] {
  const canonical = canonicalMake(make);
  const out: string[] = [];
  const push = (v: string) => { if (v && !out.includes(v)) out.push(v); };
  push(make);
  push(canonical);
  for (const [name, aliases] of MAKE_TABLE) {
    if (name.toLowerCase() !== canonical.toLowerCase()) continue;
    aliases.forEach(push);
    aliases.forEach((a) => push(a.replace(/\b\w/g, (c) => c.toUpperCase())));
  }
  return out;
}

// ── Positions ───────────────────────────────────────────────────────────────

export type PositionAxis = 'front' | 'rear' | '';
export type PositionSide = 'left' | 'right' | '';
export interface CanonicalPosition {
  axis: PositionAxis;
  side: PositionSide;
  /** Display form: 'FR', 'RR', 'FL', 'RL', 'FR/RH', … */
  label: string;
  /** True when the raw value named a driver/passenger side that we did NOT
   *  convert into left/right (market-dependent — see below). */
  unconfirmedSide: boolean;
}

const POSITION_TOKENS = [
  { re: /\b(front|fr|f|aage|aag|आगे|आग|सामने)\b/i, axis: 'front' as const },
  { re: /\b(rear|rr|r|back|piche|pichhe|पीछे)\b/i, axis: 'rear' as const },
];

/**
 * Canonical position. India is RHD, but we deliberately DO NOT equate
 * driver = left (a common and wrong assumption): "driver side" is returned as
 * `unconfirmedSide` with the axis only, and a caller may pass `{ rhd: true }`
 * to resolve it to the right-hand side explicitly.
 */
export function canonicalPosition(raw: string, opts: { rhd?: boolean } = {}): CanonicalPosition {
  const v = norm(raw);
  const axis = POSITION_TOKENS.find((t) => t.re.test(v))?.axis || '';
  let side: PositionSide = '';
  let unconfirmedSide = false;
  if (/\b(lh|lhs|left)\b/.test(v)) side = 'left';
  else if (/\b(rh|rhs|right)\b/.test(v)) side = 'right';
  else if (/\b(driver|drv)\b/.test(v)) {
    if (opts.rhd === true) side = 'right';
    else unconfirmedSide = true;
  } else if (/\b(passenger|pass|co driver|co-driver|codriver)\b/.test(v)) {
    if (opts.rhd === true) side = 'left';
    else unconfirmedSide = true;
  }
  const axisCode = axis === 'front' ? 'F' : axis === 'rear' ? 'R' : '';
  const sideCode = side === 'left' ? 'L' : side === 'right' ? 'R' : '';
  const label = axisCode && sideCode ? `${axisCode}${sideCode}`
    : axisCode ? axisCode
      : sideCode || (unconfirmedSide ? 'driver/passenger (unconfirmed)' : '');
  return { axis, side, label, unconfirmedSide };
}

/** Canonical position label only ('' when the raw value names no position). */
export function canonicalPositionLabel(raw: string, opts: { rhd?: boolean } = {}): string {
  return canonicalPosition(raw, opts).label;
}

// ── Completeness + dedupe ───────────────────────────────────────────────────

export interface CompletenessInput {
  oem?: string;
  partNumber?: string;
  brand?: string;
  price?: number;
  category?: string;
  imageUrl?: string;
  fitmentText?: string;
  fitModels?: string[];
  name?: string;
}

/** Fields that make a catalogue row useful, in order of shop value. */
export const COMPLETENESS_FIELDS = ['oem', 'brand', 'price', 'fitment', 'category', 'image', 'position'] as const;

/** 0..1 — fraction of useful fields present. Pure and stable. */
export function recordCompleteness(p: CompletenessInput): number {
  const nameText = `${p.name || ''}`;
  const has = [
    !!(p.oem || '').trim() || !!(p.partNumber || '').trim(),
    !!(p.brand || '').trim(),
    Number(p.price) > 0,
    !!(p.fitmentText || '').trim() || (p.fitModels || []).length > 0,
    !!(p.category || '').trim(),
    !!(p.imageUrl || '').trim(),
    canonicalPosition(nameText).label !== '',
  ];
  return has.filter(Boolean).length / COMPLETENESS_FIELDS.length;
}

/** Rank boost, capped far below every Search v2 tier gap (≥50). */
export const COMPLETENESS_BOOST_MAX = 15;
export function completenessBoost(p: CompletenessInput): number {
  return Math.round(recordCompleteness(p) * COMPLETENESS_BOOST_MAX);
}

/** Near-identical duplicates: same normalised name + brand + code identity. */
export function duplicateKey(p: CompletenessInput & { name?: string }): string {
  const code = (p.oem || '').trim() || (p.partNumber || '').trim();
  return `${norm(p.name || '')}|${norm(p.brand || '')}|${norm(code)}`;
}

/**
 * Keep the most complete row of each duplicate group, preserving first-seen
 * order. Ties break on longer description then id, so it is deterministic.
 */
export function dedupeByCompleteness<T extends CompletenessInput & { id?: string; description?: string }>(rows: T[]): T[] {
  const best = new Map<string, T>();
  const order: string[] = [];
  for (const r of rows) {
    const key = duplicateKey(r);
    if (!key.trim() || key === '||') { order.push(`__${order.length}`); best.set(`__${order.length - 1}`, r); continue; }
    const existing = best.get(key);
    if (!existing) { best.set(key, r); order.push(key); continue; }
    const a = recordCompleteness(existing);
    const b = recordCompleteness(r);
    if (b > a || (b === a && (r.description || '').length > (existing.description || '').length)) best.set(key, r);
  }
  return order.map((k) => best.get(k)).filter((v): v is T => !!v);
}

// ── Title-derived fitment hints (search matching only) ─────────────────────

/**
 * Known models for title parsing. This is a SEARCH HINT list, not fitment
 * data: a title hit never becomes confirmed fitment and is never written back
 * to the catalogue. Real compat rows always outrank it.
 */
export const TITLE_MODEL_HINTS: Record<string, string[]> = {
  'Swift': ['swift', 'स्विफ्ट'],
  'Dzire': ['dzire', 'swift dzire', 'desire', 'dizire', 'dezire', 'डिज़ायर', 'डिजायर'],
  'Baleno': ['baleno', 'बलेनो'],
  'Wagon R': ['wagon r', 'wagonr', 'वैगन आर', 'वैगनआर'],
  'Alto': ['alto', 'alto k10', 'अल्टो'],
  'Celerio': ['celerio'],
  'Brezza': ['brezza', 'vitara brezza', 'ब्रेज़ा'],
  'Ertiga': ['ertiga', 'अर्टिगा'],
  'Ciaz': ['ciaz'],
  'Ignis': ['ignis'],
  'Grand Vitara': ['grand vitara', 'grandvitara'],
  'Creta': ['creta', 'क्रेटा'],
  'i20': ['i20', 'i 20', 'आई20', 'आई 20'],
  'i10': ['i10', 'i 10'],
  'Verna': ['verna', 'वर्ना'],
  'Venue': ['venue'],
  'Grand i10': ['grand i10'],
  'Santro': ['santro'],
  'Innova': ['innova', 'innova crysta', 'इनोवा'],
  'Fortuner': ['fortuner', 'फॉर्च्यूनर'],
  'Glanza': ['glanza'],
  'Nexon': ['nexon', 'नेक्सन'],
  'Punch': ['punch'],
  'Tiago': ['tiago'],
  'Altroz': ['altroz'],
  'Harrier': ['harrier'],
  'Sonet': ['sonet'],
  'Seltos': ['seltos'],
  'Bolero': ['bolero', 'बोलेरो'],
  'Scorpio': ['scorpio', 'स्कॉर्पियो'],
  'XUV700': ['xuv700', 'xuv 700'],
  'City': ['city'],
  'Amaze': ['amaze'],
  'Kwid': ['kwid'],
  'Duster': ['duster'],
};

const TITLE_MAKE_HINTS: Record<string, string[]> = {
  'Maruti Suzuki': ['maruti', 'maruti suzuki', 'ms', 'मारुति'],
  'Hyundai': ['hyundai', 'हुंडई'],
  'Tata': ['tata', 'टाटा'],
  'Toyota': ['toyota', 'टोयोटा'],
  'Kia': ['kia', 'किया'],
  'Mahindra': ['mahindra', 'महिंद्रा'],
  'Honda': ['honda', 'होंडा'],
  'Renault': ['renault'],
  'Nissan': ['nissan'],
  'Volkswagen': ['volkswagen', 'vw'],
  'Skoda': ['skoda', 'श्कोडा'],
  'Ford': ['ford'],
  'Chevrolet': ['chevrolet', 'chevy'],
};

export interface TitleFitmentHints {
  models: string[];
  makes: string[];
  /** Always 'title' — callers must never present these as confirmed fitment. */
  confidence: 'title';
}

/** Parse make/model hints out of a title/description (longest alias wins). */
export function titleFitmentHints(text: string): TitleFitmentHints {
  const v = ` ${norm(text)} `;
  const models: string[] = [];
  for (const [model, aliases] of Object.entries(TITLE_MODEL_HINTS)) {
    if (aliases.some((a) => v.includes(` ${norm(a)} `) || v.includes(` ${norm(a)}`))) models.push(model);
  }
  const makes: string[] = [];
  for (const [make, aliases] of Object.entries(TITLE_MAKE_HINTS)) {
    if (aliases.some((a) => v.includes(` ${norm(a)} `))) makes.push(make);
  }
  return { models, makes, confidence: 'title' };
}

export const TITLE_HINT_LABEL = 'Model in title (unconfirmed)';
export const FITMENT_NOT_RECORDED = 'Fitment not recorded';

// ── Data-quality reporting ─────────────────────────────────────────────────

export interface CategoryQualityLine {
  canonical: string;
  count: number;
  pct: number;
}

/** Build the internal/report data-quality rows (Other-Verify included). */
export function categoryQuality(countsByCanonical: Record<string, number>, total: number): CategoryQualityLine[] {
  const t = Math.max(0, Math.floor(total));
  return Object.entries(countsByCanonical)
    .map(([canonical, count]) => ({ canonical, count, pct: t ? Math.round((count / t) * 1000) / 10 : 0 }))
    .sort((a, b) => b.count - a.count);
}

/** Human line for the settings/report surface: "Other-Verify: 1,234 parts (1.6%)". */
export function otherVerifyLine(count: number, total: number): string {
  const pct = total > 0 ? Math.round((count / total) * 1000) / 10 : 0;
  return `${OTHER_VERIFY}: ${count.toLocaleString()} part${count === 1 ? '' : 's'} (${pct}% of catalogue) — hidden from browsing, still searchable`;
}

// ── Chip derivation (pure; the DB layer supplies the counts) ───────────────

export interface FrequencyChip {
  label: string;
  count: number;
}

/**
 * Top models by real catalogue frequency. Only models present in the data are
 * returned (never a hardcoded list), highest count first, ties alphabetical.
 */
export function topModelChips(counts: Record<string, number>, limit = 8): FrequencyChip[] {
  return Object.entries(counts)
    .map(([label, count]) => ({ label, count: Math.max(0, Math.floor(count)) }))
    .filter((c) => c.count > 0 && !!c.label.trim())
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
    .slice(0, Math.max(0, limit));
}

/** Top part types by real catalogue frequency (same rule). */
export function topTypeChips(counts: Record<string, number>, limit = 8): FrequencyChip[] {
  return topModelChips(counts, limit);
}
