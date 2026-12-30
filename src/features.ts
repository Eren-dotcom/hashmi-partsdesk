// ── v1.2.1 feature core logic (pure, no native deps) ─────────────────────────
// Photo-search confidence, vehicle garage fitment, price-compare/margin
// math, WhatsApp order building, daily-closing summary, dead-stock rule.
// Screens (PhotoSearch/Garage/DailyClosing/DeadStock/LowStock/CatalogueDetail)
// all share these helpers so behaviour is identical everywhere and testable
// in plain Node (tests/fixture-runner.cjs). No AI is claimed anywhere:
// photo search is OCR text + exact/semantic catalogue matching only.

import { formatCatalogueYearRange, normalizePartCode, parseCatalogueQuery, parseYearRange, partYearRanges, synonymCanonical, yearRangeOverlaps, type CatalogueFilters, type CataloguePart, type YearRange } from './semantic';
import { normalizeDigits, parseMoney, round2 } from './format';

// ── 1 · Photo search ──────────────────────────────────────────────────────────

/** Code-like tokens read from a label photo (digits/hyphens), deduped, capped. */
export function extractOcrSearchTokens(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const m of String(text || '').match(/[A-Za-z0-9][A-Za-z0-9\-/]{2,}/g) || []) {
    const t = m.trim();
    if (!/\d/.test(t) && !/[-/]/.test(t)) continue; // codes only for exact lookup
    const key = t.toUpperCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(t);
    if (out.length >= 20) break;
  }
  return out;
}

export type PhotoMatchLevel = 'High' | 'Medium' | 'Low' | 'None';
export interface PhotoMatchAssessment {
  level: PhotoMatchLevel;
  /** Why, in plain words — shown in the UI; never overclaims. */
  reasons: string[];
}

/**
 * Honest confidence for a photo-search result:
 * - High: an exact-checked code (OEM/part-no/barcode) literally appears in
 *   the OCR text (normalised) — the label itself carries the match.
 * - Medium: no code match, but at least two meaningful part-name words from
 *   the label appear in the catalogue title.
 * - Low: a single word overlaps. None: nothing overlaps / no OCR text.
 */
