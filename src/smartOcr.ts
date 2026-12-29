// ── Smart OCR matching orchestration (shared: Home / Billing / PhotoSearch) ──
// One pipeline for every photo-label entry point:
//   OCR text → structured fields (features.extractOcrFields)
//   → exact codes against YOUR STOCK, then the OFFLINE catalogue
//   → Search Protocol v2 semantic catalogue + local stock search
//   → per-candidate honest confidence (features.assessSmartOcrMatch).
// Matching NEVER writes anything: no stock movement, no cart add, no save.
// Screens must show the review and wait for an explicit Confirm tap.

import { getItemByCode, searchItemsSimple } from './db';
import { lookupCatalogueToken, searchCatalogueSemantic, type CatalogueExactHit } from './catalogue';
import {
  assessSmartOcrMatch, extractOcrFields, identifyPartType, ocrFieldsSearchText,
  scanPositionForName, strictScanAlternatives, suitableCarsForItem, suitableCarsForPart,
  type OcrFields, type ScanAlternative, type SmartOcrMatchAssessment, type SuitableCar,
} from './features';
import { fusePhotoBand, imageSimilarity, rankWithImageSimilarity, type ImageFeatures } from './photoId';
import { resolveSellingPrice } from './format';
import { cataloguePartToDraft, cataloguePartType, formatCatalogueYearRange, normalizePartCode, type CatalogueFilterInput, type CataloguePart, type ScoredPart } from './semantic';
import type { LookupDraft } from './lookup';
import type { Item } from './types';

export type SmartOcrCandidateKind = 'stock' | 'catalogue';

export interface SmartOcrCandidate {
  /** Stock item id for kind=stock; catalogue part id for kind=catalogue. */
  id: string;
  kind: SmartOcrCandidateKind;
  title: string;
  brand: string;
  category: string;
  oem: string;
  partNumber: string;
  barcode: string;
  /** Selling price resolved by the one-source rule (stock wins; MRP never). */
  price: number;
  mrp: number;
  qty?: number;
  fitment: string;
  /** Auto-chosen specific part type for this candidate (every category). */
  partType: string;
  /** Suitable cars from the part's OWN real fitment data only. */
  suitableCars: SuitableCar[];
  /** Front/rear/left/right where the row/scan carries it, else ''. */
  position: string;
  /** Strict alternatives: same verified code, or same part type + shared fitment. */
  alternatives?: ScanAlternative[];
  /** Weak visual signal vs the user's captured photo (0..1) when a LOCAL
   *  reference photo exists; absent otherwise. Never creates a match alone. */
  imageSimilarity?: number;
  imageUrl: string;
  exactCode?: string;
  matchedOn?: string;
  sourceLabel: string;
  reasons: string[];
  assessment: SmartOcrMatchAssessment;
  item?: Item;
  part?: CataloguePart;
  scored?: ScoredPart;
}

export interface SmartOcrMatch {
  text: string;
  fields: OcrFields;
  /** Scan Identify: auto-chosen part type for the scanned item (all categories). */
  partType: string;
  /** Scan Identify: position from the scanned label where readable. */
  position: string;
  candidates: SmartOcrCandidate[];
  /** Overall honest tier (from the best candidate; None when nothing found). */
  assessment: SmartOcrMatchAssessment;
  exactFound: boolean;
  /** True once local stock AND the offline catalogue were both searched. */
  offlineSearched: boolean;
}

const compact = (s?: string | null) => normalizePartCode(s || '');

function codeSet(c: { sku?: string; oem?: string; barcode?: string; partNumber?: string }): string[] {
  return [c.sku, c.oem, c.barcode, c.partNumber].map((x) => compact(x)).filter(Boolean);
}

function stockSuitableCars(item: Item): SuitableCar[] {
  return suitableCarsForItem({ make: item.make, model: item.model, year: item.year, carFitment: item.carFitment });
}

function stockCandidate(
  item: Item, text: string, fields: OcrFields, exactCode: string | undefined, sourceLabel: string,
): SmartOcrCandidate {
  const assessment = assessSmartOcrMatch({
    ocrText: text, fields, exactCode,
    candidate: {
      exactCode, title: item.name, brand: item.brand, category: item.category,
      oem: item.oem, partNumber: item.sku, barcode: item.barcode,
      fitModels: item.carFitment ? item.carFitment.split(',').map((x) => x.trim()).filter(Boolean) : [],
      fitMakes: [item.make].filter(Boolean),
      fitmentText: [item.make, item.model, item.carFitment, item.year].filter(Boolean).join(' '),
    },
  });
  const partType = identifyPartType({ name: item.name, category: item.category });
  const suitableCars = stockSuitableCars(item);
  return {
    id: item.id, kind: 'stock', title: item.name, brand: item.brand, category: item.category,
    oem: item.oem, partNumber: item.sku, barcode: item.barcode,
    price: item.sellingPrice, mrp: item.mrp || 0, qty: item.qty,
    fitment: [item.make, item.model, item.year, item.carFitment].filter(Boolean).join(' · '),
    partType, suitableCars, position: scanPositionForName(`${item.name}`),
    imageUrl: item.photoUri || '', exactCode, matchedOn: exactCode ? 'exact' : undefined,
    sourceLabel, reasons: assessment.reasons, assessment, item,
  };
}

