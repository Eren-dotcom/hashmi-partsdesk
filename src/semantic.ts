// ── Offline catalogue semantic layer (pure, no native deps) ───────────────────
// Natural-language catalogue search for Indian auto-parts shoppers:
// English / Hindi / Hinglish queries ("Swift ke brake pad", "Creta ka aage
// wala shocker", "brek pad swift" with a typo) are parsed into vehicle +
// position + part terms, expanded through a bundled synonym dictionary, run
// against FTS5, then re-ranked locally with exact-OEM > fitment > title >
// fuzzy > category/brand scoring. Every result carries why-matched reasons.
// This is deterministic string matching — no AI/embeddings are claimed.

export interface CompatRow {
  make: string;
  model: string;
  year: string;
  engine: string;
  fuel: string;
  /** Separate production-year bounds when the catalogue stores them split. */
  yearFrom?: string;
  yearTo?: string;
}

export interface CataloguePart {
  id: string;
  name: string;
  brand: string;
  category: string;
  oem: string;
  partNumber: string;
  barcode: string;
  price: number; // rupees (0 = unknown)
  mrp: number; // rupees (0 = unknown)
  imageUrl: string;
  source: string;
  fitmentText: string;
  description: string;
  /** Distinct part-type column when the DB stores it separately from category. */
  type?: string;
  /** Distinct subcategory column when present. */
  subcategory?: string;
  /** Direct year bounds from parts.year_from/year_to when the DB carries them
   *  (catalogue upgrade: filled on ~23.7k rows). Authoritative alongside
   *  compat/vehicle years — see partYearRanges. */
  yearFrom?: number | null;
  yearTo?: number | null;
  /** Fuel the part is for (parts.fuel; sparse — ~3.6k rows). '' = unknown. */
  fuel?: string;
  /** Hindi name/alias (parts.hindi_alias; ~7.7k rows) for semantic search. */
  hindiAlias?: string;
  /** Verification rank (parts.verified_rank): small ranking boost, verified
   *  first — capped far below exact-code tiers so it can never bury an
   *  exact OEM/part-number/barcode match. */
  verifiedRank?: number;
  /** HSN code when the catalogue carries it (else ''). */
  hsn?: string;
  /** Unit of measure when the catalogue carries it (else ''). */
  unit?: string;
  /** Model names this part fits (filled by the DB layer via compat join). */
  fitModels: string[];
  /** Make names this part fits. */
  fitMakes: string[];
  compat?: CompatRow[];
}

export interface ScoredPart {
  part: CataloguePart;
  score: number;
  reasons: string[];
  /** Human label when the part is also held in local inventory (never reorders). */
  inStockLabel: string | null;
  /** SHOP PRICE OVERRIDE: when this catalogue part is also in local
   *  inventory, the inventory selling price (set by the shop) wins over the
   *  catalogue price everywhere the part is shown. */
  inventoryPrice?: number;
  inventoryQty?: number;
  inventoryItemId?: string;
}

export interface ParsedQuery {
  raw: string;
  /** All meaningful tokens after stopword removal (vehicle/position removed). */
  partTokens: string[];
  /** Raw cleaned tokens (lowercase) for brand/category checks. */
  allTokens: string[];
  vehicleMake: string;
  vehicleModel: string;
  position: 'front' | 'rear' | 'left' | 'right' | '';
  isCodeLike: boolean;
  /** First year/range found in the raw text (2018, 2015-2018, 2015 onwards). */
  yearFrom?: number;
  yearTo?: number;
}

// ── Normalisation helpers ─────────────────────────────────────────────────────

/** Lowercase alphanumeric tokenisation (letters/digits kept, incl. Devanagari-ish Latin). */
export function tokenizeText(s: string): string[] {
  return (s || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}+]+/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