export function assessPhotoMatch(input: {
  ocrText: string;
  exactCode?: string | null;
  catalogueTitle?: string | null;
}): PhotoMatchAssessment {
  const norm = (s: string) => (s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const ocrCompact = norm(input.ocrText || '');
  const code = norm(input.exactCode || '');
  if (code && ocrCompact.includes(code)) {
    return { level: 'High', reasons: [`Exact code ${input.exactCode} read from the label matches the catalogue`] };
  }
  const stop = new Set(['THE', 'AND', 'FOR', 'SET', 'PIECE', 'PCS', 'NOS', 'OEM', 'PART', 'WITH', 'SIZE']);
  const words = (s: string) => (s || '').toUpperCase().match(/[A-Z]{4,}/g) || [];
  const titleWords = new Set(words(input.catalogueTitle || '').filter((w) => !stop.has(w)));
  const hits = words(input.ocrText || '').filter((w) => !stop.has(w) && titleWords.has(w));
  const uniqueHits = Array.from(new Set(hits));
  if (uniqueHits.length >= 2) {
    return { level: 'Medium', reasons: [`Label words match the part name (${uniqueHits.slice(0, 3).join(', ')}) — no exact code read`] };
  }
  if (uniqueHits.length === 1) {
    return { level: 'Low', reasons: [`Only one label word matches (${uniqueHits[0]}) — check the part before adding`] };
  }
  return { level: 'None', reasons: ['No reliable match in the label text — nothing was guessed'] };
}


// ── 3 · Smart OCR: structured fields, honest confidence, plain totals ─────────
// One shared extraction layer for Home, Billing and PhotoSearch. Everything
// here is deterministic text processing over whatever the OCR engine read:
// labelled fields first, then code candidates, known brands/vehicles, and
// the Search Protocol v2 parser (parseCatalogueQuery) for part/fitment
// terms. Nothing here invents a value the label did not carry.

export interface OcrFields {
  oem: string;
  partNumber: string;
  barcode: string;
  brand: string;
  partName: string;
  /** Auto-chosen specific part type (e.g. 'Brake Pad', 'Oil Filter') — every category, no special cases. */
  partType: string;
  category: string;
  fitment: string;
  make: string;
  model: string;
  yearText: string;
  fuel: string;
  position: string;
  quantityHint?: number;
  priceHint?: number;
  mrpHint?: number;
  hindiDetected: boolean;
  /** Ordered code candidates: labelled OEM → part no → barcode → unlabelled. */
  codes: string[];
  /** Compact query rebuilt from the extracted fields (shared by all screens). */
  searchText: string;
}

const OCR_PART_BRANDS = [
  'UNO Minda', 'Federal-Mogul', 'Magneti Marelli', 'BorgWarner', 'StopWell',
  'Bosch', 'Lucas', 'Gabriel', 'NGK', 'Exide', 'Amaron', 'Castrol', 'Valeo',
  'Denso', 'Delphi', 'KYB', 'Monroe', 'Sachs', 'SKF', 'Timken', 'NTN', 'FAG',
  'Mahle', 'Mann', 'UFI', 'Purflux', 'Ferodo', 'Brembo', 'Varroc', 'Rane',
  'Endurance', 'TVS', 'Minda', 'Sona', 'Spicer',
];

const OCR_HINDI_VEHICLE_WORDS: Array<[string, string, string]> = [
  ['मारुति सुजुकी', 'Maruti Suzuki', ''], ['मारुति', 'Maruti Suzuki', ''], ['सुजुकी', 'Maruti Suzuki', ''],
  ['विटारा ब्रेज़ा', 'Maruti Suzuki', 'Brezza'], ['स्विफ्ट डिज़ायर', 'Maruti Suzuki', 'Dzire'],
  ['स्विफ्ट', 'Maruti Suzuki', 'Swift'], ['बलेनो', 'Maruti Suzuki', 'Baleno'],
  ['ब्रेज़ा', 'Maruti Suzuki', 'Brezza'], ['डिज़ायर', 'Maruti Suzuki', 'Dzire'],
  ['वैगन आर', 'Maruti Suzuki', 'Wagon R'], ['अल्टो', 'Maruti Suzuki', 'Alto'],
  ['आइग्निस', 'Maruti Suzuki', 'Ignis'], ['सियाज़', 'Maruti Suzuki', 'Ciaz'],
  ['एर्टिगा', 'Maruti Suzuki', 'Ertiga'], ['सेलेरियो', 'Maruti Suzuki', 'Celerio'],
  ['हुंडई', 'Hyundai', ''], ['क्रेटा', 'Hyundai', 'Creta'], ['वेन्यू', 'Hyundai', 'Venue'],
  ['आई20', 'Hyundai', 'i20'], ['सैंट्रो', 'Hyundai', 'Santro'], ['ग्रैंड आई10', 'Hyundai', 'Grand i10'],
  ['टाटा', 'Tata Motors', ''], ['नेक्सॉन', 'Tata', 'Nexon'], ['पंच', 'Tata', 'Punch'],
  ['हैरियर', 'Tata', 'Harrier'], ['अल्ट्रोज़', 'Tata', 'Altroz'], ['टियागो', 'Tata', 'Tiago'],
  ['महिंद्रा', 'Mahindra', ''], ['स्कॉर्पियो', 'Mahindra', 'Scorpio'], ['थार', 'Mahindra', 'Thar'],
  ['बोलेरो', 'Mahindra', 'Bolero'], ['एक्सयूवी700', 'Mahindra', 'XUV700'],
  ['टोयोटा', 'Toyota', ''], ['इनोवा', 'Toyota', 'Innova'], ['क्रिस्टा', 'Toyota', 'Innova'],
  ['फॉर्च्यूनर', 'Toyota', 'Fortuner'],
  ['होंडा', 'Honda', ''], ['सिटी', 'Honda', 'City'], ['अमेज़', 'Honda', 'Amaze'],
  ['किया', 'Kia', ''], ['सेल्टोस', 'Kia', 'Seltos'], ['सोनेट', 'Kia', 'Sonet'],
  ['स्कोडा', 'Skoda', ''], ['फॉक्सवैगन', 'Volkswagen', ''], ['पोलो', 'Volkswagen', 'Polo'],
];

const OCR_HINDI_FUEL_WORDS: Array<[string, string]> = [
  ['पेट्रोल', 'Petrol'], ['डीज़ल', 'Diesel'], ['डीजल', 'Diesel'], ['सीएनजी', 'CNG'], ['इलेक्ट्रिक', 'Electric'], ['हाइब्रिड', 'Hybrid'],
];
const OCR_HINDI_POSITION_WORDS: Array<[string, string]> = [
  ['आगे वाला', 'front'], ['आगे', 'front'], ['पीछे वाला', 'rear'], ['पीछे', 'rear'],
  ['बाएँ', 'left'], ['बाएं', 'left'], ['दाएँ', 'right'], ['दाएं', 'right'],
];

export function ocrTextHasDevanagari(text: string): boolean {
  return /[\u0900-\u097F]/.test(String(text || ''));
}

function ocrWords(s: string): string[] {
  return String(s || '').match(/[\p{L}\p{M}\p{N}\u200C\u200D]+/gu) || [];
}
function ocrWordSet(s: string): Set<string> {
  return new Set(ocrWords(s).map((w) => w.toLowerCase()));
}
function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
function fitPhraseInText(phrase: string, text: string): boolean {
  const p = (phrase || '').trim().toLowerCase();
  if (!p) return false;
  const hay = ` ${(text || '').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')} `;
  return hay.includes(` ${p} `) || hay.includes(` ${p.replace(/\s+/g, ' ')}`);
}
function titleCaseOcr(s: string): string {
  if (!s) return '';
  if (ocrTextHasDevanagari(s) && !/[A-Za-z]{3,}/.test(s)) return s.trim();
  return s.trim().split(/\s+/).map((word) => word.split('-').map((part) => {
    if (!part) return part;
    if (/^[A-Z]{2,4}$/.test(part) && /^(ABS|AC|DC|LED|OEM|EOBD|CVT|BS)$/.test(part)) return part;
    return part.charAt(0).toUpperCase() + part.slice(1).toLowerCase();
  }).join('-')).join(' ');
}
function labelledCode(text: string, labels: string[]): string {
  const rx = new RegExp(`(?:${labels.join('|')})\\s*[:#\\-]?\\s*([A-Za-z0-9][A-Za-z0-9\\-/]{2,})`, 'i');
  const m = rx.exec(text);
  return m ? m[1].trim() : '';
}
function labelledBarcode(text: string): string {
  const m = /(?:barcode|ean|gtin|upc)\D{0,5}(\d[\d ]{7,}\d)/i.exec(text);
  if (!m) return '';
  const digits = m[1].replace(/\D/g, '');
  return digits.length >= 8 && digits.length <= 14 ? digits : '';
}
function labelledBrand(text: string): string {
  const m = /(?:brand|manufacturer|mfr|make)\s*[:#\-]?\s*([A-Za-z][A-Za-z0-9&.\-]{1,30})/i.exec(text);
  return m ? titleCaseOcr(m[1].replace(/\s+(for|fitted|page|sector).*$/i, '').trim()) : '';
}
function detectKnownOcrBrand(text: string): string {
  const sorted = [...OCR_PART_BRANDS].sort((a, b) => b.length - a.length);
  for (const b of sorted) {
    if (fitPhraseInText(b, text)) return b;
  }
  return '';
}
function inferOcrCategory(partName: string, raw: string): string {
  const t = `${partName} ${raw}`.toLowerCase();
  const phrase = synonymCanonical(partName.toLowerCase());
  if (phrase && /filter|brake pad|shock absorber|clutch|battery|spark plug|headlight|radiator|alternator|starter/.test(phrase)) {
    if (/filter/.test(phrase)) return 'Filters';
  }
  if (/\b(brake|disc pad|brake pad|calliper|caliper|brake shoe)\b|ब्रेक|डिस्क/.test(t)) return 'Brake';
  if (/\b(shock|absorber|strut|shocker|damper|ball joint|tie rod|control arm|silent bush|link rod)\b|शॉकर|सस्पेंशन/.test(t)) return 'Suspension';
  if (/\b(clutch|pressure plate)\b|क्लच/.test(t)) return 'Clutch';
  if (/\b(gearbox|transmission|gear box|flywheel)\b|गियर/.test(t)) return 'Transmission';
  if (/\b(radiator|condenser|thermostat|cooling fan|water pump)\b|रेडिएटर/.test(t)) return 'Cooling';
  if (/\b(alternator|starter|battery|ignition coil|spark plug|glow plug|sensor|ecu|window motor|wiper motor)\b|बैटरी|अल्टरनेटर|स्टार्टर/.test(t)) return 'Electrical';
  if (/\b(air filter|oil filter|fuel filter|cabin filter|ac filter|filter)\b|फ़िल्टर|फिल्टर/.test(t)) return 'Filters';
  if (/\b(steering|tie rod)\b|स्टीयरिंग/.test(t)) return 'Steering';
  if (/\b(silencer|muffler|exhaust|catalytic)\b|साइलेंसर/.test(t)) return 'Exhaust';
  if (/\b(headlight|headlamp|tail light|fog lamp|indicator|reflector|bulb)\b|हेडलाइट|लाइट/.test(t)) return 'Lighting';
  if (/\b(tyre|tire|wheel rim|alloy wheel|steel wheel|hub bearing|wheel bearing)\b|टायर|व्हील/.test(t)) return 'Tyres & Wheels';
  if (/\b(bonnet|mirror|grille|door handle|mudguard|fender|wiper|mudflap)\b|मिरर|बोनट/.test(t)) return 'Body';
  if (/\b(compressor|condenser|evaporator|ac blower)\b|कंप्रेसर/.test(t)) return 'AC';
  if (/\b(engine oil|gear oil|brake fluid|coolant)\b|तेल|ऑयल/.test(t)) return 'Oils & Fluids';
  if (/\b(connecting rod|piston|crank|valve|gasket|timing belt|engine)\b|इंजन/.test(t)) return 'Engine';
  return '';
}
function isNoisyOcrLine(line: string): boolean {
  const l = line.toLowerCase();
  return /(customer care|toll free|www\.|https?:\/\/|@|mfg\.? by|manufactured by|made in|expiry|exp\.|best before|lic\.? no|address|road\b|street\b|phone|mobile|email)/.test(l)
    || /(?:oem|part\s*no|barcode|ean|gtin|mrp|qty|quantity|sku)\s*[:#]/i.test(line);
}
function scoreOcrNameLine(line: string): number {
  const clean = line.trim();
  if (!clean || isNoisyOcrLine(clean)) return -999;
  const words = ocrWords(clean);
  const alpha = words.filter((w) => /[\p{L}]/u.test(w));
  if (!alpha.length) return -999;
  const codeLike = words.filter((w) => /\d/.test(w) && (w.length >= 5 || /[A-Za-z]/.test(w))).length;
  if (codeLike / Math.max(1, words.length) > 0.55) return -999;
  let score = alpha.length * 2 + Math.min(10, clean.length / 6);
  const lower = clean.toLowerCase();
  for (const w of alpha) {
    if (synonymCanonical(w.toLowerCase())) score += 3;
  }
  const partHints = ['brake', 'filter', 'shock', 'clutch', 'radiator', 'battery', 'alternator', 'starter', 'mirror', 'headlight', 'gasket', 'bearing', 'क्लच', 'ब्रेक', 'फ़िल्टर', 'फिल्टर', 'शॉकर', 'रेडिएटर', 'बैटरी', 'इंजन'];
  if (partHints.some((h) => lower.includes(h))) score += 8;
  if (alpha.length === 1 && alpha[0].length < 10) score -= 6;
  return score;
}
function cleanOcrPartNameLine(line: string, removePhrases: string[], codes: string[]): string {
  let out = ` ${line} `;
  for (const c of codes) {
    if (c) out = out.replace(new RegExp(`(^|[^A-Za-z0-9])${escapeRegExp(c)}([^A-Za-z0-9]|$)`, 'gi'), ' ');
  }
  for (const ph of removePhrases) {
    if (!ph) continue;
    // ASCII  boundaries never fire around Devanagari text, so non-ASCII
    // phrases (Hindi vehicle words) are removed as plain substrings.
    const rx = /[^\x00-\x7F]/.test(ph)
      ? new RegExp(escapeRegExp(ph), 'gi')
      : new RegExp(`\\b${escapeRegExp(ph)}\\b`, 'gi');
    out = out.replace(rx, ' ');
  }
  out = out
    .split(/\b(?:OEM|PART\s*NO|BARCODE|EAN|GTIN|UPC|MRP|PRICE|RATE|QTY|SKU)\b/i)[0]
    .replace(/[^\p{L}\p{M}\p{N}\s\-&]/gu, ' ')
    .replace(/\b\d{5,}\b/g, ' ')
    .replace(/\b(for|fit|fits|fitted|suitable|applicable|genuine\s*part|original\s*part)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return titleCaseOcr(out);
}

/**
 * Structured extraction from one OCR read (pure; shared by Home, Billing
 * and PhotoSearch). Labelled values win; unlabelled codes come from the
 * existing candidate buckets; vehicle/fuel/position come from Search
 * Protocol v2 (Latin) plus a small Devanagari word map (Hindi labels).
 */
export function extractOcrFields(text: string): OcrFields {
  const rawOriginal = String(text || '').trim();
  const raw = normalizeDigits(rawOriginal);
  const hindiDetected = ocrTextHasDevanagari(rawOriginal);
  const cand = extractOcrCandidates(raw);

  const labelledOem = labelledCode(raw, ['oem(?:\\s*(?:no|number|#))?', 'oe(?:\\s*(?:no|number|#))?']);
  const labelledPart = labelledCode(raw, ['part\\s*(?:no|number|#)', 'p\\s*/?\\s*n', 'partno', 'item\\s*(?:code|no|number)', 'sku']);
  let barcode = labelledBarcode(raw) || cand.barcodes[0] || '';
  // Money fragments ("1,299" reads as tokens 1 + 299) must never become
  // part numbers: collect labelled/currency amounts and their fragments.
  const moneyTokens = new Set<string>();
  for (const m of raw.matchAll(/(?:₹|rs\.?|inr|mrp|price|rate)\D{0,6}([0-9][0-9,]*\.?[0-9]{0,2})/gi)) {
    const amt = m[1];
    moneyTokens.add(normalizePartCode(amt));
    amt.split(',').forEach((frag) => moneyTokens.add(normalizePartCode(frag)));
  }
  const isWeakOrMoneyCode = (c: string) => {
    const cc = normalizePartCode(c);
    if (!cc) return true;
    if (/^\d+$/.test(cc) && cc.length < 5) return true;
    return moneyTokens.has(cc) && !labelledOem && !labelledPart;
  };

  let oem = labelledOem;
  if (!oem) {
    const strong = cand.oems.find((c) => c.length >= 7 && /\d/.test(c) && /[A-Za-z]/.test(c)
      && normalizePartCode(c) !== normalizePartCode(labelledPart) && normalizePartCode(c) !== normalizePartCode(barcode) && !isWeakOrMoneyCode(c));
    oem = strong || '';
  }
  let partNumber = labelledPart;
  if (!partNumber || normalizePartCode(partNumber) === normalizePartCode(oem)) {
    partNumber = cand.partNumbers.find((c) => normalizePartCode(c) !== normalizePartCode(oem) && normalizePartCode(c) !== normalizePartCode(barcode) && !isWeakOrMoneyCode(c)) || '';
  }
  if (normalizePartCode(partNumber) === normalizePartCode(barcode)) partNumber = '';

  const brand = labelledBrand(raw) || detectKnownOcrBrand(raw);
  const parsed = parseCatalogueQuery(raw);
  let make = parsed.vehicleMake || '';
  let model = parsed.vehicleModel ? titleCaseOcr(parsed.vehicleModel) : '';
  let fuel = parsed.fuel || '';
  let position = parsed.position || '';
  const hindiVehicleHits: string[] = [];
  if (hindiDetected) {
    let bestModelLen = -1;
    for (const [word, mk, md] of OCR_HINDI_VEHICLE_WORDS) {
      if (!raw.includes(word)) continue;
      hindiVehicleHits.push(word);
      if (!make) make = mk;
      if (md && word.length >= bestModelLen) { bestModelLen = word.length; model = md; }
    }
    if (!fuel) {
      for (const [word, f] of OCR_HINDI_FUEL_WORDS) if (raw.includes(word)) { fuel = f; break; }
    }
    if (!position) {
      for (const [word, p] of OCR_HINDI_POSITION_WORDS) if (raw.includes(word)) { position = p; break; }
    }
  }
  // Display-case the model against the known popular-car spellings.
  if (model) {
    const known = ['Swift','Baleno','Brezza','Grand Vitara','Ignis','Wagon R','Alto','Celerio','Dzire','Aura','Ciaz','Ertiga','XL6','S Cross','Jimny','Fronx','Eeco','Creta','Venue','Verna','i20','Grand i10','Alcazar','Santro','Seltos','Sonet','Carens','Nexon','Punch','Harrier','Safari','Scorpio','XUV700','Thar','Bolero','Innova','Fortuner','City','Amaze','Polo','Taigun','Virtus','Kushaq'];
    const hit = known.find((k) => k.toLowerCase() === model.toLowerCase());
    if (hit) model = hit;
  }
  if (!make && model) {
    const makeByModel: Record<string, string> = {
      swift: 'Maruti Suzuki', baleno: 'Maruti Suzuki', brezza: 'Maruti Suzuki', dzire: 'Maruti Suzuki',
      creta: 'Hyundai', venue: 'Hyundai', verna: 'Hyundai', santro: 'Hyundai',
      nexon: 'Tata', punch: 'Tata', harrier: 'Tata', scorpio: 'Mahindra', thar: 'Mahindra',
      innova: 'Toyota', fortuner: 'Toyota', city: 'Honda', amaze: 'Honda', seltos: 'Kia', sonet: 'Kia',
      polo: 'Volkswagen', taigun: 'Volkswagen', virtus: 'Volkswagen', kushaq: 'Skoda',
    };
    make = makeByModel[model.toLowerCase()] || '';
  }

  const yearMatch = /\b(19\d{2}|20\d{2})\s*(?:[-–]|to)\s*(19\d{2}|20\d{2})\b/.exec(raw);
  const singleYear = /\b(19\d{2}|20\d{2})\b/.exec(raw);
  const yearFrom = parsed.yearFrom ?? (yearMatch ? parseInt(yearMatch[1], 10) : (singleYear ? parseInt(singleYear[1], 10) : undefined));
  const yearTo = parsed.yearTo ?? (yearMatch ? parseInt(yearMatch[2], 10) : yearFrom);
  const yearText = yearFrom !== undefined ? (yearTo !== undefined && yearTo !== yearFrom ? `${yearFrom}-${yearTo}` : `${yearFrom}`) : '';

  const codes: string[] = [];
  const pushCode = (c: string) => {
    const v = (c || '').trim();
    if (!v || isWeakOrMoneyCode(v)) return;
    if (codes.some((x) => normalizePartCode(x) === normalizePartCode(v))) return;
    codes.push(v);
  };
  pushCode(oem); pushCode(partNumber); pushCode(barcode);
  cand.oems.forEach(pushCode); cand.partNumbers.forEach(pushCode); cand.barcodes.forEach(pushCode);
  extractOcrSearchTokens(raw).slice(0, 6).forEach(pushCode);

  const removePhrases = [brand, make, model, ...hindiVehicleHits, ...(make ? make.split(/\s+/) : []), ...(model ? model.split(/\s+/) : [])].filter(Boolean);
  const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  let bestLine = '';
  let bestScore = -Infinity;
  for (const line of lines) {
    const sc = scoreOcrNameLine(line);
    if (sc > bestScore) { bestScore = sc; bestLine = line; }
  }
  let partName = bestLine ? cleanOcrPartNameLine(bestLine, removePhrases, codes) : '';
  if (!partName || partName.split(/\s+/).length < 1) {
    const toks = parsed.partTokens.filter((t) => !/^\d+$/.test(t));
    partName = titleCaseOcr([position, ...toks].filter(Boolean).join(' '));
  }
  if (!partName && bestLine) partName = titleCaseOcr(bestLine);
  // A one-word fragment left after brand/model removal is not a part name.
  if (partName && !hindiDetected && partName.split(/\s+/).length === 1 && parsed.partTokens.length > 1) {
    partName = titleCaseOcr([position, ...parsed.partTokens].filter(Boolean).join(' '));
  }

  let quantityHint: number | undefined;
  const qtyM = /(?:qty|quantity)\D{0,4}(\d{1,4})/i.exec(raw) || /\b(\d{1,4})\s*(?:pcs|pc|nos\.?|pieces|units)\b/i.exec(raw);
  if (qtyM) {
    const q = parseInt(qtyM[1], 10);
    if (isFinite(q) && q > 0) quantityHint = q;
  }
  let priceHint: number | undefined;
  let mrpHint: number | undefined;
  const mrpM = /(?:mrp|max\.?\s*retail(?:\s*price)?)\D{0,6}(?:₹|rs\.?|inr)?\s*([0-9][0-9,]*\.?[0-9]{0,2})/i.exec(raw);
  if (mrpM) {
    const v = parseMoney(mrpM[1]);
    if (v > 0) mrpHint = v;
  }
  const priceM = /(?:selling\s*price|sale\s*price|price|rate)\D{0,6}(?:₹|rs\.?|inr)?\s*([0-9][0-9,]*\.?[0-9]{0,2})/i.exec(raw);
  if (priceM) {
    const v = parseMoney(priceM[1]);
    if (v > 0) priceHint = v;
  }

  const fitment = [make, model, yearText, fuel].filter(Boolean).join(' ');
  const category = inferOcrCategory(partName, raw);
  const searchText = [partName, brand, fitment, position, oem, partNumber, barcode].filter(Boolean).join(' ').trim() || raw;
  return {
    oem, partNumber, barcode, brand, partName,
    partType: identifyPartType({ name: partName, category: inferOcrCategory(partName, raw) }),
    category, fitment,
    make, model, yearText, fuel, position,
    quantityHint, priceHint, mrpHint, hindiDetected,
    codes, searchText,
  };
}

/** Rebuild the shared search text from (possibly user-edited) OCR fields. */
export type OcrTokenTier = 'labelled-code' | 'brand' | 'part-word' | 'other';

/**
 * Per-token extraction confidence for the review UI. The ML Kit wrapper
 * exposes words but NO engine confidence values, so tiers come from how the
 * token was anchored in the label: a token under an OEM/part-no/barcode
 * label outranks a known-brand word, which outranks free part-name text.
 * These tiers are labelled as extraction confidence — never as engine %.
 */
export function ocrTokenTiers(fields: OcrFields): Array<{ text: string; tier: OcrTokenTier }> {
  const out: Array<{ text: string; tier: OcrTokenTier }> = [];
  const seen = new Set<string>();
  const push = (raw: string, tier: OcrTokenTier) => {
    const t = (raw || '').trim();
    if (!t) return;
    const k = t.toLowerCase();
    if (seen.has(k)) return;
    seen.add(k);
    out.push({ text: t, tier });
  };
  for (const c of fields.codes || []) push(c, 'labelled-code');
  for (const w of (fields.brand || '').split(/\s+/)) push(w, 'brand');
  for (const w of (fields.partName || '').split(/\s+/)) push(w, 'part-word');
  for (const w of (fields.fitment || '').split(/\s+/)) push(w, 'other');
  return out.slice(0, 12);
}

export function ocrFieldsSearchText(fields: OcrFields): string {
  return [fields.partName, fields.brand, fields.fitment, fields.position, fields.oem, fields.partNumber, fields.barcode]
    .filter(Boolean).join(' ').trim();
}

export interface SmartOcrCandidateEvidence {
  exactCode?: string | null;
  title?: string | null;
  brand?: string | null;
  category?: string | null;
  type?: string | null;
  subcategory?: string | null;
  oem?: string | null;
  partNumber?: string | null;
  barcode?: string | null;
  hindiAlias?: string | null;
  fitModels?: string[];
  fitMakes?: string[];
  fitmentText?: string | null;
  fuel?: string | null;
  perfectFit?: boolean;
  modelMatch?: boolean;
  partTypeMatch?: boolean;
}

export interface SmartOcrMatchAssessment extends PhotoMatchAssessment {
  evidence: string[];
  conflicts: string[];
  evidenceScore: number;
}

function ocrTokenCanonicals(words: string[]): Set<string> {
  const out = new Set<string>();
  for (const w of words) {
    const lw = w.toLowerCase();
    out.add(lw);
    const can = synonymCanonical(lw);
    if (can) out.add(can);
  }
  return out;
}

/**
 * Honest per-candidate confidence for smart OCR:
 * - High ONLY when an exact code (OEM/part-no/barcode) from the label
 *   matches the candidate and no labelled field conflicts.
 * - Medium when independent fields corroborate (part name + brand/vehicle/
 *   category, or a strict perfect-fit semantic hit with corroboration).
 * - Low for a single weak overlap. None/conflict when nothing corroborates
 *   or a labelled code contradicts the candidate. Never a guessed %.
 */
export function assessSmartOcrMatch(input: {
  ocrText: string;
  fields: OcrFields;
  candidate: SmartOcrCandidateEvidence;
  exactCode?: string | null;
}): SmartOcrMatchAssessment {
  const { fields, candidate } = input;
  const compactText = normalizePartCode(input.ocrText || '');
  const conflicts: string[] = [];
  const sameCode = (a?: string | null, b?: string | null) => !!a && !!b && normalizePartCode(a) === normalizePartCode(b);
  if (fields.oem && candidate.oem && !sameCode(fields.oem, candidate.oem)) conflicts.push(`Label OEM ${fields.oem} ≠ candidate OEM ${candidate.oem}`);
  if (fields.partNumber && candidate.partNumber && !sameCode(fields.partNumber, candidate.partNumber)) conflicts.push(`Label part no. ${fields.partNumber} ≠ candidate part no. ${candidate.partNumber}`);
  if (fields.barcode && candidate.barcode && !sameCode(fields.barcode, candidate.barcode)) conflicts.push('Label barcode ≠ candidate barcode');

  const exactPool = [input.exactCode, candidate.exactCode, candidate.oem, candidate.partNumber, candidate.barcode].filter(Boolean) as string[];
  const strongExact = exactPool.find((c) => compactText.includes(normalizePartCode(c)));
  const labelledExact = [fields.oem, fields.partNumber, fields.barcode].some((fc) =>
    !!fc && exactPool.some((c) => sameCode(fc, c) && compactText.includes(normalizePartCode(c))));

  const evidence: string[] = [];
  let score = 0;
  // Part-name corroboration (token + synonym canonical overlap, Hindi-safe).
  const ocrNameWords = ocrWords(`${fields.partName} ${input.ocrText}`).filter((w) => w.length >= 3 && !/^\d+$/.test(w));
  const ocrCanon = ocrTokenCanonicals(ocrNameWords);
  const candNameText = `${candidate.title || ''} ${candidate.category || ''} ${candidate.type || ''} ${candidate.subcategory || ''}`;
  const candCanon = ocrTokenCanonicals(ocrWords(candNameText).filter((w) => w.length >= 3));
  const sharedName = Array.from(candCanon).filter((w) => ocrCanon.has(w) && w.length >= 3);
  const hindiHit = !!candidate.hindiAlias && (input.ocrText || '').replace(/\s+/g, ' ').includes(candidate.hindiAlias.trim());
  if (hindiHit) { evidence.push('Hindi name on label matches this part'); score += 2; }
  else if (sharedName.length >= 2) { evidence.push(`Part words match (${sharedName.slice(0, 3).join(', ')})`); score += 2; }
  else if (sharedName.length === 1) { evidence.push(`One part word matches (${sharedName[0]})`); score += 1; }
  // Brand corroboration.
  if (candidate.brand && (sameCode(fields.brand, candidate.brand) || fitPhraseInText(candidate.brand, input.ocrText || ''))) {
    evidence.push(`Brand ${candidate.brand} read on label`); score += 1;
  }
  // Vehicle corroboration.
  const vehicleHit = (!!fields.model && ((candidate.fitModels || []).some((m) => m.toLowerCase() === fields.model.toLowerCase())
    || fitPhraseInText(fields.model, `${(candidate.fitModels || []).join(' ')} ${candidate.fitmentText || ''}`)))
    || (!!fields.make && ((candidate.fitMakes || []).some((m) => m.toLowerCase() === fields.make.toLowerCase())
      || fitPhraseInText(fields.make, `${(candidate.fitMakes || []).join(' ')} ${candidate.fitmentText || ''}`)));
  if (vehicleHit) { evidence.push(`Vehicle ${fields.model || fields.make} fits this part`); score += 1; }
  // Category/type corroboration (only counted once the name already hits).
  const catText = `${candidate.category || ''} ${candidate.type || ''} ${candidate.subcategory || ''}`.toLowerCase();
  if (catText && fields.category && catText.includes(fields.category.toLowerCase())) {
    evidence.push(`Category ${fields.category} matches`); score += 1;
  }
  if (candidate.fuel && fields.fuel && candidate.fuel.toLowerCase() === fields.fuel.toLowerCase()) {
    evidence.push(`Fuel ${fields.fuel} matches`); score += 1;
  }
  if (candidate.perfectFit) evidence.push('Strict model + part-type fit (Search Protocol v2)');

  if (strongExact && !conflicts.length) {
    return {
      level: 'High',
      reasons: [`Exact code ${strongExact} read from the label matches this part${labelledExact ? ' (labelled field)' : ''}`, ...evidence],
      evidence: ['exact-code', ...evidence], conflicts, evidenceScore: score + 3,
    };
  }
  if (conflicts.length) {
    evidence.push(...conflicts);
    if (strongExact) {
      return { level: 'Medium', reasons: [`Exact code ${strongExact} matches, but a labelled field conflicts — check before confirming`, ...conflicts], evidence, conflicts, evidenceScore: score };
    }
    return { level: score > 0 ? 'Low' : 'None', reasons: [...conflicts, 'Do not confirm this candidate without checking the label'], evidence, conflicts, evidenceScore: score };
  }
  if (score >= 3 || (candidate.perfectFit && score >= 2) || (candidate.modelMatch && candidate.partTypeMatch && score >= 2)) {
    return { level: 'Medium', reasons: evidence.length ? evidence : ['Several label fields corroborate this part — no exact code read'], evidence, conflicts, evidenceScore: score };
  }
  if (score >= 1) {
    return { level: 'Low', reasons: evidence.length ? evidence : ['Only a weak label overlap — compare the top candidates before confirming'], evidence, conflicts, evidenceScore: score };
  }
  return { level: 'None', reasons: ['No reliable match in the label text — nothing was guessed'], evidence, conflicts, evidenceScore: 0 };
}

/** Plain billing math shared by OCR review previews: Σ(price × qty) − discount. */
export function plainBillTotal(lines: Array<{ price: number; qty: number }>, discount = 0): number {
  let subtotal = 0;
  for (const l of lines) {
    const p = isFinite(l.price) && l.price > 0 ? l.price : 0;
    const q = isFinite(l.qty) && l.qty > 0 ? Math.floor(l.qty) : 0;
    subtotal = round2(subtotal + p * q);
  }
  const disc = Math.min(Math.max(0, round2(isFinite(discount) ? discount : 0)), subtotal);
  return round2(subtotal - disc);
}


// ── 4 · Scan Identify: auto part type, suitable cars, strict alternatives ────
// Every scanned/photo item (any category) gets the same identification:
// a specific part type auto-chosen from its own record, the suitable-cars
// list from REAL fitment data only (compat rows / recorded stock fitment —
// unknown stays unknown, never invented), position where applicable, and
// strict alternatives (same verified code, or same part type + a shared
// fitment model — the Bug 20 discipline, deduped). Pure + fixture-tested.

export interface SuitableCar {
  make: string;
  model: string;
  yearText: string;
}

const SCAN_PART_TYPE_RULES: Array<[string, string]> = [
  ['ब्रेक पैड', 'Brake Pad'], ['क्लच प्लेट', 'Clutch Plate'], ['शॉकर', 'Shock Absorber'],
  ['अल्टरनेटर', 'Alternator'], ['स्टार्टर', 'Starter Motor'], ['बैटरी', 'Battery'],
  ['रेडिएटर', 'Radiator'], ['हेडलाइट', 'Headlight'], ['स्पार्क प्लग', 'Spark Plug'],
  ['brake pad', 'Brake Pad'], ['disc pad', 'Brake Pad'], ['brake pads', 'Brake Pad'], ['disc pads', 'Brake Pad'],
  ['brake disc', 'Brake Disc'], ['disc brake', 'Brake Disc'], ['brake rotor', 'Brake Disc'],
  ['pressure plate', 'Pressure Plate'], ['clutch plate', 'Clutch Plate'], ['clutchplate', 'Clutch Plate'],
  ['release bearing', 'Release Bearing'], ['thrust bearing', 'Release Bearing'],
  ['air filter', 'Air Filter'], ['air cleaner', 'Air Filter'], ['aircleaner', 'Air Filter'],
  ['oil filter', 'Oil Filter'], ['oilfilter', 'Oil Filter'],
  ['fuel filter', 'Fuel Filter'], ['fuelfilter', 'Fuel Filter'],
  ['cabin filter', 'Cabin Filter'], ['ac filter', 'Cabin Filter'], ['pollen filter', 'Cabin Filter'],
  ['shock absorber', 'Shock Absorber'], ['shocker', 'Shock Absorber'], ['absorber', 'Shock Absorber'],
  ['alternator', 'Alternator'], ['dynamo', 'Alternator'],
  ['starter motor', 'Starter Motor'], ['self motor', 'Starter Motor'], ['selfmotor', 'Starter Motor'],
  ['spark plug', 'Spark Plug'], ['sparkplug', 'Spark Plug'],
  ['glow plug', 'Glow Plug'], ['ignition coil', 'Ignition Coil'],
  ['battery', 'Battery'],
  ['headlight', 'Headlight'], ['headlamp', 'Headlight'],
  ['tail light', 'Tail Light'], ['tail lamp', 'Tail Light'], ['backlight', 'Tail Light'],
  ['fog lamp', 'Fog Lamp'], ['foglight', 'Fog Lamp'],
  ['indicator', 'Indicator'], ['reflector', 'Reflector'],
  ['radiator fan', 'Cooling Fan'], ['cooling fan', 'Cooling Fan'],
  ['radiator', 'Radiator'], ['condenser', 'Condenser'], ['compressor', 'Compressor'],
  ['water pump', 'Water Pump'], ['fuel pump', 'Fuel Pump'], ['petrol pump', 'Fuel Pump'], ['diesel pump', 'Fuel Pump'],
  ['timing belt', 'Timing Belt'], ['timingbelt', 'Timing Belt'],
  ['serpentine belt', 'Fan Belt'], ['fan belt', 'Fan Belt'], ['drive belt', 'Fan Belt'],
  ['thermostat', 'Thermostat'],
  ['engine mount', 'Engine Mounting'], ['engine mounting', 'Engine Mounting'],
  ['gearbox', 'Gearbox'], ['transmission', 'Gearbox'], ['flywheel', 'Flywheel'],
  ['tie rod end', 'Tie Rod End'], ['tie rod', 'Tie Rod'], ['tierod', 'Tie Rod'],
  ['ball joint', 'Ball Joint'], ['balljoint', 'Ball Joint'],
  ['control arm', 'Control Arm'], ['lower arm', 'Control Arm'], ['wishbone', 'Control Arm'],
  ['stabilizer link', 'Stabilizer Link'], ['stabiliser link', 'Stabilizer Link'], ['link rod', 'Stabilizer Link'],
  ['hub bearing', 'Wheel Bearing'], ['wheel bearing', 'Wheel Bearing'],
  ['brake shoe', 'Brake Shoe'], ['brake shoes', 'Brake Shoe'],
  ['brake drum', 'Brake Drum'],
  ['master cylinder', 'Master Cylinder'], ['wheel cylinder', 'Wheel Cylinder'],
  ['side mirror', 'Side Mirror'], ['door mirror', 'Side Mirror'], ['orvm', 'Side Mirror'],
  ['wiper blade', 'Wiper Blade'], ['wiperblade', 'Wiper Blade'], ['wiper motor', 'Wiper Motor'],
  ['catalytic converter', 'Catalytic Converter'], ['catcon', 'Catalytic Converter'],
  ['exhaust pipe', 'Exhaust Pipe'], ['silencer', 'Silencer'], ['muffler', 'Silencer'],
  ['wheel rim', 'Wheel Rim'], ['steel rim', 'Wheel Rim'], ['alloy wheel', 'Wheel Rim'], ['steel wheel', 'Wheel Rim'],
  ['tyre', 'Tyre'], ['tire', 'Tyre'],
  ['horn', 'Horn'], ['grille', 'Grille'], ['bonnet', 'Bonnet'], ['hood', 'Bonnet'],
  ['mudflap', 'Mudflap'], ['mud flap', 'Mudflap'], ['floor mat', 'Floor Mat'],
  ['door handle', 'Door Handle'],
  ['clutch cable', 'Clutch Cable'], ['accelerator cable', 'Accelerator Cable'], ['race cable', 'Accelerator Cable'],
  ['head gasket', 'Head Gasket'], ['gasket', 'Gasket'],
  ['oil seal', 'Oil Seal'], ['seal kit', 'Seal Kit'],
  ['oxygen sensor', 'Oxygen Sensor'], ['abs sensor', 'ABS Sensor'], ['speed sensor', 'Speed Sensor'],
  ['fuel injector', 'Fuel Injector'], ['injector', 'Fuel Injector'],
  ['evaporator', 'Evaporator Coil'], ['intercooler', 'Intercooler'],
  ['turbocharger', 'Turbocharger'], ['turbo', 'Turbocharger'],
  ['carburetor', 'Carburetor'], ['carburettor', 'Carburetor'],
  ['windshield', 'Windshield'], ['wind screen', 'Windshield'],
  ['universal joint', 'Universal Joint'], ['ujoint', 'Universal Joint'],
  ['king pin', 'King Pin'], ['kingpin', 'King Pin'],
  ['starter', 'Starter Motor'], ['alternater', 'Alternator'],
  ['ऑयल फ़िल्टर', 'Oil Filter'], ['ऑयल फिल्टर', 'Oil Filter'], ['एयर फ़िल्टर', 'Air Filter'], ['एयर फिल्टर', 'Air Filter'],
  ['फ़िल्टर', 'Filter'], ['फिल्टर', 'Filter'],
  ['clutch', 'Clutch'], ['strut', 'Strut'], ['damper', 'Shock Absorber'],
  ['gear', 'Gearbox'], ['mirror', 'Side Mirror'], ['wiper', 'Wiper'],
  ['fender', 'Fender'], ['mudguard', 'Fender'],
  ['sensor', 'Sensor'], ['ecu', 'ECU'], ['ecm', 'ECU'],
  ['blower', 'Blower'], ['belt', 'Belt'], ['bearing', 'Bearing'], ['hub', 'Wheel Hub'],
  ['filter', 'Filter'],
];

function scanRuleHit(lowerText: string, needle: string): boolean {
  if (/[^\x00-\x7F]/.test(needle)) return lowerText.includes(needle);
  const esc = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[^a-z0-9])${esc}(?:$|[^a-z0-9])`).test(lowerText);
}

/**
 * Auto-chosen specific part type for ANY scanned/photo item: synonym-group
 * phrases first (brake pads → Brake Pad, shocker → Shock Absorber…), then the
 * all-category keyword rules, then the record's own type/subcategory/category.
 * Falls back to the coarse category only when nothing more specific is known.
 */
export function identifyPartType(input: {
  name?: string | null;
  type?: string | null;
  subcategory?: string | null;
  category?: string | null;
  hindiAlias?: string | null;
}): string {
  const nameText = `${input.name || ''} ${input.hindiAlias || ''}`.trim();
  const toks = ocrWords(nameText);
  for (const n of [3, 2, 1]) {
    for (let i = 0; i + n <= toks.length; i++) {
      const phrase = toks.slice(i, i + n).join(' ').toLowerCase();
      const can = synonymCanonical(phrase);
      if (can) return titleCaseOcr(can);
    }
  }
  const lower = ` ${nameText.toLowerCase()} `;
  for (const [needle, label] of SCAN_PART_TYPE_RULES) {
    if (scanRuleHit(lower, needle)) return label;
  }
  for (const v of [input.type, input.subcategory, input.category]) {
    const t = (v || '').trim();
    if (t) return titleCaseOcr(t);
  }
  return inferOcrCategory(nameText, nameText);
}

function scanYearNum(v: unknown): number | undefined {
  const m = String(v ?? '').match(/\b(19\d{2}|20\d{2})\b/);
  if (!m) return undefined;
  const y = parseInt(m[1], 10);
  return y >= 1950 && y <= 2035 ? y : undefined;
}

/**
 * Suitable cars from a catalogue part's REAL fitment data only: compat rows
 * (make/model/year per row, deduped), else recorded fitModels (+ the single
 * recorded make when there is exactly one — pairings are never invented),
 * with the part's own direct year bounds. No compat/fitment data → [] (the
 * caller shows "not recorded", never a guess).
 */
export function suitableCarsForPart(part: CataloguePart): SuitableCar[] {
  const out: SuitableCar[] = [];
  const seen = new Set<string>();
  const push = (make: string, model: string, yearText: string) => {
    const mk = (make || '').trim();
    const md = (model || '').trim();
    if (!md && !mk) return;
    const key = `${mk.toLowerCase()}|${md.toLowerCase()}|${yearText}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ make: mk, model: md, yearText });
  };
  if (part.compat && part.compat.length) {
    for (const c of part.compat) {
      const yr = (c.year || '').trim() || formatCatalogueYearRange({
        yearFrom: scanYearNum(c.yearFrom), yearTo: scanYearNum(c.yearTo),
      });
      push(c.make || '', c.model || '', yr);
      if (out.length >= 24) break;
    }
    if (out.length) return out;
  }
  const models = (part.fitModels || []).map((m) => (m || '').trim()).filter(Boolean);
  if (models.length) {
    const yr = formatCatalogueYearRange({ yearFrom: part.yearFrom ?? undefined, yearTo: part.yearTo ?? undefined })
      || (() => { const r = partYearRanges(part)[0]; return r ? formatCatalogueYearRange(r) : ''; })();
    const makes = (part.fitMakes || []).map((m) => (m || '').trim()).filter(Boolean);
    const onlyMake = makes.length === 1 ? makes[0] : '';
    for (const md of models) push(onlyMake, md, yr);
  }
  return out;
}

