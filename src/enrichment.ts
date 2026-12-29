// ── Data cleanup / normalisation pass (pure, idempotent, non-destructive) ───
// Every source (Long Long, Sunny, Maruti staged import, manual entry, OCR) feeds
// the same pass. Rules:
//   • The ORIGINAL text is never mutated — changed fields are recorded in
//     `raw` on first touch and kept forever.
//   • Running the pass twice changes nothing (idempotency is tested).
//   • Nothing is deleted or merged here; dedupe only REPORTS duplicates.
//   • Fitment is never invented: make/model/year parsed from a title is marked
//     confidence:'title' and only ever used as a search hint.

import {
  canonicalCategory, canonicalBrand, canonicalPosition, canonicalPositionLabel,
  recordCompleteness, duplicateKey, titleFitmentHints, OTHER_VERIFY,
  type CanonicalCategory,
} from './catalogueTaxonomy';
import { parseVehicleFromTitle, type FitmentEvidence, fitmentEvidence, marutiModelCanonical } from './fitment';

export interface RawPartRecord {
  id?: string;
  name?: string;
  sku?: string;
  oem?: string;
  brand?: string;
  category?: string;
  subCategory?: string;
  type?: string;
  position?: string;
  unit?: string;
  fitmentText?: string;
  fitModels?: string[] | string;
  make?: string;
  model?: string;
  year?: string | number;
  price?: number;
  mrp?: number;
  purchasePrice?: number;
  imageUrl?: string;
  description?: string;
  source?: string;
}

export interface FieldChange {
  field: string;
  from: string;
  to: string;
  why: string;
}

export interface EnrichedPartRecord extends RawPartRecord {
  /** Original values of every field this pass changed (write-once). */
  raw: Record<string, string>;
  changes: FieldChange[];
  categoryCanonical: CanonicalCategory | typeof OTHER_VERIFY;
  positionCanonical: string;
  aliases: string[];
  fitment: FitmentEvidence;
  dedupeKey: string;
  completeness: number;
}

// ── Units ────────────────────────────────────────────────────────────────────

const UNIT_MAP: Record<string, string> = {
  pcs: 'pcs', pc: 'pcs', piece: 'pcs', pieces: 'pcs', nos: 'pcs', no: 'pcs', unit: 'pcs', nag: 'pcs', नग: 'pcs',
  set: 'set', sets: 'set', kit: 'kit', kits: 'kit', pair: 'pair', pairs: 'pair', jodi: 'pair', जोड़ी: 'pair',
  l: 'L', ltr: 'L', litre: 'L', liter: 'L', litres: 'L', liters: 'L', लीटर: 'L',
  ml: 'ml', mltr: 'ml', मिली: 'ml',
  kg: 'kg', kilo: 'kg', kilos: 'kg', किलो: 'kg',
  g: 'g', gm: 'g', gms: 'g', gram: 'g', grams: 'g', ग्राम: 'g',
  m: 'm', mtr: 'm', meter: 'm', metre: 'm', मीटर: 'm',
  ft: 'ft', feet: 'ft', फीट: 'ft',
  box: 'box', roll: 'roll', bottle: 'bottle', can: 'can', tin: 'kg',
};

export function normalizeUnit(raw: string | undefined): string {
  const u = (raw || '').toLowerCase().trim().replace(/\.$/, '');
  if (!u) return 'pcs';
  return UNIT_MAP[u] || (u.length <= 4 ? u : 'pcs');
}

// ── Part-type aliases (Latin + Hinglish + Devanagari) ───────────────────────
// The same physical part is typed dozens of ways. Each alias below is mapped to
// the CANONICAL category it belongs to, so a cleanup pass can fill a missing
// category and search can match a Hinglish word. Nothing here is fitment.