/** Code normalisation for exact matching: uppercase, alphanumerics only. */
export function normalizePartCode(s: string): string {
  return (s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

// ── Vehicle dictionary (common Indian cars; matching is alias-tolerant) ──────
// canonical model (lowercase, spaced) -> { make, aliases (compact, no spaces) }
interface ModelDef { make: string; aliases: string[] }
const MODELS: Record<string, ModelDef> = {
  'swift': { make: 'Maruti Suzuki', aliases: ['swift'] },
  'baleno': { make: 'Maruti Suzuki', aliases: ['baleno'] },
  'brezza': { make: 'Maruti Suzuki', aliases: ['brezza', 'vitara brezza', 'grandibrezza'] },
  'grand vitara': { make: 'Maruti Suzuki', aliases: ['grandvitara'] },
  'ignis': { make: 'Maruti Suzuki', aliases: ['ignis'] },
  'wagon r': { make: 'Maruti Suzuki', aliases: ['wagonr', 'wagon'] },
  'alto': { make: 'Maruti Suzuki', aliases: ['alto', 'altok10'] },
  'celerio': { make: 'Maruti Suzuki', aliases: ['celerio'] },
  'dzire': { make: 'Maruti Suzuki', aliases: ['dzire', 'swiftidzire'] },
  'aura': { make: 'Maruti', aliases: ['aura'] },
  'ciaz': { make: 'Maruti Suzuki', aliases: ['ciaz'] },
  'ertiga': { make: 'Maruti Suzuki', aliases: ['ertiga'] },
  'xl6': { make: 'Maruti Suzuki', aliases: ['xl6', 'xl6'] },
  's cross': { make: 'Maruti Suzuki', aliases: ['scross'] },
  'jimny': { make: 'Maruti Suzuki', aliases: ['jimny'] },
  'fronx': { make: 'Maruti Suzuki', aliases: ['fronx'] },
  'eeco': { make: 'Maruti Suzuki', aliases: ['eeco'] },
  'creta': { make: 'Hyundai', aliases: ['creta'] },
  'venue': { make: 'Hyundai', aliases: ['venue'] },
  'verna': { make: 'Hyundai', aliases: ['verna'] },
  'i20': { make: 'Hyundai', aliases: ['i20', 'elitei20'] },
  'grand i10': { make: 'Hyundai', aliases: ['grandi10', 'niosi10', 'nios'] },
  'alcazar': { make: 'Hyundai', aliases: ['alcazar'] },
  'tucson': { make: 'Hyundai', aliases: ['tucson'] },
  'santro': { make: 'Hyundai', aliases: ['santro'] },
  'seltos': { make: 'Kia', aliases: ['seltos'] },
  'sonet': { make: 'Kia', aliases: ['sonet'] },
  'carens': { make: 'Kia', aliases: ['carens'] },
  'carnival': { make: 'Kia', aliases: ['carnival'] },
  'nexon': { make: 'Tata', aliases: ['nexon'] },
  'punch': { make: 'Tata', aliases: ['punch'] },
  'harrier': { make: 'Tata', aliases: ['harrier'] },
  'safari': { make: 'Tata', aliases: ['safari'] },
  'altroz': { make: 'Tata', aliases: ['altroz'] },
  'tiago': { make: 'Tata', aliases: ['tiago'] },
  'tigor': { make: 'Tata', aliases: ['tigor'] },
  'scorpio': { make: 'Mahindra', aliases: ['scorpio', 'scorpion'] },
  'xuv700': { make: 'Mahindra', aliases: ['xuv700', 'xuv7o0'] },
  'xuv500': { make: 'Mahindra', aliases: ['xuv500'] },
  'xuv300': { make: 'Mahindra', aliases: ['xuv300', '3xo'] },
  'thar': { make: 'Mahindra', aliases: ['thar'] },
  'bolero': { make: 'Mahindra', aliases: ['bolero'] },
  'marazzo': { make: 'Mahindra', aliases: ['marazzo'] },
  'kuv100': { make: 'Mahindra', aliases: ['kuv100'] },
  'innova': { make: 'Toyota', aliases: ['innova', 'crysta', 'innovacrysta'] },
  'fortuner': { make: 'Toyota', aliases: ['fortuner'] },
  'glanza': { make: 'Toyota', aliases: ['glanza'] },
  'urban cruiser': { make: 'Toyota', aliases: ['urbancruiser', 'hyryder'] },
  'camry': { make: 'Toyota', aliases: ['camry'] },
  'hilux': { make: 'Toyota', aliases: ['hilux'] },
  'city': { make: 'Honda', aliases: ['city'] },
  'amaze': { make: 'Honda', aliases: ['amaze'] },
  'elevate': { make: 'Honda', aliases: ['elevate'] },
  'jazz': { make: 'Honda', aliases: ['jazz'] },
  'wrv': { make: 'Honda', aliases: ['wrv'] },
  'civic': { make: 'Honda', aliases: ['civic'] },
  'taigun': { make: 'Volkswagen', aliases: ['taigun'] },
  'virtus': { make: 'Volkswagen', aliases: ['virtus'] },
  'polo': { make: 'Volkswagen', aliases: ['polo'] },
  'vento': { make: 'Volkswagen', aliases: ['vento'] },
  'tiguan': { make: 'Volkswagen', aliases: ['tiguan'] },
  'kushaq': { make: 'Skoda', aliases: ['kushaq'] },
  'slavia': { make: 'Skoda', aliases: ['slavia'] },
  'octavia': { make: 'Skoda', aliases: ['octavia'] },
  'kodiaq': { make: 'Skoda', aliases: ['kodiaq'] },
  'rapid': { make: 'Skoda', aliases: ['rapid'] },
  'superb': { make: 'Skoda', aliases: ['superb'] },
  'hector': { make: 'MG', aliases: ['hector'] },
  'astor': { make: 'MG', aliases: ['astor'] },
  'zs': { make: 'MG', aliases: ['zs'] },
  'comet': { make: 'MG', aliases: ['comet'] },
  'duster': { make: 'Renault', aliases: ['duster'] },
  'kwid': { make: 'Renault', aliases: ['kwid'] },
  'triber': { make: 'Renault', aliases: ['triber'] },
  'kiger': { make: 'Renault', aliases: ['kiger'] },
  'magnite': { make: 'Nissan', aliases: ['magnite'] },
  'kicks': { make: 'Nissan', aliases: ['kicks'] },
  'terrano': { make: 'Nissan', aliases: ['terrano'] },
  'ecosport': { make: 'Ford', aliases: ['ecosport'] },
  'endeavour': { make: 'Ford', aliases: ['endeavour', 'everest'] },
  'figo': { make: 'Ford', aliases: ['figo'] },
  'freestyle': { make: 'Ford', aliases: ['freestyle'] },
  'compass': { make: 'Jeep', aliases: ['compass'] },
  'wrangler': { make: 'Jeep', aliases: ['wrangler'] },
  'meridian': { make: 'Jeep', aliases: ['meridian'] },
  'gurkha': { make: 'Force', aliases: ['gurkha'] },
};
const MAKE_SYNONYMS: Array<[string, string[]]> = [
  ['Maruti Suzuki', ['maruti', 'suzuki', 'maruti suzuki']],
  ['Hyundai', ['hyundai']],
  ['Kia', ['kia']],
  ['Tata', ['tata']],
  ['Mahindra', ['mahindra']],
  ['Toyota', ['toyota']],
  ['Honda', ['honda']],
  ['Volkswagen', ['volkswagen', 'vw']],
  ['Skoda', ['skoda']],
  ['MG', ['mg']],
  ['Renault', ['renault']],
  ['Nissan', ['nissan']],
  ['Ford', ['ford']],
  ['Jeep', ['jeep']],
];

const STOPWORDS = new Set([
  'ke', 'ka', 'ki', 'wala', 'wali', 'walaa', 'chahiye', 'chaiye', 'mujhe', 'mera', 'meri', 'mere',
  'hai', 'hain', 'mein', 'me', 'mai', 'aur', 'ya', 'ko', 'se', 'par', 'pe', 'ji', 'bhai', 'arre',
  'zara', 'lagwao', 'lagwana', 'dalna', 'daalo', 'dena', 'please', 'plz', 'ka', 'ki',
  'for', 'the', 'a', 'an', 'of', 'to', 'in', 'on', 'and', 'or', 'is', 'my',
  'car', 'gadi', 'gaadi', 'vehicle', 'auto',
]);

const POSITION_WORDS: Record<string, ParsedQuery['position']> = {
  front: 'front', aage: 'front', aagla: 'front', agla: 'front', agle: 'front',
  rear: 'rear', back: 'rear', peeche: 'rear', pichla: 'rear', pichle: 'rear', peechla: 'rear', pichhla: 'rear',
  left: 'left', baayein: 'left', baein: 'left', bayein: 'left', baaye: 'left',
  right: 'right', daayein: 'right', daein: 'right', dayein: 'right',
};

export function parseCatalogueQuery(rawInput: string): ParsedQuery {
  const raw = (rawInput || '').trim();
  const tokens = tokenizeText(raw);
  const compact = tokens.join('');
  const allTokens = tokens;

  // Vehicle model: longest compact-alias hit wins (avoids 'polo' inside longer words only
  // when a longer alias also matches; compact substring is the standard trick for
  // queries like "swiftkebrakepad" typed without spaces).
  let vehicleModel = '';
  let vehicleMake = '';
  let bestLen = 0;
  for (const [model, def] of Object.entries(MODELS)) {
    for (const alias of def.aliases) {
      const a = alias.replace(/\s+/g, '');
      if (a.length >= 4 && compact.includes(a) && a.length > bestLen) {
        bestLen = a.length;
        vehicleModel = model;
        vehicleMake = def.make;
      }
    }
  }
  if (!vehicleMake) {
    for (const [make, aliases] of MAKE_SYNONYMS) {
      for (const a of aliases) {
        const parts = a.split(/\s+/);
        const hit = parts.length > 1
          ? tokens.join(' ').includes(a)
          : (a.length >= 4 ? tokens.includes(a) : tokens.includes(a));
        if (hit) { vehicleMake = make; break; }
      }
      if (vehicleMake) break;
    }
  }

  // Position: first position word wins.
  let position: ParsedQuery['position'] = '';
  for (const t of tokens) {
    const p = POSITION_WORDS[t];
    if (p) { position = p; break; }
  }

  // Part tokens: drop stopwords, position words and vehicle tokens.
  const vehicleTokens = new Set<string>();
  if (vehicleModel) vehicleModel.split(/\s+/).forEach((t) => vehicleTokens.add(t));
  if (vehicleMake) vehicleMake.toLowerCase().split(/\s+/).forEach((t) => vehicleTokens.add(t));
  for (const [make, aliases] of MAKE_SYNONYMS) {
    if (make === vehicleMake) aliases.forEach((a) => a.split(/\s+/).forEach((t) => vehicleTokens.add(t)));
  }
  const partTokens = tokens.filter(
    (t) => !STOPWORDS.has(t) && !vehicleTokens.has(t) && !POSITION_WORDS[t] && !isYearToken(t),
  );

  const isCodeLike =
    tokens.length === 1 && /^[a-z0-9][a-z0-9\-]{4,}$/i.test(raw.trim()) && !vehicleModel;

  const yr = extractYearRangesFromText(raw)[0];
  return {
    raw, partTokens, allTokens, vehicleMake, vehicleModel, position, isCodeLike,
    yearFrom: yr ? yr.yearFrom : undefined,
    yearTo: yr ? yr.yearTo : undefined,
  };
}

// ── Synonym dictionary (canonical -> aliases; matching is bidirectional) ──────
const SYNONYM_GROUPS: Array<[string, string[]]> = [
  ['shock absorber', ['shocker', 'shockers', 'damper', 'strut', 'absorber', 'shock', 'shocks']],
  ['brake pad', ['disc pad', 'discpad', 'brake pads', 'brakepads']],
  ['brake disc', ['disc brake', 'brake rotor', 'brakedisc', 'rotor', 'disc']],
  ['clutch plate', ['clutchplate', 'clutch set', 'clutches']],
  ['pressure plate', ['pressureplate']],
  ['air filter', ['aircleaner', 'air cleaner', 'hawa filter', 'hawafilter']],
  ['oil filter', ['oilfilter', 'tel filter']],
  ['fuel filter', ['fuelfilter', 'petrol filter', 'diesel filter']],
  ['cabin filter', ['ac filter', 'pollen filter', 'acfilter']],
  ['headlight', ['headlamp', 'head lamp', 'headlight assembly']],
  ['tail light', ['taillight', 'tail lamp', 'backlight', 'back light']],
  ['fog lamp', ['foglight', 'fog lamp']],
  ['radiator', ['radiator core', 'radiatorfan']],
  ['condenser', ['ac condenser']],
  ['compressor', ['ac compressor']],
  ['alternator', ['dyno']],
  ['starter motor', ['starter', 'self motor', 'self', 'selfmotor']],
  ['battery', ['cell']],
  ['spark plug', ['sparkplug']],
  ['ignition coil', ['coil', 'ignition']],
  ['fuel pump', ['petrol pump', 'diesel pump', 'fuelpump']],
  ['water pump', ['waterpump', 'coolant pump']],
  ['timing belt', ['timingbelt']],
  ['fan belt', ['fanbelt', 'serpentine belt', 'drive belt']],
  ['belt', ['v belt', 'vbelt']],
  ['horn', ['horn pair']],
  ['wiper', ['wiper blade', 'wiper blades', 'wiperblade']],
  ['side mirror', ['orvm', 'mirror', 'door mirror']],
  ['bonnet', ['hood', 'engine hood']],
  ['dickey', ['dickey lid', 'trunk', 'boot lid', 'bootlid', 'diggi', 'deggi']],
  ['silencer', ['muffler', 'exhaust', 'exhaust pipe']],
  ['catalytic converter', ['catcon', 'converter']],
  ['axle', ['axle shaft', 'driveshaft', 'drive shaft']],
  ['cv joint', ['cvjoint']],
  ['wheel bearing', ['hub bearing', 'bearing']],
  ['brake drum', ['drum']],
  ['master cylinder', ['brake master cylinder', 'mc']],
  ['wheel cylinder', ['slave cylinder']],
  ['tie rod', ['tierod', 'steering rod']],
  ['ball joint', ['balljoint']],
  ['stabilizer link', ['stabiliser link', 'link rod', 'balance rod']],
  ['control arm', ['lower arm', 'suspension arm', 'wishbone', 'arm bush']],
  ['bush', ['silent bush', 'silentbush', 'rubber bush']],
  ['angle', ['angle bracket']],
  ['engine mount', ['mount', 'mounting', 'engine mounting']],
  ['gearbox', ['transmission', 'gear box', 'gearbox mount']],
  ['flywheel', ['fly wheel']],
  ['thrust bearing', ['release bearing', 'clutch bearing']],
  ['tyre', ['tire', 'taayar', 'chakka', 'pahiya']],
  ['wheel rim', ['rim', 'steel rim', 'alloy wheel', 'alloywheel']],
  ['wheel', ['steel wheel']],
  ['hub', ['wheel hub']],
  ['caliper', ['brake caliper']],
  ['brake shoe', ['shoe', 'brake shoes']],
  ['lining', ['brake lining']],
  ['gasket', ['head gasket', 'gasket set']],
  ['seal', ['oil seal', 'oring', 'o ring']],
  ['thermostat', ['thermostat valve']],
  ['sensor', ['sensors']],
  ['ecu', ['ecm', 'engine computer']],
  ['indicator', ['blinker', 'indicator lamp']],
  ['reflector', ['reflectors']],
  ['grille', ['grill', 'front grille']],
  ['mudflap', ['mud flap', 'mud']],
  ['floor mat', ['mat', 'carpet', 'floor carpet']],
  ['wiper motor', ['wiper motor']],
  ['power window motor', ['window motor', 'power window']],
  ['door handle', ['handle']],
  ['clutch cable', ['cable']],
  ['accelerator cable', ['race cable', 'throttle cable']],
  ['head gasket', ['hgasket']],
  ['oil seal', ['seal kit']],
  ['tie rod end', ['rod end']],
  ['king pin', ['kingpin']],
  ['universal joint', ['ujoint', 'u joint', 'cross joint']],
  ['fuel injector', ['injector', 'nozzle']],
  ['glow plug', ['heater plug']],
  ['pre filter', ['prefilter', 'sediment filter']],
  ['oxygen sensor', ['o2 sensor', 'lambda sensor']],
  ['abs sensor', ['wheel speed sensor']],
  ['speed sensor', ['speedometer sensor']],
  ['temperature gauge', ['temp gauge']],
  ['fuel gauge', ['petrol meter']],
  ['speedometer', ['meter', 'speedo']],
  ['rpm meter', ['tachometer']],
  ['ac blower', ['blower', 'blower motor']],
  ['cooling fan', ['radiator fan', 'engine fan']],
  ['intercooler', ['intercoller', 'charge cooler']],
  ['turbocharger', ['turbo']],
  ['efi system', ['efi']],
  ['carburetor', ['carb']],
  ['dashpot', ['dash pot']],
];

/** token/phrase -> "canonical|alias" group index for expansion + labelling. */
const SYN_INDEX = new Map<string, { canonical: string; members: string[] }>();
for (const [canonical, aliases] of SYNONYM_GROUPS) {
  const members = [canonical, ...aliases];
  for (const m of members) SYN_INDEX.set(m, { canonical, members });
}

/** Canonical form of a token/phrase when it belongs to a synonym group. */
export function synonymCanonical(term: string): string | null {
  const g = SYN_INDEX.get((term || '').toLowerCase().trim());
  return g ? g.canonical : null;
}

/** All phrases for a group (canonical first), de-duplicated. */
export function synonymMembers(term: string): string[] {
  const g = SYN_INDEX.get((term || '').toLowerCase().trim());
  return g ? [...new Set(g.members)] : [];
}

/**
 * Builds an FTS5 MATCH expression from a parsed query:
 * each part token becomes a prefix term, expanded with its synonym group as
 * an OR of exact phrases/prefixes; groups are ANDed; position is added as a
 * plain term. Tokens are sanitised (FTS operators/ quotes can never break
 * out) — this string is only ever used as a bound MATCH parameter.
 */
export function buildFtsQuery(parsed: ParsedQuery): string {
  const esc = (t: string) => t.replace(/"/g, '""');
  const phrase = (t: string) => `"${esc(t)}"`;
  const parts: string[] = [];
  const usedCanonicals = new Set<string>();
  // Multiword first: check consecutive token pairs against the dictionary
  // ("brake pad", "shock absorber", "air filter" typed as two words).
  const toks = parsed.partTokens;
  const consumed = new Set<number>();
  for (let i = 0; i + 1 < toks.length; i++) {
    const pair = `${toks[i]} ${toks[i + 1]}`;
    const g = SYN_INDEX.get(pair);
    if (g && !usedCanonicals.has(g.canonical)) {
      usedCanonicals.add(g.canonical);
      consumed.add(i); consumed.add(i + 1);
      parts.push(`(${g.members.map((m) => (m.includes(' ') ? phrase(m) : `${esc(m)}*`)).join(' OR ')})`);
    }
  }
  for (let i = 0; i < toks.length; i++) {
    if (consumed.has(i)) continue;
    const t = toks[i];
    const g = SYN_INDEX.get(t);
    if (g && !usedCanonicals.has(g.canonical)) {
      usedCanonicals.add(g.canonical);
      parts.push(`(${g.members.map((m) => (m.includes(' ') ? phrase(m) : `${esc(m)}*`)).join(' OR ')})`);
    } else if (!g) {
      parts.push(`"${esc(t)}"*`);
    }
  }
  if (parsed.position) parts.push(`"${parsed.position}"*`);
  // NOTE: vehicle terms are deliberately NOT added to FTS — fitment lives in
  // compat/vehicles, not in the FTS columns; vehicle ranking happens in JS.
  return parts.join(' ');
}

// ── Fuzzy helpers (bounded; low-end safe) ─────────────────────────────────────

/** Bounded Levenshtein distance (early-exit above max). Small strings only. */
export function editDistance(a: string, b: string, max = 2): number {
  const la = a.length, lb = b.length;
  if (Math.abs(la - lb) > max) return max + 1;
  if (!la) return lb;
  if (!lb) return la;
  let prev = new Array<number>(lb + 1);
  let cur = new Array<number>(lb + 1);
  for (let j = 0; j <= lb; j++) prev[j] = j;
  for (let i = 1; i <= la; i++) {
    cur[0] = i;
    let rowMin = cur[0];
    for (let j = 1; j <= lb; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (cur[j] < rowMin) rowMin = cur[j];
    }
    if (rowMin > max) return max + 1;
    [prev, cur] = [cur, prev];
  }
  return prev[lb];
}

/** Character-trigram Dice coefficient 0..1 (typo tolerance signal). */
export function trigramDice(a: string, b: string): number {
  const grams = (s: string) => {
    const t = `  ${s}  `;
    const set = new Set<string>();
    for (let i = 0; i + 3 <= t.length; i++) set.add(t.slice(i, i + 3));
    return set;
  };
  const A = grams(a), B = grams(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  A.forEach((g) => { if (B.has(g)) inter++; });
  return (2 * inter) / (A.size + B.size);
}


// ── Catalogue filters (v1.2.1): Year / Type / Model / Part brand / Vehicle brand ──
// ONE shared filter model for the Catalogue screen, Inventory catalogue hits
// and the scanner waterfall (via catalogue.ts). Filters combine AND-style
// across groups and with the semantic query text. Explicitly selected filters
// always win over filters parsed out of free text; parsed ones are shown as
// removable chips (dismissed by key).
//
// Year matching rule: a part matches a year/range if ANY of its compat
// entries covers it (compat year text, or compat year_from/year_to), OR a
// linked vehicle's year_from <= year <= year_to, OR its fitment text clearly
// indicates that year/range. Open-ended ranges ('2015-', '2015 onwards',
// 'since 2015') mean yearFrom=2015 with no upper bound; 'up to 2020' means no
// lower bound. A selected range matches when the ranges overlap. A part with
// NO year information anywhere does not match a year filter.

export interface YearRange { yearFrom?: number; yearTo?: number }

export interface CatalogueFilterState {
  /** Part category / subcategory / type (distinct catalogue values). */
  type?: string;
  /** Part/manufacturer brand (parts.brand) — NOT the vehicle make. */
  partBrand?: string;
  /** Vehicle make/brand (vehicles.make) — NOT the part brand. */
  vehicleBrand?: string;
  /** Vehicle model name (vehicles.model). */
  model?: string;
  yearFrom?: number;
  /** Undefined yearTo with yearFrom set = open-ended ('2015 onwards'). */
  yearTo?: number;
  /** Fuel (parts.fuel): petrol/diesel/CNG/electric/hybrid. Rows without a
   *  recorded fuel do NOT match an active fuel filter (honest sparsity). */
  fuel?: string;
}

/** Canonical fuel vocabulary (search tokens map onto these). */
export const CATALOGUE_FUELS = ['Petrol', 'Diesel', 'CNG', 'Electric', 'Hybrid'];
const FUEL_TOKENS: Record<string, string> = {
  petrol: 'Petrol', diesel: 'Diesel', cng: 'CNG', electric: 'Electric', ev: 'Electric', hybrid: 'Hybrid',
};
export function canonicalFuelToken(w: string): string | undefined {
  const t = (w || '').trim().toLowerCase();
  return FUEL_TOKENS[t];
}
export type CatalogueFilters = CatalogueFilterState;

export interface CatalogueFilterInput extends CatalogueFilterState {
  category?: string; // legacy alias for type (v1.2.0 option name)
  brand?: string; // legacy alias for partBrand
  make?: string; // legacy alias for vehicleBrand
  year?: number | string;
}

const YEAR_MIN = 1950;
const YEAR_MAX = 2035;
function validYearNum(y: number): boolean {
  return Number.isInteger(y) && y >= YEAR_MIN && y <= YEAR_MAX;
}
export function isYearToken(t: string): boolean {
  return /^(19|20)\d\d$/.test(t || '') && validYearNum(parseInt(t, 10));
}
function intYear(v: unknown): number | undefined {
  const m = String(v ?? '').match(/\b(19\d{2}|20\d{2})\b/);
  if (!m) return undefined;
  const y = parseInt(m[1], 10);
  return validYearNum(y) ? y : undefined;
}

/** Parse a single year value/range text: '2018', '2011-2023', '2015-', '2015 onwards', 'since 2015', 'up to 2020'. */
export function parseYearRange(value: string | number | null | undefined): YearRange | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return validYearNum(value) ? { yearFrom: value, yearTo: value } : null;
  const s = String(value).toLowerCase().trim();
  if (!s) return null;
  const years: number[] = [];
  const re = /\b(19\d{2}|20\d{2})\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s)) !== null) {
    const y = parseInt(m[1], 10);
    if (validYearNum(y)) years.push(y);
  }
  if (!years.length) return null;
  if (years.length >= 2) {
    const a = years[0], b = years[1];
    return { yearFrom: Math.min(a, b), yearTo: Math.max(a, b) };
  }
  const y = years[0];
  if (/\bonwards?\b|\bupwards?\b|\bsince\b|and above|\+\s*$/.test(s) || /(19\d{2}|20\d{2})\s*-\s*$/.test(s)) {
    return { yearFrom: y };
  }
  if (/\bup to\b|\buntil\b|\bbefore\b/.test(s)) return { yearTo: y };
  return { yearFrom: y, yearTo: y };
}