function catalogueCandidate(
  part: CataloguePart, text: string, fields: OcrFields,
  opts: { exactCode?: string; matchedOn?: string; sourceLabel: string; scored?: ScoredPart; reasons?: string[] },
): SmartOcrCandidate {
  const assessment = assessSmartOcrMatch({
    ocrText: text, fields, exactCode: opts.exactCode || part.oem || part.partNumber || part.barcode || null,
    candidate: {
      exactCode: opts.exactCode, title: part.name, brand: part.brand,
      category: part.category, type: part.type, subcategory: part.subcategory,
      oem: part.oem, partNumber: part.partNumber, barcode: part.barcode,
      hindiAlias: part.hindiAlias, fitModels: part.fitModels, fitMakes: part.fitMakes,
      fitmentText: part.fitmentText, fuel: part.fuel,
      perfectFit: opts.scored?.perfectFit, modelMatch: opts.scored?.modelMatch, partTypeMatch: opts.scored?.partTypeMatch,
    },
  });
  const partType = identifyPartType({ name: part.name, type: part.type, subcategory: part.subcategory, category: part.category, hindiAlias: part.hindiAlias });
  const suitableCars = suitableCarsForPart(part);
  return {
    id: part.id, kind: 'catalogue', title: part.name, brand: part.brand, category: part.category,
    oem: part.oem, partNumber: part.partNumber, barcode: part.barcode,
    price: resolveSellingPrice(part.price, opts.scored?.inventoryPrice),
    mrp: part.mrp || 0, qty: opts.scored?.inventoryQty,
    fitment: part.fitmentText || [...(part.fitMakes || []), ...(part.fitModels || [])].filter(Boolean).join(' · '),
    partType, suitableCars, position: scanPositionForName(`${part.name} ${part.type || ''}`),
    imageUrl: part.imageUrl || '', exactCode: opts.exactCode, matchedOn: opts.matchedOn,
    sourceLabel: opts.sourceLabel, reasons: opts.reasons?.length ? opts.reasons : assessment.reasons,
    assessment, part, scored: opts.scored,
  };
}

async function findLocalExact(code: string): Promise<Item | null> {
  const variants = Array.from(new Set([code, code.toUpperCase(), compact(code)].filter(Boolean)));
  for (const v of variants) {
    const hit = await getItemByCode(v).catch(() => null);
    if (hit) return hit;
  }
  // Case/separator-insensitive fallback through the shared local search,
  // filtered back to a true code equality (never a fuzzy guess).
  const found = await searchItemsSimple(code, 12).catch(() => [] as Item[]);
  const target = compact(code);
  return found.find((it) => codeSet(it).includes(target)) || null;
}



// ── Scan Identify enrichment (all categories, same OCR run) ──────────────────
// Every candidate carries the auto part type, suitable cars from its OWN real
// fitment data, position where applicable, and strict alternatives. The pool
// comes from the same local stores (stock text search + catalogue token
// search); a pool failure only leaves alternatives empty — never a guess.