export const PART_TYPE_ALIASES: Record<string, string[]> = {
  'Brakes': ['brake pad', 'brake pads', 'brake shoe', 'brake shoes', 'brake disc', 'disc rotor', 'brake drum', 'caliper', 'master cylinder', 'ब्रेक पैड', 'ब्रेक', 'ब्रेक शू'],
  'Filters': ['oil filter', 'air filter', 'fuel filter', 'diesel filter', 'cabin filter', 'ac filter', 'filter', 'तेल फ़िल्टर', 'तेल फिल्टर', 'एयर फिल्टर', 'हवा फिल्टर', 'फ़िल्टर', 'फिल्टर'],
  'Engine': ['piston', 'piston ring', 'crankshaft', 'camshaft', 'valve', 'cylinder head', 'gasket', 'gasket kit', 'timing chain', 'पिस्टन', 'इंजन'],
  'Suspension & Steering': ['shock absorber', 'shocker', 'strut', 'spring', 'leaf spring', 'bush', 'bushes', 'ball joint', 'tie rod', 'steering rack', 'control arm', 'शॉकर', 'शॉक एब्जॉर्बर', 'सस्पेंशन'],
  'Transmission & Clutch': ['clutch plate', 'pressure plate', 'clutch kit', 'release bearing', 'gearbox', 'gear box', 'synchro', 'क्लच', 'क्लच प्लेट', 'गियरबॉक्स'],
  'Electrical & Battery': ['battery', 'alternator', 'starter', 'self motor', 'self starter', 'ignition coil', 'relay', 'fuse', 'wiring', 'ecm', 'sensor', 'बैटरी', 'सेल्फ स्टार्टर', 'ऑल्टरनेटर'],
  'Lighting': ['headlight', 'head light', 'headlamp', 'tail lamp', 'tail light', 'indicator', 'blinker', 'fog lamp', 'bulb', 'led', 'हेडलाइट', 'हेड लाइट', 'इंडिकेटर', 'बल्ब'],
  'Cooling': ['radiator', 'radiator fan', 'coolant', 'water pump', 'thermostat', 'condenser fan', 'रेडिएटर', 'कूलेंट', 'पानी पंप'],
  'Fuel System': ['fuel pump', 'fuel injector', 'injector', 'carburettor', 'carburetor', 'throttle body', 'fuel tank', 'फ्यूल पंप', 'इंजेक्टर'],
  'Air Conditioning': ['ac compressor', 'compressor', 'ac gas', 'condenser', 'evaporator', 'blower motor', 'ac pipe', 'एसी कंप्रेसर', 'एसी गैस', 'कंप्रेसर'],
  'Body & Exterior': ['bumper', 'fender', 'mudflap', 'mud flap', 'door handle', 'grille', 'mirror cover', 'wiper', 'wiper blade', 'body cover', 'बंपर', 'फेंडर', 'वाइपर'],
  'Interior & Trim': ['seat cover', 'floor mat', 'mat', 'steering cover', 'dashboard', 'sun visor', 'सीट कवर', 'मैट'],
  'Glass & Mirrors': ['windshield', 'windscreen', 'glass', 'side mirror', 'rear view mirror', 'mirror', 'शीशा', 'दर्पण'],
  'Tyres': ['tyre', 'tire', 'tube', 'tubeless', 'टायर', 'ट्यूब'],
  'Wheels & Bearings': ['wheel', 'wheel bearing', 'bearing', 'hub', 'alloy', 'rim', 'पहिया', 'बेयरिंग'],
  'Exhaust': ['silencer', 'muffler', 'exhaust pipe', 'catalytic', 'साइलेंसर'],
  'Belts, Hoses & Pulleys': ['belt', 'fan belt', 'timing belt', 'v-belt', 'hose', 'radiator hose', 'pulley', 'tensioner', 'बेल्ट', 'पाइप'],
  'Oils & Fluids': ['engine oil', 'gear oil', 'brake oil', 'brake fluid', 'grease', 'coolant oil', 'oil', 'तेल', 'ग्रीस', 'इंजन ऑयल'],
  'Accessories & Tools': ['tool', 'tool kit', 'jack', 'pump', 'spanner', 'wrench', 'औजार', 'जैक'],
};

/** Find the canonical part-type category implied by a name/title. */
export function inferCategory(name: string): { category: CanonicalCategory | typeof OTHER_VERIFY; matched: string } {
  const text = ` ${(name || '').toLowerCase()} `;
  let best: { category: CanonicalCategory | typeof OTHER_VERIFY; matched: string; len: number } | null = null;
  for (const [category, aliases] of Object.entries(PART_TYPE_ALIASES)) {
    for (const alias of aliases) {
      if (!text.includes(alias)) continue;
      if (!best || alias.length > best.len) best = { category: category as CanonicalCategory, matched: alias, len: alias.length };
    }
  }
  if (!best) return { category: OTHER_VERIFY, matched: '' };
  return { category: best.category, matched: best.matched };
}