/** Every year/range clearly indicated in free text (fitment strings, vehicle year text). */
export function extractYearRangesFromText(text: string): YearRange[] {
  const s = (text || '').toLowerCase();
  if (!s) return [];
  const found: Array<{ y: number; i: number; e: number }> = [];
  const re = /\b(19\d{2}|20\d{2})\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s)) !== null) {
    const y = parseInt(m[1], 10);
    if (validYearNum(y)) found.push({ y, i: m.index, e: m.index + m[0].length });
  }
  const out: YearRange[] = [];
  for (let k = 0; k < found.length; k++) {
    const cur = found[k];
    const next = found[k + 1];
    const before = s.slice(Math.max(0, cur.i - 10), cur.i);
    if (next) {
      const between = s.slice(cur.e, next.i);
      if (/^[\s]*(?:-|–|—|\bto\b)[\s]*$/.test(between)) {
        out.push({ yearFrom: Math.min(cur.y, next.y), yearTo: Math.max(cur.y, next.y) });
        k++;
        continue;
      }
    }
    const after = s.slice(cur.e, cur.e + 14);
    if (/^\s*(?:onwards?|onward|upwards?|and above|\+)/.test(after) || /\bsince\s*$/.test(before)) {
      out.push({ yearFrom: cur.y });
    } else if (/\bup to\s*$/.test(before) || /\buntil\s*$/.test(before)) {
      out.push({ yearTo: cur.y });
    } else if (/^\s*-\s*(?:$|[^0-9])/.test(after)) {
      out.push({ yearFrom: cur.y });
    } else {
      out.push({ yearFrom: cur.y, yearTo: cur.y });
    }
  }
  return out;
}