async function enrichAlternatives(candidates: SmartOcrCandidate[]): Promise<void> {
  // Candidates enrich independently — overlap their local pool lookups
  // instead of serialising every awaited query candidate-after-candidate.
  await Promise.all(candidates.map(async (cand) => {
    try {
      const seen = new Set<string>([cand.id]);
      const pool: Parameters<typeof strictScanAlternatives>[1] = [];
      const target = {
        id: cand.id, title: cand.title, brand: cand.brand, oem: cand.oem,
        partNumber: cand.partNumber, barcode: cand.barcode, price: cand.price || 0,
        mrp: cand.mrp || 0, partType: cand.partType, suitableCars: cand.suitableCars,
        fitModels: cand.suitableCars.map((c) => c.model), fitment: cand.fitment,
      };
      const terms = Array.from(new Set([
        cand.oem, cand.partNumber, cand.barcode, cand.partType,
        ...cand.suitableCars.slice(0, 2).map((c) => c.model),
      ].filter(Boolean) as string[])).slice(0, 5);
      for (const term of terms) {
        const stockHits = await searchItemsSimple(term, 24).catch(() => [] as Item[]);
        for (const it of stockHits) {
          if (seen.has(it.id)) continue;
          seen.add(it.id);
          pool.push({
            id: it.id, title: it.name, brand: it.brand, oem: it.oem, partNumber: it.sku,
            barcode: it.barcode, price: it.sellingPrice || 0, mrp: it.mrp || 0,
            partType: identifyPartType({ name: it.name, category: it.category }),
            fitModels: it.carFitment ? it.carFitment.split(',').map((m) => m.trim()).filter(Boolean) : [],
            fitment: it.carFitment, sourceLabel: 'Stock',
          });
        }
        const catHits = await lookupCatalogueToken(term).catch(() => null);
        const catPart = catHits?.hit?.part;
        if (catPart && !seen.has(catPart.id)) {
          seen.add(catPart.id);
          pool.push({
            id: catPart.id, title: catPart.name, brand: catPart.brand, oem: catPart.oem,
            partNumber: catPart.partNumber, barcode: catPart.barcode,
            price: catPart.price || 0, mrp: catPart.mrp || 0,
            partType: cataloguePartType(catPart), fitModels: catPart.fitModels || [],
            fitment: catPart.fitmentText,
          });
        }
        if (pool.length >= 48) break;
      }
      cand.alternatives = strictScanAlternatives(target, pool, 6);
    } catch {
      cand.alternatives = [];
    }
  }));
}

/**
 * Match OCR text (or a manual re-type of it) against stock + offline
 * catalogue. Order is deliberate and shared by every entry point:
 * exact stock → exact catalogue → semantic catalogue → local text search.
 * The cloud is NEVER consulted here — online OCR happened earlier, inside
 * ocrImageSmart, and only when the on-device read found nothing.
 */