/** Searchable alias list for a name (Latin + Devanagari + Hinglish). */
export function aliasesForName(name: string): string[] {
  const found = inferCategory(name);
  if (!found.matched) return [];
  const out = new Set<string>();
  for (const alias of (PART_TYPE_ALIASES[found.category] || [])) {
    if (alias !== found.matched) out.add(alias);
  }
  return [...out].sort();
}

// ── Year / fitment text parsing ─────────────────────────────────────────────

export function parseYearText(raw: string | number | undefined): { from?: number; to?: number } {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 1950) return { from: Math.floor(raw), to: Math.floor(raw) };
  const t = String(raw ?? '');
  const span = t.match(/(19|20)\d{2}\s*(?:-|–|—|to|se)\s*((?:19|20)\d{2})?/i);
  if (span) {
    const from = Number(span[0].match(/(19|20)\d{2}/)![0]);
    const to = span[2] ? Number(span[2]) : undefined;
    return to ? { from, to } : { from };
  }
  const one = t.match(/(19|20)\d{2}/);
  if (one) return { from: Number(one[0]), to: Number(one[0]) };
  return {};
}

// ── The pass ────────────────────────────────────────────────────────────────

function fitModelsOf(v: string[] | string | undefined): string[] {
  if (Array.isArray(v)) return v.map((x) => String(x).trim()).filter(Boolean);
  return String(v || '').split(/[,;/]/).map((x) => x.trim()).filter(Boolean);
}

/**
 * Enrich one record. Idempotent by construction: every rule sets a field only
 * when the canonical form differs from what is there, and the raw snapshot is
 * taken from whatever the FIRST pass saw.
 */
export function enrichPartRecord(rec: RawPartRecord): EnrichedPartRecord {
  const raw: Record<string, string> = {};
  const changes: FieldChange[] = [];
  const out: RawPartRecord = { ...rec };

  const setIfChanged = (field: keyof RawPartRecord, next: string, why: string) => {
    const cur = String((out as Record<string, unknown>)[field] ?? '');
    if (!next || next === cur) return;
    if (cur) raw[field as string] = cur;
    (out as Record<string, unknown>)[field] = next;
    changes.push({ field: field as string, from: cur, to: next, why });
  };

  // 1. Category: canonicalise whatever is there, else infer from the name.
  const rawCat = String(out.category || out.type || '');
  let cat = rawCat ? canonicalCategory(rawCat) : OTHER_VERIFY;
  if (cat === OTHER_VERIFY) {
    const inferred = inferCategory(out.name || '');
    if (inferred.category !== OTHER_VERIFY) cat = inferred.category;
  }
  if (cat !== OTHER_VERIFY) setIfChanged('category', cat, rawCat ? 'canonical category' : 'category inferred from part name');
  else if (rawCat && rawCat !== OTHER_VERIFY) setIfChanged('category', OTHER_VERIFY, 'no known part type — flagged Other-Verify');

  // 2. Brand canonicalisation (parts brand, not vehicle make).
  const brandRaw = String(out.brand || '');
  if (brandRaw) {
    const b = canonicalBrand(brandRaw);
    if (b && b !== brandRaw) setIfChanged('brand', b, 'canonical brand');
  }

  // 3. Unit — only when a unit was actually entered (an empty unit stays empty;
  //    filling it would churn every row without any benefit).
  if (String(out.unit || '').trim()) setIfChanged('unit', normalizeUnit(out.unit), 'normalised unit');

  // 4. Vehicle make/model/year: structured fields first, then title hints.
  const modelList = fitModelsOf(out.fitModels).map((m) => marutiModelCanonical(m) || m);
  if (modelList.length && !out.model) setIfChanged('model', modelList.join(', '), 'model taken from structured fitment');
  if (!out.make) {
    const hints = titleFitmentHints(`${out.name || ''} ${out.fitmentText || ''} ${out.description || ''}`);
    if (hints.makes[0]) setIfChanged('make', hints.makes[0], 'make parsed from title (unconfirmed)');
  }
  if (!out.model) {
    const parsed = parseVehicleFromTitle(`${out.name || ''} ${out.fitmentText || ''}`);
    if (parsed.model) setIfChanged('model', parsed.model, 'model parsed from title (unconfirmed)');
  }
  if (!out.year) {
    const yr = parseYearText(out.fitmentText || out.name || '');
    if (yr.from) setIfChanged('year', yr.to && yr.to !== yr.from ? `${yr.from}-${yr.to}` : String(yr.from), 'year parsed from title/fitment text');
  }

  // 5. Position (side) canonicalisation — RHD assumption is explicit.
  const posRaw = String(out.position || '');
  let positionCanonical = '';
  if (posRaw) {
    const p = canonicalPosition(posRaw, { rhd: true });
    const posAny: string = p as unknown as string;
    positionCanonical = posAny === 'unconfirmedSide' ? canonicalPositionLabel(posRaw, { rhd: false }) : canonicalPositionLabel(posRaw, { rhd: true });
    if (positionCanonical && positionCanonical !== posRaw) setIfChanged('position', positionCanonical, 'canonical position/side');
  }

  // 6. Fitment evidence + completeness + dedupe key (report only).
  const fitment = fitmentEvidence({
    fitModels: modelList,
    fitmentText: out.fitmentText,
    name: out.name,
    description: out.description,
    fitMakes: out.make ? [out.make] : [],
  } as never);

  const enriched: EnrichedPartRecord = {
    ...out,
    raw,
    changes,
    categoryCanonical: cat,
    positionCanonical,
    aliases: aliasesForName(out.name || ''),
    fitment,
    dedupeKey: duplicateKey({ name: out.name, oem: out.oem, partNumber: out.sku, brand: out.brand, price: out.price }),
    completeness: recordCompleteness({ oem: out.oem, partNumber: out.sku, brand: out.brand, price: out.price, category: cat === OTHER_VERIFY ? '' : cat, imageUrl: out.imageUrl, fitmentText: out.fitmentText, fitModels: modelList, name: out.name }),
  };
  return enriched;
}