export function yearRangeOverlaps(a: YearRange, b: YearRange): boolean {
  const aFrom = a.yearFrom ?? Number.NEGATIVE_INFINITY;
  const aTo = a.yearTo ?? Number.POSITIVE_INFINITY;
  const bFrom = b.yearFrom ?? Number.NEGATIVE_INFINITY;
  const bTo = b.yearTo ?? Number.POSITIVE_INFINITY;
  return aFrom <= bTo && bFrom <= aTo;
}

/** All year ranges a part declares: compat entries first, then fitment text. */
export function partYearRanges(part: CataloguePart): YearRange[] {
  const out: YearRange[] = [];
  // DIRECT parts.year_from/year_to (catalogue upgrade) — authoritative when
  // present, alongside compat/vehicle/fitment years (OR semantics).
  const dyf = intYear(part.yearFrom ?? undefined);
  const dyt = intYear(part.yearTo ?? undefined);
  if (dyf !== undefined || dyt !== undefined) out.push({ yearFrom: dyf, yearTo: dyt });
  for (const c of part.compat || []) {
    const f = intYear(c.yearFrom);
    const t = intYear(c.yearTo);
    if (f !== undefined || t !== undefined) out.push({ yearFrom: f, yearTo: t });
    if (c.year) {
      const r = parseYearRange(c.year);
      if (r) out.push(r);
    }
  }
  for (const r of extractYearRangesFromText(part.fitmentText || '')) out.push(r);
  return out;
}