/** Suitable cars from a STOCK item's recorded fitment fields only. */
export function suitableCarsForItem(item: {
  make?: string; model?: string; year?: string; carFitment?: string;
}): SuitableCar[] {
  const models = (item.carFitment || '').split(',').map((x) => x.trim()).filter(Boolean);
  const list = models.length ? models : (item.model ? [item.model] : []);
  const out: SuitableCar[] = [];
  const seen = new Set<string>();
  for (const md of list) {
    const key = `${(item.make || '').toLowerCase()}|${md.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ make: (item.make || '').trim(), model: md, yearText: (item.year || '').trim() });
  }
  return out;
}

/** Front/rear/left/right from a part name (Search Protocol v2 + Hindi words). */
export function scanPositionForName(name: string): string {
  const pos = parseCatalogueQuery(name || '').position;
  if (pos) return titleCaseOcr(pos);
  const t = String(name || '');
  if (t.includes('आगे')) return 'Front';
  if (t.includes('पीछे')) return 'Rear';
  if (t.includes('बाएँ') || t.includes('बाएं')) return 'Left';
  if (t.includes('दाएँ') || t.includes('दाएं')) return 'Right';
  return '';
}

export interface ScanAlternativeInput {
  id: string;
  title?: string;
  brand?: string;
  oem?: string;
  partNumber?: string;
  barcode?: string;
  price?: number;
  mrp?: number;
  partType?: string;
  fitModels?: string[];
  suitableCars?: SuitableCar[];
  sourceLabel?: string;
  fitment?: string;
}

export interface ScanAlternative extends ScanAlternativeInput {
  via: 'same-code' | 'same-type-fitment';
}

/**
 * Strict alternatives for a scanned/photo item (Bug 20 discipline): a pool
 * row qualifies ONLY when it shares a verified code (OEM/part-no/barcode,
 * normalised) with the target, OR has the same auto part type AND a shared
 * fitment model. Deduped by brand+code (cheapest kept), same-code first,
 * then priced ascending, capped. Unrelated look-alikes never appear.
 */
export function strictScanAlternatives(
  target: ScanAlternativeInput,
  pool: ScanAlternativeInput[],
  limit = 6,
): ScanAlternative[] {
  const codeSetOf = (x: ScanAlternativeInput) => [x.oem, x.partNumber, x.barcode].map((c) => normalizePartCode(c || '')).filter(Boolean);
  const modelSetOf = (x: ScanAlternativeInput) => new Set<string>([
    ...(x.fitModels || []),
    ...(x.suitableCars || []).map((c) => c.model),
  ].map((m) => normalizePartCode(m || '')).filter(Boolean));
  const targetCodes = new Set(codeSetOf(target));
  const targetModels = modelSetOf(target);
  const targetType = normalizePartCode(target.partType || '');
  type Row = ScanAlternative & { _code: string };
  const byKey = new Map<string, Row>();
  for (const p of pool) {
    if (!p || p.id === target.id) continue;
    const codes = codeSetOf(p);
    const sameCode = codes.some((c) => targetCodes.has(c));
    const sameTypeFit = !!targetType && normalizePartCode(p.partType || '') === targetType
      && [...modelSetOf(p)].some((m) => targetModels.has(m));
    if (!sameCode && !sameTypeFit) continue;
    const code = codes[0] || '';
    const key = `${normalizePartCode(p.brand || '')}|${code || p.id.toLowerCase()}`;
    const row: Row = { ...p, via: sameCode ? 'same-code' : 'same-type-fitment', _code: code };
    const prev = byKey.get(key);
    if (!prev) { byKey.set(key, row); continue; }
    const pp = (row.price || 0) > 0 ? (row.price as number) : Number.POSITIVE_INFINITY;
    const xp = (prev.price || 0) > 0 ? (prev.price as number) : Number.POSITIVE_INFINITY;
    if (pp < xp) byKey.set(key, row);
  }
  const rows = [...byKey.values()];
  rows.sort((a, b) => {
    const av = a.via === 'same-code' ? 0 : 1;
    const bv = b.via === 'same-code' ? 0 : 1;
    if (av !== bv) return av - bv;
    const ap = (a.price || 0) > 0 ? (a.price as number) : Number.POSITIVE_INFINITY;
    const bp = (b.price || 0) > 0 ? (b.price as number) : Number.POSITIVE_INFINITY;
    return ap - bp || String(a.title || '').localeCompare(String(b.title || ''));
  });
  return rows.slice(0, Math.max(1, limit)).map(({ _code, ...rest }) => rest);
}

// ── 2 · Vehicle garage ────────────────────────────────────────────────────────

export interface GarageVehicle {
  id: string;
  make: string;
  model: string;
  year?: number;
  fuel?: string;
  customerName?: string;
  /**
   * v1.2.7: generation/type label ONLY when the catalogue states one for the
   * model (“Type 2”, “4th Gen”). Never guessed, never defaulted.
   */
  generation?: string;
}
const GARAGE_FUELS = ['Petrol', 'Diesel', 'CNG', 'Electric', 'Hybrid'];

export function validateGarageVehicle(v: { make?: string; model?: string; year?: number | string; fuel?: string }): string[] {
  const errs: string[] = [];
  if (!String(v.make || '').trim()) errs.push('Vehicle brand (make) is required');
  if (!String(v.model || '').trim()) errs.push('Model is required');
  if (v.year !== undefined && v.year !== '' && v.year !== null) {
    const y = typeof v.year === 'number' ? v.year : parseInt(String(v.year), 10);
    if (!Number.isInteger(y) || y < 1950 || y > 2035) errs.push('Year must be a 4-digit year (1950-2035)');
  }
  if (v.fuel && !GARAGE_FUELS.includes(v.fuel)) errs.push(`Fuel must be one of: ${GARAGE_FUELS.join(', ')}`);
  return errs;
}

export function normalizeGarageVehicle(v: { make?: string; model?: string; year?: number | string; fuel?: string; customerName?: string; generation?: string }, id: string): GarageVehicle {
  const y = v.year === undefined || v.year === '' || v.year === null
    ? undefined
    : (typeof v.year === 'number' ? v.year : parseInt(String(v.year), 10));
  return {
    id,
    make: String(v.make || '').trim(),
    model: String(v.model || '').trim(),
    year: y !== undefined && Number.isInteger(y) ? y : undefined,
    fuel: v.fuel ? String(v.fuel).trim() : undefined,
    customerName: v.customerName ? String(v.customerName).trim() : undefined,
    generation: v.generation ? String(v.generation).trim() : undefined,
  };
}

/** The shared catalogue filters for one garage vehicle (Year/Model reuse). */
export function garageCatalogueFilters(vehicle: GarageVehicle): CatalogueFilters {
  const f: CatalogueFilters = { vehicleBrand: vehicle.make, model: vehicle.model };
  if (vehicle.year) { f.yearFrom = vehicle.year; f.yearTo = vehicle.year; }
  // Fuel applies only where the catalogue records it (sparse) — the matcher
  // honestly excludes fuel-less rows while a garage fuel filter is active.
  if (vehicle.fuel) f.fuel = vehicle.fuel;
  return f;
}

const normWords = (s: string) => new Set((s || '').toLowerCase().match(/[a-z0-9]+/g) || []);
function modelInText(model: string, text: string): boolean {
  const m = normWords(model);
  if (!m.size) return false;
  const t = normWords(text);
  return Array.from(m).every((w) => t.has(w));
}

/** Does an inventory item (lite shape) fit this garage vehicle? */
export function garageFitsInventoryItem(
  vehicle: GarageVehicle,
  item: { carFitment?: string; model?: string; make?: string; year?: string },
): boolean {
  const text = `${item.model || ''} ${item.carFitment || ''}`;
  if (!modelInText(vehicle.model, text)) return false;
  if (vehicle.year) {
    const itemRange = parseYearRange(item.year || '');
    if (itemRange && !yearRangeOverlaps(itemRange, { yearFrom: vehicle.year, yearTo: vehicle.year })) return false;
    // No year stated on the item: model match alone still counts.
  }
  return true;
}

// ── 3 · Price compare ─────────────────────────────────────────────────────────

export interface ComparablePart {
  brand: string;
  price: number; // 0 = unknown
  mrp?: number;
  source?: string;
  name?: string;
}
export interface ComparedPart extends ComparablePart {
  marginPctVsMrp: number; // 0 when MRP unknown or <= price
  isCheapestWithPrice: boolean;
  savingVsMostExpensive: number;
}
export interface PriceComparison {
  rows: ComparedPart[];
  cheapestPrice: number; // 0 = no priced rows
  mostExpensivePrice: number;
  savingBestVsHighest: number;
  pricedCount: number;
}

export function comparePartPrices(parts: ComparablePart[]): PriceComparison {
  const priced = parts.filter((p) => p.price > 0);
  const cheapestPrice = priced.length ? Math.min(...priced.map((p) => p.price)) : 0;
  const mostExpensivePrice = priced.length ? Math.max(...priced.map((p) => p.price)) : 0;
  const rows: ComparedPart[] = parts
    .map((p) => ({
      ...p,
      marginPctVsMrp: p.mrp && p.mrp > p.price && p.price > 0
        ? Math.round(((p.mrp - p.price) / p.mrp) * 100)
        : 0,
      isCheapestWithPrice: p.price > 0 && cheapestPrice > 0 && p.price === cheapestPrice,
      savingVsMostExpensive: p.price > 0 ? round2(mostExpensivePrice - p.price) : 0,
    }))
    .sort((a, b) => {
      const ap = a.price > 0 ? a.price : Number.POSITIVE_INFINITY;
      const bp = b.price > 0 ? b.price : Number.POSITIVE_INFINITY;
      return ap - bp || a.brand.localeCompare(b.brand);
    });
  return {
    rows,
    cheapestPrice,
    mostExpensivePrice,
    savingBestVsHighest: round2(mostExpensivePrice - cheapestPrice),
    pricedCount: priced.length,
  };
}

export interface StrictComparePart extends ComparablePart {
  id: string;
  oem?: string;
  partNumber?: string;
  typeLabel?: string;
  category?: string;
  fitModels?: string[];
}
export interface StrictComparedPart extends StrictComparePart {
  marginPctVsMrp: number; // own price vs own MRP (0 when MRP unknown or <= price)
  isCheapestWithPrice: boolean;
  /** Saving vs the most expensive listing OF THE SAME OEM only; 0 otherwise
   *  (no savings claim is ever made across different parts). */
  savingVsSamePart: number;
  isCurrent: boolean;
}

/**
 * Strict price comparison (Bug 20): a candidate is comparable ONLY when it is
 * the same verified part (same normalised OEM/part number) or shares BOTH the
 * same part type AND a common fitment model with the current part. Unrelated
 * parts never appear just because the category or price is similar. Rows are
 * deduped by brand+OEM (best price kept), sorted price-ascending (unpriced
 * last), capped at `limit` (default 5).
 */
export function buildStrictPriceCompare(
  current: StrictComparePart,
  candidates: StrictComparePart[],
  limit = 5,
): StrictComparedPart[] {
  const norm = (v?: string) => (v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const codeOf = (p: StrictComparePart) => norm(p.oem) || norm(p.partNumber);
  const curCode = codeOf(current);
  const curType = norm(current.typeLabel) || norm(current.category);
  const curModels = new Set((current.fitModels || []).map((m) => norm(m)).filter(Boolean));
  const comparable = (p: StrictComparePart): boolean => {
    if (p.id === current.id) return true;
    const code = codeOf(p);
    if (curCode && code && code === curCode) return true; // verified same part
    const sameType = !!curType && (norm(p.typeLabel) || norm(p.category)) === curType;
    const shareFit = (p.fitModels || []).some((m) => curModels.has(norm(m)));
    return sameType && shareFit;
  };
  const byKey = new Map<string, StrictComparePart>();
  for (const p of [current, ...candidates]) {
    if (!comparable(p)) continue;
    const key = `${norm(p.brand)}|${codeOf(p) || p.id}`;
    const prev = byKey.get(key);
    if (!prev) { byKey.set(key, p); continue; }
    const pPrice = p.price > 0 ? p.price : Number.POSITIVE_INFINITY;
    const prevPrice = prev.price > 0 ? prev.price : Number.POSITIVE_INFINITY;
    if (pPrice < prevPrice) byKey.set(key, p); // keep best price
  }
  const all = [...byKey.values()];
  const sameCodeRows = curCode ? all.filter((p) => codeOf(p) === curCode) : [];
  const sameCodeMax = sameCodeRows.length ? Math.max(...sameCodeRows.map((p) => p.price || 0)) : 0;
  const cheapest = all.reduce((m, p) => (p.price > 0 ? Math.min(m, p.price) : m), Number.POSITIVE_INFINITY);
  const sorted = all.sort((a, b) => {
    const ap = a.price > 0 ? a.price : Number.POSITIVE_INFINITY;
    const bp = b.price > 0 ? b.price : Number.POSITIVE_INFINITY;
    return ap - bp || a.brand.localeCompare(b.brand);
  });
  return sorted.slice(0, Math.max(1, limit)).map((p) => ({
    ...p,
    marginPctVsMrp: p.mrp && p.mrp > p.price && p.price > 0
      ? Math.round(((p.mrp - p.price) / p.mrp) * 100)
      : 0,
    isCheapestWithPrice: p.price > 0 && p.price === cheapest,
    savingVsSamePart: codeOf(p) && codeOf(p) === curCode && sameCodeRows.length > 1 && p.price > 0
      ? round2(sameCodeMax - p.price)
      : 0,
    isCurrent: p.id === current.id,
  }));
}

/** Margin % of selling over purchase cost (0 when cost unknown). */
export function marginPct(sellingPrice: number, purchasePrice: number): number {
  if (!(sellingPrice > 0) || !(purchasePrice >= 0) || purchasePrice >= sellingPrice) return 0;
  return Math.round(((sellingPrice - purchasePrice) / sellingPrice) * 100);
}

// ── 4 · WhatsApp order ────────────────────────────────────────────────────────

/**
 * Normalises an Indian phone number for wa.me: strips punctuation, drops a
 * leading 0 or +91/91 country code, then re-adds 91 for 10-digit numbers.
 * Returns '' when the result is not a plausible 10-15 digit number.
 */
export function normalizeWhatsAppNumber(phone: string): string {
  let d = (phone || '').replace(/\D/g, '');
  if (!d) return '';
  if (d.startsWith('00')) d = d.slice(2);
  if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  if (d.length < 10 || d.length > 15) return '';
  return d.length === 10 ? `91${d}` : d;
}

export function buildWhatsAppUrl(phone: string, message: string): string {
  const intl = normalizeWhatsAppNumber(phone);
  if (!intl) return '';
  return `https://wa.me/${intl}?text=${encodeURIComponent(message)}`;
}

export interface SupplierOrderLine { name: string; sku?: string; qty: number }

export function buildSupplierOrderMessage(input: {
  shopName?: string;
  supplierName?: string;
  lines: SupplierOrderLine[];
}): string {
  const shop = (input.shopName || 'Hashmi').trim() || 'Hashmi';
  const sup = (input.supplierName || '').trim();
  const lines = input.lines.filter((l) => l && l.qty > 0);
  const head = sup ? `Hello ${sup},` : 'Hello,';
  const body = lines
    .map((l, i) => `${i + 1}. ${l.name}${l.sku ? ` (${l.sku})` : ''} — ${l.qty}`)
    .join('\n');
  return `${head}\nPlease supply the following for ${shop}:\n${body}\nPlease confirm price and delivery time. Thank you.`;
}

// ── 5 · Daily closing ─────────────────────────────────────────────────────────

export interface ClosingInvoiceLite { total: number; paidAtSale: number; paymentMode: string }
export interface ClosingLineLite { qty: number; price: number; discountShare: number; purchasePrice: number }
export interface ClosingPaymentLite { amount: number; mode: string }
export interface DailyClosingSummary {
  salesTotal: number; // billed total (plain price × qty − discount)
  profit: number; // revenue minus cost (mirrors db.getEarnings)
  cashReceived: number;
  upiReceived: number;
  cardReceived: number;
  creditCollected: number;
  udhaarToday: number; // today's Credit sales not paid at sale
  returnsTotal: number;
  invoiceCount: number;
}
const modeOf = (m: string) => (m === 'UPI' ? 'UPI' : m === 'Card' ? 'Card' : m === 'Cash' ? 'Cash' : 'Credit');

export function computeDailyClosingSummary(input: {
  invoices: ClosingInvoiceLite[];
  lines: ClosingLineLite[];
  payments?: ClosingPaymentLite[];
  returnsTotal?: number;
  returnsRestockedCost?: number;
}): DailyClosingSummary {
  let profit = 0;
  for (const l of input.lines || []) {
    profit += (l.price || 0) * (l.qty || 0) - (l.discountShare || 0) - (l.purchasePrice || 0) * (l.qty || 0);
  }
  profit -= input.returnsTotal || 0;
  profit += input.returnsRestockedCost || 0;
  const byMode = { Cash: 0, UPI: 0, Card: 0, Credit: 0 } as Record<'Cash' | 'UPI' | 'Card' | 'Credit', number>;
  let salesTotal = 0;
  let udhaarToday = 0;
  for (const inv of input.invoices || []) {
    salesTotal += inv.total || 0;
    const paid = inv.paidAtSale || 0;
    byMode[modeOf(inv.paymentMode)] += paid;
    if (modeOf(inv.paymentMode) === 'Credit') udhaarToday += Math.max(0, (inv.total || 0) - paid);
  }
  for (const p of input.payments || []) byMode[modeOf(p.mode)] += Math.abs(p.amount || 0);
  return {
    salesTotal: round2(salesTotal),
    profit: round2(profit),
    cashReceived: round2(byMode.Cash),
    upiReceived: round2(byMode.UPI),
    cardReceived: round2(byMode.Card),
    creditCollected: round2(byMode.Credit),
    udhaarToday: round2(udhaarToday),
    returnsTotal: round2(input.returnsTotal || 0),
    invoiceCount: (input.invoices || []).length,
  };
}

const rs = (n: number) => `Rs ${round2(n).toLocaleString('en-IN')}`;

export function buildDailyClosingText(dateKey: string, s: DailyClosingSummary, shopName?: string): string {
  const lines = [
    `Hashmi${shopName ? ` — ${shopName}` : ''} · Daily Closing ${dateKey}`,
    `Billed: ${rs(s.salesTotal)} (${s.invoiceCount} bill${s.invoiceCount === 1 ? '' : 's'})`,
    `Profit (after cost): ${rs(s.profit)}`,
    `Cash received: ${rs(s.cashReceived)}`,
    `UPI received: ${rs(s.upiReceived)}`,
    `Card received: ${rs(s.cardReceived)}`,
    `Credit collected: ${rs(s.creditCollected)}`,
    `New udhaar today: ${rs(s.udhaarToday)}`,
    `Returns: ${rs(s.returnsTotal)}`,
  ];
  return lines.join('\n');
}

// ── 8 · Dead stock ────────────────────────────────────────────────────────────

export interface DeadStockLite {
  id: string;
  qty: number;
  lastMovementAt?: number | null;
  createdAt?: number;
  [k: string]: unknown;
}
export const DEAD_STOCK_DAYS = 90;
const DAY_MS = 86400000;

export function deadStockAgeDays(item: DeadStockLite, now: number): number {
  const last = item.lastMovementAt ? +item.lastMovementAt : (item.createdAt ? +item.createdAt : 0);
  if (!last) return 0;
  return Math.floor((now - last) / DAY_MS);
}

export function findDeadStockItems<T extends DeadStockLite>(items: T[], now: number, thresholdDays = DEAD_STOCK_DAYS): Array<T & { ageDays: number }> {
  return items
    .filter((i) => i.qty > 0)
    .map((i) => ({ ...i, ageDays: deadStockAgeDays(i, now) }))
    .filter((i) => i.ageDays >= thresholdDays)
    .sort((a, b) => b.ageDays - a.ageDays);
}

export function suggestedDiscountPct(ageDays: number): number {
  if (ageDays >= 365) return 30;
  if (ageDays >= 180) return 20;
  if (ageDays >= DEAD_STOCK_DAYS) return 10;
  return 0;
}

/** Suggested clearance price; never below purchase cost (floored, flagged). */
export function suggestedClearancePrice(sellingPrice: number, purchaseCost: number, ageDays: number): { pct: number; price: number; flooredAtCost: boolean } {
  const pct = suggestedDiscountPct(ageDays);
  if (!(sellingPrice > 0) || pct === 0) return { pct, price: sellingPrice, flooredAtCost: false };
  const raw = round2(sellingPrice * (1 - pct / 100));
  if (purchaseCost > 0 && raw <= purchaseCost) return { pct, price: round2(purchaseCost), flooredAtCost: true };
  return { pct, price: raw, flooredAtCost: false };
}

export type { YearRange };

// ── 1b · OCR candidate extraction + ML Kit/cloud source choice (pure) ─────────

export interface OcrCandidates {
  /** Code-like tokens with digits (part numbers as read off the label). */
  partNumbers: string[];
  /** Longer code tokens more likely to be OEM numbers (letters+digits mix). */
  oems: string[];
  /** 8–14 digit sequences (EAN/UPC barcodes read as text). */
  barcodes: string[];
  /** Frequent long words (brand/model hints for the review screen). */
  words: string[];
}

/**
 * Splits raw OCR text into selectable candidates for the review screen.
 * Deterministic heuristics only — nothing here claims a candidate IS the
 * OEM/part number; the user picks/confirms in review (never auto-saved).
 */
export function extractOcrCandidates(text: string): OcrCandidates {
  const src = String(text || '');
  const seen = new Set<string>();
  const push = (arr: string[], v: string, cap: number) => {
    const key = v.toUpperCase();
    if (seen.has(key) || arr.length >= cap) return;
    seen.add(key);
    arr.push(v);
  };
  const barcodes: string[] = [];
  for (const m of src.match(/\b\d[\d ]{7,}\d\b/g) || []) {
    const digits = m.replace(/\D/g, '');
    if (digits.length >= 8 && digits.length <= 14) push(barcodes, digits, 6);
  }
  const partNumbers: string[] = [];
  const oems: string[] = [];
  for (const m of src.match(/[A-Za-z0-9][A-Za-z0-9\-/]{2,}/g) || []) {
    const t = m.trim();
    if (!/\d/.test(t)) continue;
    const hasLetter = /[A-Za-z]/.test(t);
    if (digitsOnly(t) && t.length >= 8 && t.length <= 14) continue; // barcode bucket
    if (hasLetter && /\d{2,}/.test(t) && t.length >= 6) push(oems, t, 10);
    else push(partNumbers, t, 10);
  }
  const freq = new Map<string, number>();
  for (const w of src.toUpperCase().match(/[A-Z]{4,}/g) || []) {
    if (['THIS', 'THAT', 'WITH', 'FROM', 'MADE'].includes(w)) continue;
    freq.set(w, (freq.get(w) || 0) + 1);
  }
  const words = Array.from(freq.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 12)
    .map(([w]) => w);
  return { partNumbers, oems, barcodes, words };
}

function digitsOnly(s: string): boolean {
  return /^\d+$/.test(s);
}

/** Is on-device OCR text worth trusting over a cloud call? */
export function ocrTextUsable(text: string): boolean {
  const t = String(text || '').trim();
  if (t.length >= 20) return true;
  return extractOcrSearchTokens(t).length > 0;
}

export type OcrChosenSource = 'mlkit-latin' | 'mlkit-devanagari' | 'cloud' | 'none';
export interface OcrChoice {
  source: OcrChosenSource;
  text: string;
  /** True when cloud was used because ML Kit yielded nothing/unusable text. */
  usedCloudFallback: boolean;
  label: string;
}

/**
 * OFFLINE-FIRST source selection (pure; services.ocrImageSmart feeds it):
 * usable ML Kit text always wins; cloud is attempted only when ML Kit is
 * unavailable/empty/thin; if cloud also fails, thin ML Kit text is still
 * returned (honestly labelled) rather than nothing.
 */
export function chooseOcrSource(input: {
  mlkitText?: string | null;
  mlkitSource?: 'mlkit-latin' | 'mlkit-devanagari' | null;
  cloudText?: string | null;
  cloudAttempted?: boolean;
}): OcrChoice {
  const mlkit = String(input.mlkitText || '').trim();
  const cloud = String(input.cloudText || '').trim();
  if (mlkit && ocrTextUsable(mlkit)) {
    const source = input.mlkitSource === 'mlkit-devanagari' ? 'mlkit-devanagari' : 'mlkit-latin';
    return {
      source,
      text: mlkit,
      usedCloudFallback: false,
      label: source === 'mlkit-devanagari' ? 'ML Kit on-device (Hindi)' : 'ML Kit on-device',
    };
  }
  if (cloud) {
    return { source: 'cloud', text: cloud, usedCloudFallback: true, label: 'OCR.space' };
  }
  if (mlkit) {
    const source = input.mlkitSource === 'mlkit-devanagari' ? 'mlkit-devanagari' : 'mlkit-latin';
    return {
      source,
      text: mlkit,
      usedCloudFallback: !!input.cloudAttempted,
      label: source === 'mlkit-devanagari' ? 'ML Kit on-device (Hindi, low confidence)' : 'ML Kit on-device (low confidence)',
    };
  }
  return { source: 'none', text: '', usedCloudFallback: !!input.cloudAttempted, label: 'No OCR text read' };
}