export async function matchOcrText(
  text: string,
  opts: {
    fields?: OcrFields; catalogueFilters?: CatalogueFilterInput | null; limit?: number;
    /** Feature 2: features of the captured photo (weak visual signal only). */
    photoFeatures?: ImageFeatures | null;
    /** Feature 2: reference-photo feature provider for LOCAL stock photos. */
    referenceFeatures?: ((uri: string) => Promise<ImageFeatures | null>) | null;
  } = {},
): Promise<SmartOcrMatch> {
  const clean = String(text || '').trim();
  const fields = opts.fields || extractOcrFields(clean);
  const limit = Math.max(1, Math.min(12, opts.limit ?? 8));
  const candidates: SmartOcrCandidate[] = [];
  const seenStock = new Set<string>();
  const seenPart = new Set<string>();
  let exactFound = false;

  const scanPartType = identifyPartType(fields);
  const scanPosition = fields.position || scanPositionForName(`${fields.partName} ${clean}`);

  if (!clean) {
    return {
      text: clean, fields, partType: scanPartType, position: scanPosition,
      candidates, exactFound: false, offlineSearched: false,
      assessment: assessSmartOcrMatch({ ocrText: '', fields, candidate: {} }),
    };
  }

  // 1 · Exact codes in YOUR STOCK (billable instantly after confirm).
  const exactStock: SmartOcrCandidate[] = [];
  for (const code of fields.codes.slice(0, 8)) {
    const item = await findLocalExact(code).catch(() => null);
    if (item && !seenStock.has(item.id)) {
      seenStock.add(item.id);
      exactStock.push(stockCandidate(item, clean, fields, code, 'Your stock'));
    }
  }
  const stockCodes = new Set(exactStock.flatMap((c) => codeSet(c)));
  candidates.push(...exactStock);
  if (exactStock.length) exactFound = true;

  // 2 · Exact codes in the OFFLINE catalogue (shared filters honoured).
  for (const code of fields.codes.slice(0, 8)) {
    const hit = await lookupCatalogueToken(code, opts.catalogueFilters || null).catch(() => null);
    if (!hit || hit.excludedByFilters) continue;
    const p: CatalogueExactHit = hit.hit;
    if (seenPart.has(p.part.id)) continue;
    // Same codes as a stock candidate → the stock row already represents it
    // (no duplicate cards for one physical part).
    if (codeSet(p.part).some((c) => stockCodes.has(c))) continue;
    seenPart.add(p.part.id);
    const exactCode = p.matchedOn === 'oem' ? p.part.oem : p.matchedOn === 'barcode' ? p.part.barcode : p.part.partNumber;
    candidates.push(catalogueCandidate(p.part, clean, fields, {
      exactCode: exactCode || code, matchedOn: p.matchedOn, sourceLabel: 'Offline catalogue · exact',
    }));
    exactFound = true;
  }

  // 3 · Semantic catalogue (Search Protocol v2) over the structured query.
  const query = fields.searchText || clean;
  const sem = await searchCatalogueSemantic(query, { limit: limit + 4, catalogueFilters: opts.catalogueFilters || undefined }).catch(() => null);
  for (const sp of sem?.items || []) {
    if (seenPart.has(sp.part.id)) continue;
    if (sp.inventoryItemId && seenStock.has(sp.inventoryItemId)) continue;
    if (codeSet(sp.part).some((c) => stockCodes.has(c))) continue;
    seenPart.add(sp.part.id);
    candidates.push(catalogueCandidate(sp.part, clean, fields, {
      sourceLabel: 'Offline catalogue', scored: sp,
      reasons: sp.reasons?.length ? sp.reasons : undefined,
      matchedOn: sp.exactMatch ? 'exact' : undefined,
      exactCode: sp.exactMatch ? (sp.part.oem || sp.part.partNumber || sp.part.barcode || undefined) : undefined,
    }));
  }

  // 4 · Local stock text search (same structured query; exact-filtered last).
  const localHits = await searchItemsSimple(query, limit).catch(() => [] as Item[]);
  for (const item of localHits) {
    if (seenStock.has(item.id)) continue;
    seenStock.add(item.id);
    const fieldsQuery = ocrFieldsSearchText(fields);
    const exactCode = fields.codes.find((c) => codeSet(item).includes(compact(c)));
    candidates.push(stockCandidate(item, clean, fields, exactCode, exactCode ? 'Your stock · exact' : 'Your stock'));
    if (exactCode) exactFound = true;
    void fieldsQuery;
  }

  let trimmed = candidates.slice(0, Math.max(limit, exactStock.length));
  await enrichAlternatives(trimmed);

  // Feature 2 fusion: visual similarity against LOCAL reference photos only
  // (bounded: first 5 stock candidates with a device photo). The image never
  // raises a band on its own (fusePhotoBand caps) — it only corroborates in
  // the reasons and reorders within equal OCR-evidence bands.
  if (opts.photoFeatures && opts.referenceFeatures) {
    let budget = 5;
    for (const cand of trimmed) {
      if (budget <= 0) break;
      const refUri = cand.kind === 'stock' ? (cand.item?.photoUri || '') : '';
      if (!refUri.startsWith('file://')) continue;
      budget--;
      const ref = await opts.referenceFeatures(refUri).catch(() => null);
      if (!ref) continue;
      const sim = imageSimilarity(opts.photoFeatures, ref);
      cand.imageSimilarity = sim;
      const fused = fusePhotoBand({ baseLevel: cand.assessment.level, exactCode: !!cand.exactCode, imageSimilarity: sim });
      if (fused.note) cand.assessment = { ...cand.assessment, level: fused.level, reasons: [...cand.assessment.reasons, fused.note] };
    }
    trimmed = rankWithImageSimilarity(trimmed, (c) => ({ level: c.assessment.level, exactCode: !!c.exactCode, imageSimilarity: c.imageSimilarity ?? null }));
  }
  const best = trimmed[0];
  return {
    text: clean, fields, partType: scanPartType, position: scanPosition,
    candidates: trimmed, exactFound, offlineSearched: true,
    assessment: best ? best.assessment : assessSmartOcrMatch({ ocrText: clean, fields, candidate: {} }),
  };
}

/** Catalogue candidate → shared AddPart draft (nothing saved yet). */
export function smartOcrCatalogueDraft(candidate: SmartOcrCandidate): LookupDraft | null {
  if (!candidate.part) return null;
  const d = cataloguePartToDraft(candidate.part, candidate.exactCode);
  return { ...d, qty: undefined };
}

/** Manually-edited OCR fields → AddPart draft for a part found nowhere yet. */
export function ocrFieldsToDraft(fields: OcrFields, photoUri?: string): LookupDraft {
  return {
    name: fields.partName || fields.searchText || 'Part (from label photo)',
    brand: fields.brand || undefined,
    category: fields.category || undefined,
    oem: fields.oem || undefined,
    sku: fields.partNumber || fields.oem || fields.barcode || undefined,
    barcode: fields.barcode || undefined,
    price: fields.priceHint,
    mrp: fields.mrpHint,
    fitment: fields.fitment || undefined,
    make: fields.make || undefined,
    model: fields.model || undefined,
    year: fields.yearText || undefined,
    notes: [
      'From label photo OCR — check every field before saving.',
      fields.fuel ? `Fuel: ${fields.fuel}` : '',
      fields.position ? `Position: ${fields.position}` : '',
      photoUri ? '' : '',
    ].filter(Boolean).join(' · '),
  };
}