export function partMatchesYearFilter(part: CataloguePart, filterRange: YearRange): boolean {
  if (filterRange.yearFrom === undefined && filterRange.yearTo === undefined) return true;
  const ranges = partYearRanges(part);
  if (!ranges.length) return false;
  return ranges.some((r) => yearRangeOverlaps(r, filterRange));
}

/** Effective catalogue "type" of a part: subcategory, else type, else category. */
export function cataloguePartType(part: CataloguePart): string {
  return part.subcategory || part.type || part.category || '';
}

function cleanFilterStr(v: string | undefined): string | undefined {
  const t = (v || '').trim();
  return t ? t : undefined;
}

/** Canonicalises legacy (category/brand/make/year) and current filter inputs. */
export function normalizeCatalogueFilters(input?: CatalogueFilterInput | null): CatalogueFilterState {
  if (!input) return {};
  let yf = typeof input.yearFrom === 'number' && validYearNum(input.yearFrom) ? input.yearFrom : undefined;
  let yt = typeof input.yearTo === 'number' && validYearNum(input.yearTo) ? input.yearTo : undefined;
  if (input.year !== undefined && input.year !== null && (yf === undefined || yt === undefined)) {
    const r = parseYearRange(input.year as string | number);
    if (r) {
      if (yf === undefined) yf = r.yearFrom;
      if (yt === undefined) yt = r.yearTo;
    }
  }
  if (yf !== undefined && yt !== undefined && yf > yt) { const tmp = yf; yf = yt; yt = tmp; }
  const out: CatalogueFilterState = {};
  const type = cleanFilterStr(input.type ?? input.category);
  if (type) out.type = type;
  const partBrand = cleanFilterStr(input.partBrand ?? input.brand);
  if (partBrand) out.partBrand = partBrand;
  const vehicleBrand = cleanFilterStr(input.vehicleBrand ?? input.make);
  if (vehicleBrand) out.vehicleBrand = vehicleBrand;
  const model = cleanFilterStr(input.model);
  if (model) out.model = model;
  const fuel = cleanFilterStr(input.fuel);
  if (fuel) out.fuel = canonicalFuelToken(fuel) || fuel;
  if (yf !== undefined) out.yearFrom = yf;
  if (yt !== undefined) out.yearTo = yt;
  return out;
}

export function hasCatalogueFilters(input?: CatalogueFilterInput | null): boolean {
  const f = normalizeCatalogueFilters(input);
  return !!(f.type || f.partBrand || f.vehicleBrand || f.model || f.fuel || f.yearFrom !== undefined || f.yearTo !== undefined);
}

export type CatalogueFilterKey = 'year' | 'type' | 'partBrand' | 'vehicleBrand' | 'model' | 'fuel';
export const ALL_CATALOGUE_FILTER_KEYS: CatalogueFilterKey[] = ['year', 'type', 'partBrand', 'vehicleBrand', 'model', 'fuel'];
const FILTER_LABELS: Record<CatalogueFilterKey, string> = {
  year: 'Year', type: 'Type', partBrand: 'Part brand', vehicleBrand: 'Vehicle brand', model: 'Model', fuel: 'Fuel',
};
export interface AppliedCatalogueFilter {
  key: CatalogueFilterKey;
  label: string;
  value: string;
  source: 'explicit' | 'text';
}
function hasYear(f: CatalogueFilterState): boolean {
  return f.yearFrom !== undefined || f.yearTo !== undefined;
}
export function formatCatalogueYearRange(range: YearRange): string {
  if (range.yearFrom !== undefined && range.yearTo !== undefined) {
    return range.yearFrom === range.yearTo ? `${range.yearFrom}` : `${range.yearFrom}-${range.yearTo}`;
  }
  if (range.yearFrom !== undefined) return `${range.yearFrom} onwards`;
  if (range.yearTo !== undefined) return `up to ${range.yearTo}`;
  return '';
}
function filterValueForKey(f: CatalogueFilterState, key: CatalogueFilterKey): string | undefined {
  switch (key) {
    case 'year': return hasYear(f) ? formatCatalogueYearRange(f) : undefined;
    case 'type': return f.type;
    case 'partBrand': return f.partBrand;
    case 'vehicleBrand': return f.vehicleBrand;
    case 'model': return f.model;
    case 'fuel': return f.fuel;
  }
}
function copyFilterKey(to: CatalogueFilterState, from: CatalogueFilterState, key: CatalogueFilterKey): void {
  if (key === 'year') {
    if (from.yearFrom !== undefined) to.yearFrom = from.yearFrom;
    if (from.yearTo !== undefined) to.yearTo = from.yearTo;
  } else if (key === 'type' && from.type) to.type = from.type;
  else if (key === 'partBrand' && from.partBrand) to.partBrand = from.partBrand;
  else if (key === 'vehicleBrand' && from.vehicleBrand) to.vehicleBrand = from.vehicleBrand;
  else if (key === 'model' && from.model) to.model = from.model;
  else if (key === 'fuel' && from.fuel) to.fuel = from.fuel;
}

/**
 * Explicitly selected filters win over text-parsed ones, key by key.
 * Dismissed keys (user tapped ✕ on a text-parsed chip) drop the parsed value.
 */