export interface EnrichmentSummary {
  total: number;
  changed: number;
  unchanged: number;
  byField: Record<string, number>;
  byCategory: Record<string, number>;
  otherVerify: number;
  withModelParsed: number;
  withYearParsed: number;
  aliasesAdded: number;
}

/** Run the pass over a batch. Pure — the caller persists what it wants. */
export function enrichAll(records: RawPartRecord[]): { records: EnrichedPartRecord[]; summary: EnrichmentSummary } {
  const byField: Record<string, number> = {};
  const byCategory: Record<string, number> = {};
  let changed = 0;
  let otherVerify = 0;
  let withModelParsed = 0;
  let withYearParsed = 0;
  let aliasesAdded = 0;
  const recordsOut = records.map((r) => {
    const e = enrichPartRecord(r);
    if (e.changes.length) changed++;
    for (const c of e.changes) {
      byField[c.field] = (byField[c.field] || 0) + 1;
      if (c.field === 'model' && c.why.includes('title')) withModelParsed++;
      if (c.field === 'year') withYearParsed++;
    }
    byCategory[e.categoryCanonical] = (byCategory[e.categoryCanonical] || 0) + 1;
    if (e.categoryCanonical === OTHER_VERIFY) otherVerify++;
    aliasesAdded += e.aliases.length;
    return e;
  });
  return {
    records: recordsOut,
    summary: {
      total: records.length, changed, unchanged: records.length - changed,
      byField, byCategory, otherVerify, withModelParsed, withYearParsed, aliasesAdded,
    },
  };
}

/** Report duplicates without touching data (name+oem+sku+brand+price key). */
export function duplicateReport(records: RawPartRecord[]): { groups: number; extraRows: number; keys: string[] } {
  const seen = new Map<string, number>();
  for (const r of records) {
    const k = duplicateKey({ name: r.name, oem: r.oem, partNumber: r.sku, brand: r.brand, price: r.price });
    if (!k.trim()) continue;
    seen.set(k, (seen.get(k) || 0) + 1);
  }
  const keys = [...seen.entries()].filter(([, n]) => n > 1).map(([k]) => k);
  return { groups: keys.length, extraRows: keys.reduce((acc, k) => acc + (seen.get(k)! - 1), 0), keys: keys.sort() };
}

/** Honest one-line summary for the UI "Data cleanup" row. */
export function enrichmentSummaryLine(s: EnrichmentSummary): string {
  if (!s.total) return 'No parts to clean up yet.';
  const parts = [`${s.total} parts checked`, `${s.changed} updated`];
  if (s.otherVerify) parts.push(`${s.otherVerify} still Other-Verify`);
  if (s.withModelParsed) parts.push(`${s.withModelParsed} model(s) parsed from titles (unconfirmed)`);
  return parts.join(' · ');
}