export function resolveCatalogueFilters(
  explicitInput?: CatalogueFilterInput | null,
  parsedInput?: CatalogueFilterInput | null,
  dismissedKeys: string[] = [],
): { filters: CatalogueFilterState; chips: AppliedCatalogueFilter[] } {
  const explicit = normalizeCatalogueFilters(explicitInput);
  const parsed = normalizeCatalogueFilters(parsedInput);
  const dismissed = new Set(dismissedKeys);
  const filters: CatalogueFilterState = {};
  const chips: AppliedCatalogueFilter[] = [];
  for (const key of ALL_CATALOGUE_FILTER_KEYS) {
    const ev = filterValueForKey(explicit, key);
    if (ev !== undefined) {
      copyFilterKey(filters, explicit, key);
      chips.push({ key, label: FILTER_LABELS[key], value: ev, source: 'explicit' });
    } else if (!dismissed.has(key)) {
      const pv = filterValueForKey(parsed, key);
      if (pv !== undefined) {
        copyFilterKey(filters, parsed, key);
        chips.push({ key, label: FILTER_LABELS[key], value: pv, source: 'text' });
      }
    }
  }
  return { filters, chips };
}

export function describeCatalogueFilters(input?: CatalogueFilterInput | null): string[] {
  return resolveCatalogueFilters(input).chips.map((c) => `${c.label}: ${c.value}`);
}

/** Human lines for the zero-results state, naming the likely culprits. */
export function describeCatalogueEmptySearch(chips: AppliedCatalogueFilter[], remainingText = ''): string[] {
  const lines: string[] = [];
  if (remainingText.trim()) lines.push(`Search text "${remainingText.trim()}" with these filters found no parts:`);
  for (const c of chips) {
    lines.push(`${c.label}: ${c.value} (${c.source === 'text' ? 'matched in your search text' : 'selected filter'})`);
  }
  if (chips.length) lines.push('Remove one filter above, or tap Clear all filters, to widen the search.');
  return lines;
}

// ── Pure filter matching (shared by Catalogue / Inventory / scanner) ─────────

function stemToken(t: string): string {
  return t.length > 3 && t.endsWith('s') ? t.slice(0, -1) : t;
}
function stemmedTokenSet(s: string): Set<string> {
  return new Set(tokenizeText(s).map(stemToken));
}
/** True when candidate phrase covers every (stemmed) token of the filter phrase. */
function phraseMatches(candidate: string, filterPhrase: string): boolean {
  if (!candidate || !filterPhrase) return false;
  if (normalizePartCode(candidate) === normalizePartCode(filterPhrase)) return true;
  const cand = stemmedTokenSet(candidate);
  const need = tokenizeText(filterPhrase).map(stemToken);
  return need.length > 0 && need.every((t) => cand.has(t));
}

export function partMatchesFilters(part: CataloguePart, input?: CatalogueFilterInput | null): boolean {
  const f = normalizeCatalogueFilters(input);
  if (f.type) {
    const cands = [part.category, part.type, part.subcategory].filter(Boolean) as string[];
    if (!cands.some((c) => phraseMatches(c, f.type as string))) return false;
  }
  if (f.partBrand) {
    if (!phraseMatches(part.brand || '', f.partBrand)) return false;
  }
  if (f.vehicleBrand) {
    const vb = f.vehicleBrand;
    const cands = [
      ...(part.fitMakes || []),
      ...((part.compat || []).map((c) => c.make)),
    ].filter(Boolean);
    if (!cands.some((c) => phraseMatches(c, vb)) && !phraseMatches(part.fitmentText || '', vb)) return false;
  }
  if (f.model) {
    const mdl = f.model;
    const cands = [
      ...(part.fitModels || []),
      ...((part.compat || []).map((c) => c.model)),
    ].filter(Boolean);
    if (!cands.some((c) => phraseMatches(c, mdl)) && !phraseMatches(part.fitmentText || '', mdl)) return false;
  }
  if (f.fuel) {
    // Fuel data is sparse (~3.6k rows on parts): a part with NO recorded fuel
    // cannot claim to match — honest exclusion rather than a guessed fit.
    // Compat-row fuels count as recorded data when present.
    const fuels = [part.fuel || '', ...((part.compat || []).map((c) => c.fuel || ''))].filter(Boolean);
    if (!fuels.some((fu) => normalizePartCode(fu) === normalizePartCode(f.fuel as string))) return false;
  }
  if (hasYear(f) && !partMatchesYearFilter(part, f)) return false;
  return true;
}

// ── Free-text filter extraction ───────────────────────────────────────────────

export interface CatalogueKnownValues {
  partBrands?: string[];
  types?: string[];
  vehicleBrands?: string[];
  models?: string[];
  fuels?: string[];
}
export interface CatalogueTextFilterExtraction {
  filters: CatalogueFilterState;
  partTokens: string[];
  remainingText: string;
  chips: AppliedCatalogueFilter[];
}

function knownValueMatch(list: string[] | undefined, canonical: string): string | undefined {
  if (!list || !list.length) return undefined;
  const target = normalizePartCode(canonical);
  return list.find((v) => normalizePartCode(v) === target);
}

/**
 * Pulls Year / Model / Vehicle brand / Part brand / Type out of free text
 * (e.g. "2018 Swift brake pad Bosch" -> year 2018, model Swift, part brand
 * Bosch, leaving "brake pad"). Known-value lists come from the actual
 * catalogue facets; when a word matches both a part brand and a vehicle
 * brand, the part brand wins (per spec) and the chip stays removable.
 * Code-like queries (a lone part/OEM number) are never mined for filters.
 */
export function extractCatalogueTextFilters(
  rawInput: string,
  known: CatalogueKnownValues = {},
): CatalogueTextFilterExtraction {
  const parsed = parseCatalogueQuery(rawInput);
  if (parsed.isCodeLike) {
    return { filters: {}, partTokens: parsed.partTokens, remainingText: parsed.partTokens.join(' '), chips: [] };
  }
  const tokens = parsed.allTokens;
  const consumed = new Set<number>();
  const filters: CatalogueFilterState = {};
  const setYearOnce = (r: YearRange) => {
    if (filters.yearFrom === undefined && filters.yearTo === undefined) {
      if (r.yearFrom !== undefined) filters.yearFrom = r.yearFrom;
      if (r.yearTo !== undefined) filters.yearTo = r.yearTo;
    }
  };

  // Year tokens / ranges (token-level; '-' is lost by tokenisation, so an
  // open "2015-" is detected on the raw string too).
  const rawLower = (rawInput || '').toLowerCase();
  const openDashYears = new Set<number>();
  {
    const re = /\b(19\d{2}|20\d{2})\s*-\s*(?![0-9])/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(rawLower)) !== null) {
      const y = parseInt(m[1], 10);
      if (validYearNum(y)) openDashYears.add(y);
    }
  }
  for (let i = 0; i < tokens.length; i++) {
    const y = isYearToken(tokens[i]) ? parseInt(tokens[i], 10) : NaN;
    if (!y) continue;
    const nextY = i + 1 < tokens.length && isYearToken(tokens[i + 1]) ? parseInt(tokens[i + 1], 10) : NaN;
    const toY = tokens[i + 1] === 'to' && i + 2 < tokens.length && isYearToken(tokens[i + 2]) ? parseInt(tokens[i + 2], 10) : NaN;
    if (toY) {
      setYearOnce({ yearFrom: Math.min(y, toY), yearTo: Math.max(y, toY) });
      consumed.add(i); consumed.add(i + 1); consumed.add(i + 2); i += 2;
    } else if (nextY) {
      setYearOnce({ yearFrom: Math.min(y, nextY), yearTo: Math.max(y, nextY) });
      consumed.add(i); consumed.add(i + 1); i += 1;
    } else if (tokens[i + 1] && ['onwards', 'onward', 'upwards', 'upward'].includes(tokens[i + 1])) {
      setYearOnce({ yearFrom: y });
      consumed.add(i); consumed.add(i + 1); i += 1;
    } else if (i > 0 && tokens[i - 1] === 'since') {
      setYearOnce({ yearFrom: y });
      consumed.add(i - 1); consumed.add(i);
    } else if (i >= 2 && tokens[i - 2] === 'up' && tokens[i - 1] === 'to') {
      setYearOnce({ yearTo: y });
      consumed.add(i - 2); consumed.add(i - 1); consumed.add(i);
    } else if (openDashYears.has(y)) {
      setYearOnce({ yearFrom: y });
      consumed.add(i);
    } else {
      setYearOnce({ yearFrom: y, yearTo: y });
      consumed.add(i);
    }
  }

  // Fuel token (petrol/diesel/CNG/…) — canonical casing from the facet list
  // when the catalogue actually carries fuel values, else the vocabulary.
  if (!filters.fuel) {
    for (let i = 0; i < tokens.length; i++) {
      if (consumed.has(i)) continue;
      const canon = canonicalFuelToken(tokens[i]);
      if (canon) {
        filters.fuel = knownValueMatch(known.fuels, canon) || canon;
        consumed.add(i);
        break;
      }
    }
  }

  // Vehicle model/make from the dictionary parser (canonical casing from
  // facet values when available).
  if (parsed.vehicleModel) {
    filters.model = knownValueMatch(known.models, parsed.vehicleModel) ?? titleCase(parsed.vehicleModel);
  }
  if (parsed.vehicleMake) {
    filters.vehicleBrand = knownValueMatch(known.vehicleBrands, parsed.vehicleMake) ?? parsed.vehicleMake;
  }
  const vehicleWords = new Set<string>();
  if (parsed.vehicleModel) parsed.vehicleModel.split(/\s+/).forEach((t) => vehicleWords.add(t));
  if (parsed.vehicleMake) {
    parsed.vehicleMake.toLowerCase().split(/\s+/).forEach((t) => vehicleWords.add(t));
    for (const [make, aliases] of MAKE_SYNONYMS) {
      if (make === parsed.vehicleMake) aliases.forEach((a) => a.split(/\s+/).forEach((t) => vehicleWords.add(t)));
    }
  }
  tokens.forEach((t, idx) => { if (vehicleWords.has(t)) consumed.add(idx); });

  // Known-value phrases: part brand > model > vehicle brand > type.
  interface ScanCat { key: 'partBrand' | 'model' | 'vehicleBrand' | 'type'; entries: Array<{ value: string; norm: string }> }
  const prep = (list: string[] | undefined) => (list || [])
    .map((v) => ({ value: v, norm: tokenizeText(v).join(' ') }))
    .filter((e) => e.norm);
  const cats: ScanCat[] = [
    { key: 'partBrand', entries: prep(known.partBrands) },
    { key: 'model', entries: prep(known.models) },
    { key: 'vehicleBrand', entries: prep(known.vehicleBrands) },
    { key: 'type', entries: prep(known.types) },
  ];
  const slotFilled = (key: ScanCat['key']) => {
    if (key === 'partBrand') return !!filters.partBrand;
    if (key === 'model') return !!filters.model;
    if (key === 'vehicleBrand') return !!filters.vehicleBrand;
    return !!filters.type;
  };
  const setSlot = (key: ScanCat['key'], value: string) => {
    if (key === 'partBrand') filters.partBrand = value;
    else if (key === 'model') filters.model = value;
    else if (key === 'vehicleBrand') filters.vehicleBrand = value;
    else filters.type = value;
  };
  for (let i = 0; i < tokens.length; i++) {
    if (consumed.has(i)) continue;
    let assigned = false;
    for (let w = Math.min(4, tokens.length - i); w >= 1 && !assigned; w--) {
      let blocked = false;
      for (let k = 0; k < w; k++) if (consumed.has(i + k)) { blocked = true; break; }
      if (blocked) continue;
      const phrase = tokens.slice(i, i + w).join(' ');
      for (const cat of cats) {
        if (slotFilled(cat.key)) continue;
        const hit = cat.entries.find((e) => e.norm === phrase);
        if (hit) {
          setSlot(cat.key, hit.value);
          for (let k = 0; k < w; k++) consumed.add(i + k);
          assigned = true;
          break;
        }
      }
    }
  }

  const remaining = [...parsed.partTokens];
  tokens.forEach((t, idx) => {
    if (!consumed.has(idx)) return;
    const j = remaining.indexOf(t);
    if (j >= 0) remaining.splice(j, 1);
  });

  return {
    filters,
    partTokens: remaining,
    remainingText: remaining.join(' '),
    chips: resolveCatalogueFilters(null, filters).chips,
  };
}

// ── Ranking with why-matched reasons ──────────────────────────────────────────

export interface RankOptions {
  /** Normalised exact code being searched ('' = none). */
  exactCode?: string;
  /** Normalised codes held in local inventory (label only, no score change). */
  inStockKeys?: Set<string>;
}

function titleTokensOf(part: CataloguePart): string[] {
  return tokenizeText(`${part.name} ${part.description || ''}`);
}

export function rankCatalogueParts(
  parsed: ParsedQuery,
  parts: CataloguePart[],
  opts: RankOptions = {},
): ScoredPart[] {
  const exact = (opts.exactCode || '').toUpperCase();
  const partTokenSet = new Set(parsed.partTokens);
  const scored: ScoredPart[] = [];

  for (const part of parts) {
    let score = 0;
    const reasons: string[] = [];

    // Exact code identity beats everything.
    if (exact) {
      const oemN = normalizePartCode(part.oem);
      const pnN = normalizePartCode(part.partNumber);
      const bcN = normalizePartCode(part.barcode);
      if (oemN && oemN === exact) { score += 1000; reasons.push('Exact OEM'); }
      else if (pnN && pnN === exact) { score += 900; reasons.push('Exact part no.'); }
      else if (bcN && bcN === exact) { score += 850; reasons.push('Exact barcode'); }
    }

    // Vehicle fitment (compat data first, then free-text fitment).
    if (parsed.vehicleModel) {
      const modelHit = part.fitModels.some(
        (m) => normalizePartCode(m) === normalizePartCode(parsed.vehicleModel) || tokenizeText(m).includes(parsed.vehicleModel),
      );
      if (modelHit) { score += 300; reasons.push(`Fits ${titleCase(parsed.vehicleModel)}`); }
      else if (tokenizeText(part.fitmentText).includes(parsed.vehicleModel) || normalizePartCode(part.fitmentText).includes(normalizePartCode(parsed.vehicleModel))) {
        score += 200; reasons.push(`Fits ${titleCase(parsed.vehicleModel)}`);
      }
    }
    if (score < 1000 && parsed.vehicleMake && !reasons.some((r) => r.startsWith('Fits'))) {
      const makeHit = part.fitMakes.some((m) => normalizePartCode(m).includes(normalizePartCode(parsed.vehicleMake)));
      if (makeHit) { score += 150; reasons.push(`Fits ${parsed.vehicleMake}`); }
    }

    const tTokens = titleTokensOf(part);
    const tSet = new Set(tTokens);

    // Position word present in title.
    if (parsed.position && tSet.has(parsed.position)) {
      score += 60;
      reasons.push(`Position: ${parsed.position}`);
    }

    // Title tokens: exact, synonym, fuzzy — per query part token.
    let titleHit = false;
    for (const qt of parsed.partTokens) {
      if (tSet.has(qt)) {
        score += 50; titleHit = true;
        continue;
      }
      // synonyms: query token (or its group) present in title/phrase
      const g = SYN_INDEX.get(qt);
      let synHit: string | null = null;
      if (g) {
        for (const m of g.members) {
          if (m === qt) continue;
          if (m.includes(' ') ? tTokens.join(' ').includes(m) : tSet.has(m)) { synHit = m; break; }
        }
      }
      if (synHit && g) {
        score += 35;
        reasons.push(`Synonym: ${synHit} → ${g.canonical}`);
        continue;
      }
      // multiword synonym whose canonical is a pair the user typed singly etc.
      // fuzzy (bounded): only meaningful tokens
      if (qt.length >= 4) {
        let bestTok = '';
        let bestDist = 3;
        for (const tt of tSet) {
          if (Math.abs(tt.length - qt.length) > 2 || tt.length < 4) continue;
          const d = editDistance(qt, tt, 2);
          if (d < bestDist) { bestDist = d; bestTok = tt; }
        }
        if (bestTok && bestDist <= 2) {
          score += 30 - bestDist * 8;
          reasons.push(`Fuzzy: ${qt} ≈ ${bestTok}`);
        }
      }
    }
    if (titleHit && !reasons.includes('Title match')) reasons.push('Title match');

    // Hindi alias (parts.hindi_alias): a Devanagari query word matching the
    // alias is a real name hit — worth slightly less than an English title hit.
    if (part.hindiAlias) {
      const aliasTokens = new Set(tokenizeText(part.hindiAlias));
      const qTokens = tokenizeText(parsed.raw || '');
      if (qTokens.some((t) => aliasTokens.has(t))) {
        score += 40;
        reasons.push('Hindi name match');
      }
    }
    // Verified rank (parts.verified_rank): small capped boost (max +24) —
    // verified parts float up among comparable hits but can NEVER outrank an
    // exact OEM (1000) / part-no (900) / barcode (850) match above.
    const vr = Math.min(3, Math.max(0, Math.floor(Number(part.verifiedRank) || 0)));
    // Boost only AMPLIFIES relevance: a part with zero relevance score stays
    // out entirely (verified alone never surfaces an unrelated part).
    if (vr > 0 && score > 0) {
      score += vr * 8;
      reasons.push('Verified part');
    }

    // Brand / category token matches (weak signals).
    const brandTokens = tokenizeText(part.brand);
    if (brandTokens.some((b) => partTokenSet.has(b) || parsed.allTokens.includes(b))) {
      score += 10;
      if (!reasons.includes('Brand match')) reasons.push('Brand match');
    }
    const catTokens = tokenizeText(part.category);
    if (catTokens.some((c) => parsed.allTokens.includes(c))) {
      score += 8;
      if (!reasons.includes('Category match')) reasons.push('Category match');
    }

    if (score <= 0) continue;

    let inStockLabel: string | null = null;
    if (opts.inStockKeys && opts.inStockKeys.size) {
      const keys = [normalizePartCode(part.oem), normalizePartCode(part.partNumber), normalizePartCode(part.barcode)].filter(Boolean);
      if (keys.some((k) => opts.inStockKeys!.has(k))) inStockLabel = 'In stock';
    }

    scored.push({ part, score, reasons, inStockLabel });
  }

  scored.sort((a, b) => b.score - a.score || a.part.name.localeCompare(b.part.name));
  return scored;
}

export function titleCase(s: string): string {
  return (s || '').replace(/\b\w/g, (c) => c.toUpperCase());
}

/** Compat summary line for fitment fields/notes, e.g. "Swift (2011–2023) · Baleno". */
export function compatSummary(part: CataloguePart): string {
  if (part.compat && part.compat.length) {
    const models = new Map<string, CompatRow>();
    for (const c of part.compat) {
      const key = `${c.make}|${c.model}`;
      if (!models.has(key)) models.set(key, c);
    }
    const list = [...models.values()].slice(0, 4).map((c) => {
      const yr = c.year ? ` ${c.year}` : '';
      return `${titleCase(c.model)}${yr}`;
    });
    return list.join(' · ');
  }
  return part.fitmentText || '';
}

/**
 * Maps a catalogue part to the AddPart lookup draft (user confirms qty/price
 * in the form — nothing is added automatically).
 */
/**
 * Deterministic SKU for a part that carries no part number: derived ONLY
 * from identifiers the part/label actually has (part no → OEM → barcode →
 * scanned code), falling back to a stable name hash. Never blank, never
 * random — the same part always generates the same SKU, and the user can
 * edit it in the review form before saving.
 */
export function generateSku(
  input: { partNumber?: string; oem?: string; barcode?: string; name?: string },
  fallbackCode?: string,
): string {
  const cands = [input.partNumber, input.oem, input.barcode, fallbackCode];
  for (const c of cands) {
    const t = (c || '').trim();
    if (t) return t.toUpperCase().slice(0, 32);
  }
  const seed = `${input.name || ''}|${input.oem || ''}|${input.barcode || ''}`;
  let h = 5381;
  for (let i = 0; i < seed.length; i++) h = (((h << 5) + h) + seed.charCodeAt(i)) | 0;
  return `HS-${(h >>> 0).toString(36).toUpperCase().padStart(6, '0').slice(-6)}`;
}

export function cataloguePartToDraft(part: CataloguePart, scannedCode?: string): {
  name: string; brand: string; category: string; fitment: string;
  oem: string; sku: string; barcode: string; price?: number; mrp?: number;
  imageUrl?: string; notes: string;
  subCategory: string; hsn: string; unit: string;
  make: string; model: string; year: string;
} {
  const fit = compatSummary(part);
  const firstCompat = (part.compat || [])[0];
  const compatRange: YearRange = {
    yearFrom: intYear(firstCompat?.yearFrom),
    yearTo: intYear(firstCompat?.yearTo),
  };
  const yearText = firstCompat
    ? (compatRange.yearFrom !== undefined || compatRange.yearTo !== undefined
      ? formatCatalogueYearRange(compatRange)
      : (firstCompat.year || ''))
    : (part.yearFrom !== undefined && part.yearFrom !== null || part.yearTo !== undefined && part.yearTo !== null
      ? formatCatalogueYearRange({ yearFrom: part.yearFrom ?? undefined, yearTo: part.yearTo ?? undefined })
      : '');
  const notes = [
    `Offline catalogue${part.source ? ` · ${part.source}` : ''}`,
    part.partNumber ? `Part no: ${part.partNumber}` : '',
    part.barcode ? `Barcode: ${part.barcode}` : '',
    part.fuel ? `Fuel: ${part.fuel}` : '',
    yearText ? `Years: ${yearText}` : '',
  ].filter(Boolean).join(' · ');
  return {
    name: part.name || '',
    brand: part.brand || '',
    category: part.category || '',
    fitment: fit,
    oem: part.oem || '',
    // SKU is NEVER blank: part number when the catalogue has one, else a
    // deterministic generation from the identifiers it does have.
    sku: generateSku(part, scannedCode),
    barcode: part.barcode || '',
    price: part.price > 0 ? part.price : undefined,
    mrp: part.mrp > 0 ? part.mrp : undefined,
    imageUrl: part.imageUrl || undefined,
    notes,
    subCategory: part.subcategory || part.type || '',
    hsn: part.hsn || '',
    unit: part.unit || '',
    make: firstCompat?.make || (part.fitMakes || [])[0] || '',
    model: firstCompat?.model || (part.fitModels || [])[0] || '',
    year: yearText,
  };
}
